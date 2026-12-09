/**
 * Radar's order (docs/features/radar.md, Ranking): every signal and verdict
 * made into items, each with the reason it stands where it does, in four
 * bands. Pure: the clock comes in.
 *
 * The order is a rule a person can read, never a model's opinion: triage
 * fills in what a message asks, by when and who waits, and this decides
 * where that goes.
 *
 * 0. Pinned by the person.
 * 1. Overdue or due within a day, or marked urgent.
 * 2. Somebody is held up until I act (a review, an invite, a question).
 * 3. My own work has stopped and needs me (CI failing, an agent waiting).
 * 4. Work in flight with no next step yet (a branch with no pull request).
 * 5. The rest.
 *
 * Now holds at most three, from the first four tiers, and only what fits
 * before the next meeting; Next holds seven; Later is counted. In the rest,
 * the newest comes first and what lay untouched two weeks is marked stale,
 * after the fresh. What I wait on others for is a band of its own, out of
 * the way, and so is what cannot move before another open item (`afterOf`)
 * and what the person snoozed until something happens. A step from one of
 * the person's own agent chats is listed on its own, never in Now.
 */
import {
  needsTriage,
  signalIdOf,
  SOURCE_LABELS,
  type DashLink,
  type DashState,
  type NextMeeting,
  type Correction,
  type Override,
  type RadarState,
  type Signal,
  type SignalKind,
  type SourceId,
  type Urgency,
  type WaitFor,
} from './signal'
import { EMPTY_CONFIG, personOf, projectOf, type RadarConfig } from './projects'
import type { Ask, WaitingOn } from './receipts'
import type { FlowView } from './workflow'

const NOW_SIZE = 3
export const NEXT_SIZE = 7

/** How long a message may wait for triage before it shows unread, so a
 *  triage that never runs hides nothing. */
const UNREAD_GRACE_MS = 2 * 60 * 60_000

/** Tries after which triage has given up on a message. */
export const TRIAGE_TRIES = 3

/** How long what triage set aside stays listed. */
const SET_ASIDE_MS = 7 * 24 * 60 * 60_000

const DAY_MS = 24 * 60 * 60_000

/** How long I wait on somebody before it is time to follow up. */
const FOLLOW_UP_MS = 2 * DAY_MS

/** How long the rest may lie untouched before it reads as a stale leftover
 *  rather than a fresh ask. */
const STALE_MS = 14 * DAY_MS

/** What the Dash task started for an item is doing: Dash's own state, or
 *  `starting` until Dash lists it, `finished` once Dash no longer does
 *  (archived, or done there). */
interface ItemDash {
  task: string
  state: DashState | 'starting' | 'finished'
  /** Since when it has been in this state, as far as Radar has seen. */
  since?: string
  /** What the agent asks, while it waits for the person. */
  question?: string
}

export interface Item {
  /** The signal's id, or `<signal id>#<n>` for the nth ask of a message. */
  id: string
  signalId: string
  source: SourceId
  kind: SignalKind
  title: string
  url?: string
  path?: string
  who?: string
  due?: string
  minutes?: number
  detail?: string
  /** Why it stands where it does, in words. */
  reason: string
  tier: number
  pinned: boolean
  version: string
  at: string
  /** The project it belongs to (`projects.ts`), when one claims it. */
  project?: string
  /** Who it is between me and somebody: I hold them up (`blocking`), or
   *  they hold me up (`waiting`). The person is `who`, one name per person. */
  stance?: 'blocking' | 'waiting'
  /** Chosen for today. */
  planned?: true
  /** The repository (`owner/name`) and branch the work is on, when known:
   *  where an agent started on it works. */
  repo?: string
  branch?: string
  /** A Dash task's own state, on the item that is that task. */
  dashState?: DashState
  /** The Dash task Radar started for it, and what it is doing. */
  dash?: ItemDash
  /** Its next step, from a conversation about it (`progress.ts`): mine, or
   *  `<who>: <step>` when it is somebody else's. */
  next?: string
  /** The open items it cannot move before: while any is open it is blocked,
   *  out of every band but `blocked`. */
  after?: ItemRef[]
  /** The open items that wait for this one. */
  unlocks?: ItemRef[]
  /** What it waited for closed lately: it can move since `at`. */
  released?: { at: string; by: string }
  /** Untouched so long, with nothing pressing it, that it is likely stale:
   *  Radar offers to tidy it up. */
  stale?: true
  /** A step or decision from one of the person's own agent chats: listed on
   *  its own (`RadarView.agentAsks`), never in Now. */
  agentAsk?: true
  /** Where the fact it stands on came from, and when, in words: "mail ·
   *  2h ago", "your word in chat · today 12:19", "case keeper". (`source`
   *  is the collector it came through.) */
  origin?: string
  /** Why it waits, and since when: set on every item of the `waiting` band. */
  waitingOn?: WaitingOn
  /** The workflow step it is at (`workflow.ts`), drawn as Radar gives it:
   *  whose turn it is, why, what to do and where. None for plain work. */
  flow?: FlowView
}

