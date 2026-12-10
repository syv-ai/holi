import { atom, useSetAtom, useStore } from 'jotai'
import { useCallback, useEffect } from 'react'
import type { ActivityChannel, ActivityEntry } from '../../../main/activity/log'
import { trpc } from '@/lib/trpc'
import { emptyFilterQuery, filterRule, type FilterNode, type FilterQuery } from '@/lib/filter-query'

export type { ActivityChannel, ActivityEntry }

const ACTIVITY_CAP = 2000

export const ACTIVITY_CHANNEL_LABELS: Record<ActivityChannel, string> = {
  git: 'Git',
  sync: 'Sync',
  agent: 'Agent',
  plugins: 'Plugins',
  app: 'Holi',
}

export const ACTIVITY_LEVEL_LABELS: Record<ActivityEntry['level'], string> = {
  info: 'Info',
  warn: 'Warning',
  error: 'Error',
}

export function channelLabel(channel: ActivityChannel): string {
  return ACTIVITY_CHANNEL_LABELS[channel]
}

export const activityEntriesAtom = atom<readonly ActivityEntry[]>([])

export const activityLoadAtom = atom<'loading' | 'ready' | 'error'>('loading')

export const activityQueryAtom = atom<FilterQuery>(emptyFilterQuery())

export const activitySearchAtom = atom('')

export function withChannelRule(
  query: FilterQuery,
  channel: ActivityChannel,
  mode: 'only' | 'hide',
): FilterQuery {
  return {
    ...query,
    rules: [
      ...query.rules.filter((node) => node.type !== 'rule' || node.path[0] !== 'channel'),
      filterRule({
        id: `${mode}-${channel}`,
        path: ['channel'],
        operator: mode === 'only' ? 'is' : 'is_not',
        value: channel,
      }),
    ],
  }
}

/** @public */
export const activitySeenAtom = atom(0)

export const activityUnseenErrorAtom = atom((get) => {
  const seen = get(activitySeenAtom)
  return get(activityEntriesAtom).some((e) => e.level === 'error' && e.id > seen)
})

export const markActivitySeenAtom = atom(null, (get, set) => {
  const last = get(activityEntriesAtom).at(-1)
  if (last !== undefined && last.id > get(activitySeenAtom)) set(activitySeenAtom, last.id)
})

/** @public */
export function mergeEntries(
  held: readonly ActivityEntry[],
  more: readonly ActivityEntry[],
  cap = ACTIVITY_CAP,
): ActivityEntry[] {
  const byId = new Map<number, ActivityEntry>()
  for (const e of held) byId.set(e.id, e)
  for (const e of more) byId.set(e.id, e)
  const all = [...byId.values()].sort((a, b) => a.id - b.id)
  return all.length > cap ? all.slice(all.length - cap) : all
}

function readPath(e: ActivityEntry, path: readonly string[]): unknown {
  switch (path[0]) {
    case 'channel':
      return e.channel
    case 'level':
      return e.level
    case 'vault':
      return e.remote
    case 'message':
      return e.message
    default:
      return undefined
  }
}

const list = (value: unknown) => (Array.isArray(value) ? value : [value])
const text = (value: unknown) => String(value ?? '').toLowerCase()
const isBlank = (value: unknown) => value === undefined || value === null || value === ''

const TESTS: Record<string, (actual: unknown, value: unknown) => boolean> = {
  is: (actual, value) => actual === value,
  is_not: (actual, value) => actual !== value,
  is_any_of: (actual, value) => list(value).includes(actual),
  is_none_of: (actual, value) => !list(value).includes(actual),
  contains: (actual, value) => text(actual).includes(text(value)),
  not_contains: (actual, value) => !text(actual).includes(text(value)),
  starts_with: (actual, value) => text(actual).startsWith(text(value)),
  empty: (actual) => isBlank(actual),
  not_empty: (actual) => !isBlank(actual),
}

function isIncomplete(operator: string, value: unknown): boolean {
  if (operator === 'empty' || operator === 'not_empty') return false
  if (isBlank(value)) return true
  return Array.isArray(value) && (value.length === 0 || value.some(isBlank))
}

export function evaluateFilter(
  node: FilterNode,
  read: (path: readonly string[]) => unknown,
): boolean | null {
  if (node.type === 'group') {
    const votes = node.rules
      .map((child) => evaluateFilter(child, read))
      .filter((vote): vote is boolean => vote !== null)
    if (votes.length === 0) return null
    return node.combinator === 'and' ? votes.every(Boolean) : votes.some(Boolean)
  }
  const test = TESTS[node.operator]
  if (!test || isIncomplete(node.operator, node.value)) return null
  const result = test(read(node.path), node.value)
  return node.negated ? !result : result
}

export function shownEntries(
  entries: readonly ActivityEntry[],
  query: FilterQuery,
  search: string,
): readonly ActivityEntry[] {
  const needle = search.trim().toLowerCase()
  const noRules = query.rules.length === 0
  if (noRules && needle === '') return entries
  return entries.filter((e) => {
    if (!noRules && evaluateFilter(query, (path) => readPath(e, path)) === false) return false
    if (needle === '') return true
    return [e.message, e.detail, e.channel, channelLabel(e.channel), e.remote].some(
      (field) => field !== undefined && field.toLowerCase().includes(needle),
    )
  })
}

export function clockTime(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '--:--:--'
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

export function fullTime(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' })
}

export function entryText(e: ActivityEntry): string {
  const head = `${clockTime(e.at)} [${e.channel}] ${e.level === 'info' ? '' : `${e.level}: `}${e.message}`
  return e.detail === undefined ? head : `${head}\n${e.detail.replace(/^/gm, '    ')}`
}

export function useActivityLog(): () => void {
  const store = useStore()
  const setLoad = useSetAtom(activityLoadAtom)

  const load = useCallback(() => {
    setLoad('loading')
    trpc.activity.entries
      .query()
      .then((entries) => {
        store.set(activityEntriesAtom, (held) => mergeEntries(held, entries))
        setLoad('ready')
      })
      .catch((err: unknown) => {
        console.error('[activity] load failed:', err)
        setLoad('error')
      })
  }, [store, setLoad])

  useEffect(() => {
    const off = window.holi?.activity?.onEntry((entry) =>
      store.set(activityEntriesAtom, (held) => mergeEntries(held, [entry])),
    )
    load()
    return () => off?.()
  }, [store, load])

  return load
}

export const clearActivityAtom = atom(null, async (_get, set) => {
  set(activityEntriesAtom, [])
  await trpc.activity.clear.mutate().catch((err: unknown) => {
    console.error('[activity] clear failed:', err)
  })
})
