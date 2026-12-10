/**
 * Focus (docs/features/radar.md, Focus): only what needs the person right
 * now, a few tasks at a time, and what came back from the agents they sent
 * work to. Pure: what was sent and dismissed comes in.
 *
 * - The open tasks (`openTasksOf`): the queue Next up works down (today's
 *   plan, Now, every case's step that is the person's turn, Next), then
 *   what waited on somebody long enough to chase, narrowed to a scope. Not
 *   what an agent is at, a workflow step that is not the person's, what
 *   the person sent and has not had back, or what came back and stands as
 *   a return. At most `OPEN_SLOTS` show; the rest wait for a slot.
 * - Where a task goes when sent (`sendRouteOf`): its Dash task, a new one,
 *   the place its workflow step happens, or where it lives.
 * - What came back (`returnsOf`): a Dash task that finished, stopped or
 *   asks, a workflow step that came back to the person, a command that
 *   finished or asks a permission, a question Radar asked, newest first,
 *   less what the person dismissed.
 */
import { dashTaskToAnswer, nextQueue } from './next-up'
import { viewItems, type Item, type RadarView } from './rank'
import type { Closed, DashState, SignalKind } from './signal'
import { WORKFLOWS, type FlowView, type StepId } from './workflow'

/** The open tasks shown at once; the rest wait for a slot. */
export const OPEN_SLOTS = 4

/** The returns shown at once; the rest are counted. */
export const RETURN_SLOTS = 3

type DashNow = DashState | 'starting' | 'finished'

/** What a Dash task is doing, for the item that is the task or has one. */
const dashStateOf = (i: Item): DashNow | undefined => i.dashState ?? i.dash?.state

const AT_WORK: readonly string[] = ['working', 'starting']

/** The workflow step an item is at, when its workflow has steps: a plain
 *  item has none, and is as it always was. */
export function flowOf(i: Item): FlowView | null {
  return i.flow === undefined || i.flow.workflow === 'plain' ? null : i.flow
}

/** The workflow's steps a task passes over, by the person's word, in the
 *  workflow's order, with their titles: what Restore skipped offers. */
export function skippedOf(flow: FlowView): { id: StepId; title: string }[] {
  const skipped = new Set<StepId>(flow.skipped ?? [])
  return WORKFLOWS[flow.workflow].steps
    .filter((s) => skipped.has(s.id))
    .map((s) => ({ id: s.id, title: s.title }))
}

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
 * a return (`returned`). An item with a workflow is open only while its
 * step's ball is on the person: its step, not its Dash task, says whose
 * turn it is. Nothing on hold or waiting for another item is in the queue
 * to begin with.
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
    const flow = flowOf(i)
    if (flow !== null) {
      if (flow.ball !== 'you') return false
    } else {
      const state = dashStateOf(i)
      if (state !== undefined && AT_WORK.includes(state)) return false
    }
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
  /** Its workflow step happens away from Dash and its source (the dev
   *  preview, the pull request, the deploy): open that place; a word runs
   *  as a command. */
  | { to: 'place' }
  /** Anything else: open it where it lives; a word runs as a command. */
  | { to: 'source' }

/** Where a step's place sends an item: Dash and the source go the ways
 *  below, as they always did. */
const AWAY: readonly string[] = ['preview', 'github', 'deploy']

export function sendRouteOf(item: Item): SendRoute {
  const place = flowOf(item)?.place
  if (place != null && AWAY.includes(place.kind)) return { to: 'place' }
  const task = dashTaskToAnswer(item)
  if (task !== null) return { to: 'dash-answer', task }
  if (item.kind === 'dash-task' || (item.dash !== undefined && item.dash.state !== 'finished')) {
    return { to: 'dash-open' }
  }
  // Code work by its workflow, guessed or chosen, not yet started: its
  // Build step is a new Dash task, whatever the item came from.
  const flow = flowOf(item)
  if (flow !== null && flow.step === 'build') return { to: 'dash-new' }
  return CODE.includes(item.kind) ? { to: 'dash-new' } : { to: 'source' }
}

/** Where an item's source is opened, in words. */
const SOURCE_OPENS: Partial<Record<Item['source'], string>> = {
  meetings: 'Open the meeting minutes',
  mail: 'Open in Mail',
  tasks: 'Open the task',
  notes: 'Open the note',
  github: 'Open on GitHub',
  discord: 'Open in Discord',
  calendar: 'Open in Calendar',
}

/** What Send does with an item, in words: the button says where the task
 *  goes before it is pressed. */
export function sendLabelOf(item: Item): string {
  const route = sendRouteOf(item)
  switch (route.to) {
    case 'dash-answer':
      return 'Answer in Dash'
    case 'dash-open':
      return 'Open in Dash'
    case 'dash-new':
      return 'Start in Dash'
    case 'place':
      return flowOf(item)?.place?.label ?? 'Open where its step happens'
    case 'source':
      return SOURCE_OPENS[item.source] ?? 'Open where it lives'
  }
}

/** What the card says under the title: the step's line when it has one to
 *  say, else the next step somebody recorded for it, else why it is here. */
export function cardLineOf(item: Item): string {
  const flow = flowOf(item)
  if (flow !== null && flow.quiet !== true) return flow.line
  return item.next !== undefined && !item.reason.includes(item.next)
    ? `Next: ${item.next}`
    : item.reason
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
  kind: 'dash' | 'flow' | 'command' | 'ask'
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
  /** The open item to close as the next step: the Dash task left open on
   *  the branch of work that merged. */
  closes?: string
  /** Merged with nothing left open: the return is only put away, or the
   *  work reopened when the merge went wrong. */
  settled?: true
}