/** The workflow step of each item, as main worked it out from what it saw
 *  (`workflow.ts`), and the items folded into another: a pull request the
 *  workflow of the item it was made for follows, which is no card of its
 *  own. */
export interface RankFlows {
  byItem: ReadonlyMap<string, FlowView>
  folded: ReadonlySet<string>
}

/** An item as its workflow step has it: a step an agent or the world is at
 *  waits, as a Dash task at work does; a step past the first that is mine
 *  is my work stopped. The first step on me is the work not begun, ranked as
 *  it always was. */
function flowed<T extends Draft>(d: T, flow: FlowView): T {
  if (flow.ball !== 'you') return { ...d, waiting: true, stuck: false, chatStep: undefined }
  return flow.index > 0 || flow.note !== undefined
    ? { ...d, stuck: true, waiting: false, chatStep: undefined }
    : d
}

/** Another item, named. */
export interface ItemRef {
  id: string
  title: string
}

/** Whether an item waits for another that is still open. */
export const isBlocked = (i: Pick<Item, 'after'>): boolean => (i.after ?? []).length > 0

/** Everything between me and one person. */
export interface PersonRow {
  name: string
  /** What I owe them, most pressing first. */
  owe: Item[]
  /** What they owe me. */
  owed: Item[]
  projects: string[]
}

/** A message triage read and found asking nothing of me. */
export interface SetAside {
  id: string
  source: SourceId
  title: string
  who?: string
  url?: string
  reason: string
  at: string
}

export interface RadarView {
  now: Item[]
  next: Item[]
  /** What waits on somebody or something else: on another person, or snoozed
   *  until an item closes, a person writes or an event. Each says why in
   *  `waitingOn`. */
  waiting: Item[]
  /** Steps and decisions from the person's own agent chats, kept out of Now. */
  agentAsks: Item[]
  /** Questions Radar asked the person and nobody answered yet. */
  asks: Ask[]
  /** What I have waited on long enough to chase. */
  followUps: Item[]
  later: Item[]
  /** What waits for another open item: nothing to do or chase yet. */
  blocked: Item[]
  /** Everyone I owe something or who owes me, most owed first. */
  people: PersonRow[]
  /** Every project with an open item, by name. */
  projects: string[]
  setAside: SetAside[]
  /** Messages triage has not read yet. */
  unread: number
  /** Messages triage gave up on, shown unread until it is asked again. */
  unreadable: number
  snoozed: number
  nextMeeting: NextMeeting | null
}

/** Every open item of a view, in band order. */
export const viewItems = (view: RadarView): Item[] => [
  ...view.now,
  ...view.agentAsks,
  ...view.next,
  ...view.followUps,
  ...view.waiting,
  ...view.later,
  ...view.blocked,
]

const URGENCY_ORDER: Readonly<Record<Urgency, number>> = { urgent: 0, high: 1, medium: 2, low: 3 }

/** `due` as an instant: a bare date is due by the end of that day. */
function dueMs(due: string): number {
  return /^\d{4}-\d{2}-\d{2}$/.test(due)
    ? new Date(`${due}T23:59:59`).getTime()
    : new Date(due).getTime()
}

/** "just now", "5m ago", "3h ago", "2d ago": how long since, for a fact's
 *  origin. */
function ago(ms: number): string {
  const minutes = Math.floor(ms / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 48) return `${hours}h ago`
  return `${Math.floor(hours / 24)}d ago`
}

/** "3 days", "5 hours", "20 minutes". */
function span(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000))
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'}`
  const hours = Math.round(minutes / 60)
  if (hours < 48) return `${hours} hour${hours === 1 ? '' : 's'}`
  const days = Math.round(hours / 24)
  return `${days} days`
}

interface Draft extends Omit<Item, 'tier' | 'reason' | 'pinned'> {
  blocking: boolean
  stuck: boolean
  waiting: boolean
  urgency?: Urgency
  email?: string
  channel?: string
  /** What its source says it comes after, as ids. */
  afterIds?: string[]
  /** Its step is mine because a conversation with my own agent says so. */
  chatStep?: true
  /** Snoozed until something happens that has not: why, and since when. */
  onHold?: WaitingOn
}

