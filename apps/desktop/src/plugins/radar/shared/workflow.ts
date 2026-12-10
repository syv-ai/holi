/**
 * Radar's workflows (docs/features/radar.md, Workflows): the steps a piece
 * of work goes through, which step each item is at, and what moves it on.
 * Radar moves an item forward itself when it sees the evidence (a Dash task
 * done, a review that passed, a pull request opened or merged), and starts
 * the steps that stay on this machine (the code review, the dev preview);
 * anything outward (opening a pull request, merging) waits for the person's
 * click. The person can always steer: a step or workflow they chose holds,
 * and evidence only moves on from there. One task's path is theirs to change
 * too: a step skipped, a step of their own put in (only they mark it done).
 * Work from no code source may get a workflow as Radar's guess, which starts
 * nothing until the person answers it.
 *
 * The capabilities (`main/capabilities.ts`): `radar.step` (steer, mark
 * tested, or change the path), `radar.workflow` (switch, or confirm a guess),
 * `radar.act` (do the step's action) and
 * `radar.where` (where the step happens; `radar.place` is taken: it moves an
 * item to a project).
 *
 * Pure and browser-safe: main keeps the state and gathers the evidence, the
 * renderer draws the step it is given (`Item.flow`).
 */
import { isDefaultBranch, shortHash, type SignalKind, type SourceId } from './signal'

/** The workflows Radar knows. More come in later phases. */
export type WorkflowId = 'code-change' | 'plain'

/** Every step any workflow has; code-change's, in order. */
export type StepId = 'build' | 'review' | 'test' | 'pr' | 'merge' | 'deploy'

/** A step the person put into one task's path themselves ("Estimate"):
 *  `x:` and a short id. */
export type ExtraStepId = `x:${string}`

/** Any step an item can be at: one of its workflow's, or one of its own. */
export type AnyStepId = StepId | ExtraStepId

/** A step the person put into one task's path: it sits immediately before
 *  `before`, and only the person marks it done. */
interface ExtraStep {
  id: ExtraStepId
  title: string
  before: StepId
  /** When the person marked it done. */
  done?: string
}

/** Who does a step: an agent, the person, the person deciding whether to
 *  go on (opening or merging a pull request), or the world (a deploy). */
type StepActor = 'agent' | 'you' | 'you-decide' | 'world'

/** Where a step happens. */
type PlaceKind = 'dash' | 'preview' | 'github' | 'deploy' | 'source'

interface StepDef {
  id: StepId
  title: string
  actor: StepActor
  place: PlaceKind
}

export interface WorkflowDef {
  id: WorkflowId
  title: string
  steps: readonly StepDef[]
}

export const WORKFLOWS: Readonly<Record<WorkflowId, WorkflowDef>> = {
  'code-change': {
    id: 'code-change',
    title: 'Code change',
    steps: [
      { id: 'build', title: 'Build', actor: 'agent', place: 'dash' },
      { id: 'review', title: 'Review', actor: 'agent', place: 'dash' },
      { id: 'test', title: 'Test', actor: 'you', place: 'preview' },
      // Opened from the Dash task, which has the branch.
      { id: 'pr', title: 'Pull request', actor: 'you-decide', place: 'dash' },
      { id: 'merge', title: 'Merge', actor: 'you-decide', place: 'github' },
      { id: 'deploy', title: 'Deploy', actor: 'world', place: 'deploy' },
    ],
  },
  // Work with no steps of its own: it looks as it always did.
  plain: { id: 'plain', title: 'Plain', steps: [] },
}

export const WORKFLOW_IDS: readonly WorkflowId[] = ['code-change', 'plain']

/** Stored per item in Radar's state. A plain workflow has no steps, so its
 *  `step` means nothing. */
export interface WorkflowState {
  workflow: WorkflowId
  step: AnyStepId
  /** Steps this one task passes over, by the person's word. Radar never
   *  performs a skipped step's action and never starts its internal work. */
  skipped?: StepId[]
  /** Steps the person put into this one task's path. Done by the person
   *  ("Mark done"); nothing automatic. */
  extra?: ExtraStep[]
  /** The workflow is Radar's guess, not yet confirmed by the person (a Send
   *  from Radar, a step change, or an explicit choice confirms it). */
  guessed?: boolean
  /** Radar starts nothing for this item by itself (no review brief, no
   *  preview) until the person's own hand moves it, sends it from Radar or
   *  clicks its step's action. Set when the chat moved it onto Review or put
   *  Review back in its path (a review is a message to an agent, so the
   *  person starts it), and when the person confirmed Radar's guess by
   *  choosing it (Yes), which asks for no more than a Send would. */
  held?: true
  /** Set when the person chose the step or workflow by hand: evidence may
   *  move it forward from there, never back before it. */
  steered?: { at: string }
  /** What Radar started itself for a step, so it is never started twice:
   *  e.g. `{ review: '<iso>' }`. `preview` is the dev preview started, `pr`
   *  the person's click on Open the PR, `deploy` the item closed as
   *  finished. */
  started?: Partial<Record<StepId | 'preview', string>>
  /** The Dash task what was started went to: one task is told a brief once,
   *  whichever of the items on it got there first. */
  task?: string
  /** The pull request the Merge step follows, by number, from when the item
   *  came to it: only that one merged finishes the work. */
  pr?: number
  /** The step's outcome when it came back needing the person: review
   *  findings, a review that never reported, a pull request closed
   *  unmerged. */
  note?: { step: AnyStepId; text: string; at: string; ok: boolean }
  /** When Radar saw an agent at work on this step: a Dash task idle since
   *  has had its turn. A task idle from before the step began has not. */
  worked?: string
  history: { step: AnyStepId; at: string; by: 'radar' | 'you' }[]
}

/** A Dash task's state as evidence: Dash's own, or `starting` until Dash
 *  lists the task. */
type EvidenceDashState =
  'working' | 'starting' | 'idle' | 'waiting' | 'stopped' | 'error' | 'needs-trust'

/** What Radar can observe about an item right now. */
export interface Evidence {
  dash?: {
    task: string
    state: EvidenceDashState
    archived?: boolean
    /** Radar started the task for this step's work and Dash was read
     *  since, so an idle task has had its turn rather than not begun. */
    worked?: boolean
    /** Whether its worktree holds work: commits not on the default branch,
     *  or uncommitted changes. Unknown when it could not be read. */
    changes?: boolean
    /** The work went to the task through Radar (Radar started it, or the
     *  person sent the item to it from Radar): only then may Radar tell it a
     *  review brief by itself. A session the person runs by hand is theirs. */
    sent?: boolean
    /** What it asks the person, when it waits and Dash says. */
    question?: string
  }
  pr?: {
    url: string
    number: number
    state: 'open' | 'merged' | 'closed'
    draft?: boolean
    reviewRequested?: boolean
    approved?: boolean
    changesRequested?: boolean
    checks?: 'passing' | 'failing' | 'pending'
    conflicting?: boolean
    /** Who opened it, and whether that is the person signed in: only their
     *  own is theirs to merge, and only their own merged finishes the work. */
    author?: string
    mine?: boolean
    /** The commit it was read at: a merge goes through only at this one. */
    headOid?: string
    /** Who merged it, once merged. */
    mergedBy?: string
  }
  /** The code review's result, once it reported. */
  review?: { ok: boolean; text: string; at: string }
  /** A Dash task on the pull request's own branch, found by it when the
   *  item has no Dash task of its own (`branchTaskOf`). Evidence for the
   *  preview at Pull request and Merge only: it never moves a step, starts
   *  nothing by itself, and is never archived with the item. */
  branchTask?: string
  /** The task's services that run (`dashctl services list`, those with a
   *  run command): the preview. At Pull request and Merge, those of the
   *  Dash task `previewTaskOf` names. `running`: Dash runs it; `live`:
   *  something answers on its port (Dash's probe). Never one for the
   *  other: a port that answers while Dash does not run the service is
   *  somebody else's. */
  services?: { label: string; port?: number; url?: string; running: boolean; live: boolean }[]
  /** The person said the preview is fine. */
  tested?: { at: string }
  /** The review's verdict could not be read from the task's terminal (a
   *  sleeping task has none): why, in words. Never a verdict. */
  unread?: string
}

