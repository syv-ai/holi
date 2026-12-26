import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { GoogleClient, GoogleClientSource } from './credentials'

export interface SafeStorageLike {
  isEncryptionAvailable(): boolean
  encryptString(plain: string): Buffer
  decryptString(encrypted: Buffer): string
}

export interface StoredGoogleAuth {
  legacyVaults?: string[]
  sub: string
  email: string
  refreshToken: string
  accessToken: string
  expiresAt: number
  client?: GoogleClient & { source: GoogleClientSource }
  issuingClients?: Record<string, GoogleClient & { source: GoogleClientSource }>
  scopes: string[]
  pendingConsent?: true
}

export type GoogleAccounts = Record<string, StoredGoogleAuth>

const VERSION = 1

interface Envelope {
  v: number
  data: string
}

export class EncryptionUnavailableError extends Error {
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

  isEncryptionAvailable(): boolean {
    return this.#storage.isEncryptionAvailable()
  }

  async read(): Promise<GoogleAccounts> {
    let text: string
    try {
      text = await readFile(this.#file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}
      throw new Error('the Google token store could not be read, decrypted, or parsed')
    }

    try {
      const envelope: unknown = JSON.parse(text)
      if (!isEnvelope(envelope) || envelope.v !== VERSION)
        throw new Error('the Google token store has an unsupported or invalid envelope')
      const plain = this.#storage.decryptString(Buffer.from(envelope.data, 'base64'))
      const accounts: unknown = JSON.parse(plain)
      if (accounts === null || typeof accounts !== 'object' || Array.isArray(accounts))
        throw new Error('the Google token store payload is not an account record')

      const valid: GoogleAccounts = {}
      for (const [sub, auth] of Object.entries(accounts as Record<string, unknown>)) {
        if (isStoredGoogleAuth(auth)) valid[sub] = auth
      }
      return valid
    } catch {
      throw new Error('the Google token store could not be read, decrypted, or parsed')
    }
  }

  async write(accounts: GoogleAccounts): Promise<void> {
    if (!this.isEncryptionAvailable()) throw new EncryptionUnavailableError()

    const envelope: Envelope = {
      v: VERSION,
      data: this.#storage.encryptString(JSON.stringify(accounts)).toString('base64'),
    }

    await mkdir(dirname(this.#file), { recursive: true })
    const tmp = `${this.#file}.tmp`
    await writeFile(tmp, JSON.stringify(envelope), { mode: 0o600 })
    await rename(tmp, this.#file)
  }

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
