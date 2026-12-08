/**
 * Focus (docs/features/radar.md, Focus): only what needs the person right
 * now, a few tasks at a time, and what came back from the agents they sent
 * work to. Pure: what was sent and dismissed comes in.
 *
 * - The open tasks (`openTasksOf`): the queue Next up works down (today's
 *   plan, Now, every case's step that is the person's turn, Next), then
 *   what waited on somebody long enough to chase, narrowed to a scope. Not
 *   what an agent is at, what the person sent and has not had back, or what
 *   came back and stands as a return. At most `OPEN_SLOTS` show; the rest
 *   wait for a slot.
 * - Where a task goes when sent (`sendRouteOf`): its Dash task, a new one,
 *   or where it lives.
 * - What came back (`returnsOf`): a Dash task that finished, stopped or
 *   asks, a command that finished or asks a permission, a question Radar
 *   asked, newest first, less what the person dismissed.
 */
import { dashTaskToAnswer, nextQueue } from './next-up'
import { viewItems, type Item, type RadarView } from './rank'
import type { DashState, SignalKind } from './signal'

/** The open tasks shown at once; the rest wait for a slot. */
export const OPEN_SLOTS = 4

/** The returns shown at once; the rest are counted. */
export const RETURN_SLOTS = 3

type DashNow = DashState | 'starting' | 'finished'

/** What a Dash task is doing, for the item that is the task or has one. */
const dashStateOf = (i: Item): DashNow | undefined => i.dashState ?? i.dash?.state

const AT_WORK: readonly string[] = ['working', 'starting']

/** An item the person sent from Focus, as it was then: hidden until it
 *  comes back, or until something new happens to it (its version moves). */
export interface Sent {
  version: string
  at: string
}

/** What the open tasks are read from: the window's payload has it. */
export interface FocusSource {
  view: RadarView
  today: readonly Item[] | null
}

export interface OpenTasks {
  /** In order, at most `OPEN_SLOTS`. */
  shown: Item[]
  /** How many more wait for a slot. */
  waiting: number
}

/**
 * The open tasks: the queue (`nextQueue`), then the chases, each once, in
 * the chosen scope (`shows`). Left out: what an agent is at (a Dash task at
 * work, a command running on it, `busy`), what the person sent and has not
 * had back (`sent`, while its version is the one sent), and what stands as
 * a return (`returned`). Nothing on hold or waiting for another item is in
 * the queue to begin with.
 */
export function openTasksOf(
  radar: FocusSource,
  at: {
    shows: (itemId: string) => boolean
    sent: Readonly<Record<string, Sent>>
    returned: ReadonlySet<string>
    busy: ReadonlySet<string>
  },
): OpenTasks {
  const { view } = radar
  const held = new Set([...view.waiting, ...view.blocked].map((i) => i.id))
  const queue = nextQueue(radar.today, view).filter((i) => !held.has(i.id))
  const seen = new Set<string>()
  const open = [...queue, ...view.followUps].filter((i) => {
    if (seen.has(i.id)) return false
    seen.add(i.id)
    const state = dashStateOf(i)
    if (state !== undefined && AT_WORK.includes(state)) return false
    if (at.busy.has(i.id) || at.returned.has(i.id)) return false
    if (at.sent[i.id]?.version === i.version) return false
    return at.shows(i.id)
  })
  return { shown: open.slice(0, OPEN_SLOTS), waiting: Math.max(0, open.length - OPEN_SLOTS) }
}

/** Work an agent does in a repository: a new Dash task takes it. */
const CODE: readonly SignalKind[] = ['review', 'pull-request', 'issue', 'branch', 'conversation']

/** Where a task goes when the person sends it. */
export type SendRoute =
  /** Its Dash task waits on the person: the word is its answer. */
  | { to: 'dash-answer'; task: string }
  /** It has a Dash task, or is one: open it in Dash. */
  | { to: 'dash-open' }
  /** Code work with no task yet: a new Dash task in its project. */
  | { to: 'dash-new' }
  /** Anything else: open it where it lives; a word runs as a command. */
  | { to: 'source' }