function tierOf(d: Draft, pinned: boolean, now: number): { tier: number; reason: string } {
  if (pinned) return { tier: 0, reason: 'Pinned' }
  if (d.due !== undefined) {
    const left = dueMs(d.due) - now
    if (left < 0) return { tier: 1, reason: `Overdue by ${span(-left)}` }
    if (left < DAY_MS) return { tier: 1, reason: `Due in ${span(left)}` }
  }
  if (d.urgency === 'urgent') return { tier: 1, reason: 'Urgent' }
  if (d.blocking) {
    const who = d.who ?? 'Somebody'
    return { tier: 2, reason: `${who} is waiting, for ${span(now - Date.parse(d.at))}` }
  }
  if (d.urgency === 'high') return { tier: 2, reason: 'High priority' }
  if (d.stuck) {
    return {
      tier: 3,
      reason: d.next !== undefined ? `Next: ${d.next}` : (d.detail ?? 'Stopped, and needs you'),
    }
  }
  if (d.kind === 'branch') return { tier: 4, reason: d.detail ?? 'A branch with no pull request' }
  if (d.due !== undefined) return { tier: 5, reason: `Due in ${span(dueMs(d.due) - now)}` }
  return { tier: 5, reason: d.next ?? d.detail ?? SOURCE_LABELS[d.source] }
}

function fromSignal(s: Signal): Draft {
  return {
    id: s.id,
    signalId: s.id,
    source: s.source,
    kind: s.kind,
    title: s.title,
    version: s.version,
    at: s.at,
    blocking: s.blocking === true,
    stuck: s.stuck === true,
    waiting: s.waiting === true,
    ...(s.url === undefined ? {} : { url: s.url }),
    ...(s.path === undefined ? {} : { path: s.path }),
    ...(s.who === undefined ? {} : { who: s.who }),
    ...(s.due === undefined ? {} : { due: s.due }),
    ...(s.minutes === undefined ? {} : { minutes: s.minutes }),
    ...(s.detail === undefined ? {} : { detail: s.detail }),
    ...(s.urgency === undefined ? {} : { urgency: s.urgency }),
    ...(s.repo === undefined ? {} : { repo: s.repo }),
    ...(s.branch === undefined ? {} : { branch: s.branch }),
    ...(s.kind === 'dash-task' && s.dashState !== undefined ? { dashState: s.dashState } : {}),
    ...(s.email === undefined ? {} : { email: s.email }),
    ...(s.channel === undefined ? {} : { channel: s.channel }),
    ...(s.next === undefined ? {} : { next: s.next }),
    ...(s.after === undefined ? {} : { afterIds: s.after }),
  }
}

/** Whether an override hides an item now. */
function hidden(o: Override | undefined, version: string, now: number): 'done' | 'snoozed' | null {
  if (o === undefined) return null
  if (o.dropped === true || o.doneVersion === version) return 'done'
  if (o.snoozedUntil !== undefined && Date.parse(o.snoozedUntil) > now) return 'snoozed'
  return null
}

/** One piece of work on one branch is one item. A branch goes when a pull
 *  request or Dash task stands for it, and a Dash task with nothing to ask
 *  goes when a pull request does. A source that knows no repository (Dash)
 *  matches on the branch alone. */
function standsFor(all: readonly Signal[], s: Signal): boolean {
  if (s.branch === undefined) return false
  const by = (kinds: readonly SignalKind[]) =>
    all.some(
      (o) =>
        o !== s &&
        kinds.includes(o.kind) &&
        o.branch === s.branch &&
        (o.repo === undefined || s.repo === undefined || o.repo === s.repo),
    )
  if (s.kind === 'branch') return by(['pull-request', 'review', 'dash-task'])
  if (s.kind === 'dash-task' && s.stuck !== true) return by(['pull-request', 'review'])
  return false
}

/** Which item a conversation's step goes on: the one its branch already is,
 *  a pull request first, then a Dash task, then the branch. */
const HOST_KINDS: readonly SignalKind[] = ['pull-request', 'dash-task', 'branch']

/** The conversations that are about an item another source reports: the
 *  newest by that item's signal id (`onItem`), and every one so placed
 *  (`placed`), which is no item of its own. */
function hostsOf(all: readonly Signal[]): { onItem: Map<string, Signal>; placed: Set<string> } {
  const onItem = new Map<string, Signal>()
  const placed = new Set<string>()
  const talks = all
    .filter((s) => s.kind === 'conversation' && s.branch !== undefined)
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
  for (const c of talks) {
    const host = HOST_KINDS.flatMap((kind) =>
      all.filter(
        (o) =>
          o.kind === kind &&
          o.branch === c.branch &&
          (o.repo === undefined || c.repo === undefined || o.repo === c.repo),
      ),
    )[0]
    if (host === undefined) continue
    placed.add(c.id)
    if (!onItem.has(host.id)) onItem.set(host.id, c)
  }
  return { onItem, placed }
}

/** An item with the step a conversation about it says: newer by it, and a
 *  new version, so the case keeper reads its case again. A step of mine is
 *  my work stopped; one of somebody else's is waiting, unless the item
 *  already needs me. */
