/**
 * Radar's workflows (docs/features/radar.md, Workflows): the steps a piece
 * of work goes through, which step each item is at, and what moves it on.
 * Radar moves an item forward itself when it sees the evidence (a Dash task
 * done, a review that passed, a pull request opened or merged), and starts
 * the steps that stay on this machine (the code review, the dev preview);
 * anything outward (opening a pull request, merging) waits for the person's
 * click. The person can always steer: a step or workflow they chose holds,
 * and evidence only moves on from there.
 *
 * The capabilities (`main/capabilities.ts`): `radar.step` (steer, or mark
 * tested), `radar.workflow` (switch), `radar.act` (do the step's action) and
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

/** Who does a step: an agent, the person, the person deciding whether to
 *  go on (opening or merging a pull request), or the world (a deploy). */
type StepActor = 'agent' | 'you' | 'you-decide' | 'world'

/** Where a step happens. */
export type PlaceKind = 'dash' | 'preview' | 'github' | 'deploy' | 'source'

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
  step: StepId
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
  note?: { step: StepId; text: string; at: string; ok: boolean }
  /** When Radar saw an agent at work on this step: a Dash task idle since
   *  has had its turn. A task idle from before the step began has not. */
  worked?: string
  history: { step: StepId; at: string; by: 'radar' | 'you' }[]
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
export type Ball = 'you' | 'agent' | 'world'

