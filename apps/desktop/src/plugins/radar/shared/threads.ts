/**
 * Radar's conversations and commands (docs/features/radar.md, Ask Radar).
 *
 * A thread is one conversation per scope (Everything, a project, a case): a
 * session of the vault's agent, kept on this machine per vault by scope. A
 * command is a one-line word about an item, run as a background session that
 * acts and is stopped once its turn is over; what it did is a receipt. What is
 * kept of both, how the older chats (one per item, and the one Radar chat)
 * fold into threads, which threads show, which are forgotten, and when a
 * command is over. Pure: the agent's sessions and Radar's scopes come in.
 */
import type { ScopeId } from './receipts'
import { isScopeId } from './receipts'

/** A scope's conversation: the session it runs in. */
interface Thread {
  session: string
}

/** A vault's threads, by scope. */
export type Threads = Readonly<Partial<Record<ScopeId, Thread>>>

/** What this window knows of a vault's session: it began it, or saw it
 *  run. Kept per vault by remote. */
export type SessionWatch = Readonly<Record<string, 'begun' | 'live'>>

/** A session as the agent lists it, as far as these rules care. */
export interface SessionRow {
  id: string
  state: 'needs-you' | 'working' | 'idle'
  outcome?: 'completed' | 'failed' | 'aborted'
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

const isThread = (v: unknown): v is Thread => isRecord(v) && typeof v.session === 'string'

/** The threads kept on this machine, by vault, as read back from storage:
 *  whatever is not one, or not under a scope, is dropped. */
export function threadsFrom(stored: unknown): Readonly<Record<string, Threads>> {
  if (!isRecord(stored)) return {}
  const out: Record<string, Threads> = {}
  for (const [remote, threads] of Object.entries(stored)) {
    if (!isRecord(threads)) continue
    out[remote] = Object.fromEntries(
      Object.entries(threads).filter(
        (e): e is [ScopeId, Thread] => isScopeId(e[0]) && isThread(e[1]),
      ),
    )
  }
  return out
}

/** The sessions an older Holi kept, by vault: the one Radar chat
 *  (`holi:radar:chatSessions`) and one chat per item
 *  (`holi:radar:itemChats`, by item id). Whatever is not one is dropped. */
export interface LegacyChats {
  radar?: string
  items: Readonly<Record<string, string>>
}

/** One vault's older chats, as read back from the two kept records. */
export function legacyChatsFrom(
  chatSessions: unknown,
  itemChats: unknown,
  remote: string,
): LegacyChats {
  const radar = isRecord(chatSessions) ? chatSessions[remote] : undefined
  const kept = isRecord(itemChats) ? itemChats[remote] : undefined
  const items = isRecord(kept)
    ? Object.fromEntries(
        Object.entries(kept)
          .filter((e): e is [string, Thread] => isThread(e[1]))
          .map(([id, c]) => [id, c.session]),
      )
    : {}
  return { ...(typeof radar === 'string' ? { radar } : {}), items }
}

/** The sessions among `sessions` that may be stopped now: listed by the
 *  agent and idle. One mid-turn (working, or asking a permission) is left to
 *  finish; one not listed has nothing to stop. */
export function idleSessions(sessions: readonly string[], rows: readonly SessionRow[]): string[] {
  const idle = new Set(rows.filter((r) => r.state === 'idle').map((r) => r.id))
  return sessions.filter((s) => idle.has(s))
}

/**
 * Fold a vault's older chats into its threads, once the agent's sessions are
 * listed (`rows`). The Radar chat becomes the Everything thread. An item's
 * chat becomes the thread of the project or case the item is in (`place`,
 * null when the item is not open or belongs to no project or case), when that
 * scope has no thread yet: its conversation was about work in that scope.
 * Every other one has nowhere to go: its session is stopped when it is idle
 * (`stop`) and forgotten, or forgotten when the agent no longer lists it. One
 * mid-turn is left running and kept (`keep`), to be folded again once it is
 * idle.
 */
export function foldLegacyChats(
  threads: Threads,
  legacy: LegacyChats,
  place: (itemId: string) => ScopeId | null,
  rows: readonly SessionRow[],
): { threads: Threads; stop: string[]; keep: LegacyChats } {
  const out: Partial<Record<ScopeId, Thread>> = { ...threads }
  const busy = new Set(rows.filter((r) => r.state !== 'idle').map((r) => r.id))
  const nowhere: string[] = []
  const keep: { radar?: string; items: Record<string, string> } = { items: {} }
  if (legacy.radar !== undefined) {
    if (out.all === undefined) out.all = { session: legacy.radar }
    else if (out.all.session !== legacy.radar) {
      if (busy.has(legacy.radar)) keep.radar = legacy.radar
      else nowhere.push(legacy.radar)
    }
  }
  for (const [itemId, session] of Object.entries(legacy.items)) {
    const scope = place(itemId)
    if (scope !== null && scope !== 'all' && out[scope] === undefined) {
      out[scope] = { session }
    } else if (!Object.values(out).some((t) => t?.session === session)) {
      if (busy.has(session)) keep.items[itemId] = session
      else nowhere.push(session)
    }
  }
  return { threads: out, stop: idleSessions(nowhere, rows), keep }
}

/** The session a scope's conversation shows: its thread's, while that runs
 *  or this window began it and the agent does not list it yet. One kept from
 *  an earlier run whose session is not there shows none; the next word
 *  starts anew. */
export function threadSession(
  threads: Threads,
  scope: ScopeId,
  live: ReadonlySet<string>,
  watch: SessionWatch,
): string | null {
  const t = threads[scope]
  if (t === undefined) return null
  return live.has(t.session) || watch[t.session] === 'begun' ? t.session : null
}

/** The threads to forget: their scope is no longer one of Radar's
 *  (`scopes`; null before Radar is loaded), or their session ran here and
 *  has ended. That last only once the agent has listed this vault's sessions
 *  (`loaded`): before, every session looks ended. Everything is always a
 *  scope, and its thread is never forgotten for an ended session: the next
 *  word starts a new one in its place. */
export function threadsToForget(
  threads: Threads,
  at: {
    scopes: ReadonlySet<ScopeId> | null
    live: ReadonlySet<string>
    watch: SessionWatch
    loaded: boolean
  },
): ScopeId[] {
  return (Object.entries(threads) as [ScopeId, Thread][])
    .filter(
      ([scope, t]) =>
        scope !== 'all' &&
        ((at.scopes !== null && !at.scopes.has(scope)) ||
          (at.loaded && at.watch[t.session] === 'live' && !at.live.has(t.session))),
    )
    .map(([scope]) => scope)
}

/** The first thread whose session waits on the person, Everything's first;
 *  null while none does. */
export function threadThatNeedsYou(threads: Threads, rows: readonly SessionRow[]): ScopeId | null {
  const asks = new Set(rows.filter((r) => r.state === 'needs-you').map((r) => r.id))
  if (threads.all !== undefined && asks.has(threads.all.session)) return 'all'
  const found = (Object.entries(threads) as [ScopeId, Thread][]).find(([, t]) =>
    asks.has(t.session),
  )
  return found?.[0] ?? null
}

/** A one-line word about an item, run in a background session of its own. */
export interface Command {
  /** Its session. */
  id: string
  itemId?: string
  scope: ScopeId
  /** The word, as the person typed it. */
  text: string
  /** When it was sent, ISO. */
  since: string
  /** How far it got, as this window saw it: listed by the agent, at work,
   *  or waiting on the person (a permission). Absent until listed. */
  seen?: 'listed' | 'working' | 'needs-you'
}

/** How long a command may stand idle, or unlisted, before it counts as over
 *  unseen: a session is listed idle a moment before its first turn starts,
 *  and a turn that ran while no window watched (Radar closed, a reload) left
 *  no sign of having worked.
 *  @public kept for its test. */
export const COMMAND_GRACE_MS = 60_000

/** The commands kept on this machine, by vault, as read back from storage:
 *  whatever is not one is dropped. */
export function commandsFrom(stored: unknown): Readonly<Record<string, readonly Command[]>> {
  if (!isRecord(stored)) return {}
  const out: Record<string, readonly Command[]> = {}
  for (const [remote, list] of Object.entries(stored)) {
    if (!Array.isArray(list)) continue
    out[remote] = list.filter(isCommand)
  }
  return out
}

const SEEN: readonly unknown[] = ['listed', 'working', 'needs-you']

function isCommand(v: unknown): v is Command {
  return (
    isRecord(v) &&
    typeof v.id === 'string' &&
    typeof v.text === 'string' &&
    typeof v.since === 'string' &&
    typeof v.scope === 'string' &&
    isScopeId(v.scope) &&
    (v.itemId === undefined || typeof v.itemId === 'string') &&
    (v.seen === undefined || SEEN.includes(v.seen))
  )
}

/**
 * What the agent's sessions say of the commands in flight: how far each got
 * (`seen`, only what changed), which are over (stop and forget them: their
 * run settled, or their turn ended after they worked, or they stand idle past
 * the grace, which is how a turn nobody watched ends) and which are gone
 * (forget them: the agent listed them once and lists them no more, or never
 * listed them within the grace). Nothing is gone before the agent has listed
 * this vault's sessions (`loaded`).
 */
export function commandsSettled(
  commands: readonly Command[],
  rows: readonly SessionRow[],
  at: { now: number; loaded: boolean },
): { seen: Record<string, NonNullable<Command['seen']>>; over: string[]; gone: string[] } {
  const seen: Record<string, NonNullable<Command['seen']>> = {}
  const over: string[] = []
  const gone: string[] = []
  for (const c of commands) {
    const old = at.now - Date.parse(c.since) >= COMMAND_GRACE_MS
    const row = rows.find((r) => r.id === c.id)
    if (row === undefined) {
      if (at.loaded && (c.seen !== undefined || old)) gone.push(c.id)
      continue
    }
    const worked = c.seen === 'working' || c.seen === 'needs-you'
    if (row.outcome !== undefined || (row.state === 'idle' && (worked || old))) {
      over.push(c.id)
      continue
    }
    const now = row.state === 'idle' ? 'listed' : row.state
    if (now !== c.seen) seen[c.id] = now
  }
  return { seen, over, gone }
}

/** When the commands are next worth looking at again, the agent silent: the
 *  first grace to run out, epoch ms; null when none is still to. */
export function nextCommandCheck(commands: readonly Command[], now: number): number | null {
  const ends = commands.map((c) => Date.parse(c.since) + COMMAND_GRACE_MS).filter((t) => t > now)
  return ends.length === 0 ? null : Math.min(...ends)
}
