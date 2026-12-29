import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

export interface ProviderSyncScope {
  remote: string
  kind: string
  provider: string
  account: string
  bindingId?: string
}

export interface ProviderSyncAdapter<T> {
  refresh(input: {
    cursor: string | null
    previous: T | null
    signal: AbortSignal
  }): Promise<{ value: T; cursor: string | null; expired?: boolean }>
}

export interface ProviderSyncStorage {
  isEncryptionAvailable(): boolean
  encryptString(value: string): Buffer
  decryptString(value: Buffer): string
}

export interface ProviderSyncCache<T> {
  read(
    scope: ProviderSyncScope,
    valid?: () => boolean,
  ): Promise<{ value: T; cursor: string | null } | null>
  refresh(
    scope: ProviderSyncScope,
    adapter: ProviderSyncAdapter<T>,
    valid?: () => boolean,
  ): Promise<T | null>
  invalidate(scope: ProviderSyncScope): Promise<void>
  cancel(scope: ProviderSyncScope): void
  removeAccount(provider: string, account: string): Promise<void>
  pending(scope: ProviderSyncScope, valid?: () => boolean): Promise<unknown[]>
  setPending(scope: ProviderSyncScope, items: unknown[], valid?: () => boolean): Promise<void>
}

export function createProviderSyncCache<T>(
  file: string,
  storage: ProviderSyncStorage,
): ProviderSyncCache<T> {
  type Entry = { value: T; cursor: string | null; pending?: unknown[] }
  let entries: Record<string, Entry> = {}
  let loaded = false
  let loading: Promise<void> | null = null
  let writing = Promise.resolve()
  const active = new Map<string, { controller: AbortController; promise: Promise<T | null> }>()
  const generations = new Map<string, number>()
  const key = (scope: ProviderSyncScope) =>
    JSON.stringify([
      scope.remote,
      scope.kind,
      scope.provider,
      scope.account,
      scope.bindingId ?? null,
    ])
  const available = () => {
    if (!storage.isEncryptionAvailable()) throw new Error('Provider sync storage unavailable')
  }
  const load = async () => {
    if (loaded) return
    if (!loading) {
      loading = (async () => {
        available()
        let encrypted: Buffer
        try {
          encrypted = await readFile(file)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
            loaded = true
            return
          }
          throw error
        }
        const decoded = JSON.parse(storage.decryptString(encrypted)) as Record<string, Entry>
        if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded))
          throw new Error('Invalid provider sync cache')
        entries = decoded
        loaded = true
      })()
      loading.catch(() => {
        loading = null
      })
    }
    await loading
  }
  const persist = (
    next: Record<string, Entry> | ((current: Record<string, Entry>) => Record<string, Entry>),
    check: () => boolean = () => true,
  ) => {
    const operation = writing
      .catch(() => {})
      .then(async () => {
        if (!check()) return false
        available()
        const snapshot = typeof next === 'function' ? next(entries) : next
        await mkdir(dirname(file), { recursive: true })
        const temp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
        await writeFile(temp, storage.encryptString(JSON.stringify(snapshot)), { mode: 0o600 })
        if (!check()) return false
        await rename(temp, file)
        entries = snapshot
        return true
      })
    writing = operation.then(
      () => undefined,
      () => undefined,
    )
    return operation
  }
  const valid = (check?: () => boolean) => check?.() !== false
  const abort = (id: string) => {
    generations.set(id, (generations.get(id) ?? 0) + 1)
    active.get(id)?.controller.abort()
  }
  return {
    async read(scope, check) {
      if (!valid(check)) return null
      await load()
      if (!valid(check)) return null
      const entry = entries[key(scope)]
      return entry ? { value: structuredClone(entry.value), cursor: entry.cursor } : null
    },
    async refresh(scope, adapter, check) {
      if (!valid(check)) return null
      const id = key(scope)
      const prior = active.get(id)
      if (prior) return prior.promise.then((value) => (valid(check) ? value : null))
      const generation = generations.get(id) ?? 0
      const controller = new AbortController()
      const promise = (async () => {
        try {
          await load()
          if (
            controller.signal.aborted ||
            !valid(check) ||
            (generations.get(id) ?? 0) !== generation
          )
            return null
          const previous = entries[id]
          let result = await adapter.refresh({
            cursor: previous?.cursor ?? null,
            previous: previous ? structuredClone(previous.value) : null,
            signal: controller.signal,
          })
          if (result.expired && previous?.cursor && !controller.signal.aborted) {
            result = await adapter.refresh({
              cursor: null,
              previous: null,
              signal: controller.signal,
            })
            if (result.expired) return null
          }
          if (
            controller.signal.aborted ||
            !valid(check) ||
            (generations.get(id) ?? 0) !== generation
          )
            return null
          const committed = await persist(
            (current) => ({
              ...current,
              [id]: {
                value: result.value,
                cursor: result.cursor,
                pending: current[id]?.pending ?? [],
              },
            }),
            () =>
              !controller.signal.aborted &&
              valid(check) &&
              (generations.get(id) ?? 0) === generation,
          )
          return committed ? structuredClone(result.value) : null
        } catch {
          return null
        }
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
      abort(id)
      await load()
      const next = { ...entries }
      delete next[id]
      await persist(next)
    },
    cancel(scope) {
      abort(key(scope))
    },
    async removeAccount(provider, account) {
      await load()
      const next = { ...entries }
      for (const id of new Set([...Object.keys(entries), ...active.keys()])) {
        const parsed = JSON.parse(id) as (string | null)[]
        if (parsed[2] === provider && parsed[3] === account) {
          abort(id)
          delete next[id]
        }
      }
      await persist(next)
    },
    async pending(scope, check) {
      if (!valid(check)) return []
      await load()
      if (!valid(check)) return []
      return structuredClone(entries[key(scope)]?.pending ?? [])
    },
    async setPending(scope, items, check) {
      if (!valid(check)) return
      await load()
      if (!valid(check)) return
      const id = key(scope)
      const current = entries[id]
      await persist(
        (latest) => {
          const existing = latest[id] ?? current
          return {
            ...latest,
            [id]: {
              value: existing?.value as T,
              cursor: existing?.cursor ?? null,
              pending: structuredClone(items),
            },
          }
        },
        () => valid(check),
      )
    },
  }
}
