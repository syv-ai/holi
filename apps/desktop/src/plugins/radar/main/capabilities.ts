/**
 * Radar's capabilities (docs/features/radar.md): what the window and the
 * agent ask of it. The person's own verbs (list, add, done, snooze, drop,
 * pin) are at the UI door and the CLI's, so "what should I do next" and
 * "snooze the offer until Monday" work in any agent session. `verdict` and
 * `report` are the CLI's alone, and answer only Radar's own runs.
 *
 * No `electron` import: this loads under plain Node in the tests.
 */
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { parseTaskFile, tickCheckbox, vaultRelPath } from '@holi/shared'
import {
  cap,
  CapabilityError,
  flagParam,
  lockPath,
  noParams,
  optionalStringParam,
  paramsObject,
  stringParam,
  withFileLock,
  writeAtomic,
  type CapabilityContext,
  type CapabilityTable,
} from '../../../main/plugin-api'
import {
  casePathFor,
  isCasePath,
  newCaseText,
  type CaseChange,
  type CaseView,
  type KeptBall,
} from '../shared/cases'
import { chaseWho, mailMessageUrl } from '../shared/contact'
import { targetOf } from '../shared/log-place'
import { claudeNewUrl, claudeResumeUrl, sessionOf } from '../shared/progress'
import { CLOSE_NOTE_LIMIT, CLOSE_WHYS, type CloseWhy } from '../shared/done-log'
import type { OverrideChange } from '../shared/merge'
import { viewItems, type Item } from '../shared/rank'
import {
  ACTIONS_KEPT,
  isScopeId,
  type FileUndo,
  type ItemPrint,
  type Receipt,
  type ScopeId,
} from '../shared/receipts'
import { addProject, PROJECTS_FILE, PROJECTS_TEMPLATE } from '../shared/projects'
import type { ItemDetails } from './details'
import { formatMinutes } from '../shared/review'
import { SOURCE_IDS, type FocusOutcome, type SourceId, type WaitFor } from '../shared/signal'
import { snoozeUntil } from '../shared/snooze'
import type { CaseFiles } from './case-files'
import type { Keeper } from './case-keeper'
import type { Conversations } from './conversations'
import type { HeardHook } from './heard-hook'
import type { McpCollector } from './collectors/mcp'
import type { Radar, RadarPayload } from './radar'
import type { Curator } from './curator'
import { briefOf } from '../shared/brief'
import { DashRefusal, type DashProjectChoice, type DashTaskChoice } from './dash-launch'
import type { TaskDraft } from '../shared/task-note'
import type { TaskWriter } from './task-writer'
import type { Triage } from './triage'
import {
  addStep,
  backendsOf,
  confirmGuess,
  doneStep,
  flowStateOf,
  frontendOf,
  initial,
  isExtraStep,
  isRefused,
  markTested,
  pathText,
  previewOf,
  previewTaskOf,
  PR_BRIEF,
  removeStep,
  reviewBrief,
  released,
  reviewNonce,
  skipStep,
  steer,
  stepTitleOf,
  stepView,
  switchWorkflow,
  unskipStep,
  WORKFLOW_IDS,
  WORKFLOWS,
  workflowFor,
  type AnyStepId,
  type Evidence,
  type PlaceTarget,
  type Refused,
  type StepAction,
  type StepId,
  type WorkflowId,
  type WorkflowState,
} from '../shared/workflow'
import { FlowRefusal } from './flow-refusal'
import type { PortProbe } from './ports'
import { bringUp, startNeeded } from './preview'
import type { FlowWorld } from './workflows'

export const RADAR_NAMESPACES = ['radar'] as const

export interface RadarCapabilityDeps {
  radar: Radar
  triage: Triage
  curator: Curator
  /** The case notes, and the run that keeps them current. */
  cases: CaseFiles
  keeper: Keeper
  mcp: McpCollector
  /** The reading of the person's conversations with coding agents. */
  conversations: Pick<Conversations, 'answer'>
  /** The Stop hook in the person's Claude Code settings that says at once
   *  which conversation moved. */
  hook: Pick<HeardHook, 'state' | 'set'>
  /** An item's Dash task (`dash-launch.ts`): started or opened, told
   *  something, archived on Done, restored when brought back. */
  dash: {
    choices(item: Item): Promise<{
      projects: DashProjectChoice[]
      suggested: string | null
      tasks: DashTaskChoice[]
    }>
    tasks(): Promise<DashTaskChoice[]>
    tell(taskId: string, text: string): Promise<void>
    start(
      item: Item,
      chosen?: string,
      prompt?: string,
    ): Promise<{ taskId: string; created: boolean }>
    archive(taskId: string): Promise<void>
    /** Bring it back to Dash's list; true when it was archived and is not
     *  now, so an undo knows to archive it again. */
    restore(itemId: string): Promise<boolean>
    open(taskId: string): Promise<void>
  }
  now(): number
  /** Make a task (`tasks.create`). */
  createTask(args: {
    title: string
    folder?: string
    description?: string
    extra: Record<string, unknown>
  }): Promise<{ path: string }>
  /** Make a task Radar adds, in a project (`add-task.ts`). */
  addTask(draft: TaskDraft, project: string | undefined): Promise<{ path: string }>
  /** Writes notes into tasks (`task-writer.ts`). */
  writer: TaskWriter
  /** An item's whole text, read from its source (`details.ts`). */
  details(item: Item): Promise<ItemDetails | null>
  /** The address in the person's mail that answers to a chase's `who`
   *  (`contact.ts`). */
  contact(who: string): Promise<{ name: string; email: string } | null>
  /** The Dash task a conversation is about, by its branch, or null. */
  conversationTask(session: string): Promise<string | null>
  /** Open a link the renderer may not (`claude:`, `message:`) in the
   *  system's app. */
  openLink(url: string): Promise<void>
  /** The RFC-822 Message-IDs of a mail thread's messages, oldest first
   *  (`google.messageIds`). */
  messageIds(thread: string): Promise<string[]>
  /** Complete a task file (`tasks.update` to the vault's done status), and
   *  say the status it had and the one it was set to, for Undo. */
  completeTask(path: string): Promise<{ was: string; set: string }>
  /** Set a task file's status again (Undo of Done). */
  setTaskStatus(path: string, status: string): Promise<void>
  /** Remove a task file Radar made (Undo of Add). */
  deleteTask(path: string): Promise<void>
  taskFolder(): Promise<string>
  discord: {
    hasToken(): Promise<boolean>
    setToken(token: string | null): Promise<void>
  }
  /** What the workflows do outside Radar's state (`workflows.ts`): tell a
   *  Dash task, merge, the dev preview. */
  flows: Pick<
    FlowWorld,
    'ask' | 'merge' | 'services' | 'startService' | 'serviceOutput' | 'taskPath'
  >
  /** Who holds a port on this machine, for the dev preview (`ports.ts`). */
  ports: PortProbe
  /** Wait, while a started preview comes up. */
  sleep(ms: number): Promise<void>
}

const allItems = (p: RadarPayload): Item[] => viewItems(p.view)

/** Every workflow step's id, as the capabilities take it. */
const STEP_IDS: readonly string[] = WORKFLOWS['code-change'].steps.map((s) => s.id)

const STEP_TO: readonly string[] = ['next', 'back', ...STEP_IDS]

/** A step named in a param: one of the workflow's, or (`own`) one of the
 *  person's own (`x:…`). */
function stepParam(
  p: Record<string, unknown>,
  name: string,
  own = false,
): StepId | AnyStepId | undefined {
  const step = optionalStringParam(p, name)?.trim()
  if (step === undefined || step === '') return undefined
  if (STEP_IDS.includes(step) || (own && isExtraStep(step) && step.length > 2)) {
    return step as AnyStepId
  }
  throw new CapabilityError(
    'BAD_REQUEST',
    `${name} is one of ${STEP_IDS.join(', ')}${own ? ', or a step of your own (x:…)' : ''}`,
  )
}

const ACTION_IDS: readonly StepAction['id'][] = [
  'open-pr',
  'merge',
  'tested',
  'start-review',
  'review-again',
  'start-preview',
  'request-review',
  'done-step',
  'close',
]

/** The step each action belongs to. */
const ACTION_STEP: Readonly<Record<StepAction['id'], readonly StepId[]>> = {
  'open-pr': ['pr'],
  merge: ['merge'],
  'request-review': ['merge'],
  tested: ['test'],
  'start-review': ['review'],
  'review-again': ['review'],
  'start-preview': ['review', 'test'],
  // Any of the person's own steps (`x:…`), checked apart.
  'done-step': [],
  // The last step of a path, whichever it is: the ordinary close.
  close: ['build', 'review', 'test', 'pr', 'merge', 'deploy'],
}

const stepTitle = (w: WorkflowState): string => stepTitleOf(w)

/** What the workflow capabilities answer when something outside refused. */
async function outside<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (e) {
    if (e instanceof FlowRefusal) throw new CapabilityError('BAD_REQUEST', e.message)
    throw new CapabilityError('BAD_REQUEST', (e as Error).message)
  }
}

/** The longest prompt a Dash task is started with. */
const MAX_PROMPT = 20_000

/** Whose turn a case is, in a word or two. */
function turnText(c: CaseView): string {
  if (c.done) return 'done'
  if (c.turn.on === 'me') return 'on you'
  if (c.turn.on === 'them') return `on ${c.turn.who ?? 'them'}`
  return 'unclear'
}

/** The cases, for the agent: whose turn, how far, why, and where. */
function casesText(cases: readonly CaseView[]): string[] {
  return cases.map(
    (c) =>
      `  ${turnText(c)}\t${c.title}${c.project === undefined ? '' : ` (${c.project})`}\t${c.progress.done}/${c.progress.total} done\t${c.turn.why}\t${c.path}`,
  )
}

/** The week, for the agent. */
function weekText(p: RadarPayload): string {
  const r = p.review
  const rows = r.week.map(
    (w) =>
      `  ${w.project}\t${formatMinutes(Math.max(w.attention, w.focus))} at work\t${formatMinutes(w.meetings)} in meetings`,
  )
  return [
    `this week: ${r.activeProjects} project${r.activeProjects === 1 ? '' : 's'}${p.projectLimit > 0 ? ` (your limit ${p.projectLimit})` : ''}, ${r.closedWeek} closed, ${formatMinutes(r.focusWeekMinutes)} in focus blocks`,
    ...rows,
    `today: ${r.closedToday} closed, ${r.switchesToday} switches between projects`,
  ].join('\n')
}

/** Who I owe and who owes me, for the agent. */
function peopleText(p: RadarPayload): string {
  return p.view.people
    .map((person) =>
      [
        person.name,
        ...person.owe.map((i) => `  you owe: ${i.title}\t${i.reason}\t${i.id}`),
        ...person.owed.map((i) => `  they owe: ${i.title}\t${i.reason}\t${i.id}`),
      ].join('\n'),
    )
    .join('\n')
}

const idParams = (raw: unknown): { id: string } => ({
  id: stringParam(paramsObject(raw), 'id').trim(),
})

/** One line per item, for the agent. */
const line = (i: Item): string =>
  [i.id, i.title, i.reason, i.url ?? i.path ?? ''].filter((x) => x !== '').join('\t')

function listText(p: RadarPayload): string {
  const { view } = p
  const band = (name: string, items: readonly Item[]) =>
    items.length === 0 ? [] : [name, ...items.map((i) => `  ${line(i)}`)]
  const stale = p.sources.filter((s) => s.state === 'stale' || s.state === 'failing')
  const focus =
    p.focus === null
      ? []
      : [
          `FOCUS: ${p.focus.title} until ${p.focus.until.slice(11, 16)} UTC${p.focus.over ? ' (over)' : ''}`,
        ]
  const today = p.today === null ? [] : band('TODAY (planned)', p.today)
  return [
    ...focus,
    ...today,
    ...(p.cases.some((c) => !c.done)
      ? ['CASES', ...casesText(p.cases.filter((c) => !c.done))]
      : []),
    ...band('NOW', view.now),
    ...band('NEXT', view.next),
    ...(view.asks.length === 0
      ? []
      : ['ASKED OF THE PERSON', ...view.asks.map((a) => `  ${a.id}\t${a.question}\t${a.scope}`)]),
    ...band('YOUR AGENT CHATS ASK', view.agentAsks),
    ...band('FOLLOW UP', view.followUps),
    ...band('WAITING ON OTHERS', view.waiting),
    ...band('BLOCKED (waits for another open item)', view.blocked),
    ...(p.proposals.length === 0
      ? []
      : [
          'SUGGESTED (needs the person’s yes, in the Radar window)',
          ...p.proposals.map((s) =>
            s.kind === 'close'
              ? `  close ${s.title}: ${s.reason}`
              : s.kind === 'case'
                ? `  case ${s.title}: ${s.reason}`
                : `  project ${s.name}: ${s.reason}`,
          ),
        ]),
    `later: ${view.later.length} · snoozed: ${view.snoozed} · not read by triage yet: ${view.unread} · triage could not read: ${view.unreadable}`,
    ...(stale.length === 0
      ? []
      : [
          `not current: ${stale.map((s) => `${s.label} (${s.health.error ?? 'stale'})`).join(', ')}`,
        ]),
  ].join('\n')
}