function withNext<T extends Draft>(d: T, c: Signal): T {
  return {
    ...d,
    at: Date.parse(c.at) > Date.parse(d.at) ? c.at : d.at,
    version: `${d.version}|${c.version}`,
    ...(c.next === undefined ? {} : { next: c.next }),
    ...(c.stuck === true
      ? { stuck: true, waiting: false, ...(d.stuck ? {} : { chatStep: true as const }) }
      : c.waiting === true && !d.stuck
        ? { waiting: true }
        : {}),
    ...(d.who === undefined && c.who !== undefined ? { who: c.who } : {}),
  }
}

/** Every signal as the items it stands for. */
function drafts(
  state: RadarState,
  now: number,
): {
  drafts: Draft[]
  setAside: SetAside[]
  unread: number
  unreadable: number
  hosted: Map<string, Signal>
} {
  const all = Object.values(state.signals).flat()
  const { onItem: hosted, placed } = hostsOf(all)
  const out: Draft[] = []
  const setAside: SetAside[] = []
  let unread = 0
  let unreadable = 0
  for (const s of all) {
    if (standsFor(all, s)) continue
    // A conversation about an item another source reports is that item's.
    if (placed.has(s.id)) continue
    if (!needsTriage(s)) {
      const talk = hosted.get(s.id)
      out.push(talk === undefined ? fromSignal(s) : withNext(fromSignal(s), talk))
      continue
    }
    const verdict = state.verdicts[s.id]
    if (verdict === undefined || verdict.version !== s.version) {
      const tries = state.triageTries[`${s.id}@${s.version}`] ?? 0
      if (tries < TRIAGE_TRIES && now - Date.parse(s.at) < UNREAD_GRACE_MS) {
        unread++
        continue
      }
      if (tries >= TRIAGE_TRIES) unreadable++
      out.push({
        ...fromSignal(s),
        detail: tries >= TRIAGE_TRIES ? 'Triage could not read it' : 'Not read by triage yet',
      })
      continue
    }
    if (verdict.asks.length === 0 && (verdict.owed ?? []).length === 0) {
      if (now - Date.parse(verdict.at) < SET_ASIDE_MS) {
        setAside.push({
          id: s.id,
          source: s.source,
          title: s.title,
          reason: verdict.reason ?? 'Asks nothing of you',
          at: verdict.at,
          ...(s.who === undefined ? {} : { who: s.who }),
          ...(s.url === undefined ? {} : { url: s.url }),
        })
      }
      continue
    }
    ;(verdict.owed ?? []).forEach((ask, n) => {
      const who = ask.who ?? s.who
      out.push({
        ...fromSignal(s),
        id: `${s.id}~${n}`,
        kind: 'follow-up',
        title: ask.title,
        detail: s.title,
        blocking: false,
        waiting: true,
        ...(who === undefined ? {} : { who }),
        ...(ask.due === undefined ? {} : { due: ask.due }),
      })
    })
    if (verdict.asks.length === 0) continue
    verdict.asks.forEach((ask, n) => {
      const who = ask.who ?? s.who
      out.push({
        ...fromSignal(s),
        id: `${s.id}#${n}`,
        title: ask.title,
        detail: s.title,
        blocking: s.blocking ?? who !== undefined,
        ...(who === undefined ? {} : { who }),
        ...(ask.due === undefined ? {} : { due: ask.due }),
        ...(ask.minutes === undefined ? {} : { minutes: ask.minutes }),
        ...(ask.urgent === true ? { urgency: 'urgent' as const } : {}),
      })
    })
  }
  return { drafts: out, setAside, unread, unreadable, hosted }
}

function compare(a: Item & Draft, b: Item & Draft): number {
  if (a.tier !== b.tier) return a.tier - b.tier
  const ad = a.due === undefined ? Infinity : dueMs(a.due)
  const bd = b.due === undefined ? Infinity : dueMs(b.due)
  if (ad !== bd) return ad - bd
  const au = a.urgency === undefined ? 4 : URGENCY_ORDER[a.urgency]
  const bu = b.urgency === undefined ? 4 : URGENCY_ORDER[b.urgency]
  if (au !== bu) return au - bu
  // The rest: fresh asks before stale leftovers, the newest first.
  if (a.tier === 5 && b.tier === 5 && !a.waiting && !b.waiting) {
    const stale = Number(a.stale === true) - Number(b.stale === true)
    return stale !== 0 ? stale : Date.parse(b.at) - Date.parse(a.at)
  }
  // Whoever has waited longest first.
  return Date.parse(a.at) - Date.parse(b.at)
}

const strip = ({
  blocking: _b,
  stuck: _s,
  waiting: _w,
  urgency: _u,
  email: _e,
  channel: _c,
  afterIds: _a,
  chatStep: _cs,
  onHold: _h,
  ...item
}: Item & Draft): Item => item

/** An item with the person's correction: whose turn it is and its next
 *  step, which beat what its source and Radar's readings say. */
