import { randomUUID } from 'node:crypto'
import { renameSync } from 'node:fs'
import { ProviderSyncError, type SafeStorageLike } from '../plugin-api'
import type { ProviderOperationError } from '@holi/shared'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

interface ProviderSyncScope {
  remote: string
  kind: string
  provider: string
  account: string
  bindingId?: string
  lineage?: string
}

export interface ProviderSyncAdapter<T> {
  refresh(input: {
    cursor: string | null
    previous: T | null
    signal: AbortSignal
  }): Promise<{ value: T; cursor: string | null; expired?: boolean }>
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
    signal?: AbortSignal,
  ): Promise<T | null>
  invalidate(scope: ProviderSyncScope): Promise<void>
  cancel(scope: ProviderSyncScope): void
  removeAccount(provider: string, account: string): Promise<void>
  pending(scope: ProviderSyncScope, valid?: () => boolean): Promise<unknown[]>
  setPending(scope: ProviderSyncScope, items: unknown[], valid?: () => boolean): Promise<void>
}

export function createProviderSyncCache<T>(
  file: string,
  storage: SafeStorageLike,
): ProviderSyncCache<T> {
  type Entry = { bindingId?: string; value: T | null; cursor: string | null; pending?: unknown[] }
  let entries: Record<string, Entry> = {}
  let loaded = false
  let loading: Promise<void> | null = null
  let writing = Promise.resolve()
  const active = new Map<
    string,
    { controller: AbortController; users: number; promise: Promise<T | null> }
  >()
  const generations = new Map<string, number>()
  const key = (scope: ProviderSyncScope) =>
    JSON.stringify([
      scope.remote,
      scope.kind,
      scope.provider,
      scope.account,
      scope.lineage ?? scope.bindingId ?? null,
    ])
  const available = () => {
    if (!storage.isEncryptionAvailable() || storage.getSelectedStorageBackend?.() === 'basic_text')
      throw new Error('Provider sync storage unavailable')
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
        const temp = file + '.' + randomUUID() + '.tmp'
        try {
          await writeFile(temp, storage.encryptString(JSON.stringify(snapshot)), {
            mode: 0o600,
            flag: 'wx',
          })
          if (!check()) return false
          renameSync(temp, file)
          entries = snapshot
        } finally {
          await rm(temp, { force: true }).catch(() => undefined)
        }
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
    const flight = active.get(id)
    active.delete(id)
    flight?.controller.abort()
  }
  const join = async (
    id: string,
    flight: { controller: AbortController; users: number; promise: Promise<T | null> },
    check?: () => boolean,
    signal?: AbortSignal,
  ) => {
    flight.users++
    const leave = () => {
      if (--flight.users === 0 && active.get(id) === flight) abort(id)
    }
    signal?.addEventListener('abort', leave, { once: true })
    try {
      const value = await flight.promise
      return !signal?.aborted && !flight.controller.signal.aborted && valid(check)
        ? structuredClone(value)
        : null
    } finally {
      signal?.removeEventListener('abort', leave)
    }
  }
  return {
    async read(scope, check) {
      if (!valid(check)) return null
      await load()
      if (!valid(check)) return null
      const entry = entries[key(scope)]
      return entry && entry.bindingId === scope.bindingId && entry.value != null
        ? { value: structuredClone(entry.value), cursor: entry.cursor }
        : null
    },
    async refresh(scope, adapter, check, signal) {
      if (signal?.aborted) return null
      if (!valid(check)) return null
      const id = key(scope)
      const prior = active.get(id)
      if (prior) return join(id, prior, check, signal)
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
          const previous = entries[id]?.bindingId === scope.bindingId ? entries[id] : undefined
          let result = await adapter.refresh({
            cursor: previous?.cursor ?? null,
            previous: previous ? structuredClone(previous.value) : null,
            signal: controller.signal,
          })
          if (result.expired) {
            if (previous?.cursor == null || controller.signal.aborted || !valid(check)) return null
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
                bindingId: scope.bindingId,
                value: structuredClone(result.value),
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
        } catch (error) {
          if (error instanceof ProviderSyncError) throw error
          if (
            error &&
            typeof error === 'object' &&
            'code' in error &&
            typeof error.code === 'string' &&
            'message' in error &&
            typeof error.message === 'string'
          )
            throw new ProviderSyncError(error as ProviderOperationError)
          return null
        }
      })()
      const flight = { controller, promise, users: 0 }
      active.set(id, flight)
      try {
        return await join(id, flight, check, signal)
      } finally {
        if (active.get(id)?.promise === promise) active.delete(id)
      }
    },
    async invalidate(scope) {
      const id = key(scope)
      abort(id)
      await load()
      await persist((current) => {
        const next = { ...current }
        delete next[id]
        return next
      })
    },
    cancel(scope) {
      abort(key(scope))
    },
    async removeAccount(provider, account) {
      await load()
      await persist((current) => {
        const next = { ...current }
        for (const id of new Set([...Object.keys(current), ...active.keys()])) {
          const parsed = JSON.parse(id) as (string | null)[]
          if (parsed[2] === provider && parsed[3] === account) {
            abort(id)
            delete next[id]
          }
        }
        return next
      })
    },
    async pending(scope, check) {
      if (!valid(check)) return []
      await load()
      if (!valid(check)) return []
      return structuredClone(entries[key(scope)]?.pending ?? [])
    },
    async setPending(scope, items, check) {
      if (!valid(check)) throw new Error('Provider binding unavailable')
      await load()
      if (!valid(check)) throw new Error('Provider binding unavailable')
      const id = key(scope)
      const committed = await persist(
        (latest) => {
          const existing = latest[id]
          return {
            ...latest,
            [id]: {
              bindingId: existing?.bindingId,
              value: existing?.value ?? null,
              cursor: existing?.cursor ?? null,
              pending: structuredClone(items),
            },
          }
        },
        () => valid(check),
      )
      if (!committed) throw new Error('Provider binding unavailable')
    },
  }
}
