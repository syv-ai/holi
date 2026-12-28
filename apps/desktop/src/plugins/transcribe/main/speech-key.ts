import { mkdir, open, readFile, rm } from 'node:fs/promises'
import { readFileSync, renameSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import { CapabilityError, type SafeStorageLike } from '../../../main/plugin-api'
import type { SpeechService } from '../shared/meeting'
import { checkService, type Fetch } from './asr'
import { isSyv } from './speech-service'

interface SavedKey {
  key: string
  service: string | null
}

export interface SpeechKeyStore {
  read(): Promise<SavedKey | null>
  write(saved: SavedKey | null): Promise<void>
}

const VERSION = 2

export function createSpeechKeyStore(path: string, storage: SafeStorageLike): SpeechKeyStore {
  return {
    async read() {
      const text = await readFile(path, 'utf8').catch(() => null)
      if (text === null) return null
      try {
        const envelope: unknown = JSON.parse(text)
        if (!isEnvelope(envelope) || (envelope.v !== VERSION && envelope.v !== 1)) return null
        const key = storage.decryptString(Buffer.from(envelope.data, 'base64'))
        const service = envelope.v === 1 ? null : envelope.service
        if (service !== null && typeof service !== 'string') return null
        return key === '' ? null : { key, service }
      } catch {
        return null
      }
    },
    async write(saved) {
      if (saved === null) {
        await rm(path, { force: true })
        return
      }
      try {
        if (!storage.isEncryptionAvailable()) throw new Error()
      } catch {
        throw new CapabilityError(
          'UNAVAILABLE',
          'the OS keychain is unavailable, so the speech key cannot be stored securely: ' +
            'Holi does not write a secret to disk unencrypted',
        )
      }
      let original: Buffer | null
      try {
        original = await readFile(path)
        const existing: unknown = JSON.parse(original.toString('utf8'))
        if (!isEnvelope(existing) || (existing.v !== VERSION && existing.v !== 1)) throw new Error()
        const oldKey = storage.decryptString(Buffer.from(existing.data, 'base64'))
        const oldService = existing.v === 1 ? null : existing.service
        if (oldKey === '' || (oldService !== null && typeof oldService !== 'string'))
          throw new Error()
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') original = null
        else throw unreadableSpeechKeyError()
      }
      let encrypted: Buffer
      try {
        encrypted = storage.encryptString(saved.key)
      } catch {
        throw new CapabilityError(
          'UNAVAILABLE',
          'Holi could not encrypt the speech key. Check that the OS keychain is available, then retry.',
        )
      }
      const envelope = { v: VERSION, data: encrypted.toString('base64'), service: saved.service }
      try {
        await mkdir(dirname(path), { recursive: true })
      } catch {
        throw new CapabilityError(
          'UNAVAILABLE',
          'Holi could not save the encrypted speech key. Check that the user-data folder is writable, then retry.',
        )
      }
      const tmp = `${path}.${randomUUID()}.tmp`
      try {
        const handle = await open(tmp, 'wx', 0o600)
        try {
          await handle.writeFile(JSON.stringify(envelope), 'utf8')
        } finally {
          await handle.close()
        }
        let current: Buffer | null
        try {
          current = readFileSync(path)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') current = null
          else throw error
        }
        if (current === null ? original !== null : original === null || !current.equals(original))
          throw unreadableSpeechKeyError()
        renameSync(tmp, path)
      } catch (error) {
        await rm(tmp, { force: true }).catch(() => {})
        if (error instanceof CapabilityError) throw error
        throw new CapabilityError(
          'UNAVAILABLE',
          'Holi could not save the encrypted speech key. Check that the user-data folder is writable, then retry.',
        )
      }
    },
  }
}

function unreadableSpeechKeyError(): CapabilityError {
  return new CapabilityError(
    'UNAVAILABLE',
    'Holi cannot replace the existing speech credential because it is damaged or unavailable. Restore or remove that file, then retry.',
  )
}

function isEnvelope(value: unknown): value is { v: number; data: string; service?: unknown } {
  if (value === null || typeof value !== 'object') return false
  const e = value as Record<string, unknown>
  return typeof e.v === 'number' && typeof e.data === 'string'
}

type SpeechKeySource = 'app' | 'vault'

export interface SpeechKeyStatus {
  set: boolean
  source: SpeechKeySource | null
  service: SpeechService | null
  ready: boolean
  elsewhere: boolean
}

export interface SpeechKey {
  resolve(service?: SpeechService): Promise<string | null>
  status(): Promise<SpeechKeyStatus>
  set(key: string): Promise<void>
  clear(): Promise<void>
  rebind(): Promise<boolean>
  test(): Promise<{ result: 'ok' | 'invalid' | 'unreachable' }>
}

export interface SpeechKeyDeps {
  store: SpeechKeyStore
  vaultEnv(): Promise<Record<string, string>>
  service(): Promise<SpeechService | null>
  fetch: Fetch
  changed(): void
}

export function createSpeechKey(deps: SpeechKeyDeps): SpeechKey {
  async function current(
    service: SpeechService,
  ): Promise<{ key: string; source: SpeechKeySource } | null> {
    const own = await deps.store.read()
    if (own !== null && own.service === service.url) return { key: own.key, source: 'app' }
    if (!isSyv(service)) return null
    const env = (await deps.vaultEnv().catch(() => ({}) as Record<string, string>))['SYV_API_KEY']
    const fromVault = env?.trim() ?? ''
    return fromVault === '' ? null : { key: fromVault, source: 'vault' }
  }

  async function chosen(): Promise<SpeechService> {
    const service = await deps.service()
    if (service === null) throw new CapabilityError('CONFLICT', 'choose a speech service first')
    return service
  }

  return {
    async resolve(asked) {
      const service = asked ?? (await deps.service())
      return service === null ? null : ((await current(service))?.key ?? null)
    },
    async status() {
      const service = await deps.service()
      if (service === null) {
        return { set: false, source: null, service, ready: false, elsewhere: false }
      }
      const [now, own] = await Promise.all([current(service), deps.store.read()])
      return {
        set: now !== null,
        source: now?.source ?? null,
        service,
        ready: now !== null || !isSyv(service),
        elsewhere: own !== null && own.service !== service.url,
      }
    },
    async set(key) {
      await deps.store.write({ key, service: (await chosen()).url })
      deps.changed()
    },
    async rebind() {
      const own = await deps.store.read()
      if (own === null) return false
      await deps.store.write({ key: own.key, service: (await chosen()).url })
      deps.changed()
      return true
    },
    async clear() {
      await deps.store.write(null)
      deps.changed()
    },
    async test() {
      const service = await chosen()
      const now = await current(service)
      if (now === null && isSyv(service)) {
        throw new CapabilityError('CONFLICT', 'no speech key is set')
      }
      const result = await checkService(deps.fetch, service, now?.key ?? null)
      if (result === 'ok') deps.changed()
      return { result }
    },
  }
}

const MAX_KEY = 512
const MIN_KEY = 12

export function speechKeyParam(raw: Record<string, unknown>): string {
  const value = raw['key']
  if (typeof value !== 'string') throw new CapabilityError('BAD_REQUEST', 'key must be text')
  const key = value.trim()
  if (key === '') throw new CapabilityError('BAD_REQUEST', 'the key is empty')
  if (/[\r\n]/.test(key)) throw new CapabilityError('BAD_REQUEST', 'the key must be one line')
  if (!/^[\x21-\x7e]+$/.test(key)) {
    throw new CapabilityError('BAD_REQUEST', 'the key has spaces or characters a key never has')
  }
  if (key.length < MIN_KEY || key.length > MAX_KEY) {
    throw new CapabilityError('BAD_REQUEST', 'that does not look like a speech service key')
  }
  return key
}
