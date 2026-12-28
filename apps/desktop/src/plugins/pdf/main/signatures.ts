import { jsonFileStore, JsonFileUnreadableError } from '../../../main/plugin-api'

export interface SignatureStore {
  read(): Promise<string>
  write(json: string): Promise<void>
}

const isEntry = (value: unknown): value is { id: string } =>
  value !== null && typeof value === 'object' && typeof (value as { id?: unknown }).id === 'string'

export function createSignatureStore(path: string): SignatureStore {
  const options = { guard: { holds: 'list' as const }, mode: 0o600 }
  const reader = jsonFileStore(
    path,
    (raw) => (Array.isArray(raw) ? raw.filter(isEntry) : []),
    options,
  )
  const writer = jsonFileStore<unknown[]>(
    path,
    (raw) => {
      if (!Array.isArray(raw)) return []
      const ids = new Set<string>()
      for (const entry of raw) {
        if (!isEntry(entry) || ids.has(entry.id)) throw new JsonFileUnreadableError()
        ids.add(entry.id)
      }
      return raw
    },
    options,
  )
  return {
    async read() {
      return JSON.stringify(await reader.read())
    },
    async write(json) {
      const parsed: unknown = JSON.parse(json)
      if (!Array.isArray(parsed)) throw new Error('signatures must be a list')
      await writer.update(() => parsed.filter(isEntry))
    },
  }
}