/** Something the person can do at a step with one click (`radar.act`). */
export interface StepAction {
  id:
    | 'open-pr'
    | 'merge'
    | 'tested'
    | 'start-review'
    | 'review-again'
    | 'start-preview'
    | 'request-review'
    | 'done-step'
    /** Nothing follows the step: the item is closed as finished, the
     *  ordinary close (`radar.done`). */
    | 'close'
  label: string
}

/** Where a step happens, named for the person. */
interface Place {
  kind: PlaceKind
  label: string
}

/** Where `radar.where` says to go: a Dash task, a web address (the preview,
 *  the pull request), or wherever the item lives. */
export type PlaceTarget =
  { kind: 'dash'; task: string } | { kind: 'url'; url: string } | { kind: 'source' }

/** Whose turn a step is. */
type Ball = 'you' | 'agent' | 'world'

/** An item's step, as the renderer draws it: `Item.flow`. */
export interface FlowView {
  workflow: WorkflowId
  step: AnyStepId
  /** The step's title, so the renderer needs no table. */
  title: string
  /** Its place in the task's path, from 0, and how many steps there are. */
  index: number
  total: number
  /** The task's actual path, in order, for the step line: its own steps in
   *  place (`extra`), skipped ones left out. */
  steps: { id: AnyStepId; title: string; extra?: true }[]
  /** The workflow's steps this task passes over, by the person's word, in
   *  the workflow's order: what can be put back (`radar.step --unskip`). */
  skipped?: StepId[]
  /** The workflow is Radar's guess, for the person to confirm or change. */
  guessed?: boolean
  /** Nothing in the task's path follows this step: marking it tested,
   *  skipping or taking it out would be refused, and the way out is to
   *  close the item. */
  last?: true
  ball: Ball
  /** Why it is where it is, in words. */
  line: string
  action: StepAction | null
  place: Place | null
  note?: { step: AnyStepId; text: string; at: string; ok: boolean }
  /** Who put it on this step, and when: Radar on evidence, or the
   *  person's hand. */
  movedBy?: 'radar' | 'you'
  movedAt?: string
  /** The line says nothing the item's own reason does not ("Not started"):
   *  the card and the ranking keep the item's reason. */
  quiet?: true
  /** A second place, beside `place`, at Review, Pull request and Merge: the
   *  dev preview of the work's Dash task, when its services include a
   *  frontend (`radar.where` with `preview`). Where it is, in words. */
  preview?: { label: 'Open the preview'; running: boolean; where: string }
  /** At Review, the address of the pull request the work is in, when there
   *  is one: what the person looks the work over in when it has no
   *  preview. */
  pr?: string
}

/** What an item needs to say which workflow it follows. */
interface WorkItem {
  source: SourceId
  kind: SignalKind
  repo?: string
  branch?: string
}

/** Which workflow an item follows by default: a code change for GitHub's
 *  issues and pull requests, branches, Dash tasks in a worktree of their own,
 *  and conversations with a coding agent in a repository; anything else is
 *  plain. A Dash task on its repository's default branch (or with no branch)
 *  has no branch for a pull request to come from. */
export function workflowFor(item: WorkItem): WorkflowId {
  if (item.source === 'github' && ['issue', 'pull-request', 'review'].includes(item.kind)) {
    return 'code-change'
  }
  if (item.kind === 'dash-task') {
    return item.branch === undefined || item.branch === '' || isDefaultBranch(item.branch)
      ? 'plain'
      : 'code-change'
  }
  if (item.kind === 'branch') return 'code-change'
  if (item.kind === 'conversation' && item.repo !== undefined) return 'code-change'
  return 'plain'
}

/** The workflow state an item follows now: the stored one, unless Radar
 *  placed it there by default and the item follows another by default now
 *  (a rule that changed since). The person's own choice always stands, and
 *  so does Radar's guess until the person answers it. */
export function flowStateOf(
  item: WorkItem,
  stored: WorkflowState | undefined,
): WorkflowState | undefined {
  if (stored === undefined || stored.steered !== undefined || stored.guessed === true) {
    return stored
  }
  return workflowFor(item) === stored.workflow ? stored : undefined
}

/** Code work in words, English and Danish: whole words, any case. Words that
 *  as often mean something else are left out: Danish "ret" (quite; right),
 *  "kode" (a code, a password), and "pr." (per). */
const CODE_WORDS = new Set([
  'fix',
  'fixes',
  'bug',
  'bugs',
  'bugfix',
  'implement',
  'feature',
  'refactor',
  'deploy',
  'endpoint',
  'endpoints',
  'ui',
  'api',
  'frontend',
  'backend',
  'crash',
  'code',
  'repo',
  'migration',
  'fejl',
  'fejlen',
  'implementer',
  'implementere',
  'byg',
  'udvikl',
  'udvikle',
  'funktion',
  'funktionen',
])

/** A first word that is code work only as the title's first word, an
 *  imperative: "Ret rådgiveren, så den svarer én gang" (fix), never "det er
 *  ret vigtigt" (quite). */
const CODE_LEADS = new Set(['ret'])

/** A first word that makes it something other than code work, whatever it is
 *  about: a message to write, or somebody else's work to answer or review. */
const NOT_CODE_LEADS = new Set([
  'send',
  'reply',
  'respond',
  'answer',
  'svar',
  'besvar',
  'mail',
  'email',
  'e-mail',
  'review',
  'gennemgå',
  'anmeld',
])

/** A first word that does so only with `to` after it ("write to", "skriv til"). */
const MESSAGE_LEADS_TO: Readonly<Record<string, string>> = { write: 'to', skriv: 'til' }

/** A pull request, said so: "PR #12", "PR 12" (capitals, with its number),
 *  or "pull request". Lowercase "pr." is Danish for per. */
const saysPullRequest = (text: string): boolean =>
  /(?:^|[^\p{L}\p{N}])PR\s*#?\d+(?![\p{L}\p{N}])/u.test(text) || /\bpull[ -]requests?\b/i.test(text)

const wordsOf = (text: string): string[] =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}-]+/u)
    .map((w) => w.replace(/^-+|-+$/g, ''))
    .filter((w) => w !== '')

const hasCodeWord = (words: readonly string[]): boolean =>
  words.some((w) => w.split('-').some((part) => CODE_WORDS.has(part)) || CODE_WORDS.has(w))

/**
 * Whether a piece of work reads as code work: its title or description has a
 * code word (fix, bug, implement, endpoint, UI; fejl, implementer, byg,
 * udvikl, funktion …) as a whole word, or names a pull request ("PR #12",
 * "pull request"), or its title begins with "Ret" (fix); and its title does
 * not begin with something else to do (send, reply, answer, review, write to,
 * mail; svar, besvar, gennemgå, anmeld, skriv til).
 *
 * @public kept for its test, which holds the word rule.
 */
export function readsAsCode(title: string, description = ''): boolean {
  const lead = wordsOf(title)
  const first = lead[0]
  if (first === undefined) return false
  if (NOT_CODE_LEADS.has(first) || MESSAGE_LEADS_TO[first] === lead[1]) return false
  if (CODE_LEADS.has(first)) return true
  return (
    hasCodeWord([...lead, ...wordsOf(description)]) ||
    saysPullRequest(title) ||
    saysPullRequest(description)
  )
}

/** The kinds of work Radar may guess a workflow for: what comes from no
 *  code source (a vault task, a mail or meeting ask, a note), never what
 *  somebody owes the person or an invite. */
const GUESSED_SOURCES: readonly SourceId[] = [
  'tasks',
  'notes',
  'meetings',
  'mail',
  'discord',
  'mcp',
]
const UNGUESSED_KINDS: readonly SignalKind[] = ['follow-up', 'invite', 'conversation']

/** Where an item is a message somebody wrote: what it asks is judged by the
 *  ask's own title, never by the message's subject or text. */
