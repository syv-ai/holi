/**
 * The Google tokens, on disk, encrypted by the OS keychain.
 *
 * A deliberate sibling of `github/token-store.ts` rather than a generalization
 * of it: the two hold different shapes and version independently. The two
 * invariants *are* copied, because both are load-bearing and both are tested:
 *
 *   - **It never writes plaintext.** If the platform cannot encrypt, `write`
 *     throws rather than falling back. A refresh token in a readable file is a
 *     standing grant to someone's mail.
 *   - **A file it cannot read is a disconnect, not a crash.** Corrupt JSON, an
 *     envelope from a future version, a keychain re-keyed by an OS upgrade:
 *     all read as "no accounts". "Connect again" is a recovery a user can
 *     perform; a bricked app is not.
 */
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { GoogleClient, GoogleClientSource } from './credentials'

/** The OS keychain's encryption, as Electron's `safeStorage` offers it. */
export interface SafeStorageLike {
  isEncryptionAvailable(): boolean
  encryptString(plain: string): Buffer
  decryptString(encrypted: Buffer): string
}

export interface StoredGoogleAuth {
  /** Vaults whose pre-isolation link proves ownership of legacy local receipts. */
  legacyVaults?: string[]
  /**
   * Google's stable account id, and the identity key. Never the email: a
   * Workspace address can be renamed and a freed one reassigned, so a record
   * keyed on it can silently come to mean a different person.
   */
  sub: string
  email: string
  /** The durable half of the grant. Everything else is derivable from it. */
  refreshToken: string
  accessToken: string
  /** Epoch ms. */
  expiresAt: number
  /** Missing only on legacy records; encrypted with the grant, never sent to UI. */
  client?: GoogleClient & { source: GoogleClientSource }
  /** Issuer credentials selected for each linked vault's connection. */
  issuingClients?: Record<string, GoogleClient & { source: GoogleClientSource }>
  /** What was actually granted, so a failure can name the missing scope. */
  scopes: string[]
  /** A grant staged during consent but not durably published to its vault. */
  pendingConsent?: true
}

/** Every connected account, keyed by `sub`. */
export type GoogleAccounts = Record<string, StoredGoogleAuth>

/** Bump when the shape changes; an unrecognised value reads as disconnected. */
const VERSION = 1

interface Envelope {
  v: number
  /** base64 of the ciphertext, so the file stays valid JSON and stays greppable
   *  as *not* containing a token. */
  data: string
}

export class EncryptionUnavailableError extends Error {
  /** `what` names what could not be stored, for the message. */
  constructor(what = 'the Google tokens') {
    super(
      `the OS keychain is unavailable, so ${what} cannot be stored securely: ` +
        'Holi does not write a secret to disk unencrypted',
    )
    this.name = 'EncryptionUnavailableError'
  }
}

export class GoogleTokenStore {
  #file: string
  #storage: SafeStorageLike

  constructor(file: string, storage: SafeStorageLike) {
    this.#file = file
    this.#storage = storage
  }

  async read(): Promise<GoogleAccounts> {
    const text = await readFile(this.#file, 'utf8').catch(() => null)
    if (text === null) return {}

    try {
      const envelope: unknown = JSON.parse(text)
      if (!isEnvelope(envelope) || envelope.v !== VERSION) return {}
      const plain = this.#storage.decryptString(Buffer.from(envelope.data, 'base64'))
      const accounts: unknown = JSON.parse(plain)
      if (accounts === null || typeof accounts !== 'object') return {}

      // Filter rather than reject wholesale: one malformed entry should not
      // disconnect an account that is perfectly readable beside it.
      const valid: GoogleAccounts = {}
      for (const [sub, auth] of Object.entries(accounts as Record<string, unknown>)) {
        if (isStoredGoogleAuth(auth)) valid[sub] = auth
      }
      return valid
    } catch {
      return {}
    }
  }

  async write(accounts: GoogleAccounts): Promise<void> {
    // Checked before anything touches the filesystem, so a refusal leaves no
    // half-written file behind to be read as a corrupt one later.
    if (!this.#storage.isEncryptionAvailable()) throw new EncryptionUnavailableError()

    const envelope: Envelope = {
      v: VERSION,
      data: this.#storage.encryptString(JSON.stringify(accounts)).toString('base64'),
    }

    await mkdir(dirname(this.#file), { recursive: true })
    // Write-then-rename: a crash mid-write must not leave a truncated file that
    // reads as a disconnect on next launch.
    const tmp = `${this.#file}.tmp`
    await writeFile(tmp, JSON.stringify(envelope), { mode: 0o600 })
    await rename(tmp, this.#file)
  }

  // Credential-free markers survive local token deletion and fence consent
  // after an uncertain remote revocation.
  async readRevocationFences(): Promise<Set<string>> {
    try {
      const markers = await readdir(`${this.#file}.revocations`)
      return new Set(markers.map((name) => name.split('.', 1)[0]!))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new Set()
      throw error
    }
  }

  async beginRevocation(subjectDigest: string): Promise<() => Promise<void>> {
    const directory = `${this.#file}.revocations`
    const marker = join(directory, `${subjectDigest}.${randomUUID()}`)
    await mkdir(directory, { recursive: true, mode: 0o700 })
    await writeFile(marker, '', { mode: 0o600, flag: 'wx' })
    return () => rm(marker, { force: true })
  }

  async clear(): Promise<void> {
    // `force` because disconnect can be pressed twice, and the second is not a
    // failure.
    await rm(this.#file, { force: true })
  }
}

function isEnvelope(value: unknown): value is Envelope {
  if (value === null || typeof value !== 'object') return false
  const e = value as Record<string, unknown>
  return typeof e.v === 'number' && typeof e.data === 'string'
}

function isStoredGoogleClient(value: unknown): boolean {
  if (value === null || typeof value !== 'object') return false
  const client = value as Record<string, unknown>
  return (
    typeof client.id === 'string' &&
    (client.secret === undefined || typeof client.secret === 'string') &&
    ['own', 'environment', 'shipped'].includes(String(client.source))
  )
}

function isStoredGoogleAuth(value: unknown): value is StoredGoogleAuth {
  if (value === null || typeof value !== 'object') return false
  const a = value as Record<string, unknown>
  return (
    typeof a.sub === 'string' &&
    typeof a.email === 'string' &&
    typeof a.refreshToken === 'string' &&
    typeof a.accessToken === 'string' &&
    typeof a.expiresAt === 'number' &&
    (a.legacyVaults === undefined ||
      (Array.isArray(a.legacyVaults) &&
        a.legacyVaults.every((remote) => typeof remote === 'string'))) &&
    (a.issuingClients === undefined ||
      (a.issuingClients !== null &&
        typeof a.issuingClients === 'object' &&
        !Array.isArray(a.issuingClients) &&
        Object.values(a.issuingClients).every(
          (client) =>
            isStoredGoogleClient(client) &&
            (a.client === undefined || client.id === (a.client as Record<string, unknown>).id),
        ))) &&
    (a.client === undefined ||
      (a.client !== null &&
        typeof a.client === 'object' &&
        typeof (a.client as Record<string, unknown>).id === 'string' &&
        ((a.client as Record<string, unknown>).secret === undefined ||
          typeof (a.client as Record<string, unknown>).secret === 'string') &&
        ['own', 'environment', 'shipped'].includes(
          String((a.client as Record<string, unknown>).source),
        ))) &&
    Array.isArray(a.scopes) &&
    a.scopes.every((s) => typeof s === 'string') &&
    (a.pendingConsent === undefined || a.pendingConsent === true)
  )
}