function corrected<T extends Draft>(d: T, c: Correction): T {
  const ball =
    c.ball === undefined
      ? {}
      : c.ball.toLowerCase() === 'me'
        ? { waiting: false, chatStep: undefined }
        : { waiting: true, blocking: false, stuck: false, who: c.ball, chatStep: undefined }
  return { ...d, ...ball, ...(c.next === undefined ? {} : { next: c.next }) }
}

/** The words of a name or an address, to tell whether a signal is from a
 *  person: every word the person was named by is among its sender's. */
const words = (s: string): string[] =>
  s
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w !== '')

/** Whether a signal is the person writing: not a meeting they are in, nor
 *  a mail I sent them that waits for an answer, whose `who` is them too. */
const wroteBy = (s: Signal, person: string): boolean =>
  s.source !== 'calendar' && !s.id.startsWith('mail:sent:') && fromPerson(s, person)

function fromPerson(s: Signal, person: string): boolean {
  const want = words(person)
  const have = new Set(words(`${s.who ?? ''} ${s.email ?? ''}`))
  return want.length > 0 && want.every((w) => have.has(w))
}

/**
 * Whether what an item was snoozed until has happened (docs/features/radar.md,
 * Snooze): the item it waited for is no longer open, or the person it waited
 * for wrote after the snooze. An event only the person can say happened, by
 * waking it. Null while it still waits.
 */
function wokeBy(
  on: WaitFor,
  since: string,
  state: RadarState,
  open: ReadonlySet<string>,
  heard: readonly Signal[],
): { at: string; by: string } | null {
  if ('item' in on) {
    if (open.has(on.item)) return null
    const gone = state.closed
      .filter((c) => c.id === on.item || signalIdOf(c.id) === on.item)
      .sort((a, b) => b.at.localeCompare(a.at))[0]
    return { at: gone?.at ?? since, by: gone?.title ?? on.item }
  }
  if ('person' in on) {
    const word = heard
      .filter((s) => Date.parse(s.at) > Date.parse(since) && wroteBy(s, on.person))
      .sort((a, b) => a.at.localeCompare(b.at))[0]
    return word === undefined ? null : { at: word.at, by: `${on.person} wrote` }
  }
  return null
}

/** Why an item snoozed until something waits, in words. */
function holdReason(on: WaitFor, titles: ReadonlyMap<string, string>): string {
  if ('item' in on) return `Until “${titles.get(on.item) ?? on.item}” closes`
  if ('person' in on) return `Until ${on.person} writes`
  return `Until ${on.event}`
}

/** Whether I have waited on it long enough to chase it: since it last
 *  moved, or since what it waited for closed. */
const chase = (i: Item & Draft, now: number, freed: number | undefined): boolean =>
  now - Math.max(Date.parse(i.at), freed ?? -Infinity) >= FOLLOW_UP_MS ||
  (i.due !== undefined && dueMs(i.due) < now)

/** How long an item says what unlocked it. */
const RELEASED_MS = 3 * DAY_MS

/**
 * After (docs/features/radar.md, After): what each open item cannot move
 * before. The person's word on an item beats its source's and the curator's,
 * which add up. A link holds while the item it names is open, so a closed
 * one releases what waited for it; a link that would close a circle is left
 * out, so nothing waits for itself. An id names an item, a message with its
 * asks, or a conversation or Dash task folded into another item (`alias`).
 */
function afterOf(
  state: RadarState,
  live: readonly (Item & Draft)[],
  asleep: readonly Draft[],
  alias: ReadonlyMap<string, string>,
): {
  after: Map<string, ItemRef[]>
  unlocks: Map<string, ItemRef[]>
  /** When the last thing an item waited for closed, and what it was. */
  freed: Map<string, { at: string; by: string }>
} {
  // A snoozed item is still open: what waits for it waits on.
  const byId = new Map<string, ItemRef>()
  for (const i of [...live, ...asleep]) if (!byId.has(i.signalId)) byId.set(i.signalId, i)
  for (const i of [...live, ...asleep]) byId.set(i.id, i)
  const openOf = (id: string): ItemRef | undefined => {
    let at = id
    for (let hop = 0; hop < 3 && !byId.has(at); hop++) {
      const next = alias.get(at)
      if (next === undefined) break
      at = next
    }
    return byId.get(at)
  }
  const edges = new Map<string, string[]>()
  const reaches = (from: string, to: string, seen = new Set<string>()): boolean => {
    if (from === to) return true
    if (seen.has(from)) return false
    seen.add(from)
    return (edges.get(from) ?? []).some((n) => reaches(n, to, seen))
  }
  const freed = new Map<string, { at: string; by: string }>()
  for (const i of live) {
    const ids = state.linked[i.id] ?? [...(i.afterIds ?? []), ...(state.curation.after[i.id] ?? [])]
    for (const id of new Set(ids)) {
      const on = openOf(id)
      if (on === undefined) {
        const gone = state.closed
          .filter((c) => c.id === id || signalIdOf(c.id) === id)
          .sort((a, b) => b.at.localeCompare(a.at))[0]
        const had = freed.get(i.id)
        if (gone !== undefined && (had === undefined || gone.at > had.at)) {
          freed.set(i.id, { at: gone.at, by: gone.title })
        }
        continue
      }
      if (on.id === i.id || reaches(on.id, i.id)) continue
      const list = edges.get(i.id) ?? []
      if (!list.includes(on.id)) edges.set(i.id, [...list, on.id])
    }
  }
  const ref = (id: string): ItemRef => ({ id, title: byId.get(id)!.title })
  const after = new Map<string, ItemRef[]>()
  const unlocks = new Map<string, ItemRef[]>()
  for (const [id, ons] of edges) {
    after.set(id, ons.map(ref))
    freed.delete(id)
    for (const on of ons) unlocks.set(on, [...(unlocks.get(on) ?? []), ref(id)])
  }
  return { after, unlocks, freed }
}