function sourceParam(raw: unknown): { source?: SourceId } {
  const source = optionalStringParam(paramsObject(raw), 'source')
  if (source === undefined) return {}
  if (!SOURCE_IDS.includes(source as SourceId)) {
    throw new CapabilityError('BAD_REQUEST', `no such source: ${source}`)
  }
  return { source: source as SourceId }
}

/** Who asked for a change and the scope it was asked in. Given `by`, the
 *  change is kept as a receipt (docs/features/radar.md, Receipts). */
interface Actor {
  by?: 'you' | 'chat'
  scope?: ScopeId
}

const actorOf = (by: Actor['by'], scope: Actor['scope']): Actor => ({
  ...(by === undefined ? {} : { by }),
  ...(scope === undefined ? {} : { scope }),
})

function actorParams(p: Record<string, unknown>): Actor {
  const by = optionalStringParam(p, 'by')?.trim()
  if (by !== undefined && by !== 'you' && by !== 'chat') {
    throw new CapabilityError('BAD_REQUEST', 'by is you or chat')
  }
  const scope = optionalStringParam(p, 'scope')?.trim()
  if (scope !== undefined && scope !== '' && !isScopeId(scope)) {
    throw new CapabilityError('BAD_REQUEST', 'scope is all, project:<name> or case:<id>')
  }
  return {
    ...(by === undefined ? {} : { by }),
    ...(scope === undefined || scope === '' ? {} : { scope: scope as ScopeId }),
  }
}

/** A param given as `untilItem` by the window or `--until-item` at the CLI. */
const eitherParam = (p: Record<string, unknown>, name: string, cli: string): string | undefined =>
  optionalStringParam(p, name)?.trim() || optionalStringParam(p, cli)?.trim() || undefined

/** What a snooze waits for, as given: a time, or one condition. */
interface SnoozeGiven {
  until?: string
  untilItem?: string
  untilPerson?: string
  untilEvent?: string
}

/** What a snooze waits for, read: a time, or one condition in words. */
type SnoozeOn = { until: string } | { on: WaitFor; text: string }

function snoozeOn(g: SnoozeGiven): SnoozeOn {
  if (g.untilItem !== undefined) return { on: { item: g.untilItem }, text: g.untilItem }
  if (g.untilPerson !== undefined) return { on: { person: g.untilPerson }, text: g.untilPerson }
  if (g.untilEvent !== undefined) return { on: { event: g.untilEvent }, text: g.untilEvent }
  return { until: g.until! }
}

function snoozeParams(p: Record<string, unknown>, now: number): SnoozeGiven {
  const until = optionalStringParam(p, 'until')?.trim()
  const item = eitherParam(p, 'untilItem', 'until-item')
  const person = eitherParam(p, 'untilPerson', 'until-person')
  let event = eitherParam(p, 'untilEvent', 'until-event')
  // `--until "we have a signed contract"`: words that name no time name an
  // event; a single word that is no time is more likely a typo.
  if (
    event === undefined &&
    until !== undefined &&
    snoozeUntil(until, now) === null &&
    until.split(/\s+/).length > 1
  ) {
    event = until
  }
  const time = event === until ? undefined : until
  const given = [time, item, person, event].filter((x) => x !== undefined && x !== '')
  if (given.length !== 1) {
    throw new CapabilityError(
      'BAD_REQUEST',
      'say one: a time (3h, 2d, tomorrow, monday, next-week, YYYY-MM-DD), --until-item <id>, --until-person <name>, or --until "<what happens>"',
    )
  }
  if (item !== undefined) return { untilItem: item }
  if (person !== undefined) return { untilPerson: person.slice(0, 80) }
  if (event !== undefined) return { untilEvent: event.slice(0, 200) }
  return { until: time! }
}

/** A file's text as a short fingerprint: what Undo compares, so the log
 *  keeps no copy of a note. */
const hashOf = (text: string): string => createHash('sha256').update(text).digest('hex')

/** A vault file's text, or null when it is gone. */
async function readVault(root: string, path: string): Promise<string | null> {
  try {
    return await readFile(await lockPath(root, vaultRelPath(path)), 'utf8')
  } catch {
    return null
  }
}

/** The one line two texts differ in, by number, with what it was. */
function changedLine(before: string, after: string): { line: number; was: string } | null {
  const a = before.split('\n')
  const b = after.split('\n')
  if (a.length !== b.length) return null
  const line = a.findIndex((l, n) => l !== b[n])
  return line < 0 ? null : { line, was: a[line]! }
}

/** The allowed values of `done --why`, said wherever the agent learns the
 *  verbs. */
const WHYS_TEXT = `--why is one of ${CLOSE_WHYS.join(', ')}`

/** Receipts for the agent: newest first, each with its id for undo. */
const logText = ({ entries }: { entries: Receipt[] }): string =>
  entries.length === 0
    ? 'nothing done yet'
    : entries
        .map((r) =>
          [
            r.id,
            r.at.slice(0, 16).replace('T', ' '),
            r.by,
            r.text,
            r.undone === true ? 'undone' : r.undoable ? 'undoable' : '',
          ]
            .filter((x) => x !== '')
            .join('\t'),
        )
        .join('\n')

/** The most `radar list --brief` prints, so a chat can read it whole. */
const BRIEF_LIMIT = 8_000

const cut = (s: string, n: number): string => (s.length <= n ? s : `${s.slice(0, n - 1)}…`)

/**
 * `radar list --brief`: the same order in a few kilobytes, one short line per
 * item with its id, most pressing bands first, each band capped; what does
 * not fit is counted, never cut off unsaid. An item with a workflow says
 * where its path is (`pathText`: "Review 2/6 · own: x:estimate · skipped:
 * test · guessed"), so a chat can change it.
 */
function briefText(p: RadarPayload): string {
  const { view } = p
  const row = (i: Item, why = i.reason): string => {
    const path = pathText(i.flow)
    return `  ${i.id}\t${cut(i.title, 60)}\t${cut(why, 50)}${path === null ? '' : ` · ${path}`}`
  }
  const bands: [string, string[], number][] = [
    ['NOW', view.now.map((i) => row(i)), 3],
    ['NEXT', view.next.map((i) => row(i)), 10],
    ['ASKS FOR YOU', view.asks.map((a) => `  ${a.id}\t${cut(a.question, 90)}\t${a.scope}`), 8],
    ['YOUR AGENT CHATS ASK', view.agentAsks.map((i) => row(i)), 8],
    ['FOLLOW UP', view.followUps.map((i) => row(i)), 8],
    ['WAITING', view.waiting.map((i) => row(i, i.waitingOn?.reason ?? i.reason)), 10],
    [
      'CASES ON YOU',
      p.cases
        .filter((c) => !c.done && c.turn.on === 'me')
        .map((c) => `  ${c.path}\t${cut(c.title, 60)}\t${cut(c.turn.why, 50)}`),
      10,
    ],
  ]
  const out: string[] = []
  let size = 0
  const add = (line: string): boolean => {
    if (size + line.length + 1 > BRIEF_LIMIT - 200) return false
    out.push(line)
    size += line.length + 1
    return true
  }
  for (const [name, lines, cap] of bands) {
    if (lines.length === 0) continue
    if (!add(name)) break
    const shown = lines.slice(0, cap).filter((l) => add(l)).length
    if (shown < lines.length) add(`  …and ${lines.length - shown} more`)
  }
  add(
    `later: ${view.later.length} · blocked: ${view.blocked.length} · snoozed: ${view.snoozed} · the whole list: holi radar list · verbs: holi radar help`,
  )
  return out.join('\n')
}

/** `holi radar help`: each verb a person or a chat uses (Radar's own runs'
 *  answers left out), its arguments, and what they take. */
function helpText(table: CapabilityTable): string {
  const verbs = Object.entries(table).flatMap(([name, c]) => {
    if (!c.doors.includes('cli') || c.cli === undefined || c.cli.job !== undefined) return []
    const args = c.cli.args.map((a) => (a.endsWith('?') ? `[<${a.slice(0, -1)}>]` : `<${a}>`))
    const flags = (c.cli.flags ?? []).map((f) => `[--${f}]`)
    return [[`holi ${name.replace('.', ' ')}`, ...args, ...flags].join(' '), `    ${c.cli.summary}`]
  })
  return [
    ...verbs,
    '',
    `done: ${WHYS_TEXT}; --note says the rest in words.`,
    'snooze: a time (3h, 2d, tomorrow, monday, next-week, YYYY-MM-DD), or --until-item <id>, --until-person <name>, --until "<what happens>".',
    "step changes one task's path, one change per call:",
    '    --skip <step>: pass over a step ("skip the preview, it is backend only"): holi radar step <id> --skip test',
    '    --unskip <step>: put a skipped step back (back to it when the work is past it): holi radar step <id> --unskip test',
    "    --add '<title>' [--before <step>]: a step of your own, done by you (\"this needs an estimate first\"), the title one shell word in single quotes: holi radar step <id> --add 'Estimate' --before build",
    '    --done: the step of your own it is at is done, on to the next: holi radar step <id> --done',
    '    --remove <x:…>: take a step of your own out: holi radar step <id> --remove x:estimate',
    '    a step by name steers back or forward ("go back to build"): holi radar step <id> build',
    'workflow: "this isn\'t code work": holi radar workflow <id> plain; a guessed workflow (marked guessed) is confirmed by choosing it: holi radar workflow <id> code-change.',
    'Every change takes --by chat (kept as a receipt: `holi radar log`, `holi radar undo <id>`) and --scope all|project:<name>|case:<file>.',
    'Read `holi radar list --brief` first; `holi radar list` is the whole list.',
  ].join('\n')
}

