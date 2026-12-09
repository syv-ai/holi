/**
 * What Radar knows about the person's work (docs/features/radar.md): the
 * signals its sources report, the verdicts triage gives the ones a person
 * wrote, and what the person said about an item (done, snoozed, dropped,
 * pinned).
 *
 * A signal is derived, never kept by hand: each sweep of a source replaces
 * everything that source said before, so an item goes when its source stops
 * reporting it (a pull request merged, a mail answered). What the person says
 * is a thin layer on top, keyed by the signal's id and the version of it they
 * saw, so something new happening there brings it back.
 *
 * Pure and browser-safe: main keeps the state, the renderer draws it.
 */
import type { CloseNote } from './done-log'
import type { Progress } from './progress'
import type { Action, Ask as RadarAsk } from './receipts'
import type { WorkflowState } from './workflow'

/** Where a signal came from. */
export type SourceId =
  | 'github'
  | 'dash'
  | 'sessions'
  | 'calendar'
  | 'mail'
  | 'tasks'
  | 'notes'
  | 'meetings'
  | 'discord'
  | 'mcp'
  | 'chats'

export const SOURCE_IDS: readonly SourceId[] = [
  'github',
  'dash',
  'sessions',
  'calendar',
  'mail',
  'tasks',
  'notes',
  'meetings',
  'discord',
  'mcp',
  'chats',
]

export const SOURCE_LABELS: Readonly<Record<SourceId, string>> = {
  github: 'GitHub',
  dash: 'Dash',
  sessions: 'Branches',
  calendar: 'Calendar',
  mail: 'Mail',
  tasks: 'Tasks',
  notes: 'Notes',
  meetings: 'Meetings',
  discord: 'Discord',
  mcp: 'Connected tools',
  chats: 'Conversations',
}

/** What a signal is about, which decides how it ranks. */
export type SignalKind =
  /** Somebody asked for my review. */
  | 'review'
  /** My own open pull request. */
  | 'pull-request'
  /** An issue assigned to me. */
  | 'issue'
  /** A Dash task. */
  | 'dash-task'
  /** A branch I worked on lately that has no pull request. */
  | 'branch'
  /** A calendar invite I have not answered. */
  | 'invite'
  /** A task file. */
  | 'task'
  /** An open checkbox in a note. */
  | 'checkbox'
  /** An action point in a meeting's minutes. */
  | 'action-point'
  /** Text a person wrote (a mail, a message, a meeting), which triage reads. */
  | 'message'
  /** Something a connected tool reported (`holi radar report`). */
  | 'external'
  /** Something I wait for from somebody: a mail I sent that has no answer,
   *  or what a message says somebody will do for me. */
  | 'follow-up'
  /** A conversation with a coding agent whose next step is known
   *  (`progress.ts`), on no branch another source reports. */
  | 'conversation'

export type Urgency = 'low' | 'medium' | 'high' | 'urgent'

/** A Dash task's state, as `dashctl` says it. */
export type DashState = 'idle' | 'working' | 'waiting' | 'error' | 'stopped' | 'needs-trust'

/** The Dash task Radar started for an item, and when. */
export interface DashLink {
  task: string
  at: string
  /** When Radar closed the item because the task was archived in Dash: once,
   *  so an item the person brings back stays back. */
  closed?: string
}

export interface Signal {
  /** Stable across sweeps: `<source>:<the source's own id>`. */
  id: string
  source: SourceId
  kind: SignalKind
  title: string
  /** Where it lives: a web address, or a vault path (`path`). */
  url?: string
  /** A vault path, opened in Holi. */
  path?: string
  /** ISO: when it last changed, which is how old it is. */
  at: string
  /** ISO date or instant it is due. */
  due?: string
  /** Who it comes from, or who waits for it. */
  who?: string
  /** A person is held up until I act. */
  blocking?: boolean
  /** My own work has stopped and needs me (CI failing, an agent waiting). */
  stuck?: boolean
  /** I did my part and wait for somebody else. */
  waiting?: boolean
  urgency?: Urgency
  /** How long it takes, in minutes, when known. */
  minutes?: number
  /** One line: what state it is in. */
  detail?: string
  /** Changes whenever something new happens to it: a done or a verdict
   *  holds for this version only. */
  version: string
  /** The text triage reads, for a `message`. Kept until triage has read
   *  this version, then dropped from the state. */
  text?: string
  /** How its text was read, when a source has changed that (mail: `2`, only
   *  what came after the person last wrote, without quoted history): a
   *  verdict from an older reading is read again, its version unchanged, so
   *  what the person closed stays closed. */
  read?: number
  /** A repository (`owner/name`) and branch the work is on, so a branch and
   *  the pull request made from it are one item. */
  repo?: string
  branch?: string
  /** A Dash task's state, for the item it was started for. */
  dashState?: DashState
  /** The next step a conversation about it says, and whose (`progress.ts`). */
  next?: string
  /** Clues to its project and person (`projects.ts`): a sender's address,
   *  a Discord channel. */
  email?: string
  channel?: string
  /** The ids of the items it cannot move before (`rank.ts`, After): its
   *  source said so, as a conversation does of what it waits on. */
  after?: string[]
}