/** Everyone between me and the items, most owed first. */
export function peopleOf(items: readonly Item[]): PersonRow[] {
  const rows = new Map<string, PersonRow>()
  for (const i of items) {
    if (i.who === undefined || i.stance === undefined) continue
    const row = rows.get(i.who) ?? { name: i.who, owe: [], owed: [], projects: [] }
    ;(i.stance === 'blocking' ? row.owe : row.owed).push(i)
    if (i.project !== undefined && !row.projects.includes(i.project)) row.projects.push(i.project)
    rows.set(i.who, row)
  }
  return [...rows.values()].sort(
    (a, b) =>
      b.owe.length - a.owe.length || b.owed.length - a.owed.length || a.name.localeCompare(b.name),
  )
}

/** Why an item whose Dash task stopped for me stands where it does. */
function dashReason(dash: ItemDash): string {
  if (dash.state === 'error') return 'Its Dash task stopped on an error'
  if (dash.state === 'needs-trust') return 'Its Dash task needs you to trust the folder'
  return dash.question === undefined
    ? 'Its Dash task waits for you'
    : `Its Dash task asks: ${dash.question}`
}

/** What a linked Dash task is doing, from Dash's last sweep. */
function dashOf(state: RadarState, link: DashLink): ItemDash {
  const task = (state.signals.dash ?? []).find((s) => s.id === `dash:${link.task}`)
  if (task !== undefined) {
    const question = /^Waiting for you in Dash: (.+)$/s.exec(task.detail ?? '')?.[1]
    return {
      task: link.task,
      state: task.dashState ?? 'idle',
      since: task.at,
      ...(question === undefined ? {} : { question }),
    }
  }
  // Not listed: archived since, or made after Dash was last read.
  const read = state.health.dash?.ok
  const swept = read !== undefined && Date.parse(read) > Date.parse(link.at)
  return swept
    ? { task: link.task, state: 'finished' }
    : { task: link.task, state: 'starting', since: link.at }
}

/** The project each message's asks were placed in, by the person first,
 *  then the curator: a meeting's or mail's other asks, read again under new
 *  numbers or added later, go where their siblings went until placed
 *  themselves. */
function kinPlaces(state: RadarState): Map<string, string> {
  const out = new Map<string, string>()
  const add = (entries: [string, string][]): void => {
    for (const [id, project] of entries) {
      const signal = signalIdOf(id)
      if (signal !== id && project !== '' && !out.has(signal)) out.set(signal, project)
    }
  }
  add(Object.entries(state.placed))
  add(Object.entries(state.curation.assign))
  return out
}

/**
 * Every item as it is told, with what decides whether it is open: the Dash
 * task Radar started for an item takes its conversation with it, and the
 * item's version is then the pair's, the version Done records. So whether an
 * item is closed, folded or open is read off that one version everywhere.
 */
function toldDrafts(state: RadarState, now: number) {
  const made = drafts(state, now)
  const { hosted } = made
  const all = made.drafts.map((d) => {
    const linked = state.dashLinks[d.id]
    const talk = linked === undefined ? undefined : hosted.get(`dash:${linked.task}`)
    return talk === undefined ? d : withNext(d, talk)
  })
  const why = (d: Draft) => hidden(state.overrides[d.id], d.version, now)
  // A Dash task Radar started for an item shows on that item while it is
  // listed, not as an item of its own.
  const shown = new Set(all.filter((d) => why(d) === null).map((d) => d.id))
  const folded = new Set(
    Object.entries(state.dashLinks)
      .filter(([id]) => shown.has(id))
      .map(([, l]) => `dash:${l.task}`),
  )
  // What is open, snoozed included, by item and message id, for a snooze
  // until another item closes; and every title, to name it.
  const open = new Set(all.filter((d) => why(d) !== 'done').flatMap((d) => [d.id, d.signalId]))
  const titles = new Map(
    all.flatMap((d) => [[d.signalId, d.title] as const, [d.id, d.title] as const]),
  )
  return { ...made, drafts: all, folded, open, titles }
}

