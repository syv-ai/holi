import { atom, useSetAtom, useStore } from 'jotai'
import { useCallback, useEffect } from 'react'
import type { AppLogEntry, AppLogLevel, AppLogSource } from '../../../main/logs/app-log'
import { trpc } from '@/lib/trpc'
import { emptyFilterQuery, type FilterQuery } from '@/lib/filter-query'
import { clockTime, evaluateFilter } from './activity'

export type { AppLogEntry, AppLogLevel, AppLogSource }

const APP_LOG_CAP = 5000

export const APP_LOG_LEVEL_LABELS: Record<AppLogLevel, string> = {
  debug: 'Debug',
  info: 'Info',
  warn: 'Warning',
  error: 'Error',
}

export const APP_LOG_SOURCE_LABELS: Record<AppLogSource, string> = {
  main: 'Main',
  renderer: 'Window',
}

export const appLogEntriesAtom = atom<readonly AppLogEntry[]>([])

export const appLogLoadAtom = atom<'loading' | 'ready' | 'error'>('loading')

export const appLogQueryAtom = atom<FilterQuery>(emptyFilterQuery())

export const appLogSearchAtom = atom('')

/** @public */
export function mergeAppLog(
  held: readonly AppLogEntry[],
  more: readonly AppLogEntry[],
  cap = APP_LOG_CAP,
): AppLogEntry[] {
  const byId = new Map<number, AppLogEntry>()
  for (const e of held) byId.set(e.id, e)
  for (const e of more) byId.set(e.id, e)
  const all = [...byId.values()].sort((a, b) => a.id - b.id)
  return all.length > cap ? all.slice(all.length - cap) : all
}

function readPath(e: AppLogEntry, path: readonly string[]): unknown {
  switch (path[0]) {
    case 'level':
      return e.level
    case 'source':
      return e.source
    case 'scope':
      return e.scope
    case 'message':
      return e.message
    default:
      return undefined
  }
}

export function shownAppLog(
  entries: readonly AppLogEntry[],
  query: FilterQuery,
  search: string,
): readonly AppLogEntry[] {
  const needle = search.trim().toLowerCase()
  const noRules = query.rules.length === 0
  if (noRules && needle === '') return entries
  return entries.filter((e) => {
    if (!noRules && evaluateFilter(query, (path) => readPath(e, path)) === false) return false
    if (needle === '') return true
    return [e.message, e.detail, e.scope].some(
      (field) => field !== undefined && field.toLowerCase().includes(needle),
    )
  })
}

export function appLogText(e: AppLogEntry): string {
  const scope = e.scope === undefined ? '' : `[${e.scope}] `
  const head = `${clockTime(e.at)} ${e.source} ${e.level}: ${scope}${e.message}`
  return e.detail === undefined ? head : `${head}\n${e.detail.replace(/^/gm, '    ')}`
}

export function useAppLog(): () => void {
  const store = useStore()
  const setLoad = useSetAtom(appLogLoadAtom)

  const load = useCallback(() => {
    setLoad('loading')
    trpc.logs.entries
      .query()
      .then((entries) => {
        store.set(appLogEntriesAtom, (held) => mergeAppLog(held, entries))
        setLoad('ready')
      })
      .catch((err: unknown) => {
        console.error('[logs] load failed:', err)
        setLoad('error')
      })
  }, [store, setLoad])

  useEffect(() => {
    const off = window.holi?.logs?.onEntry((entry) =>
      store.set(appLogEntriesAtom, (held) => mergeAppLog(held, [entry])),
    )
    load()
    return () => off?.()
  }, [store, load])

  return load
}

export const clearAppLogAtom = atom(null, async (_get, set) => {
  set(appLogEntriesAtom, [])
  await trpc.logs.clear.mutate().catch((err: unknown) => {
    console.error('[logs] clear failed:', err)
  })
})