/** What one item a person wrote asks of me, as triage read it. */
export interface Ask {
  title: string
  due?: string
  who?: string
  minutes?: number
  urgent?: boolean
}

/** Triage's reading of one version of a `message`: what it asks of me,
 *  if anything, and why not when nothing. */
export interface Verdict {
  version: string
  /** The signal's `read` it was given. */
  read?: number
  asks: Ask[]
  /** What it says somebody will do for me: each a follow-up. */
  owed?: Ask[]
  /** Why it asks nothing, for the set-aside list. */
  reason?: string
  at: string
}

/** What the person said about an item. */
export interface Override {
  /** Done for this version: back when something new happens there. */
  doneVersion?: string
  /** Hidden until this ISO instant. */
  snoozedUntil?: string
  /** Never again, whatever happens there. */
  dropped?: true
  /** First in Now, until unpinned. */
  pinned?: true
  /** Hidden until this happens, rather than until a time: listed as waiting
   *  on it, and back when it does (`rank.ts`) or when the person wakes it. */
  waitFor?: WaitFor
  /** What woke a snooze that waited for something, once Radar saw it
   *  happen: kept, so it stays awake when that goes again. */
  woke?: { at: string; by: string }
  at: string
}

/** What a snooze waits for in place of a time: another item to close, a
 *  person to write, or an event only the person can say happened. */
export type WaitFor = { item: string } | { person: string } | { event: string }

/** The person's correction of what Radar derived about an item: whose turn
 *  it is (`me`, or a name) and its next step. It holds for the version of
 *  the item it was made on, so something new there outranks it again. */
export interface Correction {
  ball?: string
  next?: string
  version: string
  at: string
}

/** How each source fared on its last sweep. */
export interface SourceHealth {
  /** ISO: the last sweep that worked. */
  ok?: string
  /** ISO: the last sweep tried. */
  tried?: string
  /** Why the last sweep failed, in words. */
  error?: string
  /** Not set up on this machine (no Dash, Google not connected): not a
   *  failure, and never stale. */
  off?: string
}

/** A moment I was at work on something: a prompt I gave Claude Code in a
 *  repository or folder (`k`), at `t` (ms). */
export interface AttentionEvent {
  t: number
  k: string
}

/** A meeting I was in, for the week's time. */
export interface PastMeeting {
  title: string
  start: string
  end: string
}

/** A stretch of focused work the person started. */
export interface Focus {
  /** The item it is on, when it began from one. */
  itemId?: string
  title: string
  project?: string
  started: string
  /** When it ends by itself: the person's choice, or the next meeting. */
  until: string
}

export type FocusOutcome = 'done' | 'continue' | 'blocked' | 'stopped'

interface FocusRecord {
  title: string
  project?: string
  start: string
  end: string
  outcome: FocusOutcome
}

/** The items the person chose for a day. */
export interface DayPlan {
  date: string
  ids: string[]
}

/** An item that went: its source stopped reporting it, or the person said
 *  done. The week's count of what got finished. */
export interface Closed {
  id: string
  title: string
  source: SourceId
  at: string
  project?: string
  /** The person closed it (Done, or yes to a suggestion), so it can be
   *  brought back; else its source stopped reporting it. */
  byPerson?: true
  /** Radar closed it itself, as later work settled it (the tidy-up), so it
   *  can be brought back too. */
  byRadar?: true
  /** Why, when a suggestion or later work closed it. */
  reason?: string
  /** The open item the same work goes on as, when later work settled it. */
  into?: string
  /** The Dash task still open on merged work's branch that Radar did not
   *  archive, as the person ran it themselves: closing it is theirs. */
  task?: string
}

/** Something the curator suggests that waits for the person's yes. `key` is
 *  stable, so a suggestion declined is not made again. */
export type Proposal =
  | {
      kind: 'close'
      /** `close:<item id>@<version>` */
      key: string
      id: string
      version: string
      title: string
      source: SourceId
      reason: string
      at: string
    }
  | {
      kind: 'project'
      /** `project:<name, lower case>` */
      key: string
      name: string
      repos: string[]
      mail: string[]
      keywords: string[]
      reason: string
      at: string
    }
  | {
      kind: 'case'
      /** `case:<its file's path>` */
      key: string
      title: string
      project?: string
      items: { id: string; title: string }[]
      steps: string[]
      summary: string
      reason: string
      at: string
    }

