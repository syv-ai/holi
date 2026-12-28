import { mkdir, open, readFile, rm } from 'node:fs/promises'
import { readFileSync, renameSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'

export interface StoredAuth {
  token: string
  accountId: number
  login: string
  name?: string
  avatarUrl?: string
  scopes: string[]
}

export interface SafeStorageLike {
  isEncryptionAvailable(): boolean
  encryptString(plain: string): Buffer
  decryptString(encrypted: Buffer): string
  getSelectedStorageBackend?(): string
}

type TokenStoragePhase =
  'availability' | 'encryption' | 'directory' | 'write' | 'replace' | 'unreadable' | 'changed'

const BACKENDS = new Set([
  'gnome_libsecret',
  'kwallet',
  'kwallet5',
  'kwallet6',
  'basic_text',
  'unknown',
])

class TokenStorageError extends Error {
  readonly phase: TokenStoragePhase
  readonly backend: string

  constructor(phase: TokenStoragePhase, backend: string) {
    const safeBackend = BACKENDS.has(backend) ? backend : 'unknown'
    const linuxBackend = safeBackend === 'gnome_libsecret' || safeBackend.startsWith('kwallet')
    const advice =
      phase === 'availability'
        ? linuxBackend
          ? 'Ensure a Linux keyring is installed, running and unlocked, and that the session bus is available, then retry sign-in.'
          : 'Ensure the operating system credential store is available, then retry sign-in.'
        : phase === 'encryption'
          ? linuxBackend
            ? 'Ensure a Linux login keyring and session bus are running and available, and that the keyring is unlocked, then retry sign-in.'
            : 'Ensure the operating system credential store is available, then retry sign-in.'
          : phase === 'unreadable' || phase === 'changed'
            ? 'Restore or remove the damaged GitHub credential file, then retry sign-in.'
            : 'Check that Holi can write its user-data folder, then retry sign-in.'
    super(
      `Holi could not securely save the GitHub sign-in (${phase}; backend: ${safeBackend}). ${advice} No plaintext fallback was used.`,
    )
    this.name = phase === 'availability' ? 'EncryptionUnavailableError' : 'TokenStorageError'
    this.phase = phase
    this.backend = safeBackend
  }
}

class EncryptionUnavailableError extends TokenStorageError {
  constructor(backend = 'unknown') {
    super('availability', backend)
    this.name = 'EncryptionUnavailableError'
  }
}

const VERSION = 1

interface Envelope {
  v: number
  data: string
}

export interface PreparedTokenWrite {
  publish(): void
  discard(): Promise<void>
}

class PreparedTokenReplacement implements PreparedTokenWrite {
  #target: string
  #staged: string | null

  #backend: string
  #original: Buffer | null

  constructor(target: string, staged: string, backend: string, original: Buffer | null) {
    this.#target = target
    this.#staged = staged
    this.#backend = backend
    this.#original = original
  }

  publish(): void {
    const staged = this.#staged
    if (staged === null) throw new Error('Prepared token write already consumed')
    try {
      let current: Buffer | null
      try {
        current = readFileSync(this.#target)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') current = null
        else throw error
      }
      if (
        current === null
          ? this.#original !== null
          : this.#original === null || !current.equals(this.#original)
      )
        throw new TokenStorageError('changed', this.#backend)
      renameSync(staged, this.#target)
      this.#staged = null
    } catch (error) {
      if (error instanceof TokenStorageError) throw error
      throw new TokenStorageError('replace', this.#backend)
    }
  }

  async discard(): Promise<void> {
    const staged = this.#staged
    this.#staged = null
    if (staged !== null) await rm(staged, { force: true }).catch(() => {})
  }
}

export class TokenStore {
  #file: string
  #storage: SafeStorageLike

  constructor(file: string, storage: SafeStorageLike) {
    this.#file = file
    this.#storage = storage
  }

  async read(): Promise<StoredAuth | null> {
    const text = await readFile(this.#file, 'utf8').catch(() => null)
    if (text === null) return null

    try {
      const envelope: unknown = JSON.parse(text)
      if (!isEnvelope(envelope) || envelope.v !== VERSION) return null
      const plain = this.#storage.decryptString(Buffer.from(envelope.data, 'base64'))
      const auth: unknown = JSON.parse(plain)
      return isStoredAuth(auth) ? auth : null
    } catch {
      return null
    }
  }

  async prepare(auth: StoredAuth): Promise<PreparedTokenWrite> {
    const backend = this.#backend()
    if (backend === 'basic_text') throw new EncryptionUnavailableError(backend)
    try {
      if (!this.#storage.isEncryptionAvailable()) throw new EncryptionUnavailableError(backend)
    } catch (error) {
      if (error instanceof EncryptionUnavailableError) throw error
      throw new TokenStorageError('availability', backend)
    }

    let encrypted: Buffer
    try {
      encrypted = this.#storage.encryptString(JSON.stringify(auth))
    } catch {
      throw new TokenStorageError('encryption', backend)
    }
    const envelope: Envelope = { v: VERSION, data: encrypted.toString('base64') }
    let original: Buffer | null
    try {
      original = await readFile(this.#file)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') original = null
      else if (['ENOTDIR', 'ENAMETOOLONG'].includes((error as NodeJS.ErrnoException).code ?? ''))
        original = null
      else throw new TokenStorageError('unreadable', backend)
    }
    if (original !== null) {
      try {
        const parsed: unknown = JSON.parse(original.toString('utf8'))
        if (!isEnvelope(parsed) || parsed.v !== VERSION) throw new Error()
        const existing = this.#storage.decryptString(Buffer.from(parsed.data, 'base64'))
        if (!isStoredAuth(JSON.parse(existing))) throw new Error()
      } catch {
        throw new TokenStorageError('unreadable', backend)
      }
    }

    try {
      await mkdir(dirname(this.#file), { recursive: true })
    } catch {
      throw new TokenStorageError('directory', backend)
    }
    const tmp = `${this.#file}.${randomUUID()}.tmp`
    let owned = false
    try {
      const handle = await open(tmp, 'wx', 0o600)
      owned = true
      try {
        await handle.writeFile(JSON.stringify(envelope), 'utf8')
      } finally {
        await handle.close()
      }
    } catch {
      if (owned) await rm(tmp, { force: true }).catch(() => {})
      throw new TokenStorageError('write', backend)
    }
    return new PreparedTokenReplacement(this.#file, tmp, backend, original)
  }

  async write(auth: StoredAuth): Promise<void> {
    const prepared = await this.prepare(auth)
    try {
      prepared.publish()
    } catch (error) {
      await prepared.discard()
      throw error
    }
  }

  #backend(): string {
    try {
      const backend = this.#storage.getSelectedStorageBackend?.()
      return typeof backend === 'string' && BACKENDS.has(backend) ? backend : 'unknown'
    } catch {
      return 'unknown'
    }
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

function isStoredAuth(value: unknown): value is StoredAuth {
  if (value === null || typeof value !== 'object') return false
  const a = value as Record<string, unknown>
  return (
    typeof a.token === 'string' &&
    typeof a.accountId === 'number' &&
    typeof a.login === 'string' &&
    Array.isArray(a.scopes) &&
    a.scopes.every((s) => typeof s === 'string')
  )
}