export function radarCapabilities(deps: RadarCapabilityDeps) {
  const today = (): string => new Date(deps.now()).toISOString().slice(0, 10)

  /** What an item is in Radar's state before a change, when the change is
   *  to be kept as a receipt: what Undo puts back. */
  const before = async (actor: Actor, id: string): Promise<ItemPrint | undefined> =>
    actor.by === undefined ? undefined : deps.radar.print(id)

  /** Keep a receipt of a change asked with `by`; undoable when it says how. */
  async function receipt(
    actor: Actor,
    what: {
      verb: string
      text: string
      itemId?: string
      print?: ItemPrint
      file?: FileUndo
    },
  ): Promise<void> {
    if (actor.by === undefined) return
    await deps.radar.record({
      by: actor.by,
      verb: what.verb,
      text: what.text,
      undoable: what.print !== undefined || what.file !== undefined,
      ...(actor.scope === undefined ? {} : { scope: actor.scope }),
      ...(what.itemId === undefined ? {} : { itemId: what.itemId }),
      ...(what.print === undefined ? {} : { print: what.print }),
      ...(what.file === undefined ? {} : { file: what.file }),
    })
  }

  /** The item named, as Radar shows it now. */
  async function itemOf(id: string): Promise<Item> {
    const item = allItems(await deps.radar.payload()).find((i) => i.id === id)
    if (item === undefined) {
      throw new CapabilityError('NOT_FOUND', `no item ${id}`, 'List them with `holi radar list`.')
    }
    return item
  }

  /** Done, where the item lives: a task completed, a box ticked, a Dash
   *  task archived, anything else hidden until something new happens there.
   *  Says what it changed outside Radar's state, for Undo. */
  async function doneItem(
    ctx: CapabilityContext,
    item: Item,
    reason?: string,
  ): Promise<{ payload: RadarPayload; file?: FileUndo }> {
    const id = item.id
    if (
      (item.kind === 'task' || item.kind === 'follow-up') &&
      item.source === 'tasks' &&
      item.path !== undefined
    ) {
      const { was, set } = await deps.completeTask(item.path)
      void deps.radar.sweep('tasks')
      return {
        payload: await deps.radar.payload(),
        file: { kind: 'task-status', path: item.path, status: was, set },
      }
    }
    if (item.kind === 'checkbox' && item.path !== undefined) {
      const box = /#[0-9a-f]{8}:(\d+)$/.exec(item.id)
      const rel = vaultRelPath(item.path)
      const abs = await lockPath(ctx.root, rel)
      const ticked = await withFileLock(abs, async () => {
        const text = await readFile(abs, 'utf8')
        const next = tickCheckbox(text, { text: item.title, occurrence: Number(box?.[1] ?? 0) })
        if (next === null) return null
        const changed = changedLine(text, next)
        if (changed === null) return null
        await writeAtomic(ctx.root, rel, next)
        // The note's fingerprint as ticked and the line as it was: enough to
        // untick it while the note is as Radar left it.
        return { hash: hashOf(next), ...changed }
      })
      if (ticked === null) {
        throw new CapabilityError('CONFLICT', 'the checkbox changed in the note', 'Open the note.')
      }
      void deps.radar.sweep('notes')
      return {
        payload: await deps.radar.payload(),
        file: { kind: 'checkbox', path: item.path, ...ticked },
      }
    }
    const inDashToo = item.kind === 'dash-task' && item.source === 'dash'
    // Archived in Dash first: if Dash refuses, nothing is marked done.
    if (inDashToo) await inDash(() => deps.dash.archive(item.signalId.replace(/^dash:/, '')))
    const payload = await deps.radar.override(id, {
      kind: 'done',
      version: item.version,
      title: item.title,
      source: item.source,
      ...(reason === undefined ? {} : { reason }),
    })
    // Read Dash again after the close is recorded, so it stays the person's.
    if (inDashToo) void deps.radar.sweep('dash')
    return { payload, ...(inDashToo ? { file: { kind: 'dash-restore', itemId: id } } : {}) }
  }

  /** Take back what a change did outside Radar's state (`FileUndo`). */
  async function undoFile(ctx: CapabilityContext, file: FileUndo): Promise<void> {
    switch (file.kind) {
      case 'task-status': {
        // Only the status Radar set: one set since is the person's.
        if (file.set !== undefined) {
          const text = await readVault(ctx.root, file.path)
          if (text === null) {
            throw new CapabilityError('CONFLICT', 'the task is gone', 'Open Tasks.')
          }
          let status: string
          try {
            status = parseTaskFile(text, file.path).status
          } catch {
            throw new CapabilityError('CONFLICT', 'the task changed since', 'Open the task.')
          }
          if (status !== file.set) {
            throw new CapabilityError(
              'CONFLICT',
              `the task is ${status} now, not ${file.set} as Radar left it`,
              'Open the task.',
            )
          }
        }
        await deps.setTaskStatus(file.path, file.status)
        void deps.radar.sweep('tasks')
        return
      }
      case 'task-added': {
        const text = await readVault(ctx.root, file.path)
        // Gone already: nothing left to take away but its placement.
        if (text === null) return
        if (file.hash !== undefined && hashOf(text) !== file.hash) {
          throw new CapabilityError(
            'CONFLICT',
            'the task changed since Radar added it',
            'Open the task.',
          )
        }
        await deps.deleteTask(file.path)
        void deps.radar.sweep('tasks')
        return
      }
      case 'checkbox': {
        const rel = vaultRelPath(file.path)
        const abs = await lockPath(ctx.root, rel)
        await withFileLock(abs, async () => {
          // Only the note as Radar left it: an edit since is the person's.
          const text = await readFile(abs, 'utf8')
          const asLeft = 'hash' in file ? hashOf(text) === file.hash : text === file.after
          if (!asLeft) {
            throw new CapabilityError('CONFLICT', 'the note changed since', 'Open the note.')
          }
          let back: string
          if ('hash' in file) {
            const lines = text.split('\n')
            lines[file.line] = file.was
            back = lines.join('\n')
          } else {
            back = file.before
          }
          await writeAtomic(ctx.root, rel, back)
        })
        void deps.radar.sweep('notes')
        return
      }
      case 'dash-restore':
        await inDash(() => deps.dash.restore(file.task ?? file.itemId))
        return
      case 'dash-archive':
        await inDash(() => deps.dash.archive(file.itemId.replace(/^dash:/, '')))
        void deps.radar.sweep('dash')
        return
      case 'case':
        await deps.cases.edit(file.path, file.change)
        deps.radar.changed()
        return
    }
  }

  /** Add a project to the projects file, keeping what the person wrote there. */
  async function writeProject(
    ctx: CapabilityContext,
    project: { name: string; repos: string[]; mail: string[]; keywords: string[] },
  ): Promise<void> {
    const rel = vaultRelPath(PROJECTS_FILE)
    const abs = await lockPath(ctx.root, rel)
    await withFileLock(abs, async () => {
      const text = await readFile(abs, 'utf8').catch(() => null)
      let next: string
      try {
        next = addProject(text, project)
      } catch (e) {
        throw new CapabilityError('CONFLICT', (e as Error).message, 'Open Radar/radar.yaml.')
      }
      await writeAtomic(ctx.root, rel, next)
    })
  }

  /** Something done in Dash, its refusal in words for the person. */
  /** A conversation where it lives: the Dash task it is linked to or that
   *  Dash has on its branch, else the Claude app on the session. */
  async function openConversation(
    session: string,
    linked: string | null,
  ): Promise<{ in: 'dash' | 'claude' }> {
    const task = linked ?? (await deps.conversationTask(session))
    if (task !== null) {
      await inDash(() => deps.dash.open(task))
      return { in: 'dash' }
    }
    await deps.openLink(claudeResumeUrl(session))
    return { in: 'claude' }
  }

  async function inDash<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run()
    } catch (e) {
      if (e instanceof DashRefusal) throw new CapabilityError('BAD_REQUEST', e.message)
      throw new CapabilityError('BAD_REQUEST', `Dash: ${(e as Error).message}`)
    }
  }

  /** Work on an item in Dash (`radar.dash`). */
  async function toDash({
    id,
    project,
    task,
    prompt,
  }: {
    id: string
    project?: string
    task?: string
    prompt?: string
  }): Promise<{ taskId: string; created: boolean }> {
    const item = await itemOf(id)
    if (task !== undefined) {
      const own = item.kind === 'dash-task' ? item.signalId.replace(/^dash:/, '') : null
      if (own !== null && own !== task) {
        throw new CapabilityError('BAD_REQUEST', 'this is a Dash task itself')
      }
      if (item.dash !== undefined && item.dash.state !== 'finished' && item.dash.task !== task) {
        throw new CapabilityError(
          'CONFLICT',
          'a Dash task is on this already',
          'Close it from the item first, or answer that task.',
        )
      }
      await inDash(() => deps.dash.tell(task, prompt ?? briefOf(item)))
      if (own === null && item.dash?.task !== task) await deps.radar.linkDash(item.id, task)
      // Read Dash again, so the item shows what its task does now.
      void deps.radar.sweep('dash')
      return { taskId: task, created: false }
    }
    // One click on an item whose Dash task is still listed opens that
    // task; a project or prompt of the person's own starts another.
    const going = item.dash !== undefined && item.dash.state !== 'finished' ? item.dash : null
    if (going !== null && project === undefined && prompt === undefined) {
      await inDash(() => deps.dash.open(going.task))
      return { taskId: going.task, created: false }
    }
    const started = await inDash(() => deps.dash.start(item, project, prompt))
    if (started.created) await deps.radar.linkDash(item.id, started.taskId)
    return started
  }

  /** The dev preview of a Dash task, started when it is not running, its
   *  backend first (a frontend without its backend is not testable): its
   *  address, or undefined when the task has none. `frontend`: only a
   *  frontend counts, and one with no address is refused before anything
   *  starts. A service already running is not started again; a port
   *  somebody else holds is refused before anything starts, and the
   *  address is given only once every service runs and answers
   *  (`preview.ts`), so the person never lands on a dead or wrong page. */
  async function previewUrl(task: string, frontend = false): Promise<string | undefined> {
    const services = await outside(() => deps.flows.services(task))
    const preview = frontend ? frontendOf({ services }) : previewOf({ services })
    if (preview === undefined) {
      if (frontend) throw new CapabilityError('NOT_FOUND', 'its Dash task has no frontend')
      return undefined
    }
    const url =
      preview.url ?? (preview.port === undefined ? undefined : `http://localhost:${preview.port}`)
    if (frontend && url === undefined) {
      throw new CapabilityError('NOT_FOUND', `${preview.label} has no port to open`)
    }
    if (previewing.has(task)) {
      throw new CapabilityError('CONFLICT', 'its preview is starting already')
    }
    previewing.add(task)
    try {
      const needed = [...backendsOf({ services }, preview), preview]
      // With no address there is nothing to open, so nothing to wait for.
      await outside(async () => {
        if (url === undefined) await startNeeded(deps, task, needed)
        else await bringUp(deps, task, services, needed)
      })
    } finally {
      previewing.delete(task)
    }
    return url
  }

  /** Dash tasks whose preview is starting: a second click while one
   *  starts is refused, so nothing is started twice. */
  const previewing = new Set<string>()

  /** Items whose step's action is under way: a second click while one
   *  runs is refused, so nothing is done twice. */
  const acting = new Set<string>()

  /** Mark an item's step in Radar's state, checked in the same write: the
   *  step is still `step`, and `mark` may refuse (CONFLICT) what an earlier
   *  click marked already. Only the call that wrote the mark goes on. */
  async function markStep(
    item: Item,
    step: StepId,
    mark: (w: WorkflowState, all: Readonly<Record<string, WorkflowState>>) => WorkflowState,
  ): Promise<WorkflowState> {
    let marked: WorkflowState | undefined
    await deps.radar.setWorkflow(item.id, (was, all) => {
      const w = was === undefined ? undefined : flowStateOf(item, was)
      if (w === undefined || w.step !== step) {
        throw new CapabilityError('CONFLICT', 'its step moved since: look again')
      }
      // The person's click: Radar may start its steps by itself again.
      marked = mark(released(w), all)
      return marked
    })
    return marked!
  }

  /** Tell an item's Dash task something as Radar, its step marked first:
   *  sent once, so a turn is never taken twice. */
  async function tellStep(
    item: Item,
    evidence: Evidence,
    step: StepId,
    mark: (
      w: WorkflowState,
      task: string,
      all: Readonly<Record<string, WorkflowState>>,
    ) => WorkflowState,
    text: (w: WorkflowState) => string,
  ): Promise<void> {
    const task = evidence.dash?.archived === true ? undefined : evidence.dash?.task
    if (task === undefined) {
      throw new CapabilityError('BAD_REQUEST', 'no Dash task is on this', 'Send it to Dash first.')
    }
    const marked = await markStep(item, step, (w, all) => ({ ...mark(w, task, all), task }))
    try {
      await outside(() => deps.flows.ask(task, text(marked)))
    } catch (e) {
      const at = new Date(deps.now()).toISOString()
      await deps.radar.setWorkflow(item.id, (was) =>
        was === undefined
          ? null
          : {
              ...was,
              note: {
                step: was.step,
                text: `Dash did not take it: ${(e as Error).message}`,
                at,
                ok: false,
              },
            },
      )
      throw e
    }
  }

  /** Whether another item's workflow on the same Dash task asked it to open
   *  the pull request already, and it has not come back. */
  const prAskedOnTask = (
    all: Readonly<Record<string, WorkflowState>>,
    id: string,
    task: string,
  ): boolean =>
    Object.entries(all).some(
      ([other, w]) =>
        other !== id &&
        w.task === task &&
        w.step === 'pr' &&
        w.started?.pr !== undefined &&
        w.note === undefined,
    )

  /** One step's action, done: what it did in words, and what main opened
   *  for it (main opens it: the window does not open it again). */
  async function act(
    item: Item,
    evidence: Evidence,
    action: StepAction['id'],
  ): Promise<{ text: string; opened?: string }> {
    const at = new Date(deps.now()).toISOString()
    switch (action) {
      case 'open-pr': {
        await tellStep(
          item,
          evidence,
          'pr',
          ({ note, ...w }, task, all) => {
            const asked = w.started?.pr !== undefined && note === undefined
            if (asked || prAskedOnTask(all, item.id, task)) {
              throw new CapabilityError(
                'CONFLICT',
                'its Dash task was asked to open it already',
                'See Dash.',
              )
            }
            return { ...w, started: { ...w.started, pr: at } }
          },
          () => PR_BRIEF,
        )
        return { text: 'its Dash task was asked to open the pull request' }
      }
      case 'start-review':
      case 'review-again':
        await tellStep(
          item,
          evidence,
          'review',
          ({ note, ...w }) => {
            // Started and not come back: a review runs already.
            if (w.started?.review !== undefined && note === undefined) {
              throw new CapabilityError('CONFLICT', 'the review runs already', 'See Dash.')
            }
            return { ...w, started: { ...w.started, review: at } }
          },
          (w) => reviewBrief(reviewNonce(w)!),
        )
        return {
          text:
            action === 'start-review'
              ? 'its Dash task was asked to review it'
              : 'its Dash task was asked to review it again',
        }
      case 'merge': {
        const pr = evidence.pr
        if (pr === undefined)
          throw new CapabilityError('NOT_FOUND', 'no pull request is on this yet')
        if (item.kind === 'review' || pr.mine !== true) {
          throw new CapabilityError('CONFLICT', 'it is not your pull request: its author merges it')
        }
        if (pr.state !== 'open') throw new CapabilityError('CONFLICT', `it is ${pr.state}`)
        if (pr.draft === true)
          throw new CapabilityError('CONFLICT', 'it is a draft: mark it ready first')
        if (pr.checks === 'failing') throw new CapabilityError('CONFLICT', 'its checks fail')
        if (pr.checks === 'pending') throw new CapabilityError('CONFLICT', 'its checks still run')
        if (pr.changesRequested === true)
          throw new CapabilityError('CONFLICT', 'a reviewer requested changes')
        if (pr.conflicting === true) throw new CapabilityError('CONFLICT', 'it has merge conflicts')
        const oid = pr.headOid
        if (oid === undefined) {
          throw new CapabilityError('CONFLICT', 'Radar has not read its commit yet: look again')
        }
        await outside(() => deps.flows.merge(pr.url, oid))
        void deps.radar.sweep('github')
        return { text: `merged #${pr.number}` }
      }
      case 'request-review': {
        const url = evidence.pr?.url
        if (url === undefined)
          throw new CapabilityError('NOT_FOUND', 'no pull request is on this yet')
        await deps.openLink(url)
        return { text: 'opened the pull request to ask for a review', opened: url }
      }
      case 'tested': {
        const next = await markStep(item, 'test', (w) => markTested(w, deps.now()))
        return { text: `tested, on to ${stepTitle(next)}` }
      }
      case 'start-preview': {
        const task = evidence.dash?.archived === true ? undefined : evidence.dash?.task
        const url = task === undefined ? undefined : await previewUrl(task)
        if (url === undefined) throw new CapabilityError('NOT_FOUND', 'it has no preview to start')
        await deps.openLink(url)
        return { text: 'started the preview', opened: url }
      }
      case 'done-step':
        // A change of the task's path, undoable: `changePath`, in `radar.act`.
        throw new CapabilityError('BAD_REQUEST', 'mark it done with `holi radar step <id> --done`')
      case 'close':
        // The ordinary close, undoable: `radar.done`, refused in `radar.act`.
        throw new CapabilityError('BAD_REQUEST', 'close it with `holi radar done <id>`')
    }
  }

  /** The workflow an item follows now, or the one Radar would place it in
   *  by default (code work, not yet placed); refused for plain work. */
  async function flowFor(item: Item): Promise<{ was: WorkflowState; evidence: Evidence }> {
    const { state, evidence } = await deps.radar.workflowOf(item)
    const was =
      state ??
      (workflowFor(item) === 'code-change'
        ? initial('code-change', evidence, deps.now(), item.kind)
        : undefined)
    if (was === undefined || was.workflow === 'plain') {
      throw new CapabilityError(
        'BAD_REQUEST',
        'this item follows no workflow',
        'Give it one with `holi radar workflow <id> code-change`.',
      )
    }
    return { was, evidence }
  }

  /** The step and path, which a change checks have not moved since. */
  const pathKey = (w: WorkflowState): string =>
    JSON.stringify([w.workflow, w.step, w.skipped ?? [], w.extra ?? []])

  /** Whether a change brings Review on: the item moved onto it, or Review
   *  put back in its path. Radar's review is a message to an agent. */
  const bringsReview = (from: WorkflowState, to: WorkflowState): boolean =>
    (to.step === 'review' && from.step !== 'review') ||
    (from.skipped?.includes('review') === true && to.skipped?.includes('review') !== true)

  /**
   * An item's step or path changed by hand, `change` applied to its state:
   * to `was` first, so a refusal is said as it is, then again to the state
   * as stored, inside the same write, so whatever a pass started meanwhile
   * (a review told, a preview started) is kept rather than overwritten. Not
   * written when the step or path moved since `was` was read, or when the
   * change no longer applies to what is stored (CONFLICT). Kept as a receipt
   * whose Undo puts the path back (what Radar started since stays started);
   * what the new step starts by itself is started by the pass that follows.
   *
   * Whose change it is decides what Radar may start by itself afterwards
   * (`WorkflowState.held`): the chat's bringing Review on holds it, so the
   * person starts the review; the person's own lets go of any hold; `hold`
   * asks for one whoever made the change (a guess confirmed by choosing it).
   */
  async function changePath(
    item: Item,
    was: WorkflowState,
    change: (w: WorkflowState) => WorkflowState | Refused,
    actor: Actor,
    text: (next: WorkflowState) => string,
    verb = 'step',
    hold = false,
  ): Promise<RadarPayload> {
    const first = change(was)
    if (isRefused(first)) throw new CapabilityError('BAD_REQUEST', first.refused)
    const print =
      actor.by === undefined ? undefined : await deps.radar.print(item.id, { workflow: true })
    let written: WorkflowState = first
    const payload = await deps.radar.setWorkflow(item.id, (stored) => {
      const now = (stored === undefined ? undefined : flowStateOf(item, stored)) ?? was
      if (pathKey(now) !== pathKey(was)) {
        throw new CapabilityError('CONFLICT', 'its step moved since: look again')
      }
      const next = change(now)
      if (isRefused(next)) {
        throw new CapabilityError('CONFLICT', `${next.refused}: look again`)
      }
      const held = hold || (actor.by === 'chat' && (now.held === true || bringsReview(now, next)))
      written = held ? { ...next, held: true } : released(next)
      return written
    })
    await receipt(actor, {
      verb,
      text: `“${item.title}”: ${text(written)}`,
      itemId: item.id,
      ...(print === undefined ? {} : { print }),
    })
    void deps.radar.flowPass()
    return payload
  }

  /** Another workflow for an item, from its first step, by hand: kept as a
   *  receipt whose Undo puts the old one back. `check` may refuse inside
   *  the write. */
  async function setWorkflowTo(
    item: Item,
    workflow: WorkflowId,
    actor: Actor,
    check?: (stored: WorkflowState | undefined) => void,
  ): Promise<RadarPayload> {
    const print =
      actor.by === undefined ? undefined : await deps.radar.print(item.id, { workflow: true })
    const payload = await deps.radar.setWorkflow(item.id, (stored) => {
      check?.(stored)
      return switchWorkflow(workflow, deps.now())
    })
    await receipt(actor, {
      verb: 'workflow',
      text: `“${item.title}” is a ${WORKFLOWS[workflow].title.toLowerCase()} now`,
      itemId: item.id,
      ...(print === undefined ? {} : { print }),
    })
    void deps.radar.flowPass()
    return payload
  }

  const keyParams = (raw: unknown): { key: string } => ({
    key: stringParam(paramsObject(raw), 'key'),
  })

  async function proposalOf(key: string) {
    const proposal = (await deps.radar.payload()).proposals.find((p) => p.key === key)
    if (proposal === undefined) {
      throw new CapabilityError('NOT_FOUND', 'that suggestion no longer applies')
    }
    return proposal
  }

  const table = {
    'radar.state': cap({
      doors: ['ui'],
      params: noParams,
      run: () => deps.radar.payload(),
    }),

    'radar.sweep': cap({
      doors: ['ui'],
      params: sourceParam,
      run: async (_ctx, { source }) => {
        await deps.radar.sweep(source)
        return deps.radar.payload()
      },
    }),

    'radar.list': cap({
      doors: ['ui', 'cli'],
      cli: {
        args: [],
        flags: ['brief'],
        summary:
          "the person's work, ranked: now, next, and what waits on others, each with its id; --brief prints a short list (a few KB) to read first",
      },
      params: (raw) => ({ brief: flagParam(paramsObject(raw ?? {}), 'brief') }),
      run: async (_ctx, { brief }): Promise<RadarPayload | { brief: string }> => {
        const payload = await deps.radar.payload()
        return brief ? { brief: briefText(payload) } : payload
      },
      text: (r) => ('brief' in r ? r.brief : listText(r)),
    }),

    'radar.add': cap({
      doors: ['ui', 'cli'],
      cli: {
        args: ['title'],
        flags: ['urgent'],
        summary:
          'add something to do (a private task): --urgent, --due YYYY-MM-DD, --who name (who waits on you for it), --project name, --description text',
      },
      writes: true,
      params: (raw) => {
        const p = paramsObject(raw)
        const title = stringParam(p, 'title').trim()
        if (title === '') throw new CapabilityError('BAD_REQUEST', 'say what to do')
        const due = optionalStringParam(p, 'due')
        if (due !== undefined && !/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/.test(due)) {
          throw new CapabilityError('BAD_REQUEST', 'due is YYYY-MM-DD or YYYY-MM-DDTHH:MM')
        }
        const who = optionalStringParam(p, 'who')?.trim()
        const project = optionalStringParam(p, 'project')?.trim()
        const description = optionalStringParam(p, 'description')?.trim()
        return {
          title,
          urgent: flagParam(p, 'urgent'),
          ...(due === undefined ? {} : { due }),
          ...(who === undefined || who === '' ? {} : { who }),
          ...(project === undefined || project === '' ? {} : { project }),
          ...(description === undefined || description === '' ? {} : { description }),
          ...actorParams(p),
        }
      },
      run: async (ctx, { project, by, scope, ...draft }) => {
        const actor = actorOf(by, scope)
        const added = await deps.addTask(draft, project)
        const itemId = `tasks:${added.path}`
        // The task as made: Undo removes it only while it is still that.
        const made = actor.by === undefined ? null : await readVault(ctx.root, added.path)
        await receipt(actor, {
          verb: 'add',
          text: `Added “${draft.title}”${draft.who === undefined ? '' : `, ${draft.who} waits on it`}`,
          itemId,
          // Undo takes the task away, and the placement it was made with.
          print: { id: itemId, closed: [] },
          file: {
            kind: 'task-added',
            path: added.path,
            ...(made === null ? {} : { hash: hashOf(made) }),
          },
        })
        return added
      },
      text: (r) => r.path,
    }),

    'radar.done': cap({
      doors: ['ui', 'cli'],
      cli: {
        args: ['id'],
        summary: `mark an item done: ticks a note checkbox, completes a task, else hides it until something new happens there; ${WHYS_TEXT}, and --note text says why, for the record and the tidy-up`,
      },
      writes: true,
      params: (raw) => {
        const p = paramsObject(raw)
        // Why, when Radar closes it itself (its Dash task archived).
        const reason = optionalStringParam(p, 'reason')?.trim().slice(0, 300)
        // What the person says as they close it (Close with a note).
        const why = optionalStringParam(p, 'why')
        if (why !== undefined && !(CLOSE_WHYS as readonly string[]).includes(why)) {
          throw new CapabilityError('BAD_REQUEST', `why is one of ${CLOSE_WHYS.join(', ')}`)
        }
        const note = optionalStringParam(p, 'note')?.trim().slice(0, CLOSE_NOTE_LIMIT)
        return {
          ...idParams(raw),
          ...(reason === undefined || reason === '' ? {} : { reason }),
          ...(why === undefined ? {} : { why: why as CloseWhy }),
          ...(note === undefined || note === '' ? {} : { note }),
          ...actorParams(p),
        }
      },
      run: async (ctx, { id, reason, why, note, ...actor }) => {
        const item = await itemOf(id)
        const print = await before(actor, id)
        const closed = await doneItem(ctx, item, reason)
        await receipt(actor, {
          verb: 'done',
          text: `Closed “${item.title}”${why === undefined ? '' : ` (${why})`}`,
          itemId: id,
          ...(print === undefined ? {} : { print }),
          ...(closed.file === undefined ? {} : { file: closed.file }),
        })
        if (why === undefined && note === undefined) return closed.payload
        await deps.radar.noteClose(item, { why, note })
        return deps.radar.payload()
      },
      text: () => 'done',
    }),

    /** Whom to write to about a chase: the address its `who` answers to
     *  in the person's mail, or null when none does. */
    'radar.contact': cap({
      doors: ['ui'],
      params: idParams,
      run: async (_ctx, { id }) => {
        const who = chaseWho(await itemOf(id))
        if (who === null) return null
        const found = await deps.contact(who)
        return found === null ? null : { name: found.name, email: found.email }
      },
    }),

    /** A conversation's card back to the conversation, where it lives: its
     *  Dash task, opened in Dash, when there is one; else the Claude app on
     *  the session. Main opens either: the renderer's `openExternal` takes
     *  web pages and mail only. */
    'radar.conversation': cap({
      doors: ['ui'],
      params: idParams,
      run: async (_ctx, { id }): Promise<{ in: 'dash' | 'claude' }> => {
        const item = await itemOf(id)
        if (item.source !== 'chats') {
          throw new CapabilityError('NOT_FOUND', 'this item is not a conversation')
        }
        const linked =
          item.dash !== undefined && item.dash.state !== 'finished' ? item.dash.task : null
        return openConversation(sessionOf(item.signalId), linked)
      },
    }),

    /** Work sent to the Claude app: a new chat there with the prompt the
     *  person settled on written in, theirs to send. Main opens it, as the
     *  renderer's `openExternal` takes web pages and mail only. */
    'radar.inClaude': cap({
      doors: ['ui'],
      params: (raw) => ({ prompt: stringParam(paramsObject(raw), 'prompt').trim() }),
      run: async (_ctx, { prompt }): Promise<{ ok: true }> => {
        if (prompt === '') throw new CapabilityError('BAD_REQUEST', 'nothing to send')
        await deps.openLink(claudeNewUrl(prompt))
        return { ok: true }
      },
    }),

    /** A place only main opens (`shared/log-place.ts`), for an item or a
     *  line of a case's log: a mail thread in the system's Mail, a Dash task
     *  in Dash, a conversation where it lives. The renderer opens the rest
     *  itself. */
    'radar.reveal': cap({
      doors: ['ui'],
      params: (raw) => ({ href: stringParam(paramsObject(raw), 'href').trim() }),
      run: async (_ctx, { href }): Promise<{ in: 'dash' | 'claude' | 'mail' }> => {
        const target = targetOf(href)
        if (target?.kind === 'mail') {
          // The system's Mail finds a message by its Message-ID; the newest
          // one opens with its conversation.
          const newest = (await deps.messageIds(target.thread)).at(-1)
          if (newest === undefined) {
            throw new CapabilityError('NOT_FOUND', 'no message in it that Mail can find')
          }
          await deps.openLink(mailMessageUrl(newest))
          return { in: 'mail' }
        }
        if (target?.kind === 'dash') {
          await inDash(() => deps.dash.open(target.task))
          return { in: 'dash' }
        }
        if (target?.kind === 'conversation') return openConversation(target.session, null)
        throw new CapabilityError('BAD_REQUEST', `Radar opens no ${href} itself`)
      },
    }),

    'radar.snooze': cap({
      doors: ['ui', 'cli'],
      cli: {
        args: ['id', 'until?'],
        summary:
          'hide an item until: 3h, 2d, tomorrow, monday, next-week, or YYYY-MM-DD; or until something happens: --until-item <id> (closes), --until-person <name> (writes), --until "<what happens>" (wake it with `wake`)',
      },
      params: (raw) => {
        const p = paramsObject(raw)
        return {
          id: stringParam(p, 'id').trim(),
          ...snoozeParams(p, deps.now()),
          ...actorParams(p),
        }
      },
      run: async (_ctx, asked) => {
        const { id } = asked
        const actor: Actor = asked
        const snooze = snoozeOn(asked)
        const item = await itemOf(id)
        let change: OverrideChange
        let text: string
        if ('until' in snooze) {
          const at = snoozeUntil(snooze.until, deps.now())
          if (at === null) {
            throw new CapabilityError('BAD_REQUEST', `not a time to come back: ${snooze.until}`)
          }
          change = { kind: 'snooze', until: at }
          text = `Snoozed “${item.title}” until ${snooze.until}`
        } else {
          if ('item' in snooze.on) {
            if (snooze.on.item === id) {
              throw new CapabilityError('BAD_REQUEST', 'an item cannot wait for itself')
            }
            const other = await itemOf(snooze.on.item)
            text = `Snoozed “${item.title}” until “${other.title}” closes`
          } else if ('person' in snooze.on) {
            text = `Snoozed “${item.title}” until ${snooze.on.person} writes`
          } else {
            text = `Snoozed “${item.title}” until ${snooze.text}`
          }
          change = { kind: 'wait', on: snooze.on }
        }
        const print = await before(actor, id)
        const payload = await deps.radar.override(id, change)
        await receipt(actor, {
          verb: 'snooze',
          text,
          itemId: id,
          ...(print === undefined ? {} : { print }),
        })
        return payload
      },
      text: () => 'snoozed',
    }),

    /** Back now from a snooze, of a time or until something happens. */
    'radar.wake': cap({
      doors: ['ui', 'cli'],
      cli: { args: ['id'], summary: 'bring a snoozed item back now' },
      params: (raw) => ({ ...idParams(raw), ...actorParams(paramsObject(raw)) }),
      run: async (_ctx, { id, ...actor }) => {
        const print = await deps.radar.print(id)
        if (print.override?.snoozedUntil === undefined && print.override?.waitFor === undefined) {
          throw new CapabilityError('NOT_FOUND', `${id} is not snoozed`)
        }
        const title = (await deps.radar.titleOf(id)) ?? id
        const payload = await deps.radar.override(id, { kind: 'wake' })
        await receipt(actor, {
          verb: 'wake',
          text: `Woke “${title}”`,
          itemId: id,
          ...(actor.by === undefined ? {} : { print }),
        })
        return payload
      },
      text: () => 'awake',
    }),

    'radar.drop': cap({
      doors: ['ui', 'cli'],
      cli: { args: ['id'], summary: 'never show an item again, whatever happens there' },
      params: (raw) => ({ ...idParams(raw), ...actorParams(paramsObject(raw)) }),
      run: async (_ctx, { id, ...actor }) => {
        const item = await itemOf(id)
        const print = await before(actor, id)
        const payload = await deps.radar.override(id, { kind: 'drop' })
        await receipt(actor, {
          verb: 'drop',
          text: `Dropped “${item.title}”`,
          itemId: id,
          ...(print === undefined ? {} : { print }),
        })
        return payload
      },
      text: () => 'dropped',
    }),

    'radar.pin': cap({
      doors: ['ui', 'cli'],
      cli: { args: ['id'], flags: ['off'], summary: 'put an item first in Now; --off unpins it' },
      params: (raw) => {
        const p = paramsObject(raw)
        return { id: stringParam(p, 'id').trim(), off: flagParam(p, 'off'), ...actorParams(p) }
      },
      run: async (_ctx, { id, off, ...actor }) => {
        const item = await itemOf(id)
        const print = await before(actor, id)
        const payload = await deps.radar.override(id, { kind: 'pin', pinned: !off })
        await receipt(actor, {
          verb: 'pin',
          text: `${off ? 'Unpinned' : 'Pinned'} “${item.title}”`,
          itemId: id,
          ...(print === undefined ? {} : { print }),
        })
        return payload
      },
      text: ({ view }) => (view.now.some((i) => i.pinned) ? 'pinned' : 'unpinned'),
    }),

    /** Undo what the person said about an item: the window's Undo. */
    'radar.restore': cap({
      doors: ['ui'],
      params: (raw) => ({ ...idParams(raw), ...actorParams(paramsObject(raw)) }),
      run: async (_ctx, { id, ...actor }) => {
        const print = await before(actor, id)
        // A Dash task Done archived comes back to Dash's list too; Undo
        // archives it again when this is what brought it back.
        const unarchived = id.startsWith('dash:') && (await inDash(() => deps.dash.restore(id)))
        const payload = await deps.radar.override(id, { kind: 'restore' })
        await receipt(actor, {
          verb: 'restore',
          text: `Brought back “${(await deps.radar.titleOf(id)) ?? id}”`,
          itemId: id,
          ...(print === undefined ? {} : { print }),
          ...(unarchived ? { file: { kind: 'dash-archive' as const, itemId: id } } : {}),
        })
        return payload
      },
    }),

    /** The person's correction of what Radar derived: whose turn an item or
     *  a case is, and an item's next step. It outranks Radar's own reading
     *  until something new happens there. */
    'radar.correct': cap({
      doors: ['ui', 'cli'],
      cli: {
        args: ['id'],
        summary:
          'correct what Radar says: --ball me|<name> (whose turn it is) and --next "<text>" (its next step), on an item; --ball on a case, by its file. It holds until something new happens there',
      },
      writes: true,
      params: (raw) => {
        const p = paramsObject(raw)
        const ball = optionalStringParam(p, 'ball')?.trim().slice(0, 80)
        const next = optionalStringParam(p, 'next')?.trim().slice(0, 300)
        if ((ball === undefined || ball === '') && (next === undefined || next === '')) {
          throw new CapabilityError(
            'BAD_REQUEST',
            'say whose turn it is (--ball me or a name) or its next step (--next)',
          )
        }
        return {
          id: stringParam(p, 'id').trim(),
          ...(ball === undefined || ball === '' ? {} : { ball }),
          ...(next === undefined || next === '' ? {} : { next }),
          ...actorParams(p),
        }
      },
      run: async (_ctx, { id, ball, next, ...actor }) => {
        const at = new Date(deps.now()).toISOString()
        const mine = ball?.toLowerCase() === 'me'
        if (isCasePath(id)) {
          if (ball === undefined || next !== undefined) {
            throw new CapabilityError('BAD_REQUEST', 'a case takes --ball only')
          }
          const was = (await deps.cases.list()).find((c) => c.path === id)
          if (was === undefined) throw new CapabilityError('NOT_FOUND', `no case at ${id}`)
          // Kept as the keeper keeps it: it holds until an item in the case moves.
          const kept: KeptBall = mine
            ? { on: 'me', why: 'Your word', since: today(), at }
            : { on: 'them', who: ball, from: 'me', why: 'Your word', since: today(), at }
          await deps.cases.edit(id, { ball: kept })
          await receipt(actor, {
            verb: 'correct',
            text: `The ball in ${was.title} is ${mine ? 'on you' : `with ${ball}`}`,
            file: { kind: 'case', path: id, change: { ball: was.ball ?? null } },
          })
          deps.radar.changed()
          return deps.radar.payload()
        }
        const item = await itemOf(id)
        const print = await deps.radar.print(id)
        // A second word on the same version adds to the first.
        const prior = print.correction?.version === item.version ? print.correction : undefined
        const payload = await deps.radar.correct(id, {
          ...prior,
          ...(ball === undefined ? {} : { ball: mine ? 'me' : ball }),
          ...(next === undefined ? {} : { next }),
          version: item.version,
          at,
        })
        const said = [
          ...(ball === undefined ? [] : [mine ? 'it is on you' : `it is with ${ball}`]),
          ...(next === undefined ? [] : [`next: ${next}`]),
        ]
        await receipt(actor, {
          verb: 'correct',
          text: `“${item.title}”: ${said.join('; ')}`,
          itemId: id,
          ...(actor.by === undefined ? {} : { print }),
        })
        return payload
      },
      text: () => 'corrected',
    }),

    /** What Radar changed lately, as receipts, newest first. */
    'radar.log': cap({
      doors: ['ui', 'cli'],
      cli: {
        args: [],
        summary: 'what Radar changed lately, newest first, each with its id for `undo`; --limit n',
      },
      params: (raw) => {
        const v = paramsObject(raw ?? {})['limit']
        const n = v === undefined ? 20 : Number(v)
        if (!Number.isInteger(n) || n < 1) {
          throw new CapabilityError('BAD_REQUEST', 'limit is a whole number above 0')
        }
        return { limit: Math.min(n, ACTIONS_KEPT) }
      },
      run: async (_ctx, { limit }) => ({ entries: await deps.radar.receipts(limit) }),
      text: logText,
    }),

    /** A change taken back: the item as it was before it, and what it did
     *  to a file undone too. */
    'radar.undo': cap({
      doors: ['ui', 'cli'],
      cli: { args: ['id'], summary: 'undo a change by its receipt id (see `log`)' },
      writes: true,
      params: idParams,
      run: async (ctx, { id }): Promise<{ ok: true }> => {
        const action = await deps.radar.action(id)
        if (action === undefined) throw new CapabilityError('NOT_FOUND', `no receipt ${id}`)
        if (action.undone === true) throw new CapabilityError('CONFLICT', 'it is undone already')
        if (!action.undoable) throw new CapabilityError('BAD_REQUEST', 'this one cannot be undone')
        // Undoing it would revert a later change to the same item or file.
        const blocked = await deps.radar.blockedBy(id)
        if (blocked !== undefined) throw new CapabilityError('CONFLICT', blocked)
        if (action.file !== undefined) await undoFile(ctx, action.file)
        await deps.radar.undo(id)
        return { ok: true }
      },
      text: () => 'undone',
    }),

    /** A question for the person that comes back to them in Focus, rather than
     *  only at the end of a chat, until it is answered. */
    'radar.ask': cap({
      doors: ['ui', 'cli'],
      cli: {
        args: ['scope', 'question'],
        summary:
          'ask the person something only they can answer; it waits for them until answered. scope is all, project:<name> or case:<file>; --itemId <id> when it is about one item',
      },
      params: (raw) => {
        const p = paramsObject(raw)
        const scope = stringParam(p, 'scope').trim()
        if (!isScopeId(scope)) {
          throw new CapabilityError('BAD_REQUEST', 'scope is all, project:<name> or case:<file>')
        }
        const question = stringParam(p, 'question').trim().slice(0, 1_000)
        if (question === '') throw new CapabilityError('BAD_REQUEST', 'say what to ask')
        const itemId = optionalStringParam(p, 'itemId')?.trim()
        return {
          scope,
          question,
          ...(itemId === undefined || itemId === '' ? {} : { itemId }),
        }
      },
      run: async (_ctx, ask) => ({ id: (await deps.radar.ask(ask)).id }),
      text: (r) => `asked (${r.id})`,
    }),

    'radar.answered': cap({
      doors: ['ui', 'cli'],
      cli: { args: ['id'], summary: 'a question asked with `ask` is answered: it goes' },
      params: idParams,
      run: async (_ctx, { id }): Promise<{ ok: true }> => {
        await deps.radar.answered(id)
        return { ok: true }
      },
      text: () => 'answered',
    }),

    'radar.focus': cap({
      doors: ['ui', 'cli'],
      cli: {
        args: ['id?'],
        summary:
          'start a focus block on an item (or --title text); it runs --minutes, else until shortly before the next meeting',
      },
      params: (raw) => {
        const p = paramsObject(raw)
        const id = optionalStringParam(p, 'id')?.trim()
        const title = optionalStringParam(p, 'title')?.trim()
        const minutesRaw = p['minutes']
        const minutes =
          typeof minutesRaw === 'number'
            ? minutesRaw
            : minutesRaw === undefined
              ? undefined
              : Number(minutesRaw)
        if (minutes !== undefined && (!Number.isFinite(minutes) || minutes < 5 || minutes > 240)) {
          throw new CapabilityError('BAD_REQUEST', 'minutes is 5 to 240')
        }
        if ((id === undefined || id === '') && (title === undefined || title === '')) {
          throw new CapabilityError('BAD_REQUEST', 'name an item, or give the block a --title')
        }
        return {
          ...(id === undefined || id === '' ? {} : { id }),
          ...(title === undefined || title === '' ? {} : { title }),
          ...(minutes === undefined ? {} : { minutes: Math.round(minutes) }),
          ...actorParams(p),
        }
      },
      run: async (_ctx, { id, title, minutes, ...actor }) => {
        let payload: RadarPayload
        try {
          payload = await deps.radar.startFocus({
            ...(id === undefined ? {} : { itemId: id }),
            ...(title === undefined ? {} : { title }),
            ...(minutes === undefined ? {} : { minutes }),
          })
        } catch (e) {
          throw new CapabilityError('BAD_REQUEST', (e as Error).message)
        }
        await receipt(actor, {
          verb: 'focus',
          text: `Started a focus block on ${payload.focus?.title ?? title ?? id}`,
          ...(id === undefined ? {} : { itemId: id }),
        })
        return payload
      },
      text: (p) =>
        p.focus === null ? 'no focus' : `focus on ${p.focus.title} until ${p.focus.until}`,
    }),

    /** How the block went: done (the item too), continue (more minutes),
     *  blocked (on whom: a follow-up is made), or stopped. */
    'radar.focusEnd': cap({
      doors: ['ui', 'cli'],
      cli: {
        args: ['outcome'],
        summary:
          'end the focus block: done, continue (--minutes), blocked (--who name), or stopped',
      },
      writes: true,
      params: (raw) => {
        const p = paramsObject(raw)
        const outcome = stringParam(p, 'outcome')
        if (!['done', 'continue', 'blocked', 'stopped'].includes(outcome)) {
          throw new CapabilityError('BAD_REQUEST', 'outcome is done, continue, blocked or stopped')
        }
        const who = optionalStringParam(p, 'who')?.trim()
        if (outcome === 'blocked' && (who === undefined || who === '')) {
          throw new CapabilityError('BAD_REQUEST', 'say who it waits on (--who)')
        }
        const minutesRaw = p['minutes']
        const minutes = minutesRaw === undefined ? undefined : Number(minutesRaw)
        return {
          outcome: outcome as FocusOutcome,
          ...(who === undefined || who === '' ? {} : { who }),
          ...(minutes === undefined || !Number.isFinite(minutes)
            ? {}
            : { minutes: Math.min(240, Math.max(5, Math.round(minutes))) }),
          ...actorParams(p),
        }
      },
      run: async (ctx, { outcome, who, minutes, ...actor }) => {
        const before = await deps.radar.payload()
        const focus = before.focus
        if (focus === null) throw new CapabilityError('BAD_REQUEST', 'no focus block is running')
        if (outcome === 'done' && focus.itemId !== undefined) {
          await itemOf(focus.itemId)
            .then((item) => doneItem(ctx, item))
            .catch(() => undefined)
        }
        if (outcome === 'blocked' && who !== undefined) {
          const folder = await deps.taskFolder()
          await deps.createTask({
            title: `Waiting on ${who}: ${focus.title}`,
            ...(folder === '' ? {} : { folder }),
            extra: { tags: ['radar', 'waiting'] },
          })
          void deps.radar.sweep('tasks')
        }
        const payload = await deps.radar.endFocus(outcome, minutes)
        await receipt(actor, { verb: 'focusEnd', text: `Ended the focus block: ${outcome}` })
        return payload
      },
      text: (p) => (p.focus === null ? 'focus ended' : `focus until ${p.focus.until}`),
    }),

    /** Today's plan: the items the person chose, in their order. */
    'radar.plan': cap({
      doors: ['ui', 'cli'],
      cli: { args: ['ids'], many: ['ids'], summary: "choose today's items, in order, by id" },
      params: (raw) => {
        const v = paramsObject(raw)['ids']
        const ids = (Array.isArray(v) ? v : [v]).filter(
          (x): x is string => typeof x === 'string' && x.trim() !== '',
        )
        return { ids: ids.map((x) => x.trim()), ...actorParams(paramsObject(raw)) }
      },
      run: async (_ctx, { ids, ...actor }) => {
        const payload = await deps.radar.plan(ids)
        await receipt(actor, {
          verb: 'plan',
          text: `Planned today: ${(payload.today ?? []).map((i) => i.title).join(', ')}`,
        })
        return payload
      },
      text: (p) => (p.today ?? []).map((i) => i.title).join('\n'),
    }),

    'radar.week': cap({
      doors: ['cli'],
      cli: {
        args: [],
        summary: 'where the week went: time per project, what closed, switches today',
      },
      params: noParams,
      run: () => deps.radar.payload(),
      text: weekText,
    }),

    'radar.people': cap({
      doors: ['cli'],
      cli: { args: [], summary: 'who you owe something, and who owes you, with item ids' },
      params: noParams,
      run: () => deps.radar.payload(),
      text: peopleText,
    }),

    /** The projects and people file, made from the template when missing;
     *  its path, for the window to open. */
    'radar.projects': cap({
      doors: ['ui'],
      writes: true,
      params: noParams,
      run: async (ctx) => {
        const rel = vaultRelPath(PROJECTS_FILE)
        const abs = await lockPath(ctx.root, rel)
        await withFileLock(abs, async () => {
          if ((await readFile(abs, 'utf8').catch(() => null)) === null) {
            await writeAtomic(ctx.root, rel, PROJECTS_TEMPLATE)
          }
        })
        return { path: PROJECTS_FILE }
      },
    }),

    /** The person said what an item waits for: the items named and no
     *  others, none for nothing, or with `auto` Radar's own reading again. */
    'radar.after': cap({
      doors: ['ui', 'cli'],
      cli: {
        args: ['id', 'on'],
        flags: ['auto'],
        summary:
          'say which item another waits for, by their ids; "" for none; --auto takes your word back',
      },
      params: (raw) => {
        const p = paramsObject(raw)
        const on = p['on']
        return {
          id: stringParam(p, 'id').trim(),
          on: Array.isArray(on)
            ? on.filter((v): v is string => typeof v === 'string').slice(0, 8)
            : typeof on === 'string' && on.trim() !== ''
              ? [on.trim()]
              : [],
          auto: flagParam(p, 'auto'),
          ...actorParams(p),
        }
      },
      run: async (_ctx, { id, on, auto, ...actor }) => {
        const item = await itemOf(id)
        const others = []
        for (const other of on) others.push(await itemOf(other))
        if (on.includes(id)) {
          throw new CapabilityError('BAD_REQUEST', 'an item cannot wait for itself')
        }
        const print = await before(actor, id)
        const payload = await deps.radar.after(id, auto ? null : on)
        await receipt(actor, {
          verb: 'link',
          text: auto
            ? `“${item.title}” waits for what Radar reads again`
            : others.length === 0
              ? `“${item.title}” waits for nothing`
              : `“${item.title}” waits for ${others.map((o) => `“${o.title}”`).join(', ')}`,
          itemId: id,
          ...(print === undefined ? {} : { print }),
        })
        return payload
      },
      text: () => 'linked',
    }),

    /** The person moved an item to a project, or out of every one (''). */
    'radar.place': cap({
      doors: ['ui', 'cli'],
      cli: {
        args: ['id', 'project'],
        summary: 'move an item to another project, by its name in Radar/radar.yaml; "" for none',
      },
      params: (raw) => {
        const p = paramsObject(raw)
        return {
          id: stringParam(p, 'id').trim(),
          project: stringParam(p, 'project').trim().slice(0, 60),
          ...actorParams(p),
        }
      },
      run: async (_ctx, { id, project, ...actor }) => {
        const item = await itemOf(id)
        const print = await before(actor, id)
        const payload = await deps.radar.place(id, project)
        await receipt(actor, {
          verb: 'place',
          text:
            project === ''
              ? `Took “${item.title}” out of its project`
              : `Moved “${item.title}” to ${project}`,
          itemId: id,
          ...(print === undefined ? {} : { print }),
        })
        return payload
      },
      text: () => 'moved',
    }),

    /** Ask the curator to tidy up now, whenever it last ran. */
    /** New project: written into the projects file, so it is a column on
     *  the board at once and places what it names from now on. */
    'radar.addProject': cap({
      doors: ['ui', 'cli'],
      cli: {
        args: ['name'],
        many: ['repos', 'mail', 'keywords'],
        summary:
          'add a project: --repos owner/name, --mail example.com, --keywords word (each repeatable)',
      },
      writes: true,
      params: (raw) => {
        const p = paramsObject(raw)
        const name = stringParam(p, 'name').trim()
        if (name === '') throw new CapabilityError('BAD_REQUEST', 'name the project')
        const list = (key: string): string[] => {
          const v = p[key]
          const all = Array.isArray(v) ? v : typeof v === 'string' ? [v] : []
          return all
            .flatMap((x) => (typeof x === 'string' ? x.split(',') : []))
            .map((x) => x.trim().toLowerCase())
            .filter((x) => x !== '')
        }
        return {
          name,
          repos: list('repos'),
          mail: list('mail'),
          keywords: list('keywords'),
          ...actorParams(p),
        }
      },
      run: async (ctx, { by, scope, ...project }) => {
        const actor = actorOf(by, scope)
        const known = (await deps.radar.payload()).projectNames
        if (known.some((n) => n.toLowerCase() === project.name.toLowerCase())) {
          throw new CapabilityError('CONFLICT', `there is already a project called ${project.name}`)
        }
        await writeProject(ctx, project)
        await receipt(actor, { verb: 'addProject', text: `Added the project ${project.name}` })
        return deps.radar.payload()
      },
      text: () => 'added',
    }),

    /** New task: an agent writes the person's note into a task in the project. */
    'radar.write': cap({
      doors: ['ui'],
      params: (raw) => {
        const p = paramsObject(raw)
        const note = stringParam(p, 'note').trim()
        if (note === '') throw new CapabilityError('BAD_REQUEST', 'say what needs doing')
        const project = optionalStringParam(p, 'project')?.trim()
        return { note, ...(project === undefined || project === '' ? {} : { project }) }
      },
      run: async (_ctx, { note, project }) => {
        await deps.writer.write(note.slice(0, 4_000), project)
        return deps.radar.payload()
      },
    }),

    'radar.task': cap({
      doors: ['cli'],
      cli: {
        args: ['json?'],
        summary: "the written task (Radar's own new-task run only)",
        stdin: 'json',
        job: 'session',
      },
      params: (raw) => {
        const p = paramsObject(raw)
        return { session: stringParam(p, 'session'), json: stringParam(p, 'json') }
      },
      run: (_ctx, { session, json }) => deps.writer.answer(session, json),
      text: ({ title, path }) => `added "${title}" (${path})`,
    }),

    /** Read again what triage gave up on, and start triage now. */
    'radar.retriage': cap({
      doors: ['ui', 'cli'],
      cli: { args: [], summary: 'have triage read again the messages it could not read' },
      params: noParams,
      run: async () => {
        await deps.triage.retry()
        return deps.radar.payload()
      },
      text: () => 'reading again',
    }),

    'radar.tidy': cap({
      doors: ['ui'],
      params: noParams,
      run: async () => {
        deps.curator.kick(true)
        return deps.radar.payload()
      },
    }),

    /** Yes to a suggestion: the item closed (where it lives, as Done), or
     *  the project written into the projects file. */
    'radar.accept': cap({
      doors: ['ui'],
      writes: true,
      params: (raw) => ({ ...keyParams(raw), ...actorParams(paramsObject(raw)) }),
      run: async (ctx, { key, ...actor }) => {
        const p = await proposalOf(key)
        if (p.kind === 'close') {
          await doneItem(ctx, await itemOf(p.id), `Closed on Radar’s suggestion: ${p.reason}`)
        } else if (p.kind === 'case') {
          const path = casePathFor(p.title)
          await deps.cases.create(
            path,
            newCaseText({ ...p, today: new Date(deps.now()).toISOString().slice(0, 10) }),
          )
          // Its first ball, now rather than at the next sweep.
          deps.keeper.kick(path)
        } else {
          await writeProject(ctx, p)
        }
        const settled = await deps.radar.settle(key, false)
        // Kept once it happened, never for a yes that failed.
        await receipt(actor, {
          verb: 'accept',
          text: `Said yes to: ${p.kind === 'project' ? p.name : p.title}`,
        })
        return settled
      },
    }),

    /** No to a suggestion: it is not made again. */
    'radar.decline': cap({
      doors: ['ui'],
      params: (raw) => ({ ...keyParams(raw), ...actorParams(paramsObject(raw)) }),
      run: async (_ctx, { key, ...actor }) => {
        const p = await proposalOf(key)
        const settled = await deps.radar.settle(key, true)
        await receipt(actor, {
          verb: 'decline',
          text: `Said no to: ${p.kind === 'project' ? p.name : p.title}`,
        })
        return settled
      },
    }),

    /** Work on an item in Dash: its task opened, or one made for it, in the
     *  Dash project the person picked or the one it belongs in; or, with
     *  `task`, sent to a Dash task that is there already, which is told the
     *  person's words (else the brief) and becomes the item's, so two pieces
     *  of one job share one task and its context. */
    'radar.dash': cap({
      doors: ['ui', 'cli'],
      cli: {
        args: ['id'],
        summary:
          'work on an item in Dash: --task <dash task id> sends it to a task that is there (see `dashTasks`), else a new task starts, in --project <dash project id> when given; --prompt text is what the task is told, in place of the brief',
      },
      params: (raw) => {
        const p = paramsObject(raw)
        const project = optionalStringParam(p, 'project')?.trim()
        const task = optionalStringParam(p, 'task')?.trim()
        if (task !== undefined && task !== '' && project !== undefined && project !== '') {
          throw new CapabilityError('BAD_REQUEST', 'a task that is there has its project already')
        }
        // The person's own words for the task, in place of Radar's brief.
        const prompt = optionalStringParam(p, 'prompt')?.trim().slice(0, MAX_PROMPT)
        return {
          id: stringParam(p, 'id').trim(),
          ...(project === undefined || project === '' ? {} : { project }),
          ...(task === undefined || task === '' ? {} : { task }),
          ...(prompt === undefined || prompt === '' ? {} : { prompt }),
          ...actorParams(p),
        }
      },
      run: async (_ctx, { by, scope, ...asked }) => {
        const actor = actorOf(by, scope)
        const title = (await itemOf(asked.id)).title
        const sent = await toDash(asked)
        await receipt(actor, {
          verb: 'dash',
          text: `${sent.created ? 'Started Dash task' : 'Sent to Dash task'} ${sent.taskId}: “${title}”`,
          itemId: asked.id,
        })
        return sent
      },
      text: (r) => (r.created ? `started Dash task ${r.taskId}` : `in Dash task ${r.taskId}`),
    }),

    /** The tasks Dash has open, for the agent to send an item to one. */
    'radar.dashTasks': cap({
      doors: ['cli'],
      cli: {
        args: [],
        summary: 'the tasks Dash has open, each with its id, name, Dash project and state',
      },
      params: noParams,
      run: () => inDash(() => deps.dash.tasks()),
      text: (tasks) =>
        tasks.map((t) => [t.id, t.name, t.project ?? '', t.state].join('\t')).join('\n'),
    }),

    /** The item's Dash task closed, as its work went elsewhere: archived in
     *  Dash, where it can be restored, and no longer the item's, so the item
     *  stays open here (an item whose own task is archived is otherwise
     *  closed with it). A task another open item shares is only unlinked from
     *  this one, as it is still that item's. */
    'radar.closeDash': cap({
      doors: ['ui'],
      params: idParams,
      run: async (_ctx, { id }) => {
        const item = await itemOf(id)
        if (item.dash === undefined || item.dash.state === 'finished') {
          throw new CapabilityError('NOT_FOUND', 'no Dash task is on this')
        }
        const task = item.dash.task
        const shared = allItems(await deps.radar.payload()).some(
          (i) => i.id !== item.id && i.dash?.task === task && i.dash.state !== 'finished',
        )
        if (!shared) await inDash(() => deps.dash.archive(task))
        const payload = await deps.radar.unlinkDash(item.id)
        void deps.radar.sweep('dash')
        return payload
      },
    }),

    /** The person's hand on an item's workflow and its path: the next
     *  step, the one before, one by name, the preview marked tested; a step
     *  skipped or put back; a step of their own put in, marked done or
     *  taken out. One per call. Undoable: the path goes back to where it
     *  was (what Radar started since stays started). */
    'radar.step': cap({
      doors: ['ui', 'cli'],
      cli: {
        args: ['id', 'to?'],
        flags: ['tested', 'done'],
        summary: `move an item's workflow step, or change this one task's path (one per call): to next, back, or a step (${STEP_IDS.join(', ')}, or one of your own, x:…); --tested says its preview is tested, which moves Test on; --skip <step> passes over a step, --unskip <step> puts it back; --add '<title>' [--before <step>] puts in a step of your own (before the step it is at by default, and it goes there); --done marks the step of your own it is at done; --remove <x:…> takes one out`,
      },
      writes: true,
      params: (raw) => {
        const p = paramsObject(raw)
        const to = optionalStringParam(p, 'to')?.trim()
        if (to !== undefined && to !== '' && !STEP_TO.includes(to) && !isExtraStep(to)) {
          throw new CapabilityError(
            'BAD_REQUEST',
            `to is one of ${STEP_TO.join(', ')}, or a step of your own (x:…)`,
          )
        }
        const tested = flagParam(p, 'tested')
        const done = flagParam(p, 'done')
        const skip = stepParam(p, 'skip') as StepId | undefined
        const unskip = stepParam(p, 'unskip') as StepId | undefined
        const before = stepParam(p, 'before') as StepId | undefined
        const add = optionalStringParam(p, 'add')?.trim()
        const remove = optionalStringParam(p, 'remove')?.trim()
        if (remove !== undefined && remove !== '' && !isExtraStep(remove)) {
          throw new CapabilityError('BAD_REQUEST', 'remove takes a step of your own: x:…')
        }
        const given = [
          to !== undefined && to !== '',
          tested,
          done,
          skip !== undefined,
          unskip !== undefined,
          add !== undefined,
          remove !== undefined && remove !== '',
        ].filter(Boolean).length
        if (given !== 1) {
          throw new CapabilityError(
            'BAD_REQUEST',
            "say one: where to (next, back, a step), --tested, --skip <step>, --unskip <step>, --add '<title>', --done or --remove <x:…>",
          )
        }
        if (add === '') throw new CapabilityError('BAD_REQUEST', 'say what the step is')
        if (before !== undefined && add === undefined) {
          throw new CapabilityError('BAD_REQUEST', '--before goes with --add')
        }
        return {
          id: stringParam(p, 'id').trim(),
          ...(to === undefined || to === '' ? {} : { to: to as AnyStepId | 'next' | 'back' }),
          ...(tested ? { tested: true as const } : {}),
          ...(done ? { done: true as const } : {}),
          ...(skip === undefined ? {} : { skip }),
          ...(unskip === undefined ? {} : { unskip }),
          ...(add === undefined ? {} : { add }),
          ...(before === undefined ? {} : { before }),
          ...(remove === undefined || remove === '' ? {} : { remove }),
          ...actorParams(p),
        }
      },
      run: async (_ctx, { id, to, tested, done, skip, unskip, add, before, remove, ...actor }) => {
        const item = await itemOf(id)
        const { was } = await flowFor(item)
        const now = deps.now()
        const title = (w: WorkflowState, step: AnyStepId) => stepTitleOf(w, step)
        if (tested) {
          if (was.step !== 'test') {
            throw new CapabilityError('CONFLICT', `it is at ${stepTitle(was)}, not Test`)
          }
          // On to the next step and no further: the pass carries out what
          // follows (a pull request already open, a merge, the close).
          const tested = (w: WorkflowState): WorkflowState | Refused => {
            const next = markTested(w, now)
            return next === w
              ? { refused: 'nothing comes after Test: mark the item done when it is finished' }
              : next
          }
          if (isRefused(tested(was))) {
            throw new CapabilityError(
              'CONFLICT',
              'nothing comes after Test: mark the item done when it is finished',
            )
          }
          return changePath(item, was, tested, actor, (n) => `tested, on to ${stepTitle(n)}`)
        }
        if (skip !== undefined) {
          return changePath(
            item,
            was,
            (w) => skipStep(w, skip, now),
            actor,
            (n) =>
              n.step === was.step
                ? `skips ${title(was, skip)}`
                : `skips ${title(was, skip)}, on to ${stepTitle(n)}`,
          )
        }
        if (unskip !== undefined) {
          return changePath(
            item,
            was,
            (w) => unskipStep(w, unskip, now),
            actor,
            (n) =>
              n.step === was.step
                ? `${title(n, unskip)} is back in its path`
                : `${title(n, unskip)} is back in its path, and it is there now`,
          )
        }
        if (add !== undefined) {
          return changePath(
            item,
            was,
            (w) => addStep(w, add, before, now),
            actor,
            (n) => {
              const own = n.extra?.find((x) => !(was.extra ?? []).some((y) => y.id === x.id))
              return `put in a step of your own, ${own?.title ?? add}, before ${title(n, own?.before ?? before ?? 'build')}${n.step === own?.id ? ', and it is there now' : ''}`
            },
          )
        }
        if (done) {
          return changePath(
            item,
            was,
            (w) => doneStep(w, now),
            actor,
            (n) => `${stepTitle(was)} done${n.step === was.step ? '' : `, on to ${stepTitle(n)}`}`,
          )
        }
        if (remove !== undefined) {
          return changePath(
            item,
            was,
            (w) => removeStep(w, remove, now),
            actor,
            () => `took out the step of your own ${title(was, remove as AnyStepId)}`,
          )
        }
        const next = steer(was, to!, now)
        if (next === was) {
          if (to !== 'next' && to !== 'back' && was.skipped?.includes(to as StepId) === true) {
            throw new CapabilityError(
              'BAD_REQUEST',
              `${title(was, to!)} is skipped for it`,
              `Put it back with \`holi radar step ${id} --unskip ${to}\`.`,
            )
          }
          if (to !== 'next' && to !== 'back' && title(was, to!) === to) {
            throw new CapabilityError('BAD_REQUEST', `it has no step ${to}`)
          }
          throw new CapabilityError('BAD_REQUEST', `it is at ${stepTitle(was)} already`)
        }
        return changePath(
          item,
          was,
          (w) => {
            const moved = steer(w, to!, now)
            return moved === w ? { refused: `it cannot go to ${to} now` } : moved
          },
          actor,
          (n) => `moved to ${stepTitle(n)}`,
        )
      },
      text: () => 'changed',
    }),

    /** Another workflow for an item, at its first step. Undoable. */
    'radar.workflow': cap({
      doors: ['ui', 'cli'],
      cli: {
        args: ['id', 'workflow'],
        summary: `give an item another workflow, from its first step: ${WORKFLOW_IDS.join(' or ')}`,
      },
      writes: true,
      params: (raw) => {
        const p = paramsObject(raw)
        const workflow = stringParam(p, 'workflow').trim()
        if (!(WORKFLOW_IDS as readonly string[]).includes(workflow)) {
          throw new CapabilityError('BAD_REQUEST', `workflow is one of ${WORKFLOW_IDS.join(', ')}`)
        }
        return {
          id: stringParam(p, 'id').trim(),
          workflow: workflow as WorkflowId,
          ...actorParams(p),
        }
      },
      run: async (_ctx, { id, workflow, ...actor }) => {
        const item = await itemOf(id)
        const { state } = await deps.radar.workflowOf(item)
        if ((state?.workflow ?? workflowFor(item)) === workflow) {
          // Radar's guess, chosen by the person: theirs now, where it is.
          // It asks for no more than a Send would, so Radar starts nothing
          // by itself for it (no review brief) until the person's own hand
          // moves it, sends it or clicks its step's action (`held`).
          if (state?.guessed === true) {
            return changePath(
              item,
              state,
              (w) =>
                w.guessed === true
                  ? confirmGuess(w, deps.now())
                  : { refused: 'it is not a guess any more' },
              actor,
              () => `a ${WORKFLOWS[workflow].title.toLowerCase()}, by your choice`,
              'workflow',
              true,
            )
          }
          // Plain by default and nothing stored: the person's word is kept,
          // so Radar never guesses it is code work later.
          if (state === undefined && workflow === 'plain') {
            return setWorkflowTo(item, workflow, actor, (stored) => {
              if (stored !== undefined && flowStateOf(item, stored) !== undefined) {
                throw new CapabilityError('CONFLICT', 'its workflow changed since: look again')
              }
            })
          }
          throw new CapabilityError('BAD_REQUEST', `it is ${WORKFLOWS[workflow].title} already`)
        }
        return setWorkflowTo(item, workflow, actor)
      },
      text: () => 'switched',
    }),

    /** The current step's action, on the person's click: open the pull
     *  request (its Dash task is told to), merge it, ask for a review (its
     *  page opened), mark the preview tested, review again, start the
     *  preview. Kept as a receipt, but it cannot be undone. */
    'radar.act': cap({
      doors: ['ui', 'cli'],
      cli: {
        args: ['id'],
        summary: `do what an item's workflow step offers now: its action, or --action ${ACTION_IDS.join('|')} when that is the one it offers (--step <step> says which step it is meant for). Opening and merging a pull request leave this machine`,
      },
      writes: true,
      params: (raw) => {
        const p = paramsObject(raw)
        const action = optionalStringParam(p, 'action')?.trim()
        if (
          action !== undefined &&
          action !== '' &&
          !(ACTION_IDS as readonly string[]).includes(action)
        ) {
          throw new CapabilityError('BAD_REQUEST', `action is one of ${ACTION_IDS.join(', ')}`)
        }
        const step = stepParam(p, 'step', true)
        return {
          id: stringParam(p, 'id').trim(),
          ...(action === undefined || action === '' ? {} : { action: action as StepAction['id'] }),
          ...(step === undefined ? {} : { step }),
          ...actorParams(p),
        }
      },
      run: async (
        _ctx,
        { id, action: asked, step: meant, ...actor },
      ): Promise<{ ok: true; opened?: string }> => {
        const item = await itemOf(id)
        const { state, evidence } = await deps.radar.workflowOf(item)
        // Only what the step offers now, read now: a click meant for a step
        // or an action that is no longer there does nothing.
        const offered = state === undefined ? null : stepView(item, state, evidence)
        const action = asked ?? offered?.action?.id
        if (state === undefined || offered === null || action === undefined) {
          throw new CapabilityError('BAD_REQUEST', 'its step has nothing to do here')
        }
        if (meant !== undefined && meant !== state.step) {
          throw new CapabilityError(
            'CONFLICT',
            `it is at ${stepTitle(state)} now, not ${meant}: look again`,
          )
        }
        // Nothing follows the step: the ordinary close, undoable, is `done`.
        if (action === 'close') {
          throw new CapabilityError(
            'BAD_REQUEST',
            `nothing follows its step: close it with \`holi radar done ${id} --why finished\``,
          )
        }
        const fits =
          action === 'done-step'
            ? isExtraStep(state.step)
            : !isExtraStep(state.step) && ACTION_STEP[action].includes(state.step)
        if (!fits) {
          throw new CapabilityError(
            'CONFLICT',
            `it is at ${stepTitle(state)}: ${action} is not for this step`,
          )
        }
        if (offered.action?.id !== action) {
          throw new CapabilityError(
            'CONFLICT',
            `its step does not offer ${action} now: ${offered.line}`,
          )
        }
        // A step of the person's own, done: a change of its path, undoable.
        if (action === 'done-step') {
          await changePath(
            item,
            state,
            (w) => doneStep(w, deps.now()),
            actor,
            (n) =>
              n.step === state.step
                ? `${stepTitle(state)} done`
                : `${stepTitle(state)} done, on to ${stepTitle(n)}`,
          )
          return { ok: true }
        }
        if (acting.has(id)) throw new CapabilityError('CONFLICT', 'that is under way already')
        acting.add(id)
        try {
          const done = await act(item, evidence, action)
          await receipt(actor, { verb: 'act', text: `“${item.title}”: ${done.text}`, itemId: id })
          void deps.radar.flowPass()
          return done.opened === undefined ? { ok: true } : { ok: true, opened: done.opened }
        } finally {
          acting.delete(id)
        }
      },
      text: (r) => (r.opened === undefined ? 'done' : `opened ${r.opened}`),
    }),

    /** Where an item's step happens: its Dash task, a web address (the dev
     *  preview, started first when it is not running; the pull request),
     *  or where the item lives. With `preview`, the dev preview a Review,
     *  Pull request or Merge step offers beside its place
     *  (`FlowView.preview`), started the same way. */
    'radar.where': cap({
      doors: ['ui', 'cli'],
      cli: {
        args: ['id'],
        flags: ['preview'],
        summary:
          "where an item's workflow step happens: its Dash task, or an address (the dev preview, started if it is not running; the pull request); --preview: the dev preview offered at review or beside a pull request, its frontend and backend started if they are not running",
      },
      // It may start the preview's services.
      writes: true,
      params: (raw) => {
        const p = paramsObject(raw)
        return {
          id: stringParam(p, 'id').trim(),
          ...(flagParam(p, 'preview') ? { preview: true as const } : {}),
        }
      },
      run: async (_ctx, { id, preview = false }): Promise<PlaceTarget> => {
        const item = await itemOf(id)
        if (preview) {
          // The preview beside the step's place, at Review, Pull request
          // and Merge: its Dash task's (its own, else the one on its branch).
          const { state, evidence } = await deps.radar.workflowOf(item)
          const offered = state === undefined ? null : stepView(item, state, evidence)
          const task = previewTaskOf(evidence)
          if (offered?.preview === undefined || task === undefined) {
            throw new CapabilityError('NOT_FOUND', 'its step offers no preview')
          }
          const url = (await previewUrl(task, true))!
          return { kind: 'url', url }
        }
        const kind = item.flow?.place?.kind
        if (kind === undefined || kind === 'source') return { kind: 'source' }
        const { evidence } = await deps.radar.workflowOf(item)
        const task = evidence.dash?.archived === true ? undefined : evidence.dash?.task
        if (kind === 'dash') return task === undefined ? { kind: 'source' } : { kind: 'dash', task }
        if (kind === 'preview') {
          const url = task === undefined ? undefined : await previewUrl(task)
          if (url !== undefined) return { kind: 'url', url }
          return task === undefined ? { kind: 'source' } : { kind: 'dash', task }
        }
        const url = evidence.pr?.url ?? item.url
        return url === undefined ? { kind: 'source' } : { kind: 'url', url }
      },
      text: (r) =>
        r.kind === 'dash' ? `Dash task ${r.task}` : r.kind === 'url' ? r.url : 'where it lives',
    }),

    /** An item's whole text, for the person who opened it. */
    'radar.details': cap({
      doors: ['ui'],
      params: idParams,
      run: async (_ctx, { id }) => deps.details(await itemOf(id)),
    }),

    /** The Dash projects an item can start in, the one it belongs in first. */
    'radar.dashProjects': cap({
      doors: ['ui'],
      params: idParams,
      run: async (_ctx, { id }) => {
        const item = await itemOf(id)
        return inDash(() => deps.dash.choices(item))
      },
    }),

    'radar.cases': cap({
      doors: ['ui', 'cli'],
      cli: {
        args: [],
        summary:
          "the person's cases (larger work over weeks): whose turn each is, how far it is, why, and its file",
      },
      params: noParams,
      run: async () => (await deps.radar.payload()).cases,
      text: (cases) => (cases.length === 0 ? 'no cases yet' : casesText(cases).join('\n')),
    }),

    /** An item put in a case, or taken out of it. */
    'radar.caseItem': cap({
      doors: ['ui', 'cli'],
      cli: {
        args: ['path', 'id'],
        flags: ['remove'],
        summary:
          "put an item in a case, by the case's file and the item's id; --remove takes it out",
      },
      writes: true,
      params: (raw) => {
        const p = paramsObject(raw)
        return {
          path: stringParam(p, 'path'),
          id: stringParam(p, 'id').trim(),
          remove: flagParam(p, 'remove'),
          ...actorParams(p),
        }
      },
      run: async (_ctx, { path, id, remove, ...actor }) => {
        const was = (await deps.cases.list()).find((c) => c.path === path)
        const link = was?.items.find((l) => l.id === id)
        let back: CaseChange | undefined
        let text: string
        if (remove) {
          await deps.cases.edit(path, { remove: [id] })
          back = link === undefined ? undefined : { add: [link] }
          text = `Took “${link?.title ?? id}” out of ${was?.title ?? path}`
        } else {
          const item = await itemOf(id)
          await deps.cases.edit(path, { add: [{ id: item.id, title: item.title }] })
          back = link === undefined ? { remove: [id] } : undefined
          text = `Put “${item.title}” in ${was?.title ?? path}`
        }
        await receipt(actor, {
          verb: 'case',
          text,
          itemId: id,
          ...(back === undefined ? {} : { file: { kind: 'case' as const, path, change: back } }),
        })
        deps.radar.changed()
        return deps.radar.payload()
      },
      text: () => 'changed',
    }),

    /** A step of what done means ticked, or not. */
    'radar.caseStep': cap({
      doors: ['ui'],
      writes: true,
      params: (raw) => {
        const p = paramsObject(raw)
        return {
          path: stringParam(p, 'path'),
          step: stringParam(p, 'step'),
          done: flagParam(p, 'done'),
        }
      },
      run: async (_ctx, { path, step, done }) => {
        await deps.cases.edit(path, done ? { tick: [step] } : { untick: [step] })
        deps.radar.changed()
        return deps.radar.payload()
      },
    }),

    /** A case marked done, or open again. */
    'radar.caseDone': cap({
      doors: ['ui', 'cli'],
      cli: {
        args: ['path'],
        flags: ['done'],
        summary: 'close a case by its file with --done; without it, open it again',
      },
      writes: true,
      params: (raw) => {
        const p = paramsObject(raw)
        return { path: stringParam(p, 'path'), done: flagParam(p, 'done'), ...actorParams(p) }
      },
      run: async (_ctx, { path, done, ...actor }) => {
        const was = (await deps.cases.list()).find((c) => c.path === path)
        await deps.cases.edit(path, {
          done,
          log: [{ date: today(), text: done ? 'Marked done.' : 'Opened again.' }],
        })
        await receipt(actor, {
          verb: 'caseDone',
          text: `${done ? 'Closed' : 'Opened again'} the case ${was?.title ?? path}`,
          ...(was === undefined || was.done === done
            ? {}
            : { file: { kind: 'case' as const, path, change: { done: was.done } } }),
        })
        deps.radar.changed()
        return deps.radar.payload()
      },
      text: () => 'changed',
    }),

    /** Have the keeper read one case now. */
    'radar.caseKeep': cap({
      doors: ['ui'],
      params: (raw) => ({ path: stringParam(paramsObject(raw), 'path') }),
      run: async (_ctx, { path }) => {
        deps.keeper.kick(path)
        return deps.radar.payload()
      },
    }),

    'radar.keep': cap({
      doors: ['cli'],
      cli: {
        args: ['json?'],
        summary: "the case keeper's answer (Radar's own case keeper run only)",
        stdin: 'json',
        job: 'session',
      },
      params: (raw) => {
        const p = paramsObject(raw)
        return { session: stringParam(p, 'session'), json: stringParam(p, 'json') }
      },
      run: (_ctx, { session, json }) => deps.keeper.answer(session, json),
      text: ({ kept }) => `updated ${kept} case${kept === 1 ? '' : 's'}`,
    }),

    'radar.curate': cap({
      doors: ['cli'],
      cli: {
        args: ['json?'],
        summary: "the tidy-up's answer (Radar's own tidy-up run only)",
        stdin: 'json',
        job: 'session',
      },
      params: (raw) => {
        const p = paramsObject(raw)
        return { session: stringParam(p, 'session'), json: stringParam(p, 'json') }
      },
      run: (_ctx, { session, json }) => deps.curator.answer(session, json),
      text: ({ assigned, suggested }) =>
        `placed ${assigned} item${assigned === 1 ? '' : 's'}; ${suggested} suggestion${suggested === 1 ? '' : 's'} for the person`,
    }),

    'radar.verdict': cap({
      doors: ['cli'],
      cli: {
        args: ['json?'],
        summary: "triage's answer for its batch (Radar's triage run only)",
        stdin: 'json',
        job: 'session',
      },
      params: (raw) => {
        const p = paramsObject(raw)
        return { session: stringParam(p, 'session'), json: stringParam(p, 'json') }
      },
      run: (_ctx, { session, json }) => deps.triage.verdict(session, json),
      text: ({ saved, left }) =>
        left === 0
          ? `saved ${saved}; the batch is done`
          : `saved ${saved}; ${left} still to answer`,
    }),

    'radar.progress': cap({
      doors: ['cli'],
      cli: {
        args: ['json?'],
        summary: "where conversations stand (Radar's own conversations run only)",
        stdin: 'json',
        job: 'session',
      },
      params: (raw) => {
        const p = paramsObject(raw)
        return { session: stringParam(p, 'session'), json: stringParam(p, 'json') }
      },
      run: (_ctx, { session, json }) => deps.conversations.answer(session, json),
      text: ({ saved, left }) =>
        left === 0
          ? `saved ${saved}; the batch is done`
          : `saved ${saved}; ${left} still to answer`,
    }),

    /** Whether the Stop hook is in the person's Claude Code settings. */
    'radar.hook': cap({
      doors: ['ui'],
      params: noParams,
      run: async () => ({ state: await deps.hook.state() }),
    }),

    /** Put the Stop hook into the person's Claude Code settings, or take it
     *  out: everything else in the file stays as it is. */
    'radar.setHook': cap({
      doors: ['ui'],
      params: (raw) => ({ on: flagParam(paramsObject(raw), 'on') }),
      run: async (_ctx, { on }) => {
        try {
          return { state: await deps.hook.set(on) }
        } catch (e) {
          throw new CapabilityError('BAD_REQUEST', (e as Error).message)
        }
      },
    }),

    'radar.report': cap({
      doors: ['cli'],
      cli: {
        args: ['json?'],
        summary: "what the connected tools hold (Radar's connected-tools run only)",
        stdin: 'json',
        job: 'session',
      },
      params: (raw) => {
        const p = paramsObject(raw)
        return { session: stringParam(p, 'session'), json: stringParam(p, 'json') }
      },
      run: async (_ctx, { session, json }) => deps.mcp.report(session, json, deps.now()),
      text: ({ items }) => `reported ${items} item${items === 1 ? '' : 's'}`,
    }),

    'radar.discordStatus': cap({
      doors: ['ui'],
      params: noParams,
      run: async () => ({ hasToken: await deps.discord.hasToken() }),
    }),

    /** The bot's token, kept encrypted on this machine; null forgets it. */
    'radar.setDiscordToken': cap({
      doors: ['ui'],
      params: (raw) => {
        const token = paramsObject(raw)['token']
        if (token !== null && typeof token !== 'string') {
          throw new CapabilityError('BAD_REQUEST', 'token must be text or null')
        }
        return { token: token === null ? null : token.trim() || null }
      },
      run: async (_ctx, { token }) => {
        await deps.discord.setToken(token)
        void deps.radar.sweep('discord')
        return { hasToken: token !== null }
      },
    }),
  } satisfies CapabilityTable

  return {
    ...table,
    /** The verbs, for an agent that has not learned them: no turn spent
     *  finding out what `done --why` takes. */
    'radar.help': cap({
      doors: ['cli'],
      cli: {
        args: [],
        summary: 'every radar verb with its arguments and the values they take',
      },
      params: noParams,
      run: async () => ({ text: helpText(table) }),
      text: (r) => r.text,
    }),
  } satisfies CapabilityTable
}

export type RadarCapabilities = ReturnType<typeof radarCapabilities>