/**
 * The state with every snooze whose condition happened marked woken
 * (docs/features/radar.md, Snooze): what woke it is kept in the item's
 * override (`woke`), once, so the item stays awake when what woke it goes (a
 * mail read and archived, the waited-for item brought back). The same state
 * when nothing woke.
 */
export function withWakes(state: RadarState, now: number): RadarState {
  const waits = Object.entries(state.overrides).filter(
    ([, o]) => o.waitFor !== undefined && o.woke === undefined,
  )
  if (waits.length === 0) return state
  const { open } = toldDrafts(state, now)
  const heard = Object.values(state.signals).flat()
  let overrides = state.overrides
  for (const [id, o] of waits) {
    const woke = wokeBy(o.waitFor!, o.at, state, open, heard)
    if (woke !== null) overrides = { ...overrides, [id]: { ...o, woke } }
  }
  return overrides === state.overrides ? state : { ...state, overrides }
}

export function rank(
  state: RadarState,
  now: number,
  config: RadarConfig = EMPTY_CONFIG,
  flows?: RankFlows,
): RadarView {
  const {
    drafts: all,
    setAside,
    unread,
    unreadable,
    hosted,
    folded,
    open,
    titles,
  } = toldDrafts(state, now)
  const planned = new Set(state.today?.ids ?? [])
  const kin = kinPlaces(state)
  const heard = Object.values(state.signals).flat()
  let snoozed = 0
  const asleep: Draft[] = []
  const live: (Item & Draft)[] = []
  for (const told of all) {
    if (told.kind === 'dash-task' && folded.has(told.id)) continue
    if (flows?.folded.has(told.id) === true) continue
    const linked = state.dashLinks[told.id]
    const o = state.overrides[told.id]
    const why = hidden(o, told.version, now)
    if (why === 'snoozed') {
      snoozed++
      asleep.push(told)
    }
    if (why !== null) continue
    // The person's word on whose turn it is and what is next, while nothing
    // new happened there since they gave it.
    const fix = state.corrections[told.id]
    const word = fix !== undefined && fix.version === told.version ? fix : undefined
    // Its workflow step says whose turn it is, unless the person said so.
    const flow = flows?.byItem.get(told.id)
    const stepped = flow === undefined || word?.ball !== undefined ? told : flowed(told, flow)
    const d = word === undefined ? stepped : corrected(stepped, word)
    const wait = o?.waitFor
    const woke = wait === undefined ? null : (o!.woke ?? wokeBy(wait, o!.at, state, open, heard))
    const onHold =
      wait !== undefined && woke === null
        ? { reason: holdReason(wait, titles), since: o!.at }
        : undefined
    const pinned = o?.pinned === true
    const project = projectOf(config, {
      ...(d.repo === undefined ? {} : { repo: d.repo }),
      ...(d.path === undefined ? {} : { path: d.path }),
      ...(d.email === undefined ? {} : { email: d.email }),
      ...(d.channel === undefined ? {} : { channel: d.channel }),
      title: d.detail === undefined ? d.title : `${d.title} ${d.detail}`,
    })
    const mine = state.placed[d.id]
    const placed =
      mine !== undefined
        ? mine === ''
          ? null
          : mine
        : (project ??
          state.curation.assign[d.id] ??
          state.curation.assign[d.signalId] ??
          kin.get(d.signalId) ??
          d.repo ??
          null)
    const who = d.who === undefined ? undefined : personOf(config, d.who)
    const stance = d.blocking ? 'blocking' : d.waiting ? 'waiting' : undefined
    const dash = linked === undefined ? undefined : dashOf(state, linked)
    // Its Dash task waiting for me is my work stopped, as the task's own
    // item would have been.
    const dashStuck =
      dash !== undefined &&
      (dash.state === 'waiting' || dash.state === 'error' || dash.state === 'needs-trust')
    const ranked = tierOf(
      {
        ...d,
        ...(who === undefined ? {} : { who }),
        // What its Dash task asks now beats a conversation's last step.
        ...(dashStuck ? { stuck: true, detail: dashReason(dash), next: undefined } : {}),
      },
      pinned,
      now,
    )
    // A step of mine that only my own agent chat says is mine waits beside
    // the queue, unless something more pressing puts it there or the person
    // said whose turn it is.
    const agentAsk =
      ranked.tier === 3 &&
      !dashStuck &&
      word?.ball === undefined &&
      d.stuck &&
      (d.source === 'chats' || d.chatStep === true)
    const stale =
      ranked.tier === 5 && d.due === undefined && now - Date.parse(d.at) > STALE_MS && !d.waiting
    // Past the pressing tiers, the step says why it stands where it does,
    // unless its line says nothing the item's own reason does not.
    const stepWhy =
      flow !== undefined && flow.quiet !== true && word?.ball === undefined && ranked.tier >= 3
        ? { reason: flow.line }
        : {}
    live.push({
      ...d,
      pinned,
      ...ranked,
      ...stepWhy,
      ...(flow === undefined ? {} : { flow }),
      ...(onHold === undefined ? {} : { onHold, reason: onHold.reason }),
      origin:
        word === undefined
          ? `${SOURCE_LABELS[d.source]} · ${ago(now - Date.parse(d.at))}`
          : `your word · ${ago(now - Date.parse(word.at))}`,
      ...(agentAsk ? { agentAsk: true as const } : {}),
      ...(stale ? { stale: true as const } : {}),
      ...(woke !== null && now - Date.parse(woke.at) < RELEASED_MS ? { released: woke } : {}),
      ...(dash === undefined ? {} : { dash }),
      ...(who === undefined ? {} : { who }),
      ...(placed === null ? {} : { project: placed }),
      ...(stance === undefined ? {} : { stance }),
      ...(planned.has(d.id) ? { planned: true as const } : {}),
    })
  }
  live.sort(compare)

  // A conversation or Dash task folded into another item goes by that item.
  const alias = new Map<string, string>()
  for (const [host, talk] of hosted) alias.set(talk.id, host)
  for (const [id, link] of Object.entries(state.dashLinks)) alias.set(`dash:${link.task}`, id)
  const links = afterOf(state, live, asleep, alias)
  const linked = live.map((i): Item & Draft => {
    const after = links.after.get(i.id)
    const unlocks = links.unlocks.get(i.id)
    const freed = links.freed.get(i.id)
    return {
      ...i,
      ...(after === undefined
        ? {}
        : { after, reason: `Waits for: ${after.map((a) => a.title).join('; ')}` }),
      ...(unlocks === undefined ? {} : { unlocks }),
      ...(freed !== undefined && now - Date.parse(freed.at) < RELEASED_MS
        ? { released: freed }
        : {}),
    }
  })
  // Snoozed until something happens: waiting on it, whatever else it is.
  const held = linked.filter((i) => i.onHold !== undefined)
  const blocked = linked.filter((i) => i.onHold === undefined && isBlocked(i))
  const free = linked.filter((i) => i.onHold === undefined && !isBlocked(i))
  const freedAt = (i: Item): number | undefined => {
    const f = links.freed.get(i.id)
    return f === undefined ? undefined : Date.parse(f.at)
  }

  const waitingAll = free.filter((i) => i.waiting && i.tier > 1)
  const followUps = waitingAll.filter((i) => chase(i, now, freedAt(i)))
  const waiting = waitingAll.filter((i) => !chase(i, now, freedAt(i)))
  const agentAsks = free.filter((i) => i.agentAsk === true && !(i.waiting && i.tier > 1))
  const rest = free.filter((i) => !(i.waiting && i.tier > 1) && i.agentAsk !== true)

  const meeting = state.nextMeeting
  const before = meeting === null ? Infinity : (Date.parse(meeting.start) - now) / 60_000
  const nowBand: (Item & Draft)[] = []
  const queue: (Item & Draft)[] = []
  for (const item of rest) {
    if (nowBand.length < NOW_SIZE && item.tier <= 3) {
      if (item.minutes !== undefined && item.minutes > before && meeting !== null) {
        queue.push({
          ...item,
          reason: `${item.reason}. Longer than the time before ${meeting.title}`,
        })
        continue
      }
      nowBand.push(item)
    } else {
      queue.push(item)
    }
  }
  queue.sort(compare)
  return {
    now: nowBand.map(strip),
    next: queue.slice(0, NEXT_SIZE).map(strip),
    later: queue.slice(NEXT_SIZE).map(strip),
    waiting: [
      ...held.map((i) => ({ ...strip(i), waitingOn: i.onHold! })),
      ...waiting.map((i) => ({
        ...strip(i),
        waitingOn: {
          reason: i.reason,
          since: new Date(Math.max(Date.parse(i.at), freedAt(i) ?? -Infinity)).toISOString(),
        },
      })),
    ],
    agentAsks: agentAsks.map(strip),
    asks: state.asks,
    followUps: followUps.map((i) => ({
      ...strip(i),
      reason: `Waiting ${span(now - Math.max(Date.parse(i.at), freedAt(i) ?? -Infinity))}${i.who === undefined ? '' : ` on ${i.who}`}`,
    })),
    blocked: blocked.map(strip),
    // What cannot move yet is between nobody for now.
    people: peopleOf(free.map(strip)),
    projects: [
      ...new Set(linked.flatMap((i) => (i.project === undefined ? [] : [i.project]))),
    ].sort(),
    setAside: setAside.sort((a, b) => Date.parse(b.at) - Date.parse(a.at)),
    unread,
    unreadable,
    snoozed,
    nextMeeting: meeting,
  }
}
