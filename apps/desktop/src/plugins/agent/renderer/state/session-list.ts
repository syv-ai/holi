/**
 * After MonoCode's session cards and `sessionDone.ts` (MIT, Copyright (c) 2026 Nick;
 * see NOTICE.md).
 */
import { atom } from 'jotai'
import { HistoryIcon, InboxIcon } from 'lucide-react'
import { atomWithStorage } from 'jotai/utils'
import {
  agentsSelectionAtom,
  activeSurfaceIdAtom,
  appModeAtom,
  closeSessionTabAtom,
  agentsSlotsAtom,
  type AgentsSessionItem,
  type AgentsTabLook,
  type AgentsSessionsSource,
  type PluginStore,
} from '@/plugin-api'
import { agentsViewOf } from './agents-view'
import { stopSessionAtom } from './send'
import { showSessionAtom, startViewSessionAtom } from './session-view'
import { NEW_SESSION, agentHistoryAtom, agentSessionsAtom, type AgentSession } from './sessions'

export type { AgentsSessionItem }

export type SessionRowState = 'needs-you' | 'working' | 'done' | 'idle'

export interface SessionRow {
  item: AgentsSessionItem
  state: SessionRowState
  current: boolean
}

export function modelLabel(model: string | undefined, agent?: AgentsSessionItem['agent']): string {
  if (model === undefined || model.trim() === '')
    return agent === 'pi' ? 'Pi' : agent === 'codex' ? 'Codex' : 'Claude'
  const m = /^(?:claude-)?(opus|sonnet|haiku)(?:-(\d+)(?:-(\d{1,2}))?)?(?:-\d{8})?(\[1m\])?$/i.exec(
    model.trim(),
  )
  if (m === null) return model
  const family = m[1]!.charAt(0).toUpperCase() + m[1]!.slice(1).toLowerCase()
  const version = m[2] === undefined ? '' : ` ${m[2]}${m[3] === undefined ? '' : `.${m[3]}`}`
  return `${family}${version}`
}

export function tokensLabel(tokens: number | undefined): string | undefined {
  if (tokens === undefined || tokens <= 0) return undefined
  if (tokens < 1000) return `${tokens} tokens`
  const k = tokens / 1000
  return k < 100 ? `${k.toFixed(1).replace(/\.0$/, '')}k tokens` : `${Math.round(k)}k tokens`
}

function liveItem(s: AgentSession): AgentsSessionItem {
  return {
    key: `agent:${s.id}`,
    jobId: s.id,
    title: s.name,
    state: s.state,
    agent: s.provider,
    updatedAt: s.startedAt ?? 0,
    ...(s.model === undefined ? {} : { model: s.model }),
    ...(s.usage?.total === undefined ? {} : { tokens: s.usage.total }),
    ...(s.waitingFor === undefined ? {} : { waitingFor: s.waitingFor }),
  }
}

/** @public */
export function mergeSessionItems(
  slotItems: readonly AgentsSessionItem[],
  live: readonly AgentSession[],
  past: readonly AgentSession[] = [],
): AgentsSessionItem[] {
  const byJob = new Map(live.map((s) => [s.id, s]))
  const out: AgentsSessionItem[] = []
  const taken = new Set<string>()
  for (const item of slotItems) {
    if (item.jobId !== undefined) {
      if (taken.has(item.jobId)) continue
      taken.add(item.jobId)
      const s = byJob.get(item.jobId)
      if (s !== undefined) {
        const { waitingFor: _w, ...rest } = item
        out.push({
          ...rest,
          title: item.by !== undefined || s.name === NEW_SESSION ? item.title : s.name,
          state: s.state,
          agent: s.provider,
          updatedAt: Math.max(item.updatedAt, s.startedAt ?? 0),
          ...((s.model ?? item.model) === undefined ? {} : { model: s.model ?? item.model }),
          ...(s.usage?.total === undefined ? {} : { tokens: s.usage.total }),
          ...(s.waitingFor === undefined ? {} : { waitingFor: s.waitingFor }),
        })
        continue
      }
      out.push({ ...item, state: 'idle' })
      continue
    }
    out.push(item)
  }
  for (const s of live) if (!taken.has(s.id)) out.push(liveItem(s))
  const liveIds = new Set(live.map((s) => s.id))
  for (const s of past) {
    if (!taken.has(s.id) && !liveIds.has(s.id)) out.push({ ...liveItem(s), state: 'idle' })
  }
  return out
}

export interface SeenRecord {
  since: number
  seen: Record<string, number>
  unread?: Record<string, true>
}

/** @public */
export function rowState(
  item: AgentsSessionItem,
  seen: SeenRecord,
  endedAt: number | undefined = item.endedAt,
): SessionRowState {
  if (item.state === 'needs-you') return 'needs-you'
  if (item.state === 'working') return 'working'
  if (seen.unread?.[item.key] === true) return 'done'
  if (endedAt === undefined) return 'idle'
  return endedAt > Math.max(seen.seen[item.key] ?? 0, seen.since) ? 'done' : 'idle'
}

