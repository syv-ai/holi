import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { EncryptionUnavailableError, type SafeStorageLike } from './token-store'

/** @public */
export const GOOGLE_CLIENT_ID =
  '132910330015-4ror8qtmhh69d1ms1s3s99tot5gm551q.apps.googleusercontent.com'

/** @public */
export const GOOGLE_CLIENT_SECRET = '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'

export interface GoogleClient {
  id: string
  secret?: string
}

export type GoogleClientSource = 'own' | 'environment' | 'shipped'

export function resolveClient(
  own: GoogleClient | null,
  env: NodeJS.ProcessEnv = process.env,
): GoogleClient & { source: GoogleClientSource } {
  if (own !== null) return { ...own, source: 'own' }
  const envId = env.HOLI_GOOGLE_CLIENT_ID
  if (envId !== undefined && envId !== '') {
    const secret = env.HOLI_GOOGLE_CLIENT_SECRET
    return {
      id: envId,
      ...(secret !== undefined && secret !== '' ? { secret } : {}),
      source: 'environment',
    }
  }
  return { id: GOOGLE_CLIENT_ID, secret: GOOGLE_CLIENT_SECRET, source: 'shipped' }
}

export const CLIENT_ID_SUFFIX = '.apps.googleusercontent.com'

export interface GoogleClientStore {
  read(): Promise<GoogleClient | null>
  write(client: GoogleClient | null): Promise<void>
  readVault(remote: string): Promise<GoogleClient | null>
  hasVault(remote: string): Promise<boolean>
  writeVault(remote: string, client: GoogleClient | null): Promise<void>
}

export function createClientStore(path: string, storage: SafeStorageLike): GoogleClientStore {
  let writes = Promise.resolve()
  const serialize = <T>(operation: () => Promise<T>): Promise<T> => {
    const result = writes.then(operation)
    writes = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }

  async function payload(): Promise<StoredClients> {
    try {
      const text = await readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null
        throw error
      })
      if (text === null) return { legacy: null, vaults: {} }
      const envelope: unknown = JSON.parse(text)
      if (!isEnvelope(envelope)) throw new Error('Unreadable Google client store')
      const raw = JSON.parse(storage.decryptString(Buffer.from(envelope.data, 'base64')))
      if (envelope.v === 1) return { legacy: parseClient(raw), vaults: {} }
      if (envelope.v !== CLIENT_VERSION || raw === null || typeof raw !== 'object') {
        throw new Error('Unreadable Google client store')
      }
      const value = raw as Record<string, unknown>
      const vaults: Record<string, GoogleClient | null> = {}
      if (
        value.vaults === null ||
        typeof value.vaults !== 'object' ||
        Array.isArray(value.vaults)
      ) {
        throw new Error('Unreadable Google client store')
      }
      for (const [remote, client] of Object.entries(value.vaults)) {
        vaults[remote] = client === null ? null : parseClient(client)
      }
      return { legacy: value.legacy === null ? null : parseClient(value.legacy), vaults }
    } catch {
      throw new Error('the Google client store could not be read, decrypted, or parsed')
    }
  }

  async function save(value: StoredClients): Promise<void> {
    if (!storage.isEncryptionAvailable() || storage.getSelectedStorageBackend?.() === 'basic_text')
      throw new EncryptionUnavailableError('your own Google client')
    const envelope = {
      v: CLIENT_VERSION,
      data: storage.encryptString(JSON.stringify(value)).toString('base64'),
    }
    await mkdir(dirname(path), { recursive: true })
    const tmp = `${path}.tmp`
    await writeFile(tmp, JSON.stringify(envelope), { mode: 0o600 })
    await rename(tmp, path)
  }

  return {
    async read() {
      return (await payload()).legacy
    },
    write(client) {
      return serialize(async () => {
        if (client === null) {
          const current = await payload()
          current.legacy = null
          if (Object.keys(current.vaults).length === 0) await rm(path, { force: true })
          else await save(current)
          return
        }
        const current = await payload()
        current.legacy = client
        await save(current)
      })
    },
    async readVault(remote) {
      return (await payload()).vaults[remote] ?? null
    },
    async hasVault(remote) {
      return Object.hasOwn((await payload()).vaults, remote)
    },
    writeVault(remote, client) {
      return serialize(async () => {
        const current = await payload()
        current.vaults[remote] = client
        await save(current)
      })
    },
  }
}

interface StoredClients {
  legacy: GoogleClient | null
  vaults: Record<string, GoogleClient | null>
}

const CLIENT_VERSION = 2

function isEnvelope(value: unknown): value is { v: number; data: string } {
  if (value === null || typeof value !== 'object') return false
  const e = value as Record<string, unknown>
  return typeof e.v === 'number' && typeof e.data === 'string'
}

function parseClient(raw: unknown): GoogleClient {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw))
    throw new Error('Invalid Google client')
  const { id, secret } = raw as Record<string, unknown>
  if (typeof id !== 'string' || !id.trim() || (secret !== undefined && typeof secret !== 'string'))
    throw new Error('Invalid Google client')
  return typeof secret === 'string' && secret !== '' ? { id, secret } : { id }
}