/** What the curator keeps between runs. */
interface Curation {
  /** When its last run answered. */
  at?: string
  /** The project of each item the projects file does not place, by item id. */
  assign: Record<string, string>
  proposals: Proposal[]
  /** Keys of suggestions the person said no to. */
  declined: string[]
  /** The items each item cannot move before, by item id, as the curator
   *  strung them together (`rank.ts`, After). */
  after: Record<string, string[]>
  /** The cases among them, with their items: the same work suggested again
   *  under another title is still what they said no to. */
  declinedCases: DeclinedCase[]
}

/** A suggested case the person said no to. */
export interface DeclinedCase {
  title: string
  /** Its items' ids. */
  items: string[]
}

/** The next meeting I am in, for what fits before it. */
export interface NextMeeting {
  title: string
  start: string
  url?: string
}

/** Everything Radar keeps for a vault on this machine. */
export interface RadarState {
  signals: Partial<Record<SourceId, Signal[]>>
  health: Partial<Record<SourceId, SourceHealth>>
  cursors: Partial<Record<SourceId, string>>
  verdicts: Record<string, Verdict>
  /** Tries per signal version that triage did not answer. */
  triageTries: Record<string, number>
  overrides: Record<string, Override>
  nextMeeting: NextMeeting | null
  /** The local date (`YYYY-MM-DD`) the morning notice last went out. */
  morningSent?: string
  /** The last eight days of attention, oldest first. */
  attention: AttentionEvent[]
  /** How far each transcript was read, by file. */
  attentionRead: Record<string, number>
  /** The meetings of the last week I was in. */
  meetings: PastMeeting[]
  focus: Focus | null
  focusLog: FocusRecord[]
  today: DayPlan | null
  closed: Closed[]
  curation: Curation
  /** The person's own placements, by item id, which beat the projects file
   *  and the curator; '' takes an item out of every project. */
  placed: Record<string, string>
  /** The person's own word on what an item waits for, by item id, which
   *  beats its source and the curator; none means it waits for nothing. */
  linked: Record<string, string[]>
  /** The Dash task Radar started for an item, by item id: the item shows
   *  the task's state, and the task is not an item of its own. */
  dashLinks: Record<string, DashLink>
  /** What each case's items were when the keeper last read it, by the
   *  case's path (`case-keeper.ts`): a case is read again when they change. */
  casePrints: Record<string, string>
  /** When the keeper last answered. */
  keptAt?: string
  /** The last reading of each conversation with a coding agent, by its
   *  session (`progress.ts`). */
  progress: Record<string, Progress>
  /** How far each transcript was read for progress, by file, in bytes. */
  progressRead: Record<string, number>
  /** What the person said as they closed items, newest first
   *  (`shared/done-log.ts`). */
  closeNotes: CloseNote[]
  /** The person's corrections, by item id (`radar.correct`). */
  corrections: Record<string, Correction>
  /** Questions Radar asked the person that are not answered yet. */
  asks: RadarAsk[]
  /** What Radar changed, oldest first, with how to undo it
   *  (`shared/receipts.ts`). */
  actions: Action[]
  /** The workflow step each item is at, by item id (`shared/workflow.ts`). */
  workflows: Record<string, WorkflowState>
}

export const EMPTY_STATE: RadarState = {
  signals: {},
  health: {},
  cursors: {},
  verdicts: {},
  triageTries: {},
  overrides: {},
  nextMeeting: null,
  attention: [],
  attentionRead: {},
  meetings: [],
  focus: null,
  focusLog: [],
  today: null,
  closed: [],
  curation: { assign: {}, after: {}, proposals: [], declined: [], declinedCases: [] },
  placed: {},
  linked: {},
  dashLinks: {},
  casePrints: {},
  progress: {},
  progressRead: {},
  closeNotes: [],
  corrections: {},
  asks: [],
  actions: [],
  workflows: {},
}

/** A short, stable hash of text, for a signal's id or version. FNV-1a, so it
 *  is the same in main and the renderer with no crypto. */
export function shortHash(text: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(16).padStart(8, '0')
}

const DEFAULT_BRANCHES = new Set(['main', 'master', 'develop', 'trunk', 'HEAD', ''])

/** Whether a branch is a repository's default, or none: many pieces of work
 *  share it, so it names none of them. */
export const isDefaultBranch = (branch: string): boolean => DEFAULT_BRANCHES.has(branch)

/** Whether triage has to read this signal before it is an item. */
/** The id of the signal an item comes from: an ask's is its message's. */
export const signalIdOf = (itemId: string): string => itemId.replace(/[#~]\d+$/, '')

export const needsTriage = (s: Signal): boolean => s.kind === 'message'