/** An item's step, as the renderer draws it: `Item.flow`. */
export interface FlowView {
  workflow: WorkflowId
  step: StepId
  /** The step's title, so the renderer needs no table. */
  title: string
  /** Its place in the workflow, from 0, and how many steps there are. */
  index: number
  total: number
  /** Every step's id and title, in order, for the step line. */
  steps: { id: StepId; title: string }[]
  ball: Ball
  /** Why it is where it is, in words. */
  line: string
  action: StepAction | null
  place: Place | null
  note?: { step: StepId; text: string; at: string; ok: boolean }
  /** Who put it on this step, and when: Radar on evidence, or the
   *  person's hand. */
  movedBy?: 'radar' | 'you'
  movedAt?: string
  /** The line says nothing the item's own reason does not ("Not started"):
   *  the card and the ranking keep the item's reason. */
  quiet?: true
  /** A second place, beside `place`, at Pull request and Merge: the dev
   *  preview of the work's Dash task, when its services include a frontend
   *  (`radar.where` with `preview`). Where it is, in words. */
  preview?: { label: 'Open the preview'; running: boolean; where: string }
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
 *  (a rule that changed since). The person's own choice always stands. */
export function flowStateOf(
  item: WorkItem,
  stored: WorkflowState | undefined,
): WorkflowState | undefined {
  if (stored === undefined || stored.steered !== undefined) return stored
  return workflowFor(item) === stored.workflow ? stored : undefined
}

/** A pull request that stands for the work now: an open one. A merged or
 *  closed one on the same branch is old work, never evidence of this. */
const openPr = (ev: Evidence): Evidence['pr'] => (ev.pr?.state === 'open' ? ev.pr : undefined)

/** Whether the pull request seen is the one the Merge step follows. */
const followed = (state: WorkflowState, ev: Evidence): Evidence['pr'] =>
  ev.pr !== undefined && state.pr !== undefined && ev.pr.number === state.pr ? ev.pr : undefined

const stepsOf = (workflow: WorkflowId): readonly StepDef[] => WORKFLOWS[workflow].steps

const indexOf = (state: WorkflowState): number =>
  stepsOf(state.workflow).findIndex((s) => s.id === state.step)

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
 *  task no longer working, before the ball comes back to the person. */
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

/** The preview offered beside the step's place, at Pull request and Merge:
 *  only with a Dash task to run it and a frontend among its services. */
function previewAt(step: StepId, ev: Evidence): FlowView['preview'] {
  if (step !== 'pr' && step !== 'merge') return undefined
  if (previewTaskOf(ev) === undefined) return undefined
  const front = frontendOf(ev)
  if (front === undefined) return undefined
  return { label: 'Open the preview', running: front.running, where: whereOf(front) }
}

/** Whether the person put the item on its step by hand. */
const steeredHere = (state: WorkflowState): boolean => state.history.at(-1)?.by === 'you'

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
function moved(state: WorkflowState, step: StepId, at: string, by: 'radar' | 'you'): WorkflowState {
  const { note: _done, worked: _was, ...rest } = state
  return { ...rest, step, history: [...state.history, { step, at, by }] }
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

/** The person marked the preview tested: on to Pull request, by their hand,
 *  and no further. What follows is the next pass's, so anything it starts or
 *  finishes is carried out there. */
export function markTested(state: WorkflowState, now: number): WorkflowState {
  return moved(state, 'pr', new Date(now).toISOString(), 'you')
}

/**
 * One step of the evidence rules, from the step the item is at: a step
 * completed moves to the next, an internal step not yet started is started,
 * a step that came back to the person gets its note. Never backwards, and a
 * step of the person's own completes only by its own evidence.
 */
function stepOnce(state: WorkflowState, ev: Evidence, now: number): Advanced {
  const at = new Date(now).toISOString()
  const same: Advanced = { state, changed: false }
  if (state.workflow !== 'code-change') return same
  switch (state.step) {
    case 'build': {
      const d = ev.dash
      const turnOver =
        d !== undefined &&
        (d.worked === true || state.worked !== undefined) &&
        (d.state === 'idle' || d.state === 'stopped') &&
        d.changes !== false
      // A pull request counts only while open, and not when the person put
      // the item back on Build by hand: the one there is what they undo.
      const pr = steeredHere(state) ? undefined : openPr(ev)
      if (pr !== undefined || turnOver) {
        return { state: moved(state, 'review', at, 'radar'), changed: true }
      }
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
        if (verdict.ok) return { state: moved(state, 'test', at, 'radar'), changed: true }
        return noted(state, verdict.text, at)
      }
      if (state.started?.review === undefined) {
        if (!autoReview(d)) return same
        return { state: startedAt(state, 'review', at), changed: true, start: 'review' }
      }
      if (hasPreview(ev) === true && state.started.preview === undefined && d !== undefined) {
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
      if (ev.tested !== undefined) return { state: moved(state, 'pr', at, 'you'), changed: true }
      const preview = hasPreview(ev)
      if (preview === false && !steeredHere(state)) {
        return { state: moved(state, 'pr', at, 'radar'), changed: true }
      }
      if (preview === true && state.started?.preview === undefined && ev.dash !== undefined) {
        return { state: startedAt(state, 'preview', at), changed: true, start: 'preview' }
      }
      return same
    }
    case 'pr': {
      const pr = openPr(ev)
      if (pr !== undefined) {
        return { state: { ...moved(state, 'merge', at, 'radar'), pr: pr.number }, changed: true }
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
      if (state.pr === undefined) {
        const open = openPr(ev)
        return open === undefined ? same : { state: { ...state, pr: open.number }, changed: true }
      }
      const pr = followed(state, ev)
      if (pr?.state === 'merged' && pr.mine === true) {
        return { state: moved(state, 'deploy', at, 'radar'), changed: true }
      }
      if (pr?.state === 'closed') return noted(state, 'Closed without merging', at)
      return same
    }
    case 'deploy': {
      // Phase 1: deployed as soon as merged. Watching the deploy itself
      // (phase 2) replaces this rule; the step stays. Finished once: the
      // close is marked started before it is made.
      const pr = followed(state, ev)
      return pr?.state === 'merged' && pr.mine === true && state.started?.deploy === undefined
        ? { state: startedAt(state, 'deploy', at), changed: true, done: true }
        : same
    }
  }
}

/**
 * The evidence rules, applied until nothing more follows: the state moved
 * as far as the evidence takes it, with at most one internal step to start
 * (call again once it is started for the next one).
 */
export function advance(state: WorkflowState, evidence: Evidence, now: number): Advanced {
  let at = state
  let changed = false
  for (let n = 0; n < WORKFLOWS[state.workflow].steps.length + 2; n++) {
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

/**
 * The person's hand: the next step, the one before, or one by name. It
 * holds (`steered`), and evidence moves on only from there. Steering onto a
 * step does it again from there: onto Review a new review, with a new
 * verdict to wait for; back to Build, the review, preview and pull request
 * all again.
 */
export function steer(
  state: WorkflowState,
  to: StepId | 'next' | 'back',
  now: number,
): WorkflowState {
  const steps = stepsOf(state.workflow)
  if (steps.length === 0) return state
  const here = Math.max(0, indexOf(state))
  const index =
    to === 'next'
      ? Math.min(steps.length - 1, here + 1)
      : to === 'back'
        ? Math.max(0, here - 1)
        : steps.findIndex((s) => s.id === to)
  const step = steps[index]?.id
  if (step === undefined || step === state.step) return state
  const at = new Date(now).toISOString()
  const { note: _note, worked: _worked, started, pr, ...rest } = state
  // What was started for the step it lands on and every step after it is
  // forgotten, so it is done again from there with nothing old reused (a
  // verdict goes by the review's start). The close stays marked: finished
  // work is never closed twice.
  const later = new Set(steps.slice(index).map((s) => s.id))
  const kept = Object.fromEntries(
    Object.entries(started ?? {}).filter(
      ([k]) =>
        k === 'deploy' || (!later.has(k as StepId) && !(k === 'preview' && later.has('review'))),
    ),
  )
  const keepPr = pr !== undefined && !later.has('pr')
  return {
    ...rest,
    step,
    steered: { at },
    ...(Object.keys(kept).length === 0 ? {} : { started: kept }),
    ...(keepPr ? { pr } : {}),
    history: [...state.history, { step, at, by: 'you' }],
  }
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
} as const satisfies Record<string, StepAction>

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
  if (pr.state === 'merged') return { ball: 'world', line: 'Merged', action: null, place: 'github' }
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
      if (autoReview(d)) {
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
      const preview = previewOf(ev)
      if (preview === undefined) {
        return {
          ball: 'you',
          line: 'Test it, then mark it tested',
          action: ACTIONS.tested,
          place: d === undefined ? null : 'dash',
        }
      }
      const where = whereOf(preview)
      return {
        ball: 'you',
        line: preview.running ? `Test it at ${where}` : `Start the preview and test it at ${where}`,
        action: ACTIONS.tested,
        place: 'preview',
      }
    }
    case 'pr':
      if (asks !== null) return { ball: 'you', line: asks, action: null, place: 'dash' }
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
    case 'merge':
      return atMerge(item.kind, state, ev)
    case 'deploy':
      // Finished, but the close did not go through: the person's.
      if (note !== undefined) return { ball: 'you', line: note.text, action: null, place: 'github' }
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

/** An item's step as the renderer draws it; null for plain work. */
export function stepView(
  item: { kind: SignalKind },
  state: WorkflowState,
  evidence: Evidence,
): FlowView | null {
  const steps = stepsOf(state.workflow)
  const index = indexOf(state)
  const step = steps[index]
  if (step === undefined) return null
  const at = nowAt(item, state, evidence)
  const note = state.note?.step === state.step ? state.note : undefined
  const moved = state.history.at(-1)
  const preview = previewAt(step.id, evidence)
  return {
    workflow: state.workflow,
    step: step.id,
    title: step.title,
    index,
    total: steps.length,
    steps: steps.map((s) => ({ id: s.id, title: s.title })),
    ball: at.ball,
    line: at.line,
    action: at.action,
    place: at.place === null ? null : { kind: at.place, label: PLACE_LABELS[at.place] },
    ...(note === undefined ? {} : { note }),
    ...(moved === undefined ? {} : { movedBy: moved.by, movedAt: moved.at }),
    ...(at.quiet === true ? { quiet: true as const } : {}),
    ...(preview === undefined ? {} : { preview }),
  }
}