/** @public */
export function nextEndedAt(
  previous: ReadonlyMap<string, AgentsSessionItem['state']>,
  items: readonly AgentsSessionItem[],
  endedAt: Readonly<Record<string, number>>,
  now: number,
): Record<string, number> {
  let next: Record<string, number> | null = null
  for (const item of items) {
    const was = previous.get(item.key)
    if (was !== undefined && was !== 'idle' && item.state === 'idle') {
      next ??= { ...endedAt }
      next[item.key] = now
    }
  }
  return next ?? (endedAt as Record<string, number>)
}

/** @public */
export interface OpenRecord {
  since: number
  opened: Record<string, true>
  closed: Record<string, number>
}

function isOpenRow(row: SessionRow, rec: OpenRecord): boolean {
  const { item } = row
  if (row.state === 'needs-you') return true
  if (item.archived === true) return false
  if (rec.opened[item.key] === true) return true
  return item.by === undefined && rec.closed[item.key] === undefined && item.updatedAt >= rec.since
}

function openOrder(rows: readonly SessionRow[]): SessionRow[] {
  const rank = (r: SessionRow) => (r.state === 'needs-you' ? 0 : r.item.pinned === true ? 1 : 2)
  return [...rows].sort((a, b) => rank(a) - rank(b) || b.item.updatedAt - a.item.updatedAt)
}

export type SessionSource = 'all' | 'mine' | 'agents'

export interface SessionFilter {
  states: readonly ('needs-you' | 'working' | 'done')[]
  source: SessionSource
  archived: boolean
}

export const NO_FILTER: SessionFilter = { states: [], source: 'all', archived: false }

export const filterActive = (f: SessionFilter): boolean =>
  f.states.length > 0 || f.source !== 'all' || f.archived

/** @public */
export function rowMatches(row: SessionRow, query: string, filter: SessionFilter): boolean {
  const { item, state } = row
  if (!filter.archived && item.archived === true) return false
  if (filter.source === 'mine' && item.by !== undefined) return false
  if (filter.source === 'agents' && item.by === undefined) return false
  if (filter.states.length > 0) {
    const as = state === 'idle' ? 'done' : state
    if (!filter.states.includes(as)) return false
  }
  const q = query.trim().toLowerCase()
  if (q === '') return true
  return [item.title, item.by?.name, item.location, modelLabel(item.model, item.agent)].some(
    (text) => text !== undefined && text.toLowerCase().includes(q),
  )
}

type SessionGroupId = 'needs-you' | 'pinned' | 'today' | 'yesterday' | 'earlier'

export interface SessionGroup {
  id: SessionGroupId
  label: string
  rows: SessionRow[]
}

const GROUP_LABEL: Record<SessionGroupId, string> = {
  'needs-you': 'Needs you',
  pinned: 'Pinned',
  today: 'Today',
  yesterday: 'Yesterday',
  earlier: 'Earlier',
}

export function groupRows(rows: readonly SessionRow[], now: number): SessionGroup[] {
  const midnight = new Date(now)
  midnight.setHours(0, 0, 0, 0)
  const today = midnight.getTime()
  const yesterday = new Date(midnight)
  yesterday.setDate(yesterday.getDate() - 1)
  const buckets: Record<SessionGroupId, SessionRow[]> = {
    'needs-you': [],
    pinned: [],
    today: [],
    yesterday: [],
    earlier: [],
  }
  const sorted = [...rows].sort((a, b) => b.item.updatedAt - a.item.updatedAt)
  for (const row of sorted) {
    const at = row.item.updatedAt
    const id: SessionGroupId =
      row.state === 'needs-you'
        ? 'needs-you'
        : row.item.pinned === true
          ? 'pinned'
          : at >= today
            ? 'today'
            : at >= yesterday.getTime()
              ? 'yesterday'
              : 'earlier'
    buckets[id].push(row)
  }
  return (Object.keys(buckets) as SessionGroupId[])
    .filter((id) => buckets[id].length > 0)
    .map((id) => ({ id, label: GROUP_LABEL[id], rows: buckets[id] }))
}

/** @public */
export const sessionsSeenAtom = atomWithStorage<SeenRecord>('holi.agents.sessions.seen', {
  since: Date.now(),
  seen: {},
})

/** @public */
export const sessionsOpenAtom = atomWithStorage<OpenRecord>('holi.agents.sessions.open', {
  since: Date.now(),
  opened: {},
  closed: {},
})

const sessionEndedAtAtom = atom<Record<string, number>>({})

export const sessionQueryAtom = atom('')