/** A Dash task that came back for its item, and why, in words. An item
 *  with a workflow comes back by its step instead (`flowReturnsOf`), except
 *  when its Dash task asks or is stuck. */
function dashLine(i: Item, state: DashNow): string | null {
  if (state === 'waiting') {
    return i.dash?.question !== undefined
      ? `Its Dash task asks: ${i.dash.question}`
      : 'Its Dash task waits for your answer'
  }
  if (state === 'error') return 'Its Dash task stopped on an error'
  if (state === 'needs-trust') return 'Its Dash task needs you to trust the folder'
  // An item's own task that finished its turn or ended: what came of it.
  if (i.dash === undefined || flowOf(i) !== null) return null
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

/** The steps the person last saw each item at (`flowKey`), by item id:
 *  what tells a step that moved from one that was always there. */
export type SeenSteps = Readonly<Record<string, string>>

/** An item's step as it stands, with when its note was written and whose
 *  turn it is: a return goes by it, so each step that comes back shows
 *  once, a step that comes back again with a new outcome shows again, and a
 *  step that turns to the person (the pull request opened: Merge was the
 *  world's while its checks ran) comes back then. */
export function flowKey(i: Item): string | null {
  const flow = flowOf(i)
  return flow === null ? null : `flow:${i.id}:${flow.step}@${flow.note?.at ?? ''}#${flow.ball}`
}

/** The step a key names; undefined for a key of another form (one kept by
 *  an earlier version of Radar), which counts as not seen. */
const stepOfKey = (key: string): string | undefined => /:([a-z]+)@[^@#]*#[a-z]+$/.exec(key)?.[1]

/** The reason Radar closes work it saw merged with (`main/radar.ts`). */
const MERGED = 'Merged'

/** The steps after which an item that closes was merged and is done. */
const LAST: readonly StepId[] = ['merge', 'deploy']

/**
 * The workflow steps that came back to the person: an item whose step
 * moved since it was last seen (`seen`) to one whose ball is on them (the
 * review failed or passed, the pull request opened or closed), and an item
 * last seen at its merge or deploy step that Radar closed (merged, so
 * done). An item seen for the first time, or moved by the person's own
 * steering (which marks it seen), is no return: it is simply an open task.
 */
function flowReturnsOf(items: readonly Item[], closed: readonly Closed[], seen: SeenSteps) {
  const out: Return[] = []
  for (const i of items) {
    const flow = flowOf(i)
    const key = flowKey(i)
    const was = seen[i.id]
    if (flow === null || key === null || was === undefined || was === key) continue
    if (stepOfKey(was) === undefined || flow.ball !== 'you') continue
    out.push({
      key,
      kind: 'flow',
      title: i.title,
      // The step named once: a line may name it already ("Review: ...").
      line: flow.line.startsWith(`${flow.title}:`) ? flow.line : `${flow.title}: ${flow.line}`,
      at: flow.note?.at ?? i.at,
      itemId: i.id,
    })
  }
  const open = new Set(items.map((i) => i.id))
  for (const c of closed) {
    const was = seen[c.id]
    if (was === undefined || open.has(c.id)) continue
    // Only Radar's own close of work it saw merged: anything else that
    // closed (its source, the person) is not said to be merged.
    if (c.byRadar !== true || c.reason !== MERGED) continue
    if (!LAST.includes(stepOfKey(was) as StepId)) continue
    // Its Dash task is still open when the person ran it themselves:
    // closing that is what is left.
    const task =
      c.task === undefined ? undefined : items.find((i) => i.signalId === `dash:${c.task}`)
    out.push({
      key: `flow:${c.id}:done`,
      kind: 'flow',
      title: c.title,
      line: task === undefined ? 'Merged, and done' : 'Merged: close its Dash task',
      at: c.at,
      itemId: c.id,
      ...(task === undefined ? { settled: true as const } : { closes: task.id }),
    })
  }
  return out
}

/**
 * The steps seen once what stands is drawn: each item with a workflow at
 * its step now, except one whose step stands as a return (`standing`, by
 * item id), which keeps what it was until the return is opened or
 * dismissed. What is no longer open and stands as nothing is forgotten.
 */
export function seenStepsOf(
  items: readonly Item[],
  seen: SeenSteps,
  standing: ReadonlySet<string>,
): SeenSteps {
  const next: Record<string, string> = {}
  for (const i of items) {
    const key = flowKey(i)
    if (key === null) continue
    const was = seen[i.id]
    next[i.id] = standing.has(i.id) && was !== undefined ? was : key
  }
  for (const id of standing) {
    const was = seen[id]
    if (next[id] === undefined && was !== undefined) next[id] = was
  }
  return next
}

/** Whether two sets of seen steps say the same. */
export function sameSeen(a: SeenSteps, b: SeenSteps): boolean {
  const ak = Object.keys(a)
  return ak.length === Object.keys(b).length && ak.every((k) => a[k] === b[k])
}

/**
 * What came back, newest first, less what was dismissed: each open item
 * whose Dash task finished its turn, ended, stopped or asks (a Dash task of
 * its own only when it asks), each workflow step that came back to the
 * person since it was last seen (`seen`), each command that finished or
 * asks a permission, and each question Radar asked.
 */
export function returnsOf(
  radar: { view: RadarView; closed?: readonly Closed[] },
  commands: readonly CommandBack[],
  dismissed: ReadonlySet<string>,
  seen: SeenSteps = {},
): Return[] {
  const out: Return[] = []
  const met = new Set<string>()
  const items = viewItems(radar.view)
  for (const i of items) {
    if (met.has(i.id)) continue
    met.add(i.id)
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
  out.push(...flowReturnsOf(items, radar.closed ?? [], seen))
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
