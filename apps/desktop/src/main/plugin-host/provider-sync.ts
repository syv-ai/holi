import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

export interface ProviderSyncScope {
  remote: string
  kind: string
  provider: string
  account: string
}

export interface ProviderSyncAdapter<T> {
  refresh(input: { cursor: string | null; signal: AbortSignal }): Promise<{
    value: T
    cursor: string | null
    expired?: boolean
  }>
}

export interface ProviderSyncStorage {
  isEncryptionAvailable(): boolean
  encryptString(value: string): Buffer
  decryptString(value: Buffer): string
}

export interface ProviderSyncCache<T> {
  read(scope: ProviderSyncScope): Promise<{ value: T; cursor: string | null } | null>
  refresh(scope: ProviderSyncScope, adapter: ProviderSyncAdapter<T>): Promise<T | null>
  invalidate(scope: ProviderSyncScope): Promise<void>
  withdraw(scope: Omit<ProviderSyncScope, 'account'>): void
  dispose(): void
}

export function createProviderSyncCache<T>(
  file: string,
  storage: ProviderSyncStorage,
): ProviderSyncCache<T> {
  type Entry = { value: T; cursor: string | null }
  let entries: Record<string, Entry> = {}
  let loaded = false
  let loading: Promise<void> | null = null
  let writing = Promise.resolve()
  const active = new Map<string, { controller: AbortController; promise: Promise<T | null> }>()
  const generations = new Map<string, number>()
  const key = (scope: ProviderSyncScope) =>
    JSON.stringify([scope.remote, scope.kind, scope.provider, scope.account])
  const load = async () => {
    if (loaded) return
    if (!loading) {
      loading = (async () => {
        try {
          if (!storage.isEncryptionAvailable()) return
          const encrypted = await readFile(file)
          entries = JSON.parse(storage.decryptString(encrypted)) as Record<string, Entry>
        } catch {
          entries = {}
        }
        loaded = true
      })()
    }
    await loading
  }
  const persist = () => {
    writing = writing.then(async () => {
      await mkdir(dirname(file), { recursive: true })
      const temp = `${file}.${process.pid}.tmp`
      if (!storage.isEncryptionAvailable()) throw new Error('Provider sync storage unavailable')
      await writeFile(temp, storage.encryptString(JSON.stringify(entries)), { mode: 0o600 })
      await rename(temp, file)
    })
    return writing
  }
  return {
    async read(scope) {
      await load()
      const value = entries[key(scope)]
      return value ? structuredClone(value) : null
    },
    async refresh(scope, adapter) {
      await load()
      const id = key(scope)
      const prior = active.get(id)
      if (prior) return prior.promise
      const generation = generations.get(id) ?? 0
      const controller = new AbortController()
      const previous = entries[id]
      const promise = (async () => {
        let result
        try {
          result = await adapter.refresh({
            cursor: previous?.cursor ?? null,
            signal: controller.signal,
          })
          if (result.expired && previous?.cursor && !controller.signal.aborted)
            result = await adapter.refresh({ cursor: null, signal: controller.signal })
        } catch {
          return null
        }
        if (controller.signal.aborted || (generations.get(id) ?? 0) !== generation) return null
        entries[id] = { value: result.value, cursor: result.cursor }
        await persist()
        return structuredClone(result.value)
      })()
      active.set(id, { controller, promise })
      try {
        return await promise
      } finally {
        if (active.get(id)?.promise === promise) active.delete(id)
      }
    },
    async invalidate(scope) {
      const id = key(scope)
      generations.set(id, (generations.get(id) ?? 0) + 1)
      active.get(id)?.controller.abort()
      await load()
      delete entries[id]
      await persist()
    },
    withdraw(scope) {
      for (const [id, request] of active) {
        const [remote, kind, provider] = JSON.parse(id) as string[]
        if (remote === scope.remote && kind === scope.kind && provider === scope.provider) {
          generations.set(id, (generations.get(id) ?? 0) + 1)
          request.controller.abort()
        }
      }
    },
    dispose() {
      for (const request of active.values()) request.controller.abort()
      active.clear()
    },
  }
}