export function sendRouteOf(item: Item): SendRoute {
  const task = dashTaskToAnswer(item)
  if (task !== null) return { to: 'dash-answer', task }
  if (item.kind === 'dash-task' || (item.dash !== undefined && item.dash.state !== 'finished')) {
    return { to: 'dash-open' }
  }
  return CODE.includes(item.kind) ? { to: 'dash-new' } : { to: 'source' }
}

/** A command that came back: it finished its turn, or asks a permission. */
export interface CommandBack {
  /** Its session. */
  session: string
  itemId?: string
  /** The word it was sent. */
  text: string
  /** When it came back, or was sent while it still runs, ISO. */
  at: string
  state: 'needs-you' | 'done'
}

/** One thing that came back and needs the person. */
export interface Return {
  /** What came back, and in which state: dismissed by this key, so the
   *  same return does not stand again, while a new one for the same item
   *  does. */
  key: string
  kind: 'dash' | 'command' | 'ask'
  title: string
  /** What happened, in one line. */
  line: string
  /** When, ISO: the newest first. */
  at: string
  itemId?: string
  /** The command's session, while it asks a permission: its terminal is
   *  where the person answers. */
  session?: string
  /** The question's id. */
  askId?: string
}

/** A Dash task that came back for its item, and why, in words. */
function dashLine(i: Item, state: DashNow): string | null {
  if (state === 'waiting') {
    return i.dash?.question !== undefined
      ? `Its Dash task asks: ${i.dash.question}`
      : 'Its Dash task waits for your answer'
  }
  if (state === 'error') return 'Its Dash task stopped on an error'
  if (state === 'needs-trust') return 'Its Dash task needs you to trust the folder'
  // An item's own task that finished its turn or ended: what came of it.
  if (i.dash === undefined) return null
  if (state === 'idle') return 'Its Dash task finished its turn'
  if (state === 'finished') return 'Its Dash task is done: look it over'
  if (state === 'stopped') return 'Its Dash task stopped'
  return null
}

/** The key a Dash task's return goes by: the item, its task's state and
 *  since when, so the next state is a return of its own. */
export function dashReturnKey(i: Item): string | null {
  const state = dashStateOf(i)
  if (state === undefined || dashLine(i, state) === null) return null
  return `dash:${i.id}:${state}:${i.dash?.since ?? i.version}`
}

/**
 * What came back, newest first, less what was dismissed: each open item
 * whose Dash task finished its turn, ended, stopped or asks (a Dash task of
 * its own only when it asks), each command that finished or asks a
 * permission, and each question Radar asked.
 */
export function returnsOf(
  radar: { view: RadarView },
  commands: readonly CommandBack[],
  dismissed: ReadonlySet<string>,
): Return[] {
  const out: Return[] = []
  const seen = new Set<string>()
  const items = viewItems(radar.view)
  for (const i of items) {
    if (seen.has(i.id)) continue
    seen.add(i.id)
    const state = dashStateOf(i)
    const key = dashReturnKey(i)
    if (state === undefined || key === null) continue
    out.push({
      key,
      kind: 'dash',
      title: i.title,
      line: dashLine(i, state)!,
      at: i.dash?.since ?? i.at,
      itemId: i.id,
    })
  }
  const titleOf = (id: string | undefined): string | undefined =>
    id === undefined ? undefined : items.find((i) => i.id === id)?.title
  for (const c of commands) {
    out.push({
      key: `command:${c.session}:${c.state}`,
      kind: 'command',
      title: titleOf(c.itemId) ?? c.text,
      line:
        c.state === 'needs-you'
          ? `Waits for your permission: ${c.text}`
          : `Radar did what you said: ${c.text}`,
      at: c.at,
      ...(c.state === 'needs-you' ? { session: c.session } : {}),
      ...(c.itemId === undefined ? {} : { itemId: c.itemId }),
    })
  }
  for (const a of radar.view.asks) {
    const about = titleOf(a.itemId)
    out.push({
      key: `ask:${a.id}`,
      kind: 'ask',
      title: a.question,
      line: about === undefined ? 'Radar asks you' : `Radar asks you about ${about}`,
      at: a.at,
      askId: a.id,
      ...(a.itemId === undefined ? {} : { itemId: a.itemId }),
    })
  }
  return out
    .filter((r) => !dismissed.has(r.key))
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
}