const MESSAGE_SOURCES: readonly SourceId[] = ['mail', 'discord', 'mcp']

/**
 * Radar's guess at an item's workflow, when it follows none by default:
 * code change when it is not from GitHub, Dash or a coding conversation, its
 * Radar project maps to a Dash project (`dashProject`, which main knows) and
 * it reads as code work (`readsAsCode`); else none. A mail, a Discord message
 * or a tool's report is judged by its title alone, and a message triage has
 * not turned into an ask (its id has no `#n`, its title is the subject) is
 * not guessed at all. A guess is shown as one and starts nothing.
 */
export function guessWorkflow(
  item: WorkItem & { id: string; title: string; detail?: string },
  dashProject: boolean,
): WorkflowId | null {
  if (!dashProject || workflowFor(item) !== 'plain') return null
  if (!GUESSED_SOURCES.includes(item.source) || UNGUESSED_KINDS.includes(item.kind)) return null
  const message = MESSAGE_SOURCES.includes(item.source)
  if (message && item.kind === 'message' && !/#\d+$/.test(item.id)) return null
  return readsAsCode(item.title, message ? '' : item.detail) ? 'code-change' : null
}

/** A guessed workflow's state: at Build, the person's, nothing started. */
export function guessed(workflow: WorkflowId, now: number): WorkflowState {
  const step = stepsOf(workflow)[0]?.id ?? 'build'
  return {
    workflow,
    step,
    guessed: true,
    history:
      stepsOf(workflow).length === 0
        ? []
        : [{ step, at: new Date(now).toISOString(), by: 'radar' }],
  }
}

/** A pull request that stands for the work now: an open one. A merged or
 *  closed one on the same branch is old work, never evidence of this. */
const openPr = (ev: Evidence): Evidence['pr'] => (ev.pr?.state === 'open' ? ev.pr : undefined)

/** Whether the pull request seen is the one the Merge step follows. */
const followed = (state: WorkflowState, ev: Evidence): Evidence['pr'] =>
  ev.pr !== undefined && state.pr !== undefined && ev.pr.number === state.pr ? ev.pr : undefined

const stepsOf = (workflow: WorkflowId): readonly StepDef[] => WORKFLOWS[workflow].steps

/** Whether a step is one the person put into the task's path. */
export const isExtraStep = (id: string): id is ExtraStepId => id.startsWith('x:')

/** One place in a task's path: a workflow step (`at` itself), or one of
 *  the person's own, before `at`. */
interface PathEntry {
  id: AnyStepId
  title: string
  at: StepId
  extra?: ExtraStep
  skipped?: true
}

/** A task's whole path, in order: each of its workflow's steps with the
 *  person's own before it (in the order they were put in), the skipped ones
 *  marked. */
function fullPath(state: WorkflowState): PathEntry[] {
  const skipped = new Set(state.skipped ?? [])
  return stepsOf(state.workflow).flatMap((s): PathEntry[] => [
    ...(state.extra ?? [])
      .filter((x) => x.before === s.id)
      .map((x) => ({ id: x.id, title: x.title, at: s.id, extra: x })),
    {
      id: s.id,
      title: s.title,
      at: s.id,
      ...(skipped.has(s.id) ? { skipped: true as const } : {}),
    },
  ])
}

/** The task's actual path, as the step line draws it: its own steps in
 *  place, skipped ones left out.
 *  @public kept for its test. */
export function pathOf(state: WorkflowState): FlowView['steps'] {
  return fullPath(state)
    .filter((e) => e.skipped !== true)
    .map((e) => ({ id: e.id, title: e.title, ...(e.extra === undefined ? {} : { extra: true }) }))
}

/** A step anything can move onto: not skipped, and not one of the person's
 *  own they marked done. */
const live = (e: PathEntry): boolean => e.skipped !== true && e.extra?.done === undefined

/** The step after `from` that the work moves on to, or none at the end. */
function nextLive(state: WorkflowState, from: AnyStepId): AnyStepId | undefined {
  const full = fullPath(state)
  const here = full.findIndex((e) => e.id === from)
  return here < 0 ? undefined : full.slice(here + 1).find(live)?.id
}

/** A step's title, the person's own steps' included. */
export function stepTitleOf(state: WorkflowState, id: AnyStepId = state.step): string {
  return fullPath(state).find((e) => e.id === id)?.title ?? id
}

/** The workflow step a step of the task's path is, or sits before. */
const anchorOf = (state: WorkflowState, id: AnyStepId): StepId | undefined =>
  fullPath(state).find((e) => e.id === id)?.at

/** Whether the person skipped `step` for this task. */
const skips = (state: WorkflowState, step: StepId): boolean =>
  state.skipped?.includes(step) === true

/** Where an item starts: at Merge when it is a pull request (one of mine,
 *  or a review asked of me) or an open pull request stands for it already
 *  (opened elsewhere), else at the first step. Only an open pull request
 *  counts: a merged or closed one on the branch is old work. */
export function initial(
  workflow: WorkflowId,
  evidence: Evidence,
  now: number,
  kind?: SignalKind,
): WorkflowState {
  const steps = stepsOf(workflow)
  const open = openPr(evidence)
  const isPr = kind === 'pull-request' || kind === 'review'
  const step: StepId =
    workflow === 'code-change' && (open !== undefined || isPr) ? 'merge' : (steps[0]?.id ?? 'build')
  return {
    workflow,
    step,
    ...(step === 'merge' && open !== undefined ? { pr: open.number } : {}),
    history: steps.length === 0 ? [] : [{ step, at: new Date(now).toISOString(), by: 'radar' }],
  }
}

/** How long a review, or a pull request asked for, may stay silent, its
 *  task no longer working, before the ball comes back to the person.
 *  @public kept for its test. */
export const REVIEW_SILENT_MS = 30 * 60_000

/** What a Dash task asks of the person, in words, or null. A task that
 *  waits with nothing to say waits on a permission prompt. */
function dashAsks(dash: Evidence['dash']): string | null {
  if (dash === undefined) return null
  if (dash.state === 'waiting') {
    return dash.question === undefined
      ? 'Its Dash task waits for your permission'
      : `Its Dash task asks: ${dash.question}`
  }
  if (dash.state === 'error') return 'Its Dash task stopped on an error'
  if (dash.state === 'needs-trust') return 'Its Dash task needs you to trust the folder'
  return null
}

/** Whether Build's agent has had its turn: seen at work on the step (or
 *  started for it by Radar), now idle or stopped, and its worktree not known
 *  to be empty. */
const turnedOver = (state: WorkflowState, d: Evidence['dash']): boolean =>
  d !== undefined &&
  (d.worked === true || state.worked !== undefined) &&
  (d.state === 'idle' || d.state === 'stopped') &&
  d.changes !== false

const atWork = (dash: Evidence['dash']): boolean =>
  dash !== undefined && (dash.state === 'working' || dash.state === 'starting')

/** Whether the task has finished its turn and asks nothing: only then is a
 *  silence a silence, and a verdict in its terminal its last word. */
const atRest = (dash: Evidence['dash']): boolean =>
  dash !== undefined && (dash.state === 'idle' || dash.state === 'stopped')

/** Whether Radar may start the review itself: the work went to the task
 *  through Radar, the task is at rest and holds changes (unknown is no).
 *  Otherwise the person starts it (Start the review). */
const autoReview = (dash: Evidence['dash']): boolean =>
  dash !== undefined &&
  dash.archived !== true &&
  dash.sent === true &&
  dash.changes === true &&
  atRest(dash)

/** Whether the task has a preview to test: a service that runs. Unknown
 *  (undefined) while its services were not read. */
const hasPreview = (ev: Evidence): boolean | undefined =>
  ev.services === undefined ? undefined : ev.services.length > 0

type Service = NonNullable<Evidence['services']>[number]

/** The service a person tests in by its label: the frontend. */
export function frontendOf(ev: Evidence): Service | undefined {
  return (ev.services ?? []).find((s) => /front|web|ui|client|app|site/i.test(s.label))
}

/** The service a person tests in: the frontend, else the first that runs. */
export function previewOf(ev: Evidence): Service | undefined {
  return frontendOf(ev) ?? ev.services?.[0]
}

/** The services the preview needs running behind it, by their label: a
 *  backend, an API, a server. Only those with a run command are services
 *  at all, so a database Dash cannot start is never among them. */
export function backendsOf(ev: Evidence, preview: Service): Service[] {
  return (ev.services ?? []).filter((s) => s !== preview && /back|api|server/i.test(s.label))
}

/** The Dash task whose preview is offered: the item's own, unless archived,
 *  else the one found on its pull request's branch. */
export function previewTaskOf(ev: Evidence): string | undefined {
  return ev.dash !== undefined && ev.dash.archived !== true ? ev.dash.task : ev.branchTask
}

/** A Dash task as the branch lookup sees it. */
export interface BranchCandidate {
  task: string
  branch?: string
  repo?: string
  archived?: boolean
}

/**
 * The Dash task on a pull request's own branch, for its preview: one in the
 * same repository (both known), on exactly its head branch, which is not a
 * default branch, and not archived. Only for a pull request or a review of
 * one; the first listed when Dash has more than one there.
 */
export function branchTaskOf(
  item: { kind: SignalKind; repo?: string; branch?: string },
  tasks: readonly BranchCandidate[],
): string | undefined {
  if (item.kind !== 'pull-request' && item.kind !== 'review') return undefined
  const { repo, branch } = item
  if (repo === undefined || branch === undefined || branch === '' || isDefaultBranch(branch)) {
    return undefined
  }
  return tasks.find(
    (t) =>
      t.archived !== true &&
      t.branch === branch &&
      t.repo !== undefined &&
      t.repo.toLowerCase() === repo.toLowerCase(),
  )?.task
}

/** Where a service is, in words: its address, its port, else its name. */
const whereOf = (s: Service): string =>
  s.url ?? (s.port === undefined ? s.label : `localhost:${s.port}`)

/** The preview offered beside the step's place, at Review, Pull request and
 *  Merge: only with a Dash task to run it and a frontend among its services.
 *  At Review it is what the person looks the work over in. Offered is not
 *  started: the person's click starts it. */
function previewAt(step: StepId, ev: Evidence): FlowView['preview'] {
  if (step !== 'review' && step !== 'pr' && step !== 'merge') return undefined
  if (previewTaskOf(ev) === undefined) return undefined
  const front = frontendOf(ev)
  if (front === undefined) return undefined
  return { label: 'Open the preview', running: front.running, where: whereOf(front) }
}

/** Whether the person put the item on its step by hand: steered there,
 *  not come there by marking a step of their own done. */
const steeredHere = (state: WorkflowState): boolean => {
  const last = state.history.at(-1)
  return last?.by === 'you' && state.steered?.at === last.at
}

/** The verdict marker a review ends with, and the nonce that ties it to
 *  one review: the time it was started, hashed. */
const REVIEW_MARKER = 'RADAR-REVIEW'

export const reviewNonce = (state: WorkflowState): string | null =>
  state.started?.review === undefined ? null : shortHash(state.started.review).slice(0, 6)

/** What a Dash task is told to review the work on its branch. The format
 *  line names the verdict in angle brackets, so the brief itself, echoed
 *  in the task's terminal, is never read as a verdict. */
export function reviewBrief(nonce: string): string {
  return [
    'Review the work on this branch before a person tests it: run the /conventions review on the diff against the base branch, fix what it finds, and commit the fixes following the repository’s commit rules. Push nothing and open no pull request.',
    '',
    `When you are done, end your reply with this one line: ${REVIEW_MARKER} ${nonce}: <verdict> — <one-line summary>`,
    'where the verdict is the word pass when the work is ready for a person to test, or the word fail when something is left that needs the person (say what).',
  ].join('\n')
}

/** The review's verdict in what its Dash task wrote, the last one with this
 *  nonce; null while it has not reported. */
export function readVerdict(text: string, nonce: string): { ok: boolean; text: string } | null {
  const marker = new RegExp(
    `${REVIEW_MARKER}\\s+${nonce}\\s*:[\\s*_\`]*(pass|fail)\\b[\\s*_\`]*(?:[—–:-]+)?(.*)$`,
    'gim',
  )
  let last: RegExpExecArray | null = null
  for (let m = marker.exec(text); m !== null; m = marker.exec(text)) last = m
  if (last === null) return null
  const summary = (last[2] ?? '')
    .replace(/[*_`]+/g, '')
    .trim()
    .slice(0, 300)
  const ok = last[1]!.toLowerCase() === 'pass'
  return { ok, text: summary === '' ? (ok ? 'The review passed' : 'The review failed') : summary }
}

/** What a Dash task is told when the person clicks Open the PR. */
export const PR_BRIEF = [
  'The person asked, from Radar, to open the pull request for this work now.',
  'Push this branch and open a pull request with `gh pr create`, following the repository’s rules for commits and pull request titles (read AGENTS.md or CONTRIBUTING.md when there is one). Merge nothing.',
  'Reply with the pull request’s address.',
].join('\n')

/** What `advance` decided: the new state, whether it changed, an internal
 *  step Radar should start now (once: `started` already says so), and
 *  whether the work is finished, to be closed. */
export interface Advanced {
  state: WorkflowState
  changed: boolean
  start?: 'review' | 'preview'
  done?: true
}

/** The state moved on to `step`, the last step's note done with. */
function moved(
  state: WorkflowState,
  step: AnyStepId,
  at: string,
  by: 'radar' | 'you',
): WorkflowState {
  const { note: _done, worked: _was, ...rest } = state
  return { ...rest, step, history: [...state.history, { step, at, by }] }
}

/** On to the step after this one, or null when none follows. */
function onward(state: WorkflowState, at: string, by: 'radar' | 'you'): WorkflowState | null {
  const next = nextLive(state, state.step)
  return next === undefined ? null : moved(state, next, at, by)
}

const startedAt = (state: WorkflowState, step: StepId | 'preview', at: string): WorkflowState => ({
  ...state,
  started: { ...state.started, [step]: at },
})

/** The step came back to the person with `text`: once per text. */
function noted(state: WorkflowState, text: string, at: string): Advanced {
  if (state.note?.step === state.step && state.note.text === text) {
    return { state, changed: false }
  }
  return { state: { ...state, note: { step: state.step, text, at, ok: false } }, changed: true }
}

/** The person marked the preview tested: on to the next step of its path
 *  (Pull request, unless skipped), by their hand, and no further; the state
 *  itself when nothing follows. What follows is the next pass's, so anything it starts or
 *  finishes is carried out there. */
export function markTested(state: WorkflowState, now: number): WorkflowState {
  const { guessed: _confirmed, ...rest } = state
  return onward(rest, new Date(now).toISOString(), 'you') ?? state
}

/** The followed pull request merged, and the person's own: the work is
 *  finished, closed once (the close marked started before it is made). */
function finished(state: WorkflowState, ev: Evidence, at: string): Advanced | null {
  const pr = followed(state, ev)
  return pr?.state === 'merged' && pr.mine === true && state.started?.deploy === undefined
    ? { state: startedAt(state, 'deploy', at), changed: true, done: true }
    : null
}

/** Placed at a step before its pull request was read: it follows the first
 *  open one seen, by number, and only that one finishes the work. */
function follows(state: WorkflowState, ev: Evidence): Advanced | null {
  if (state.pr !== undefined) return null
  const open = openPr(ev)
  return open === undefined ? null : { state: { ...state, pr: open.number }, changed: true }
}

/**
 * One step of the evidence rules, from the step the item is at: a step
 * completed moves to the next one of the task's path (skipped steps passed
 * over), an internal step not yet started is started, a step that came back
 * to the person gets its note. Never backwards, never past a step of the
 * person's own (only they mark it done), and a step of the person's own
 * completes only by its own evidence.
 */
function stepOnce(state: WorkflowState, ev: Evidence, now: number): Advanced {
  const at = new Date(now).toISOString()
  const same: Advanced = { state, changed: false }
  if (state.workflow !== 'code-change') return same
  const here = fullPath(state).find((e) => e.id === state.step)
  // A step skipped since the item came to it: on to the next one.
  if (here !== undefined && here.skipped === true) {
    const on = onward(state, at, 'radar')
    return on === null ? same : { state: on, changed: true }
  }
  // The person's own step: theirs to mark done, whatever evidence says.
  if (isExtraStep(state.step)) return same
  const on = (by: 'radar' | 'you' = 'radar'): Advanced => {
    const next = onward(state, at, by)
    return next === null ? same : { state: next, changed: true }
  }
  switch (state.step) {
    case 'build': {
      const d = ev.dash
      const turnOver = turnedOver(state, d)
      // A pull request counts only while open, and not when the person put
      // the item back on Build by hand: the one there is what they undo.
      const pr = steeredHere(state) ? undefined : openPr(ev)
      if (pr !== undefined || turnOver) return on()
      return atWork(d) && state.worked === undefined
        ? { state: { ...state, worked: at }, changed: true }
        : same
    }
    case 'review': {
      const d = ev.dash
      const nonce = reviewNonce(state)
      // A verdict counts once the task has finished its turn: one written
      // mid-turn may yet be followed by more work.
      const verdict = nonce === null || !atRest(d) ? undefined : ev.review
      if (verdict !== undefined) {
        if (verdict.ok) return on()
        return noted(state, verdict.text, at)
      }
      if (state.started?.review === undefined) {
        // Held: the person starts it (Start the review).
        if (!autoReview(d) || state.held === true) return same
        return { state: startedAt(state, 'review', at), changed: true, start: 'review' }
      }
      // The preview for Test, early: not when the person skipped Test.
      if (
        hasPreview(ev) === true &&
        state.started.preview === undefined &&
        d !== undefined &&
        !skips(state, 'test') &&
        state.held !== true
      ) {
        return { state: startedAt(state, 'preview', at), changed: true, start: 'preview' }
      }
      // Silent: started long ago, and the task at rest since (one that waits
      // for a permission or an answer is not silent: it asks).
      const silent =
        now - Date.parse(state.started.review) >= REVIEW_SILENT_MS &&
        atRest(d) &&
        state.note === undefined
      if (!silent) return same
      return noted(
        state,
        ev.unread === undefined
          ? 'The review gave no verdict: see what it said in Dash'
          : 'Radar could not read the review: open its Dash task to see it',
        at,
      )
    }
    case 'test': {
      if (ev.tested !== undefined) return on('you')
      const preview = hasPreview(ev)
      if (preview === false && !steeredHere(state)) return on()
      if (
        preview === true &&
        state.started?.preview === undefined &&
        ev.dash !== undefined &&
        state.held !== true
      ) {
        return { state: startedAt(state, 'preview', at), changed: true, start: 'preview' }
      }
      return same
    }
    case 'pr': {
      const pr = openPr(ev)
      if (pr !== undefined) {
        const next = onward(state, at, 'radar')
        if (next !== null) return { state: { ...next, pr: pr.number }, changed: true }
      }
      // The last step left (Merge and Deploy skipped): it follows the pull
      // request opened, and that one merged finishes the work.
      if (nextLive(state, 'pr') === undefined) {
        const end = follows(state, ev) ?? finished(state, ev, at)
        if (end !== null) return end
      }
      const asked = state.started?.pr
      const silent =
        asked !== undefined &&
        now - Date.parse(asked) >= REVIEW_SILENT_MS &&
        atRest(ev.dash) &&
        state.note === undefined
      return silent ? noted(state, 'No pull request yet: see what the task said in Dash', at) : same
    }
    case 'merge': {
      // Placed at Merge before its pull request was read: it follows the
      // first open one seen.
      const first = follows(state, ev)
      if (first !== null) return first
      if (state.pr === undefined) return same
      const pr = followed(state, ev)
      if (pr?.state === 'merged' && pr.mine === true) {
        // Deploy skipped, nothing after: finished here.
        return nextLive(state, 'merge') === undefined ? (finished(state, ev, at) ?? same) : on()
      }
      if (pr?.state === 'closed') return noted(state, 'Closed without merging', at)
      return same
    }
    case 'deploy':
      // Phase 1: deployed as soon as merged. Watching the deploy itself
      // (phase 2) replaces this rule; the step stays. Come here with Merge
      // skipped, it follows the first open pull request seen.
      return (skips(state, 'merge') ? follows(state, ev) : null) ?? finished(state, ev, at) ?? same
  }
}

/**
 * The evidence rules, applied until nothing more follows: the state moved
 * as far as the evidence takes it, with at most one internal step to start
 * (call again once it is started for the next one). A guessed workflow
 * does not move: nothing starts, closes or is told on Radar's guess.
 */
export function advance(state: WorkflowState, evidence: Evidence, now: number): Advanced {
  if (state.guessed === true) return { state, changed: false }
  let at = state
  let changed = false
  const most = fullPath(state).length + 2
  for (let n = 0; n < most; n++) {
    const r = stepOnce(at, evidence, now)
    at = r.state
    changed ||= r.changed
    if (r.start !== undefined || r.done === true || !r.changed) {
      return {
        state: at,
        changed,
        ...(r.start === undefined ? {} : { start: r.start }),
        ...(r.done === true ? { done: true as const } : {}),
      }
    }
  }
  return { state: at, changed }
}

/** Why the person's hand cannot go there, in words. */
export interface Refused {
  refused: string
}

export const isRefused = (r: WorkflowState | Refused): r is Refused => 'refused' in r

/**
 * The person's hand onto `step` of the task's path: it holds (`steered`),
 * and the guess, if it was one, is theirs now. What was started for the step
 * it lands on and every step after it is forgotten, so it is done again
 * from there with nothing old reused (a verdict goes by the review's start;
 * the pull request's number unless it lands past Pull request). The close
 * stays marked: finished work is never closed twice. A step of their own
 * landed on is not done any more.
 */
function landOn(state: WorkflowState, step: AnyStepId, at: string): WorkflowState {
  const steps = stepsOf(state.workflow)
  const index = steps.findIndex((s) => s.id === anchorOf(state, step))
  const { note: _note, worked: _worked, guessed: _guessed, started, pr, extra, ...rest } = state
  const later = new Set(steps.slice(Math.max(0, index)).map((s) => s.id))
  const kept = Object.fromEntries(
    Object.entries(started ?? {}).filter(
      ([k]) =>
        k === 'deploy' || (!later.has(k as StepId) && !(k === 'preview' && later.has('review'))),
    ),
  )
  const keepPr = pr !== undefined && !later.has('pr')
  const undone = extra?.map((x) => {
    if (x.id !== step || x.done === undefined) return x
    const { done: _done, ...open } = x
    return open
  })
  return {
    ...rest,
    step,
    steered: { at },
    ...(undone === undefined ? {} : { extra: undone }),
    ...(Object.keys(kept).length === 0 ? {} : { started: kept }),
    ...(keepPr ? { pr } : {}),
    history: [...state.history, { step, at, by: 'you' }],
  }
}

/** The state as the person's own, the guess (if it was one) confirmed. */
function confirmed(state: WorkflowState, at: string): WorkflowState {
  const { guessed: _guessed, ...rest } = state
  return { ...rest, steered: { at } }
}

/** A pause, not a step back: the item goes to a step of the person's own
 *  put in before the step it is at, by their hand (`steered`), and nothing
 *  is forgotten. What was started for the step it left (a review told, a
 *  preview started), its note and the pull request it follows stay, so
 *  coming back to it tells nobody anything twice. */
function paused(state: WorkflowState, step: ExtraStepId, at: string): WorkflowState {
  const { guessed: _guessed, ...rest } = state
  return { ...rest, step, steered: { at }, history: [...state.history, { step, at, by: 'you' }] }
}

/** On from a step of the person's own to `next`, by their hand but not
 *  steered there, so evidence held back meanwhile counts from there. The end
 *  of a pause: what was started stays started, and `next`'s own note and
 *  the agent's turn seen there (`worked`) are kept. */
function resumed(state: WorkflowState, next: AnyStepId, at: string): WorkflowState {
  const { guessed: _guessed, note, ...rest } = state
  return {
    ...rest,
    ...(note !== undefined && note.step === next ? { note } : {}),
    step: next,
    history: [...state.history, { step: next, at, by: 'you' }],
  }
}

/**
 * The person's hand: the next step, the one before, or one by name, of the
 * task's path. It holds (`steered`), and evidence moves on only from there.
 * Steering back onto a step does it again from there: back onto Review a new
 * review, with a new verdict to wait for; back to Build, the review, preview
 * and pull request all again. Next passes over the person's own steps they
 * marked done; back and a name land on one, and it is not done any more.
 * Only a move backwards forgets: steered forward (on from a step of their
 * own put in before the one it was at, say), what was started there stays
 * started, so nothing is told twice (`paused`).
 * The state itself when it cannot go there (a skipped step, or where it is).
 */
export function steer(
  state: WorkflowState,
  to: AnyStepId | 'next' | 'back',
  now: number,
): WorkflowState {
  const full = fullPath(state)
  const path = full.filter((e) => e.skipped !== true)
  if (path.length === 0) return state
  const here = path.findIndex((e) => e.id === state.step)
  const step =
    to === 'next'
      ? path.slice(here + 1).find(live)?.id
      : to === 'back'
        ? path[here - 1]?.id
        : path.find((e) => e.id === to)?.id
  if (step === undefined || step === state.step) return state
  const at = new Date(now).toISOString()
  const forward = full.findIndex((e) => e.id === step) > full.findIndex((e) => e.id === state.step)
  return forward ? ahead(state, step, at) : landOn(state, step, at)
}

/** The person's hand onto a step ahead of where the item is: it holds
 *  (`steered`), the guess is theirs, and what was started stays started,
 *  the step's own note with it. A step of their own landed on is not done
 *  any more. */
function ahead(state: WorkflowState, step: AnyStepId, at: string): WorkflowState {
  const { note, worked: _worked, guessed: _guessed, extra, ...rest } = state
  const undone = extra?.map((x) => {
    if (x.id !== step || x.done === undefined) return x
    const { done: _done, ...open } = x
    return open
  })
  return {
    ...rest,
    ...(note !== undefined && note.step === step ? { note } : {}),
    step,
    steered: { at },
    ...(undone === undefined ? {} : { extra: undone }),
    history: [...state.history, { step, at, by: 'you' }],
  }
}

/** A short id for a step of the person's own, from its title: unique in
 *  the task's path. */
function extraId(state: WorkflowState, title: string): ExtraStepId {
  const slug =
    title
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 24)
      .replace(/-+$/, '') || 'step'
  const taken = new Set((state.extra ?? []).map((x) => x.id))
  for (let n = 1; ; n++) {
    const id: ExtraStepId = n === 1 ? `x:${slug}` : `x:${slug}-${n}`
    if (!taken.has(id)) return id
  }
}

/** The workflow step the item is at, or sits before: where its path is. */
const positionOf = (state: WorkflowState): number =>
  stepsOf(state.workflow).findIndex((s) => s.id === anchorOf(state, state.step))

const orderOf = (state: WorkflowState, step: StepId): number =>
  stepsOf(state.workflow).findIndex((s) => s.id === step)

/**
 * The person passes over `step` for this one task: Radar never does its
 * action or starts its work. The step the item is at, skipped, moves it on
 * to the next one of its path, as steering there would. Never every step:
 * work with no steps is plain.
 */
export function skipStep(state: WorkflowState, step: StepId, now: number): WorkflowState | Refused {
  const steps = stepsOf(state.workflow)
  if (steps.length === 0) return { refused: 'it follows no workflow' }
  if (!steps.some((s) => s.id === step)) return { refused: `${step} is no step of its workflow` }
  if (skips(state, step)) return { refused: `${stepTitleOf(state, step)} is skipped already` }
  const skipped = [...(state.skipped ?? []), step]
  if (steps.every((s) => skipped.includes(s.id))) {
    return { refused: 'that would leave it no step: make it plain instead' }
  }
  const at = new Date(now).toISOString()
  const base: WorkflowState = { ...state, skipped }
  if (state.step !== step) return confirmed(base, at)
  const next = nextLive(base, step)
  if (next === undefined) {
    return {
      refused: `nothing comes after ${stepTitleOf(state, step)}: mark the item done instead`,
    }
  }
  return landOn(base, next, at)
}

/**
 * A skipped step back in the task's path. One the work is past already is
 * done again: the item goes back to it, as steering there would, so nothing
 * started before is reused.
 */
export function unskipStep(
  state: WorkflowState,
  step: StepId,
  now: number,
): WorkflowState | Refused {
  if (!skips(state, step)) return { refused: `${stepTitleOf(state, step)} is not skipped` }
  const at = new Date(now).toISOString()
  const left = (state.skipped ?? []).filter((s) => s !== step)
  const { skipped: _skipped, ...rest } = state
  const base: WorkflowState = left.length === 0 ? rest : { ...rest, skipped: left }
  return orderOf(state, step) < positionOf(state) ? landOn(base, step, at) : confirmed(base, at)
}

/** The longest title a step of the person's own has. */
const EXTRA_TITLE_LIMIT = 80

/**
 * A step of the person's own put into the task's path, titled `title`,
 * before `before`: by default before the step the item is at, and the item
 * goes to it, a pause rather than a step back (`paused`: what was started
 * stays started, so nothing is told twice when the work comes back to that
 * step). Before a later step it waits there; evidence never moves the item
 * past it. Never before a step the work is past.
 */
export function addStep(
  state: WorkflowState,
  title: string,
  before: StepId | undefined,
  now: number,
): WorkflowState | Refused {
  if (stepsOf(state.workflow).length === 0) return { refused: 'it follows no workflow' }
  const named = title.trim().replace(/\s+/g, ' ').slice(0, EXTRA_TITLE_LIMIT)
  if (named === '') return { refused: 'say what the step is' }
  const anchor = anchorOf(state, state.step)
  if (anchor === undefined) return { refused: 'its step is not in its path: look again' }
  const where = before ?? anchor
  if (orderOf(state, where) < 0) return { refused: `${where} is no step of its workflow` }
  if (orderOf(state, where) < orderOf(state, anchor)) {
    return {
      refused: `the work is past ${stepTitleOf(state, where)} already: add it before the step it is at, or a later one`,
    }
  }
  const step: ExtraStep = { id: extraId(state, named), title: named, before: where }
  const list = state.extra ?? []
  const at = new Date(now).toISOString()
  // Before the step it is at (by default, or named): the item goes to it.
  // At one of the person's own, the new one goes in just before that one.
  const here = before === undefined && isExtraStep(state.step) ? state.step : null
  const extra =
    here === null ? [...list, step] : list.flatMap((x) => (x.id === here ? [step, x] : [x]))
  const base: WorkflowState = { ...state, extra }
  const goes = before === undefined || (where === state.step && !isExtraStep(state.step))
  return goes ? paused(base, step.id, at) : confirmed(base, at)
}

/** The person's own step the item is at, marked done: on to the next step
 *  of its path, by their hand, but not steered there, so evidence held
 *  back meanwhile (a pull request opened) counts from there (`resumed`). */
export function doneStep(state: WorkflowState, now: number): WorkflowState | Refused {
  const x = isExtraStep(state.step) ? state.extra?.find((e) => e.id === state.step) : undefined
  if (x === undefined) return { refused: 'the step it is at is not one of your own' }
  if (x.done !== undefined) return { refused: `${x.title} is done already` }
  const at = new Date(now).toISOString()
  const { guessed: _guessed, ...rest } = state
  const marked: WorkflowState = {
    ...rest,
    extra: (state.extra ?? []).map((e) => (e.id === x.id ? { ...e, done: at } : e)),
  }
  const next = nextLive(marked, x.id)
  return next === undefined ? marked : resumed(marked, next, at)
}

/** A step of the person's own taken out of the task's path. The item at
 *  it goes on to the next step as marking it done would (`resumed`: by the
 *  person's hand, not steered there, nothing started forgotten). */
export function removeStep(state: WorkflowState, id: string, now: number): WorkflowState | Refused {
  const x = state.extra?.find((e) => e.id === id)
  if (x === undefined) return { refused: `it has no step of your own ${id}` }
  const at = new Date(now).toISOString()
  const left = (state.extra ?? []).filter((e) => e.id !== id)
  const { extra: _extra, ...rest } = state
  const base: WorkflowState = left.length === 0 ? rest : { ...rest, extra: left }
  if (state.step !== id) return confirmed(base, at)
  const next = nextLive(state, id)
  if (next === undefined) return { refused: `nothing comes after ${x.title}: mark it done instead` }
  return resumed(base, next, at)
}

/** Radar's guess taken as the person's, where the item is: a Send from
 *  Radar, or the same workflow chosen by hand. */
export function confirmGuess(state: WorkflowState, now: number): WorkflowState {
  return state.guessed === true ? confirmed(state, new Date(now).toISOString()) : state
}

/** The state with Radar free to start its steps by itself again: no hold. */
export function released(state: WorkflowState): WorkflowState {
  if (state.held !== true) return state
  const { held: _held, ...rest } = state
  return rest
}

/** Sent from Radar (the item linked to a Dash task): the person handed the
 *  work on, so a guess is theirs now and a hold is let go. */
export function handedOff(state: WorkflowState, now: number): WorkflowState {
  return released(confirmGuess(state, now))
}

/** Another workflow, chosen by hand: at its first step. */
export function switchWorkflow(workflow: WorkflowId, now: number): WorkflowState {
  const at = new Date(now).toISOString()
  const step = stepsOf(workflow)[0]?.id ?? 'build'
  return {
    workflow,
    step,
    steered: { at },
    history: stepsOf(workflow).length === 0 ? [] : [{ step, at, by: 'you' }],
  }
}

/** The pull request's state in words: its checks and its review. */
function prLine(pr: NonNullable<Evidence['pr']>): string {
  const checks =
    pr.checks === 'failing'
      ? 'checks failing'
      : pr.checks === 'pending'
        ? 'checks running'
        : pr.checks === 'passing'
          ? 'checks passing'
          : 'no checks'
  const review = pr.changesRequested
    ? 'changes requested'
    : pr.approved
      ? 'approved'
      : pr.reviewRequested
        ? 'review requested'
        : 'no review asked'
  return `#${pr.number}: ${checks} · ${review}`
}

interface StepNow {
  ball: Ball
  line: string
  action: StepAction | null
  /** Where it happens now: the step's own place, or none (the item's own
   *  Send, as before a Dash task exists). */
  place: PlaceKind | null
  /** The line says nothing the item's own reason does not. */
  quiet?: true
}

const ACTIONS = {
  openPr: { id: 'open-pr', label: 'Open the PR' },
  merge: { id: 'merge', label: 'Merge' },
  tested: { id: 'tested', label: 'Mark tested' },
  startReview: { id: 'start-review', label: 'Start the review' },
  reviewAgain: { id: 'review-again', label: 'Review again' },
  requestReview: { id: 'request-review', label: 'Request review' },
  doneStep: { id: 'done-step', label: 'Mark done' },
  close: { id: 'close', label: 'Done' },
} as const satisfies Record<string, StepAction>

/** A pull request merged that does not finish the work by itself (not the
 *  person's own): theirs to close, saying who merged it when GitHub says. */
const mergedElsewhere = (pr: NonNullable<Evidence['pr']>, place: PlaceKind): StepNow => ({
  ball: 'you',
  line: `${pr.mergedBy === undefined ? 'Merged' : `Merged by ${pr.mergedBy}`}: close it when done`,
  action: ACTIONS.close,
  place,
})

/** The pull request at Merge, whose turn it is and whether it can be merged
 *  now: never one of somebody else's, a review asked of me, a draft, one
 *  whose checks fail or still run, one with changes requested, or one that
 *  conflicts. */
function atMerge(kind: SignalKind, state: WorkflowState, ev: Evidence): StepNow {
  const note = state.note?.step === 'merge' ? state.note : undefined
  if (note !== undefined) return { ball: 'you', line: note.text, action: null, place: 'github' }
  const pr = state.pr === undefined ? openPr(ev) : followed(state, ev)
  if (pr === undefined) {
    return {
      ball: 'you',
      line: 'Its pull request is not read yet',
      action: null,
      place: kind === 'pull-request' || kind === 'review' ? 'github' : null,
    }
  }
  if (kind === 'review') {
    return {
      ball: 'you',
      line: `Review requested from you · ${prLine(pr)}`,
      action: null,
      place: 'github',
    }
  }
  if (pr.state === 'merged') {
    // Deploy skipped, nothing after Merge: one the person's own merged
    // finishes the work; anyone else's is theirs to close.
    return pr.mine !== true && nextLive(state, 'merge') === undefined
      ? mergedElsewhere(pr, 'github')
      : { ball: 'world', line: 'Merged', action: null, place: 'github' }
  }
  if (pr.mine !== true) {
    return {
      ball: 'world',
      line: `${pr.author === undefined ? 'Not yours' : `Opened by ${pr.author}`} · ${prLine(pr)}`,
      action: null,
      place: 'github',
    }
  }
  if (pr.draft === true) {
    return {
      ball: 'you',
      line: `A draft · ${prLine(pr)}: mark it ready`,
      action: ACTIONS.requestReview,
      place: 'github',
    }
  }
  if (pr.conflicting === true) {
    return {
      ball: 'you',
      line: `${prLine(pr)}: it has merge conflicts`,
      action: null,
      place: 'github',
    }
  }
  if (pr.checks === 'failing' || pr.changesRequested === true) {
    return { ball: 'you', line: prLine(pr), action: null, place: 'github' }
  }
  if (pr.checks === 'pending')
    return { ball: 'world', line: prLine(pr), action: null, place: 'github' }
  if (pr.reviewRequested === true && pr.approved !== true) {
    return { ball: 'world', line: prLine(pr), action: ACTIONS.merge, place: 'github' }
  }
  return {
    ball: 'you',
    line: `${prLine(pr)}: merge it, or ask for a review`,
    action: ACTIONS.merge,
    place: 'github',
  }
}

/** Whose turn the step is, why, what to do and where, from what is seen. */
function nowAt(item: { kind: SignalKind }, state: WorkflowState, ev: Evidence): StepNow {
  const d = ev.dash
  const asks = dashAsks(d)
  const note = state.note?.step === state.step ? state.note : undefined
  if (isExtraStep(state.step)) {
    // The person's own step: theirs, where the item's work is (its Dash
    // task, else where it lives), done by their word.
    const x = state.extra?.find((e) => e.id === state.step)
    const title = x?.title ?? state.step
    const place = d !== undefined && d.archived !== true ? 'dash' : 'source'
    return x?.done === undefined
      ? { ball: 'you', line: `${title} (your own step)`, action: ACTIONS.doneStep, place }
      : {
          ball: 'you',
          line: `${title} is done and nothing follows it: close the item when the work is finished`,
          action: ACTIONS.close,
          place,
        }
  }
  // Nothing in the path follows this step: moving on would be refused, so
  // once the step's work is done the way out is to close the item.
  const last = nextLive(state, state.step) === undefined
  switch (state.step) {
    case 'build':
      if (d === undefined)
        return {
          ball: 'you',
          line: 'Not started: Send starts it in Dash',
          action: null,
          place: null,
          quiet: true,
        }
      if (asks !== null) return { ball: 'you', line: asks, action: null, place: 'dash' }
      if (d.state === 'starting')
        return { ball: 'agent', line: 'Starting in Dash', action: null, place: 'dash' }
      if (d.state === 'working')
        return {
          ball: 'agent',
          line: 'An agent is building it in Dash',
          action: null,
          place: 'dash',
        }
      if (last && turnedOver(state, d)) {
        return {
          ball: 'you',
          line: 'Built, and nothing follows Build: close it when the work is finished',
          action: ACTIONS.close,
          place: 'dash',
        }
      }
      return {
        ball: 'you',
        line:
          d.changes === false
            ? 'Its Dash task is idle with no changes yet: tell it what to do'
            : 'Its Dash task is idle: tell it what to do',
        action: null,
        place: 'dash',
      }
    case 'review':
      // What the task asks first: a permission prompt is not a silence.
      if (asks !== null) return { ball: 'you', line: asks, action: null, place: 'dash' }
      if (note !== undefined) {
        return {
          ball: 'you',
          line: `Review: ${note.text}`,
          action: d === undefined || d.archived === true ? null : ACTIONS.reviewAgain,
          place: 'dash',
        }
      }
      if (d === undefined)
        return { ball: 'you', line: 'No Dash task to review it in', action: null, place: null }
      if (last && state.started?.review !== undefined && atRest(d) && ev.review?.ok === true) {
        return {
          ball: 'you',
          line: 'The review passed, and nothing follows Review: close it when the work is finished',
          action: ACTIONS.close,
          place: 'dash',
        }
      }
      if (state.started?.review !== undefined) {
        return {
          ball: 'agent',
          line: 'Reviewing with /conventions in Dash',
          action: null,
          place: 'dash',
        }
      }
      if (atWork(d)) {
        return {
          ball: 'agent',
          line: 'Its Dash task is still at work',
          action: null,
          place: 'dash',
        }
      }
      // Held (moved here from the chat, or a guess confirmed): the person
      // starts it, as for a session of theirs.
      if (autoReview(d) && state.held !== true) {
        return { ball: 'agent', line: 'The review starts in Dash', action: null, place: 'dash' }
      }
      return {
        ball: 'you',
        line:
          d.sent !== true
            ? 'Built in a Dash session of yours: start the review when it is ready'
            : d.changes === false
              ? 'No changes in its worktree to review yet'
              : 'Start the review when it is ready',
        action: d.archived === true ? null : ACTIONS.startReview,
        place: 'dash',
      }
    case 'test': {
      // The last step: tested, the work is finished, so it is closed rather
      // than marked tested (which would have nowhere to go).
      const then = last ? ', then close it: nothing follows Test' : ''
      const action = last ? ACTIONS.close : ACTIONS.tested
      const preview = previewOf(ev)
      if (preview === undefined) {
        return {
          ball: 'you',
          line: last ? `Test it${then}` : 'Test it, then mark it tested',
          action,
          place: d === undefined ? null : 'dash',
        }
      }
      const where = whereOf(preview)
      return {
        ball: 'you',
        line: `${preview.running ? `Test it at ${where}` : `Start the preview and test it at ${where}`}${then}`,
        action,
        place: 'preview',
      }
    }
    case 'pr': {
      if (asks !== null) return { ball: 'you', line: asks, action: null, place: 'dash' }
      // The last step left, Merge and Deploy skipped: its pull request is
      // open, and merged it finishes the work.
      // Merged or closed, it never falls back to Open the PR.
      const open = last ? followed(state, ev) : undefined
      if (open !== undefined && open.state === 'open') {
        return {
          ball: 'world',
          line: `${prLine(open)}: finished once it is merged`,
          action: null,
          place: 'github',
        }
      }
      if (open !== undefined && open.state === 'merged') {
        return open.mine === true
          ? { ball: 'world', line: 'Merged', action: null, place: 'github' }
          : mergedElsewhere(open, 'github')
      }
      if (open !== undefined && open.state === 'closed') {
        return {
          ball: 'you',
          line: `#${open.number} was closed without merging`,
          action: null,
          place: 'github',
        }
      }
      if (note !== undefined) {
        return {
          ball: 'you',
          line: note.text,
          action: d === undefined ? null : ACTIONS.openPr,
          place: 'dash',
        }
      }
      if (state.started?.pr !== undefined) {
        return {
          ball: 'agent',
          line: 'Opening the pull request in Dash',
          action: null,
          place: 'dash',
        }
      }
      return {
        ball: 'you',
        line: 'Reviewed and tested: open the pull request',
        action: d === undefined ? null : ACTIONS.openPr,
        place: d === undefined ? null : 'dash',
      }
    }
    case 'merge':
      return atMerge(item.kind, state, ev)
    case 'deploy':
      // Finished, but the close did not go through: the person's.
      if (note !== undefined) return { ball: 'you', line: note.text, action: null, place: 'github' }
      if (skips(state, 'merge')) {
        // Merge skipped: the pull request is merged outside Radar's step.
        const pr = followed(state, ev)
        if (pr === undefined) {
          return {
            ball: 'you',
            line: 'No pull request yet: it is finished once one is merged',
            action: null,
            place: null,
          }
        }
        if (pr.state !== 'merged') {
          return {
            ball: pr.state === 'closed' ? 'you' : 'world',
            line:
              pr.state === 'closed'
                ? `#${pr.number} was closed without merging`
                : `${prLine(pr)}: finished once it is merged`,
            action: null,
            place: 'github',
          }
        }
        // Merged, but not the person's own: it does not finish the work by
        // itself.
        if (pr.mine !== true) return mergedElsewhere(pr, 'github')
      }
      return {
        ball: 'world',
        line: 'Merged: deploying',
        action: null,
        place: ev.pr === undefined ? null : 'deploy',
      }
  }
}

const PLACE_LABELS: Readonly<Record<PlaceKind, string>> = {
  dash: 'Open in Dash',
  preview: 'Open the preview',
  github: 'Open on GitHub',
  deploy: 'See the deploy',
  source: 'Open it',
}

/** An item's step as the renderer draws it; null for plain work, or a
 *  step that is not in its path (skipped since: the next pass moves on). */
export function stepView(
  item: { kind: SignalKind },
  state: WorkflowState,
  evidence: Evidence,
): FlowView | null {
  const steps = pathOf(state)
  const index = steps.findIndex((s) => s.id === state.step)
  const step = steps[index]
  if (step === undefined) return null
  const at = nowAt(item, state, evidence)
  const note = state.note?.step === state.step ? state.note : undefined
  const moved = state.history.at(-1)
  const preview = isExtraStep(state.step) ? undefined : previewAt(state.step, evidence)
  const last = nextLive(state, state.step) === undefined
  const skippedSteps = stepsOf(state.workflow)
    .filter((s) => skips(state, s.id))
    .map((s) => s.id)
  return {
    workflow: state.workflow,
    step: step.id,
    title: step.title,
    index,
    total: steps.length,
    steps,
    ...(skippedSteps.length === 0 ? {} : { skipped: skippedSteps }),
    ...(state.guessed === true ? { guessed: true } : {}),
    ...(last ? { last: true as const } : {}),
    ball: at.ball,
    line: at.line,
    action: at.action,
    place: at.place === null ? null : { kind: at.place, label: PLACE_LABELS[at.place] },
    ...(note === undefined ? {} : { note }),
    ...(moved === undefined ? {} : { movedBy: moved.by, movedAt: moved.at }),
    ...(at.quiet === true ? { quiet: true as const } : {}),
    ...(preview === undefined ? {} : { preview }),
    ...(step.id === 'review' && evidence.pr !== undefined ? { pr: evidence.pr.url } : {}),
  }
}

/** An item's path in a few words, for a chat's brief: the step and how far
 *  along the task's path it is, its own steps, what is skipped, and whether
 *  the workflow is Radar's guess ("Review 2/6 · own: x:estimate · skipped:
 *  test · guessed"). Null for plain work. */
export function pathText(flow: FlowView | undefined): string | null {
  if (flow === undefined || flow.workflow === 'plain') return null
  const own = flow.steps.filter((s) => s.extra === true).map((s) => s.id)
  const skipped = flow.skipped ?? []
  return [
    `${flow.title} ${flow.index + 1}/${flow.total}`,
    ...(own.length === 0 ? [] : [`own: ${own.join(', ')}`]),
    ...(skipped.length === 0 ? [] : [`skipped: ${skipped.join(', ')}`]),
    ...(flow.guessed === true ? ['guessed'] : []),
  ].join(' · ')
}