export const sessionFilterAtom = atomWithStorage<SessionFilter>(
  'holi.agents.sessions.filter',
  NO_FILTER,
)

const sessionItemsAtom = atom((get): AgentsSessionItem[] => {
  const slotItems = get(agentsSlotsAtom).flatMap((slot) =>
    slot.sessions === undefined ? [] : get(slot.sessions.items),
  )
  return mergeSessionItems(slotItems, get(agentSessionsAtom), get(agentHistoryAtom))
})

export const sessionsStatusAtom = atom((get): 'loading' | 'ready' | 'error' => {
  let status: 'loading' | 'ready' | 'error' = 'ready'
  for (const slot of get(agentsSlotsAtom)) {
    const s = slot.sessions?.status === undefined ? 'ready' : get(slot.sessions.status)
    if (s === 'error') return 'error'
    if (s === 'loading') status = 'loading'
  }
  return status
})

export const reloadSessionsAtom = atom(null, (get, set) => {
  for (const slot of get(agentsSlotsAtom)) {
    if (slot.sessions?.reload !== undefined) set(slot.sessions.reload)
  }
})

function isCurrent(
  item: AgentsSessionItem,
  selection: { owner: string; id: string } | null,
  sessionView: string | null,
): boolean {
  if (item.selection !== undefined && selection !== null) {
    if (item.selection.owner === selection.owner && item.selection.id === selection.id) return true
  }
  return item.jobId !== undefined && sessionView === item.jobId
}

export const sessionRowsAtom = atom((get): SessionRow[] => {
  const seen = get(sessionsSeenAtom)
  const ended = get(sessionEndedAtAtom)
  const savedSelection = get(agentsSelectionAtom)
  const selection =
    savedSelection !== null && get(activeSurfaceIdAtom(savedSelection.owner)) === savedSelection.id
      ? savedSelection
      : null
  const view = agentsViewOf(selection)
  const sessionView = view.kind === 'session' ? view.id : null
  return get(sessionItemsAtom).map((item) => {
    const current = isCurrent(item, selection, sessionView)
    const endedAt = Math.max(item.endedAt ?? 0, ended[item.key] ?? 0) || undefined
    return { item, current, state: rowState(item, seen, endedAt) }
  })
})

export const historyRowsAtom = atom((get): SessionRow[] => {
  const query = get(sessionQueryAtom)
  const filter = get(sessionFilterAtom)
  return get(sessionRowsAtom).filter((r) => rowMatches(r, query, filter))
})

export const sessionTabLookAtom = atom((get) => {
  const rows = get(sessionRowsAtom)
  return (selection: { owner: string; id: string }): AgentsTabLook | undefined => {
    const view = agentsViewOf(selection)
    if (view.kind === 'inbox') return { title: 'Inbox', state: 'idle', icon: InboxIcon }
    if (view.kind === 'history') return { title: 'History', state: 'idle', icon: HistoryIcon }
    if (view.kind === 'memory') return { title: 'Memory', state: 'idle' }
    const jobId = view.kind === 'session' ? view.id : null
    const row = rows.find((r) => isCurrent(r.item, selection, jobId))
    if (row === undefined) return undefined
    return {
      title: row.item.title,
      state: row.state,
      ...(row.item.by === undefined ? {} : { by: row.item.by }),
      ...(row.item.agent === undefined ? {} : { agent: row.item.agent }),
    }
  }
})

export const markSessionSeenAtom = atom(null, (_get, set, key: string) =>
  set(sessionsSeenAtom, (r) => {
    const { [key]: _was, ...unread } = r.unread ?? {}
    return { ...r, seen: { ...r.seen, [key]: Date.now() }, unread }
  }),
)

export const markSessionUnreadAtom = atom(null, (_get, set, key: string) =>
  set(sessionsSeenAtom, (r) => ({ ...r, unread: { ...r.unread, [key]: true } })),
)

export function sessionListVault(store: PluginStore): () => void {
  store.set(sessionsSeenAtom, (r) => r)
  store.set(sessionsOpenAtom, (r) => r)
  let previous = new Map(store.get(sessionItemsAtom).map((i) => [i.key, i.state]))
  const offItems = store.sub(sessionItemsAtom, () => {
    const items = store.get(sessionItemsAtom)
    const ended = store.get(sessionEndedAtAtom)
    const next = nextEndedAt(previous, items, ended, Date.now())
    if (next !== ended) store.set(sessionEndedAtAtom, next)
    previous = new Map(items.map((i) => [i.key, i.state]))
  })
  let open: ReadonlySet<string> = new Set(
    store
      .get(sessionRowsAtom)
      .filter((r) => r.current)
      .map((r) => r.item.key),
  )
  const readOpenRows = (rows: readonly SessionRow[], now: ReadonlySet<string>): void => {
    const was = open
    open = now
    const unread = store.get(sessionsSeenAtom).unread ?? {}
    for (const { item, state } of rows) {
      const current = now.has(item.key)
      if (state !== 'done' || current === was.has(item.key)) continue
      if (current || unread[item.key] !== true) store.set(markSessionSeenAtom, item.key)
    }
  }
  const offOpen = store.sub(sessionRowsAtom, () => {
    const rows = store.get(sessionRowsAtom)
    readOpenRows(rows, new Set(rows.filter((r) => r.current).map((r) => r.item.key)))
  })
  return () => {
    offItems()
    offOpen()
    readOpenRows(store.get(sessionRowsAtom), new Set())
    store.set(sessionEndedAtAtom, {})
    store.set(sessionQueryAtom, '')
  }
}

export const openSessionRowsAtom = atom((get): SessionRow[] => {
  const rec = get(sessionsOpenAtom)
  return openOrder(get(sessionRowsAtom).filter((r) => isOpenRow(r, rec)))
})

const keepSessionOpenAtom = atom(null, (_get, set, key: string) =>
  set(sessionsOpenAtom, (r) => {
    if (r.opened[key] === true && r.closed[key] === undefined) return r
    const { [key]: _was, ...closed } = r.closed
    return { ...r, opened: { ...r.opened, [key]: true }, closed }
  }),
)

export const closeSessionRowAtom = atom(null, async (get, set, item: AgentsSessionItem) => {
  const selection =
    item.selection ??
    (item.jobId !== undefined ? { owner: 'agent', id: `session:${item.jobId}` } : undefined)
  if (selection !== undefined) set(closeSessionTabAtom, selection.owner, selection.id)
  set(sessionsOpenAtom, (r) => {
    const { [item.key]: _was, ...opened } = r.opened
    return { ...r, opened, closed: { ...r.closed, [item.key]: Date.now() } }
  })
  const close = ownerSessions(get(agentsSlotsAtom), item.key)?.close
  if (close !== undefined) await set(close, item.key)
  const jobId = item.jobId
  if (jobId !== undefined && get(agentSessionsAtom).some((s) => s.id === jobId)) {
    await set(stopSessionAtom, jobId)
  }
})

export const openSessionRowAtom = atom(null, async (get, set, item: AgentsSessionItem) => {
  set(markSessionSeenAtom, item.key)
  set(keepSessionOpenAtom, item.key)
  set(appModeAtom, 'agents')
  if (item.selection !== undefined) {
    set(agentsSelectionAtom, item.selection)
    return { ok: true as const }
  }
  if (item.jobId === undefined) return { ok: true as const }
  const live = get(agentSessionsAtom).some((s) => s.id === item.jobId)
  return set(showSessionAtom, { session: item.jobId, live })
})

export const newSessionAtom = atom(null, (_get, set, beside?: boolean) =>
  set(startViewSessionAtom, beside ? { beside: true } : {}),
)

export interface RowAbilities {
  archive: boolean
  rename: boolean
  pin: boolean
  remove: boolean
}

export const rowAbilitiesAtom = atom(
  (get): ReadonlyMap<string, RowAbilities> =>
    new Map(
      get(agentsSlotsAtom).map((s) => [
        s.plugin,
        {
          archive: s.sessions?.archive !== undefined,
          rename: s.sessions?.rename !== undefined,
          pin: s.sessions?.pin !== undefined,
          remove: s.sessions?.remove !== undefined,
        },
      ]),
    ),
)

const ownerSessions = (
  slots: readonly { plugin: string; sessions?: AgentsSessionsSource }[],
  key: string,
): AgentsSessionsSource | undefined => slots.find((s) => s.plugin === keyOwner(key))?.sessions

export const renameSessionRowAtom = atom(null, (get, set, args: { key: string; title: string }) => {
  const rename = ownerSessions(get(agentsSlotsAtom), args.key)?.rename
  if (rename !== undefined && args.title.trim() !== '') {
    return set(rename, args.key, args.title.trim())
  }
})

export const pinSessionRowAtom = atom(null, (get, set, args: { key: string; pinned: boolean }) => {
  const pin = ownerSessions(get(agentsSlotsAtom), args.key)?.pin
  if (pin !== undefined) return set(pin, args.key, args.pinned)
})

export const deleteSessionRowAtom = atom(null, (get, set, key: string) => {
  const remove = ownerSessions(get(agentsSlotsAtom), key)?.remove
  if (remove !== undefined) return set(remove, key)
})

export const keyOwner = (key: string): string => key.slice(0, key.indexOf(':'))

export const archiveSessionRowAtom = atom(
  null,
  (get, set, args: { key: string; archived: boolean }) => {
    const owner = keyOwner(args.key)
    const archive = get(agentsSlotsAtom).find((s) => s.plugin === owner)?.sessions?.archive
    if (archive !== undefined) return set(archive, args.key, args.archived)
  },
)
