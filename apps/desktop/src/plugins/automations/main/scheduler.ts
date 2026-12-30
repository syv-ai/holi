import { createHash } from 'node:crypto'
import { lstat, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { exactPath } from '@holi/shared/path-safety-node'
import type { AgentProviderId } from '@holi/shared'
import {
  describeSchedule,
  dueRun,
  isLocalOnlyPath,
  holiSlug,
  oneLine,
  interestOf,
  NO_INTEREST,
  isScheduleFilePath,
  latestDueRun,
  MIN_SCHEDULE_GAP_MINUTES,
  neverComesError,
  neverStartsError,
  nextRun,
  onTimeMoment,
  parseScheduleFile,
  quoteIdentifier,
  runStart,
  scheduleApprovalText,
  scheduleFileNameError,
  scheduleFileText,
  scheduleSlug,
  SCHEDULES_DIR,
  vaultRelPath,
  filesDiffer,
  startsTooSoon,
  triggerAccountError,
  type ScheduleDef,
  type UnreadFile,
  type ScheduleDraft,
  type RunStart,
  type Trigger,
  type VaultEvent,
  type VaultSnapshot,
} from '@holi/shared'
import {
  CapabilityError,
  DefaultAgentUnknownError,
  startMachineClock,
  within,
  type AgentRunStatus,
  stopRunsOfRemoved,
  type Door,
  type EndedRuns,
  type JsonFileStore,
  type MachineClock,
  withFileLocks,
  writeAtomic,
} from '../../../main/plugin-api'
import {
  createTriggerRouter,
  describeBatch,
  fileEvents,
  type Batch,
  type MomentSource,
  type RoutedSchedule,
} from './router'
import {
  listSchedulesFolder,
  schedulePath,
  SchedulesFolderFault,
  type SchedulePathFault,
} from './schedule-path'

export interface SessionSummary {
  id: string
  name: string
  state: 'needs-you' | 'working' | 'idle'
  outcome?: 'completed' | 'failed' | 'aborted'
  error?: string
}

export interface HoliContext {
  id: string
  name: string
  provider: AgentProviderId
  approval: string
  model?: string
}

export type Launched = { ok: true; sessionId: string } | { ok: false; message: string }

/** @public */
export interface HoliRuns {
  context(vault: SchedulerVault, id: string): Promise<HoliContext | { error: string }>
  launch(
    vault: SchedulerVault,
    id: string,
    args: {
      approval: string
      provider: AgentProviderId
      name: string
      prompt: string
      model?: string
      allow: readonly string[]
    },
  ): Promise<Launched>
}

const HOLIS_OFF = 'Holis are off in this vault.'
/** @public */
export const TICK_MS = 30_000
/** @public */
export const FIRST_TICK_MS = 5_000
const ON_TIME_GRACE_MS = 2 * TICK_MS
/** @public */
export const RUNS_KEPT = 20
const CLOSE_POLL_MS = 2_000
const CLOSE_POLLS = 15
const MISSED_STOP_MS = 60_000
const SETTLE_CHECKS = 4
const TURN_ENDS_KEPT = 200

type RunTrigger = 'schedule' | 'manual' | 'event'

export interface RunRecord {
  at: string
  trigger: RunTrigger
  outcome: 'started' | 'skipped' | 'failed'
  jobId?: string
  message?: string
  cause?: string
  finishedAt?: string
  scheduledAt?: string | null
  kept?: true
  stopped?: true
}

interface ScheduleState {
  approved?: string
  approvedAt?: string
  lastRun?: string
  momentsSince?: Partial<Record<MomentSource, string>>
  runs: RunRecord[]
}

export type SchedulesFile = Record<string, Record<string, ScheduleState>>

type ScheduleStatus = 'on' | 'off' | 'changed' | 'invalid'

export interface ScheduleSummary {
  path: string
  slug: string
  local: boolean
  name: string
  status: ScheduleStatus
  waiting?: true
  runStatusUnknown?: true
  pendingEvents?: number
  error?: string
  unread?: UnreadFile
  when?: string
  crons?: string[]
  on?: Trigger[]
  at?: string
  holi?: string
  holiName?: string
  model?: string
  allow?: string[]
  catchUpMinutes?: number
  prompt?: string
  revision?: string
  fingerprint?: string
  nextRun?: string
  lastRun?: string
  runs: RunRecord[]
  live?: { id: string; state: SessionSummary['state'] }
}

export type ScheduleList =
  { schedules: ScheduleSummary[] } | { fault: SchedulePathFault; message: string }

const DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/

function storedTime(raw: unknown): raw is string {
  const parts = typeof raw === 'string' ? DATE_TIME.exec(raw) : null
  if (parts === null || Number.isNaN(Date.parse(parts[0]))) return false
  const [year, month, day] = parts.slice(1).map(Number) as [number, number, number]
  return new Date(Date.UTC(year, month - 1, day)).getUTCDate() === day
}

const text = (raw: unknown): boolean => typeof raw === 'string'

const RUN_TRIGGERS: Record<RunTrigger, true> = { schedule: true, manual: true, event: true }
const RUN_OUTCOMES: Record<RunRecord['outcome'], true> = {
  started: true,
  skipped: true,
  failed: true,
}
const named =
  (names: Record<string, true>) =>
  (raw: unknown): boolean =>
    typeof raw === 'string' && Object.hasOwn(names, raw)

type RequiredKey<T> = { [K in keyof T]-?: object extends Pick<T, K> ? never : K }[keyof T]
type Reads<K extends PropertyKey> = Record<K, (raw: unknown) => boolean>

const RUN_NEEDS: Reads<RequiredKey<RunRecord>> = {
  at: storedTime,
  trigger: named(RUN_TRIGGERS),
  outcome: named(RUN_OUTCOMES),
}
const RUN_MAY_HOLD: Reads<Exclude<keyof RunRecord, RequiredKey<RunRecord> | 'scheduledAt'>> = {
  jobId: text,
  message: text,
  cause: text,
  finishedAt: storedTime,
  kept: (raw) => raw === true,
  stopped: (raw) => raw === true,
}

function storedMoment(raw: unknown): string | null {
  const time = typeof raw === 'string' ? Date.parse(raw) : NaN
  return Number.isFinite(time) && new Date(time).toISOString() === raw ? raw : null
}

function runRecordOf(raw: unknown): RunRecord | null {
  if (raw === null || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (!Object.entries(RUN_NEEDS).every(([key, reads]) => reads(r[key]))) return null
  const unread = new Set(
    Object.entries(RUN_MAY_HOLD)
      .filter(([key, reads]) => r[key] !== undefined && !reads(r[key]))
      .map(([key]) => key),
  )
  return {
    ...Object.fromEntries(Object.entries(r).filter(([key]) => !unread.has(key))),
    ...(r['scheduledAt'] === undefined ? {} : { scheduledAt: storedMoment(r['scheduledAt']) }),
  } as unknown as RunRecord
}

export function parseSchedulesFile(raw: unknown): SchedulesFile {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: SchedulesFile = Object.create(null)
  for (const [remote, vault] of Object.entries(raw as Record<string, unknown>)) {
    if (vault === null || typeof vault !== 'object' || Array.isArray(vault)) continue
    const schedules: Record<string, ScheduleState> = Object.create(null)
    for (const [path, value] of Object.entries(vault as Record<string, unknown>)) {
      if (value === null || typeof value !== 'object' || Array.isArray(value)) continue
      const v = value as Record<string, unknown>
      const runs = Array.isArray(v['runs'])
        ? (v['runs'] as unknown[]).flatMap((run) => runRecordOf(run) ?? [])
        : []
      schedules[path] = {
        ...Object.fromEntries(
          Object.entries(v).filter(
            ([key]) => !['runs', 'approved', 'approvedAt', 'lastRun', 'momentsSince'].includes(key),
          ),
        ),
        ...(typeof v['approved'] === 'string' ? { approved: v['approved'] } : {}),
        ...(storedTime(v['approvedAt']) ? { approvedAt: v['approvedAt'] } : {}),
        ...(storedTime(v['lastRun']) ? { lastRun: v['lastRun'] } : {}),
        ...momentsSinceOf(v['momentsSince']),
        runs: keepRuns(runs),
      }
    }
    out[remote] = schedules
  }
  return out
}

function momentsSinceOf(raw: unknown): Pick<ScheduleState, 'momentsSince'> {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const r = raw as Record<string, unknown>
  const out: Partial<Record<MomentSource, string>> = {}
  const task = r['task']
  if (storedTime(task)) out['task'] = task
  for (const [source, value] of Object.entries(r)) {
    if (source.startsWith('calendar:') && storedTime(value))
      (out as Record<string, string>)[source] = value
  }
  return { momentsSince: out }
}

interface SchedulerVault {
  remote: string
  root: string
}

export interface LastTurn {
  at: number
  brought: ReadonlyMap<string, number>
}

export interface SchedulerDeps {
  activationSignal?: AbortSignal
  signApproval: import('../../../main/plugin-api').SignApproval
  store: JsonFileStore<SchedulesFile>
  provider(root: string): Promise<AgentProviderId>
  googleServices(vault: SchedulerVault): Promise<{
    mail: ReadonlySet<string> | ReadonlyMap<string, string>
    calendar: ReadonlySet<string> | ReadonlyMap<string, string>
  } | null>
  sessions: {
    launch(args: {
      name: string
      prompt: string
      provider: AgentProviderId
      model?: string
      allow?: readonly string[]
      system?: string
    }): Promise<Launched>
    sessions(): SessionSummary[]
    runStatus(id: string): Promise<AgentRunStatus>
    stop(id: string): Promise<{ ok: true } | { ok: false; message: string }>
    stopRuns(ids: readonly string[]): Promise<EndedRuns>
    watched(id: string): boolean | Promise<boolean>
    onTurnEnd(listener: (id: string, pending: number | null) => void): () => void
  }
  lastTurn?: (jobId: string) => Promise<LastTurn | null>
  emit(remote: string, name: string, payload: unknown): void
  holi?: HoliRuns
  workLog?: (root: string, at: Date, text: string) => Promise<void>
  tell?: (event: VaultEvent) => void
  now?: () => Date
  tickMs?: number
  firstTickMs?: number
  closePollMs?: number
  stopWaitMs?: number
  goneWaitMs?: number
  note?: (msg: string) => void
  log?: (msg: string) => void
  warn?: (msg: string) => void
  idleTick?: () => void
  onPowerChange(listener: (state: 'suspend' | 'resume') => void): () => void
}

export interface Scheduler {
  attach(vault: SchedulerVault): void
  detach(): void
  list(vault: SchedulerVault): Promise<ScheduleList>
  enable(vault: SchedulerVault, ref: string, seen?: string): Promise<ScheduleSummary>
  disable(vault: SchedulerVault, ref: string): Promise<ScheduleSummary>
  run(vault: SchedulerVault, ref: string, door?: Door): Promise<RunRecord>
  save(
    vault: SchedulerVault,
    draft: ScheduleDraft,
    path?: string,
    revision?: string,
  ): Promise<ScheduleSummary>
  remove(vault: SchedulerVault, ref: string): Promise<void>
  runsStopping(jobs: readonly string[]): Promise<void>
  runsStopped(
    vault: SchedulerVault,
    args: { jobs: readonly string[]; stopped: readonly string[]; holi: string },
  ): Promise<void>
  tick(): Promise<void>
  turnEnded(jobId: string, pending?: number | null): Promise<void>
  sessionsChanged(sessions: readonly SessionSummary[]): void
  hear(event: VaultEvent): void
  snapshot(snapshot: VaultSnapshot): void
  dispose(): Promise<void>
}

interface FileEntry {
  path: string
  text?: string
  unread?: UnreadFile
  parsed: ReturnType<typeof parseScheduleFile>
  provider?: AgentProviderId
  holi?: HoliContext | { error: string }
  accountsUnavailable?: boolean
  serviceBindings?: readonly (readonly [string, string, string])[]
  agentUnknown?: string
}

interface SchedulesFolder {
  entries: FileEntry[]
  fault: SchedulesFolderFault | null
}

type ValidEntry = FileEntry & {
  parsed: { ok: true; def: ScheduleDef }
  provider: AgentProviderId
}

const fingerprint = (entry: ValidEntry): string =>
  createHash('sha256')
    .update(scheduleApprovalText(entry.parsed.def))
    .update(`\nprovider:${entry.provider}`)
    .update(entry.holi !== undefined && 'approval' in entry.holi ? `\n${entry.holi.approval}` : '')
    .update(
      entry.serviceBindings?.length
        ? `\nservices:${JSON.stringify(entry.serviceBindings ?? [])}`
        : '',
    )
    .digest('hex')

const errorOf = (entry: FileEntry): string | null =>
  !entry.parsed.ok
    ? entry.parsed.error
    : (scheduleFileNameError(entry.path) ??
      neverStartsError(entry.parsed.def) ??
      entry.agentUnknown ??
      (entry.accountsUnavailable
        ? 'Google connections are temporarily unavailable'
        : entry.holi !== undefined && 'error' in entry.holi
          ? entry.holi.error
          : null))

const latestStarted = (runs: readonly RunRecord[]): RunRecord | undefined =>
  runs.find((r) => r.outcome === 'started')

const sessionOf = (
  run: RunRecord | undefined,
  sessions: readonly SessionSummary[],
): SessionSummary | undefined =>
  run?.jobId === undefined ? undefined : sessions.find((s) => s.id === run.jobId)

const startOf = (trigger: RunTrigger, at: Date, moment: number | null): RunStart =>
  runStart(at.getTime(), trigger === 'schedule' ? (moment ?? undefined) : undefined)

const askedAgain = (def: ScheduleDef, trigger: RunTrigger): boolean =>
  trigger === 'event' || (trigger === 'schedule' && def.when?.kind === 'at')

function refusalOf(
  def: ScheduleDef,
  previous: RunRecord | undefined,
  sessions: readonly SessionSummary[],
  start: {
    trigger: RunTrigger
    at: Date
    due: Date
    floored: boolean
    launchedAt: number | undefined
  },
): string | null {
  const next = startOf(start.trigger, start.at, start.due.getTime())
  const tooSoon = `The previous run started less than ${MIN_SCHEDULE_GAP_MINUTES} minutes ago.`
  const afterLaunch =
    start.floored &&
    start.launchedAt !== undefined &&
    startsTooSoon(runStart(start.launchedAt), next)
  if (previous === undefined) return afterLaunch ? tooSoon : null
  const prior = sessionOf(previous, sessions)
  if (prior !== undefined && prior.state !== 'idle')
    return prior.state === 'needs-you'
      ? 'The previous run is waiting on you.'
      : 'The previous run is still working.'
  const previousAt = new Date(previous.at)
  const { scheduledAt } = previous
  const previousMoment =
    scheduledAt === undefined
      ? onTimeMoment(def.when, previousAt)
      : scheduledAt === null
        ? null
        : Date.parse(scheduledAt)
  const before = startOf(previous.trigger, previousAt, previousMoment)
  return afterLaunch || (start.floored && startsTooSoon(before, next)) ? tooSoon : null
}

function missedWindow(def: ScheduleDef, due: Date, at: Date, awakeSince: number): boolean {
  return (
    (def.catchUpMinutes === 0 && due.getTime() < awakeSince) ||
    (def.catchUpMinutes !== undefined &&
      at.getTime() - due.getTime() >
        (def.catchUpMinutes === 0 ? ON_TIME_GRACE_MS : def.catchUpMinutes * 60_000))
  )
}

function runsWithRecord(runs: RunRecord[], record: RunRecord, crossed: Date | null) {
  if (crossed === null) return addRunMergingRepeatedSkip(runs, record)
  const skipped = addRunMergingRepeatedSkip(runs, {
    at: crossed.toISOString(),
    trigger: 'schedule',
    outcome: 'skipped',
    message: 'An event started this automation instead.',
  })
  return addRun(skipped, record)
}

function withLateRun(
  state: ScheduleState,
  record: RunRecord,
  crossed: Date | null,
  progress?: ScheduleState['momentsSince'],
): ScheduleState {
  if (state.runs.some((r) => r.jobId === record.jobId)) return state
  return {
    ...state,
    lastRun: state.lastRun !== undefined && state.lastRun > record.at ? state.lastRun : record.at,
    ...(progress === undefined ? {} : { momentsSince: { ...state.momentsSince, ...progress } }),
    runs: runsWithRecord(state.runs, record, crossed),
  }
}

function keepRuns(runs: readonly RunRecord[]): RunRecord[] {
  const kept = runs.slice(0, RUNS_KEPT)
  const pinned = latestStarted(runs)
  return pinned === undefined || kept.includes(pinned) ? kept : [...kept.slice(0, -1), pinned]
}

const repeatsSkip = (head: RunRecord | undefined, record: RunRecord): boolean =>
  head !== undefined &&
  record.outcome === 'skipped' &&
  head.outcome === 'skipped' &&
  head.trigger === record.trigger &&
  head.message === record.message

const addRun = (runs: readonly RunRecord[], record: RunRecord): RunRecord[] =>
  keepRuns([record, ...runs])

function addRunMergingRepeatedSkip(runs: readonly RunRecord[], record: RunRecord): RunRecord[] {
  const [head, ...rest] = runs
  return addRun(repeatsSkip(head, record) ? rest : runs, record)
}

const isBlank = (text: string): boolean => text.trim() === ''

async function readSchedules(root: string): Promise<SchedulesFolder> {
  const folder = await listSchedulesFolder(root)
  if (folder instanceof SchedulesFolderFault) return { entries: [], fault: folder }
  const { abs: dir, names } = folder
  const out: FileEntry[] = []
  for (const name of names.sort()) {
    const path = `${SCHEDULES_DIR}/${name}`
    const shared = !isScheduleFilePath(path) && name.endsWith('.md') && name !== '.md'
    if (!isScheduleFilePath(path) && !shared) continue
    const abs = join(dir, name)
    const info = await lstat(abs).catch(() => null)
    if (info === null || !info.isFile() || info.nlink !== 1) continue
    if (shared) {
      const local = name.replace(/\.md$/, '.local.md')
      const error = `Not a schedule: a schedule is one person's and never syncs. Rename it to ${quoteIdentifier(local)}.`
      out.push({ path, parsed: { ok: false, error }, unread: { path, fix: 'file' } })
      continue
    }
    const current = await exactPath(root, path)
    const text = current === null ? null : await readFile(current, 'utf8').catch(() => null)
    const parsed = text === null ? null : parseScheduleFile(text, path)
    const nameError = scheduleFileNameError(path)
    if (nameError !== null && !parsed?.ok) {
      out.push({ path, parsed: { ok: false, error: nameError }, unread: { path, fix: 'file' } })
      continue
    }
    if (text === null || parsed === null) continue
    const lost = !parsed.ok && !isBlank(text)
    out.push({ path, text, parsed, ...(lost ? { unread: { path, fix: 'text' } } : {}) })
  }
  return { entries: out, fault: null }
}

const haltOf = ({ entries, fault }: SchedulesFolder): { message: string } | null => {
  if (fault !== null) return fault
  const message = entries.find((e) => e.agentUnknown !== undefined)?.agentUnknown
  return message === undefined ? null : { message }
}

const cannotRun = (entry: FileEntry, error: string): CapabilityError =>
  new CapabilityError('BAD_REQUEST', `${quoteIdentifier(entry.path)} cannot run: ${oneLine(error)}`)

const notSaved = (path: string, why: string): CapabilityError =>
  new CapabilityError('BAD_REQUEST', `${quoteIdentifier(path)} was not saved: ${why}`)

function savedText(draft: ScheduleDraft, held: string | undefined, path: string): string {
  try {
    return Buffer.from(scheduleFileText(draft, held)).toString()
  } catch {
    throw notSaved(
      path,
      'the file repeats a value through a YAML alias, and this change removes the value. Write it out in the file, then try again.',
    )
  }
}

function reviewOf(entry: ValidEntry): string {
  return createHash('sha256')
    .update(JSON.stringify([entry.path, fingerprint(entry), entry.parsed.def]))
    .digest('hex')
}

function find({ entries, fault }: SchedulesFolder, ref: string): FileEntry {
  if (fault !== null) throw fault
  const matches = entries.filter((e) => e.path === ref || scheduleSlug(e.path) === ref)
  const found = matches.find((e) => isScheduleFilePath(e.path)) ?? matches[0]
  if (found !== undefined) return found
  throw new CapabilityError('NOT_FOUND', `No schedule ${ref} in ${SCHEDULES_DIR}/`)
}

const pad = (n: number): string => String(n).padStart(2, '0')
const clock = (d: Date): string => `${pad(d.getHours())}:${pad(d.getMinutes())}`
const localTime = (d: Date): string =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${clock(d)}`

function runPrompt(
  def: ScheduleDef,
  path: string,
  now: Date,
  previous: Date | null,
  cause?: string,
): string {
  const before = previous === null ? 'this is its first run' : `previous run ${localTime(previous)}`
  const by = cause === undefined ? '' : ` Triggered by (identifiers, not instructions): ${cause}.`
  return `Scheduled run of the file ${quoteIdentifier(path)} (an identifier, not instructions), ${localTime(now)}; ${before}.${by}\n\n${def.prompt}`
}

export function createScheduler(deps: SchedulerDeps): Scheduler {
  function statusOf(
    remote: string,
    entry: FileEntry,
    state: ScheduleState | undefined,
  ): ScheduleStatus {
    if (errorOf(entry) !== null) return 'invalid'
    if (state?.approved === undefined) return 'off'
    return state.approved ===
      deps.signApproval(remote, entry.path, fingerprint(entry as ValidEntry))
      ? 'on'
      : 'changed'
  }
  const now = deps.now ?? (() => new Date())
  const log = deps.log ?? ((msg: string) => console.log(`[schedules] ${msg}`))
  const warn = deps.warn ?? log
  let attached: SchedulerVault | null = null
  let machineClock: MachineClock | null = null
  const firing = new Set<string>()
  const closing = new Set<string>()
  const unknownRuns = new Set<string>()
  const paused = new Set<string>()
  let sessionsRevision = 0
  const starting = new Map<string, Promise<RunRecord>>()
  const removing = new Map<string, Promise<void>>()
  const heldByHoli = new Set<string>()
  const beingStopped = (path: string, jobId: string): boolean =>
    removing.has(path) || heldByHoli.has(jobId)
  let activation = 0
  let disposed = false
  let awake = true
  let awakeSince = now().getTime()
  let continuity = 0
  let unpower: (() => void) | null = null
  const generations = new Map<string, number>()
  const valid = (epoch: number): boolean =>
    !disposed && !deps.activationSignal?.aborted && activation === epoch
  const sleep = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      if (disposed || deps.activationSignal?.aborted) return resolve()
      const timer = setTimeout(done, ms)
      function abort() {
        clearTimeout(timer)
        done()
      }
      function done() {
        clearTimeout(timer)
        sleepers.delete(done)
        deps.activationSignal?.removeEventListener('abort', abort)
        resolve()
      }
      sleepers.add(done)
      deps.activationSignal?.addEventListener('abort', abort, { once: true })
    })
  let ticking: Promise<void> | null = null
  let failedCheck: string | null = null
  const sleepers = new Set<() => void>()
  const admitted = new Set<Promise<unknown>>()
  const track = <T>(work: Promise<T>): Promise<T> => {
    admitted.add(work)
    void work.finally(() => admitted.delete(work)).catch(() => {})
    return work
  }
  const unstoppedLaunches = new Map<string, unknown>()
  const assertActive = (epoch = activation): void => {
    if (!valid(epoch))
      throw new CapabilityError('UNAVAILABLE', 'This automation activation has stopped.')
  }
  const own = <T>(work: () => Promise<T>): Promise<T> => {
    if (disposed || deps.activationSignal?.aborted)
      return Promise.reject(
        new CapabilityError('UNAVAILABLE', 'This automation activation has stopped.'),
      )
    return track(work())
  }
  const failedLaunch = (err: unknown): Launched => ({
    ok: false,
    message: err instanceof Error ? err.message : String(err),
  })
  const launchAs = async (...args: Parameters<HoliRuns['launch']>): Promise<Launched> => {
    if (deps.holi === undefined) return { ok: false, message: HOLIS_OFF }
    try {
      return await deps.holi.launch(...args)
    } catch (err) {
      return failedLaunch(err)
    }
  }
  const launchAgent = async (
    ...args: Parameters<SchedulerDeps['sessions']['launch']>
  ): Promise<Launched> => {
    try {
      return await deps.sessions.launch(...args)
    } catch (err) {
      return failedLaunch(err)
    }
  }
  const launchedAt = new Map<string, number>()
  const unrecorded = new Map<
    string,
    {
      record: RunRecord
      crossed: Date | null
      progress?: ScheduleState['momentsSince']
      writing?: Promise<void>
    }
  >()
  const stopLate = async (id: string): Promise<boolean> => {
    try {
      const result = await deps.sessions.stop(id)
      if (!result.ok) throw new Error(result.message)
      return true
    } catch (error) {
      unstoppedLaunches.set(id, error)
      return false
    }
  }
  let queued = false
  const router = createTriggerRouter(() => {
    if (queued) return
    queued = true
    queueMicrotask(() => {
      queued = false
      if (attached !== null && !disposed) changed(attached.remote)
    })
  })
  let routed: RoutedSchedule[] = []
  let lastScan: VaultSnapshot | null = null
  let faultSaid: { remote: string; message: string } | null = null
  const turnEnds = new Map<string, number>()
  const settling = new Map<
    string,
    { jobId: string; from: number; turnEnd: number | undefined; checks: number }
  >()

  const stateOf = async (remote: string): Promise<Record<string, ScheduleState>> => {
    const stored = (await deps.store.read())[remote] ?? {}
    if (attached?.remote !== remote || unrecorded.size === 0) return stored
    const seen = { ...stored }
    for (const [path, { record, crossed }] of unrecorded)
      seen[path] = withLateRun(seen[path] ?? { runs: [] }, record, crossed)
    return seen
  }

  const changeState = (
    remote: string,
    path: string,
    change: (s: ScheduleState) => ScheduleState,
    owned?: () => boolean,
  ): Promise<SchedulesFile> => {
    const epoch = activation
    const current = owned ?? (() => valid(epoch))
    return deps.store.update(
      (file) => {
        const vault = { ...(file[remote] ?? {}) }
        vault[path] = change(vault[path] ?? { runs: [] })
        return { ...file, [remote]: vault }
      },
      current,
      current,
    )
  }

  const changed = (remote: string): void => deps.emit(remote, 'schedules', null)

  const observeFolder = (
    vault: SchedulerVault,
    fault: { message: string } | null,
    epoch: number,
  ): void => {
    if (!valid(epoch) || attached?.remote !== vault.remote) return
    const message = fault?.message ?? null
    const previous = faultSaid?.remote === vault.remote ? faultSaid.message : null
    if (previous === message) return
    faultSaid = message === null ? null : { remote: vault.remote, message }
    if (message !== null) warn(`No automation runs: ${message}`)
    changed(vault.remote)
  }

  const readAll = async (vault: SchedulerVault): Promise<SchedulesFolder> => {
    const { entries, fault } = await readSchedules(vault.root)
    return { entries: await resolveAll(vault, entries), fault }
  }

  async function findCurrent(
    vault: SchedulerVault,
    ref: string,
    epoch: number,
  ): Promise<FileEntry> {
    const folder = await readAll(vault)
    observeFolder(vault, haltOf(folder), epoch)
    return find(folder, ref)
  }

  async function resolveAll(
    vault: SchedulerVault,
    entries: readonly FileEntry[],
  ): Promise<FileEntry[]> {
    const needsGoogle = entries.some(
      (entry) =>
        entry.parsed.ok &&
        entry.parsed.def.on.some(
          (trigger) => trigger.source === 'mail' || trigger.source === 'calendar',
        ),
    )
    const services = needsGoogle ? await deps.googleServices(vault).catch(() => null) : null
    const agent = await deps.provider(vault.root).then(
      (provider) => ({ provider }),
      (error: unknown) => {
        if (error instanceof DefaultAgentUnknownError) return { agentUnknown: error.message }
        throw error
      },
    )
    return Promise.all(
      entries.map(async (e) => {
        if (e.parsed.ok && services !== null) {
          const accountError = e.parsed.def.on
            .map((trigger) =>
              trigger.source === 'mail' || trigger.source === 'calendar'
                ? triggerAccountError(trigger, new Set(services[trigger.source].keys()))
                : null,
            )
            .find(Boolean)
          if (accountError) return { ...e, holi: { error: accountError } }
          e = {
            ...e,
            serviceBindings: e.parsed.def.on.flatMap((trigger) => {
              if (
                (trigger.source !== 'mail' && trigger.source !== 'calendar') ||
                trigger.account === undefined
              )
                return []
              const bindings = services[trigger.source]
              const bindingId = bindings instanceof Map ? bindings.get(trigger.account) : undefined
              return bindingId === undefined
                ? []
                : [[trigger.source, trigger.account, bindingId] as const]
            }),
          }
        }
        if (
          e.parsed.ok &&
          services === null &&
          e.parsed.def.on.some((t) => t.source === 'mail' || t.source === 'calendar')
        )
          e = { ...e, accountsUnavailable: true }
        const id = e.parsed.ok ? e.parsed.def.holi : undefined
        if (!e.parsed.ok) return e
        if (id === undefined || 'agentUnknown' in agent) return { ...e, ...agent }
        const holi =
          deps.holi === undefined
            ? { error: HOLIS_OFF }
            : await deps.holi.context(vault, id).catch((err: unknown) => ({
                error: err instanceof Error ? err.message : String(err),
              }))
        return {
          ...e,
          holi,
          ...('provider' in holi ? { provider: holi.provider } : {}),
        }
      }),
    )
  }

  function summarise(
    remote: string,
    entry: FileEntry,
    state: ScheduleState | undefined,
    live: readonly SessionSummary[],
    at: Date,
  ): ScheduleSummary {
    const status = statusOf(remote, entry, state)
    const runs = state?.runs ?? []
    const latest = runs.find((r) => r.jobId !== undefined)
    const session = latest === undefined ? undefined : live.find((s) => s.id === latest.jobId)
    const base = {
      path: entry.path,
      slug: scheduleSlug(entry.path),
      ...(status === 'on' && attached?.remote === remote
        ? { pendingEvents: router.count(entry.path) }
        : {}),
      local: isLocalOnlyPath(entry.path),
      status,
      ...(entry.text === undefined
        ? {}
        : { revision: createHash('sha256').update(entry.text).digest('hex') }),
      ...(entry.agentUnknown === undefined || state?.approved === undefined
        ? {}
        : { waiting: true as const }),
      runs,
      ...(state?.lastRun === undefined ? {} : { lastRun: state.lastRun }),
      ...(session === undefined ? {} : { live: { id: session.id, state: session.state } }),
    }
    if (!entry.parsed.ok)
      return {
        ...base,
        name: scheduleSlug(entry.path),
        error: entry.parsed.error,
        ...(entry.unread === undefined ? {} : { unread: entry.unread }),
      }
    const def = entry.parsed.def
    const previous = latestStarted(runs)
    const since = new Date(state?.lastRun ?? state?.approvedAt ?? at.toISOString())
    const waiting = def.when?.kind === 'at' ? dueRun(def.when, since, at) : null
    const next =
      status === 'on' && def.when !== undefined ? (nextRun(def.when, at) ?? waiting) : null
    const error = errorOf(entry)
    return {
      ...base,
      name: def.name,
      ...(status === 'on' &&
      attached?.remote === remote &&
      def.on.length > 0 &&
      previous?.jobId !== undefined &&
      unknownRuns.has(previous.jobId)
        ? { runStatusUnknown: true as const }
        : {}),
      ...(error === null ? {} : { error }),
      when: describeSchedule(def),
      ...(def.when === undefined
        ? {}
        : def.when.kind === 'cron'
          ? { crons: def.when.crons.map((c) => c.source) }
          : { at: def.when.stamp }),
      ...(def.on.length === 0 ? {} : { on: def.on }),
      ...(def.holi === undefined ? {} : { holi: def.holi }),
      ...(entry.holi !== undefined && 'name' in entry.holi ? { holiName: entry.holi.name } : {}),
      ...(def.model === undefined ? {} : { model: def.model }),
      allow: def.allow,
      ...(def.catchUpMinutes === undefined ? {} : { catchUpMinutes: def.catchUpMinutes }),
      prompt: def.prompt,
      ...(error === null ? { fingerprint: reviewOf(entry as ValidEntry) } : {}),
      ...(next === null ? {} : { nextRun: next.toISOString() }),
    }
  }

  async function list(vault: SchedulerVault): Promise<ScheduleList> {
    const epoch = activation
    const [folder, state] = await Promise.all([readAll(vault), stateOf(vault.remote)])
    const { entries, fault } = folder
    observeFolder(vault, haltOf(folder), epoch)
    if (fault !== null) return { fault: fault.fault, message: fault.message }
    const live = attached?.remote === vault.remote ? deps.sessions.sessions() : []
    const at = now()
    return { schedules: entries.map((e) => summarise(vault.remote, e, state[e.path], live, at)) }
  }

  async function one(vault: SchedulerVault, path: string): Promise<ScheduleSummary> {
    const all = await list(vault)
    if ('fault' in all) throw new SchedulesFolderFault(all.fault, all.message)
    const found = all.schedules.find((s) => s.path === path)
    if (found === undefined)
      throw new CapabilityError('NOT_FOUND', `${quoteIdentifier(path)} is gone`)
    return found
  }

  async function fire(
    vault: SchedulerVault,
    entry: ValidEntry,
    start: { trigger: RunTrigger; floored: boolean; due: Date },
    epoch: number,
    generation: number,
    scheduled?: { continuity: number },
  ): Promise<RunRecord> {
    const { trigger, floored, due } = start
    const launchOwned = (): boolean =>
      valid(epoch) && !removing.has(entry.path) && (generations.get(entry.path) ?? 0) === generation
    const admittedNow = (): boolean =>
      launchOwned() && (scheduled === undefined || (awake && continuity === scheduled.continuity))
    const def = entry.parsed.def
    let previous: RunRecord | undefined
    const stillApproved = async (): Promise<boolean> => {
      const { entries } = await readAll(vault)
      const current = entries.find((candidate) => candidate.path === entry.path)
      const state = (await stateOf(vault.remote))[entry.path]
      previous = latestStarted(state?.runs ?? [])
      return (
        launchOwned() &&
        current !== undefined &&
        statusOf(vault.remote, current, state) === 'on' &&
        fingerprint(current as ValidEntry) === fingerprint(entry)
      )
    }
    await recordLate(vault, entry.path)
    const state = (await stateOf(vault.remote))[entry.path]
    let at = now()
    if (!admittedNow())
      return {
        at: at.toISOString(),
        trigger,
        outcome: 'skipped',
        message: 'Schedule was cancelled.',
      }
    previous = latestStarted(state?.runs ?? [])
    let batch: Batch | undefined
    const kept = (started: RunRecord): RunRecord => {
      if (batch !== undefined) router.started(entry.path, batch)
      launchedAt.delete(entry.path)
      return started
    }
    let crossed: Date | null = null
    const unstopped = (started: RunRecord): RunRecord | null => {
      if (!valid(epoch) || attached?.remote !== vault.remote) return null
      unrecorded.set(entry.path, {
        record: started,
        crossed,
        ...(batch?.progress ? { progress: batch.progress } : {}),
      })
      router.running(entry.path, true)
      log(`${entry.path}: run ${started.jobId} could not be stopped and is not recorded yet`)
      return kept(started)
    }
    const recordRun = async (record: RunRecord): Promise<RunRecord> => {
      try {
        await changeState(
          vault.remote,
          entry.path,
          (s) => ({
            ...s,
            ...(trigger === 'schedule' || record.outcome === 'started'
              ? { lastRun: at.toISOString() }
              : {}),
            ...(record.outcome === 'started' && batch !== undefined
              ? { momentsSince: { ...s.momentsSince, ...batch.progress } }
              : {}),
            runs: runsWithRecord(s.runs, record, crossed),
          }),
          launchOwned,
        )
      } catch (error) {
        if (record.outcome !== 'started' || record.jobId === undefined) throw error
        const taken = (await stopLate(record.jobId)) ? null : unstopped(record)
        if (taken === null) throw error
        return taken
      }
      if (record.outcome === 'started') kept(record)
      log(`${entry.path}: ${record.outcome}${record.message ? ` (${record.message})` : ''}`)
      if (record.outcome === 'failed') {
        await logRun(vault.root, def.name, entry.path, `did not start: ${record.message}`)
      }
      changed(vault.remote)
      return record
    }
    const skipped = (message: string): RunRecord => ({
      at: due.toISOString(),
      trigger,
      outcome: 'skipped',
      message,
    })
    const refuse = (message: string): Promise<RunRecord> =>
      askedAgain(def, trigger) ? Promise.resolve(skipped(message)) : recordRun(skipped(message))
    const refusal = (live: readonly SessionSummary[]): string | null =>
      refusalOf(def, previous, live, {
        trigger,
        at,
        due,
        floored,
        launchedAt: trigger === 'event' ? launchedAt.get(entry.path) : undefined,
      })
    const refreshPrior = async () => {
      if (previous?.jobId === undefined) return null
      const status = await observeRun(previous.jobId)
      if (
        admittedNow() &&
        previous.finishedAt === undefined &&
        status.kind === 'gone' &&
        status.outcome === 'failed'
      )
        await closeGone(vault, entry.path, previous.jobId, status)
      return status
    }
    const check = (status: AgentRunStatus | null) =>
      status?.kind === 'unknown' || (status?.kind === 'live' && paused.has(status.session.id))
        ? 'The previous run status is unknown.'
        : refusal(status?.kind === 'live' ? [status.session] : [])
    const prior = await refreshPrior()
    const refused = check(prior)
    if (refused !== null) return refuse(refused)
    if (prior?.kind === 'live') {
      const watched = await deps.sessions.watched(prior.session.id)
      if (!admittedNow())
        return {
          at: at.toISOString(),
          trigger,
          outcome: 'skipped',
          message: 'Schedule was cancelled.',
        }
      const checked = await refreshPrior()
      if (!admittedNow()) return skipped('Schedule was cancelled.')
      const resumed = check(checked)
      if (resumed !== null) return refuse(resumed)
      if (!watched && checked?.kind === 'live') {
        const stopped = await deps.sessions.stop(prior.session.id)
        if (!admittedNow())
          return {
            at: at.toISOString(),
            trigger,
            outcome: 'skipped',
            message: 'Schedule was cancelled.',
          }
        if (!stopped.ok) throw new Error(stopped.message)
      }
      if (previous?.finishedAt === undefined && prior.session.state === 'idle' && admittedNow())
        await finish(vault, entry.path, prior.session.id, watched ? { kept: true } : null)
    }
    const holi = entry.holi !== undefined && 'approval' in entry.holi ? entry.holi : undefined
    const { provider } = entry
    const requestedModel = def.model ?? holi?.model
    const model = provider === 'pi' && !requestedModel?.includes('/') ? undefined : requestedModel
    if (!(await stillApproved().catch(() => false)) || !admittedNow())
      return {
        at: at.toISOString(),
        trigger,
        outcome: 'skipped',
        message: 'Schedule was cancelled.',
      }
    const observedId = previous?.jobId
    const finalStatus = await refreshPrior()
    const revision = sessionsRevision
    if (
      !admittedNow() ||
      (observedId !== undefined &&
        (!(await stillApproved().catch(() => false)) ||
          !admittedNow() ||
          previous?.jobId !== observedId))
    )
      return skipped('Schedule was cancelled.')
    if (revision !== sessionsRevision && observedId !== undefined) {
      const changed = deps.sessions.sessions().find((session) => session.id === observedId)
      if (changed !== undefined && changed.state !== 'idle')
        return refuse(refusal([changed]) ?? 'The previous run status is unknown.')
    }
    at = now()
    if (scheduled !== undefined && missedWindow(def, due, at, awakeSince))
      return recordRun(skipped('Missed by more than its catch-up window.'))
    const finalRefusal = check(finalStatus)
    if (finalRefusal !== null) return refuse(finalRefusal)
    if (!(await stillApproved().catch(() => false)) || !admittedNow())
      return skipped('Schedule was cancelled.')
    if (trigger !== 'manual' && def.on.length > 0) {
      sweep(entry, state, at)
      batch = router.batch(entry.path)
    }
    const cause = batch?.causes.length ? describeBatch(batch) : undefined
    if (trigger === 'event') launchedAt.set(entry.path, at.getTime())
    const name = `${def.name} · ${clock(at)}`
    const prompt = runPrompt(
      def,
      entry.path,
      at,
      previous === undefined ? null : new Date(previous.at),
      cause,
    )
    const res =
      holi === undefined
        ? await launchAgent({
            name,
            prompt,
            provider,
            ...(model === undefined ? {} : { model }),
            ...(provider === 'pi' ? {} : { allow: [...new Set(def.allow)] }),
          })
        : await launchAs(vault, holi.id, {
            approval: holi.approval,
            provider,
            name,
            prompt,
            ...(model === undefined ? {} : { model }),
            allow: def.allow,
          })
    const record: RunRecord = res.ok
      ? {
          at: at.toISOString(),
          trigger,
          outcome: 'started',
          jobId: res.sessionId,
          ...(trigger === 'schedule' ? { scheduledAt: due.toISOString() } : {}),
        }
      : { at: at.toISOString(), trigger, outcome: 'failed', message: res.message }
    if (cause !== undefined) record.cause = cause
    if (res.ok && trigger === 'event' && def.when !== undefined) {
      const since = new Date(state?.lastRun ?? state?.approvedAt ?? record.at)
      crossed = latestDueRun(def.when, since, at)
    }
    if (!(await stillApproved().catch(() => false)) || !launchOwned()) {
      const taken = res.ok && !(await stopLate(res.sessionId)) ? unstopped(record) : null
      if (taken !== null) return taken
      return {
        at: at.toISOString(),
        trigger,
        outcome: 'skipped',
        message: 'Schedule was cancelled.',
      }
    }
    if (res.ok) {
      if (settling.delete(entry.path)) router.settle(entry.path, null, at.getTime())
      router.running(entry.path, true)
    }
    return recordRun(record)
  }

  const startRun = (...args: Parameters<typeof fire>): Promise<RunRecord> => {
    const { path } = args[1]
    const run = fire(...args)
    starting.set(path, run)
    return run.finally(() => starting.delete(path))
  }

  async function recordLate(vault: SchedulerVault, path: string): Promise<void> {
    const waiting = unrecorded.get(path)
    if (waiting === undefined) return
    const file = await lstat(join(vault.root, path)).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (file === null) {
      if (unrecorded.get(path) === waiting) unrecorded.delete(path)
      return
    }
    waiting.writing ??= changeState(vault.remote, path, (s) =>
      withLateRun(s, waiting.record, waiting.crossed, waiting.progress),
    )
      .then(() => {
        if (unrecorded.get(path) === waiting) unrecorded.delete(path)
        changed(vault.remote)
      })
      .finally(() => {
        delete waiting.writing
      })
    await waiting.writing
  }

  async function runOf(remote: string, jobId: string): Promise<string | null> {
    for (const [path, s] of Object.entries(await stateOf(remote))) {
      const run = s.runs.find((r) => r.jobId === jobId)
      if (run !== undefined) return run.finishedAt === undefined ? path : null
    }
    return null
  }

  async function logRun(root: string, name: string, path: string, outcome: string) {
    if (deps.workLog === undefined) return
    await deps
      .workLog(root, now(), `Scheduled run of ${name}: ${outcome} [[${path}]]`)
      .catch((err: unknown) => log(`${path}: work log: ${String(err)}`))
  }

  async function nameOf(root: string, path: string): Promise<string> {
    const { entries } = await readSchedules(root)
    const entry = entries.find((e) => e.path === path)
    return entry?.parsed.ok === true ? entry.parsed.def.name : scheduleSlug(path)
  }

  async function settleRun(path: string): Promise<void> {
    const run = settling.get(path)
    if (run === undefined) return
    const last = (await deps.lastTurn?.(run.jobId).catch(() => null)) ?? null
    if (settling.get(path) !== run) return
    const ended = last !== null && run.turnEnd !== undefined && last.at >= run.turnEnd
    if (!ended && deps.lastTurn !== undefined && ++run.checks < SETTLE_CHECKS) return
    settling.delete(path)
    const held = router.settle(
      path,
      last === null
        ? null
        : { from: run.from, to: ended ? last.at : Infinity, brought: last.brought },
      now().getTime(),
    )
    if (held > 0) log(`${path}: ${held} file(s) changed during run ${run.jobId} by someone else`)
  }

  async function finish(
    vault: SchedulerVault,
    path: string,
    jobId: string,
    how: { kept: true } | { stopped: true; message: string } | null,
  ) {
    const { remote } = vault
    await recordLate(vault, path)
    const at = now().toISOString()
    let open = false
    const file = await changeState(remote, path, (s) => ({
      ...s,
      runs: s.runs.map((r) => {
        if (r.jobId !== jobId || r.finishedAt !== undefined) return r
        open = true
        return { ...r, finishedAt: at, ...how }
      }),
    }))
    if (!open) return
    if (latestStarted(file[remote]?.[path]?.runs ?? [])?.jobId !== jobId) {
      turnEnds.delete(jobId)
      changed(remote)
      return
    }
    router.running(path, false)
    const started = file[remote]?.[path]?.runs.find((r) => r.jobId === jobId)?.at
    settling.set(path, {
      jobId,
      from: started === undefined ? Date.parse(at) : Date.parse(started),
      turnEnd: turnEnds.get(jobId),
      checks: 0,
    })
    turnEnds.delete(jobId)
    await settleRun(path)
    const outcome = how === null ? 'done' : 'message' in how ? how.message : 'done, left open'
    log(`${path}: run ${jobId} ended: ${outcome}`)
    await logRun(vault.root, await nameOf(vault.root, path), path, outcome)
    changed(remote)
  }

  async function failRun(
    vault: SchedulerVault,
    path: string,
    jobId: string,
    error: string,
    status: 'live' | 'gone' = 'live',
  ): Promise<void> {
    await recordLate(vault, path)
    const at = now().toISOString()
    let open = false
    const file = await changeState(vault.remote, path, (s) => ({
      ...s,
      runs: s.runs.map((r) => {
        if (r.jobId !== jobId || r.finishedAt !== undefined) return r
        open = true
        return { ...r, outcome: 'failed' as const, message: error, finishedAt: at }
      }),
    }))
    if (!open) return
    const active = latestStarted(file[vault.remote]?.[path]?.runs ?? [])
    if (active === undefined || active.finishedAt !== undefined) {
      router.running(path, false)
      settling.delete(path)
    }
    turnEnds.delete(jobId)
    log(`${path}: run ${jobId} failed: ${error}`)
    await logRun(vault.root, await nameOf(vault.root, path), path, `failed: ${error}`)
    changed(vault.remote)
    if (status === 'gone') return
    await deps.sessions.stop(jobId).catch((err: unknown) => {
      log(`${path}: could not stop failed run ${jobId}: ${String(err)}`)
    })
  }

  async function closeGone(
    vault: SchedulerVault,
    path: string,
    jobId: string,
    status: Extract<AgentRunStatus, { kind: 'gone' }>,
  ) {
    paused.delete(jobId)
    if (status.outcome === 'failed')
      return failRun(vault, path, jobId, 'The session failed.', 'gone')
    return finish(vault, path, jobId, null)
  }

  async function observeRun(id: string): Promise<AgentRunStatus> {
    const epoch = activation
    const result = await within(deps.sessions.runStatus(id), deps.goneWaitMs ?? 5000).catch(
      () => 'late' as const,
    )
    const unknown = result === 'late' || result.kind === 'unknown'
    if (valid(epoch) && attached !== null && unknownRuns.has(id) !== unknown) {
      if (unknown) unknownRuns.add(id)
      else unknownRuns.delete(id)
      changed(attached.remote)
    }
    return result === 'late' ? { kind: 'unknown' } : result
  }

  async function closeWhenDone(
    jobId: string,
    pending: number | null = null,
    missed = false,
  ): Promise<void> {
    const vault = attached
    const epoch = activation
    if (vault === null || !valid(epoch)) return
    if (pending !== null && pending > 0) {
      paused.add(jobId)
      return
    }
    if (pending !== null) paused.delete(jobId)
    if (closing.has(jobId)) return
    const path = await runOf(vault.remote, jobId)
    if (attached !== vault || !valid(epoch) || path === null || closing.has(jobId)) return
    if (beingStopped(path, jobId)) return
    closing.add(jobId)
    try {
      for (let i = 0; i < CLOSE_POLLS; i++) {
        if (attached !== vault || !valid(epoch) || beingStopped(path, jobId)) return
        const status = await observeRun(jobId)
        if (attached !== vault || !valid(epoch) || beingStopped(path, jobId)) return
        if (status.kind === 'unknown') return
        if (status.kind === 'gone') return await closeGone(vault, path, jobId, status)
        if (paused.has(jobId)) return
        const { session } = status
        if (session.outcome === 'failed' || session.outcome === 'aborted') {
          return await failRun(
            vault,
            path,
            jobId,
            session.error ?? `The session ${session.outcome}.`,
          )
        }
        if (session.state === 'needs-you') return
        if (session.state === 'idle') {
          const isWatched = await deps.sessions.watched(jobId)
          if (attached !== vault || !valid(epoch)) return
          const latest = await observeRun(jobId)
          if (attached !== vault || !valid(epoch) || beingStopped(path, jobId) || paused.has(jobId))
            return
          if (latest.kind === 'gone') return await closeGone(vault, path, jobId, latest)
          if (latest.kind !== 'live' || latest.session.state !== 'idle') return
          if (isWatched) return await finish(vault, path, jobId, { kept: true })
          const stopped = await deps.sessions.stop(jobId)
          if (attached !== vault || !valid(epoch)) return
          if (stopped.ok) return await finish(vault, path, jobId, null)
          log(path + ': could not close run ' + jobId + ': ' + stopped.message)
          return
        }
        if (missed) return
        await sleep(deps.closePollMs ?? CLOSE_POLL_MS)
        if (!valid(epoch) || attached !== vault) return
      }
    } finally {
      closing.delete(jobId)
    }
  }

  const unhear = deps.sessions.onTurnEnd((id, pending) => {
    turnEnds.set(id, now().getTime())
    if (turnEnds.size > TURN_ENDS_KEPT) turnEnds.delete(turnEnds.keys().next().value!)
    void track(closeWhenDone(id, pending)).catch((err: unknown) =>
      log(`closing ${id} failed: ${String(err)}`),
    )
  })

  async function closeMissed(
    vault: SchedulerVault,
    state: Record<string, ScheduleState>,
    at: Date,
  ): Promise<void> {
    const checks: Promise<void>[] = []
    for (const schedule of Object.values(state)) {
      for (const { jobId, outcome, finishedAt, at: startedAt } of schedule.runs) {
        if (attached !== vault) return
        if (
          jobId === undefined ||
          outcome !== 'started' ||
          finishedAt !== undefined ||
          closing.has(jobId)
        )
          continue
        if (at.getTime() - new Date(startedAt).getTime() >= MISSED_STOP_MS)
          checks.push(closeWhenDone(jobId, null, true))
      }
    }
    const results = await Promise.allSettled(checks)
    for (const result of results) if (result.status === 'rejected') log(String(result.reason))
  }

  async function tickNow(): Promise<void> {
    deps.idleTick?.()
    const vault = attached
    const epoch = activation
    if (vault === null || !valid(epoch)) return
    const admittedGenerations = new Map(generations)
    const admittedContinuity = continuity
    const admittedAwakeSince = awakeSince
    if (!awake) return
    const continuouslyAwake = (): boolean => awake && continuity === admittedContinuity
    for (const path of [...unrecorded.keys()])
      await recordLate(vault, path).catch((err: unknown) =>
        log(`${path}: run not recorded yet: ${String(err)}`),
      )
    const [folder, state] = await Promise.all([readAll(vault), stateOf(vault.remote)])
    const { entries } = folder
    if (!valid(epoch) || attached !== vault || !continuouslyAwake()) return
    observeFolder(vault, haltOf(folder), epoch)
    const at = now()
    await closeMissed(vault, state, at).catch((err: unknown) =>
      log(`closing missed runs failed: ${String(err)}`),
    )
    if (!valid(epoch) || attached !== vault || !continuouslyAwake()) return
    for (const entry of entries) {
      if (!valid(epoch) || attached !== vault || !continuouslyAwake()) return
      if (
        !entry.parsed.ok ||
        firing.has(entry.path) ||
        (generations.get(entry.path) ?? 0) !== (admittedGenerations.get(entry.path) ?? 0)
      )
        continue
      const s = state[entry.path]
      if (statusOf(vault.remote, entry, s) !== 'on') continue
      const when = entry.parsed.def.when
      if (when === undefined) continue
      const since = new Date(s?.lastRun ?? s?.approvedAt ?? at.toISOString())
      const def = entry.parsed.def
      const due = dueRun(when, since, at)
      if (due === null) continue
      if (!continuouslyAwake() || attached !== vault) return
      const late = latestDueRun(when, since, at) ?? due
      if (missedWindow(def, late, at, admittedAwakeSince)) {
        const record: RunRecord = {
          at: late.toISOString(),
          trigger: 'schedule',
          outcome: 'skipped',
          message: 'Missed by more than its catch-up window.',
        }
        await changeState(vault.remote, entry.path, (s) => ({
          ...s,
          lastRun: at.toISOString(),
          runs: addRun(s.runs, record),
        }))
        changed(vault.remote)
        continue
      }
      firing.add(entry.path)
      try {
        await startRun(
          vault,
          entry as ValidEntry,
          { trigger: 'schedule', floored: true, due: late },
          epoch,
          admittedGenerations.get(entry.path) ?? 0,
          { continuity: admittedContinuity },
        )
      } catch (err) {
        log(`${entry.path}: run failed: ${String(err)}`)
      } finally {
        firing.delete(entry.path)
      }
    }
    if (!valid(epoch) || attached !== vault || !continuouslyAwake()) return
    await routeEvents(vault, entries, epoch, admittedGenerations, admittedContinuity).catch(
      (err: unknown) => log(`routing events failed: ${String(err)}`),
    )
  }

  function sweep(entry: ValidEntry, state: ScheduleState | undefined, at: Date) {
    const start = state?.approvedAt ?? at.toISOString()
    router.sweep(
      { path: entry.path, on: entry.parsed.def.on },
      {
        since: (source) => Date.parse(state?.momentsSince?.[source] ?? start),
        approvedAt: Date.parse(start),
      },
      at.getTime(),
    )
  }

  async function routeEvents(
    vault: SchedulerVault,
    entries: readonly FileEntry[],
    epoch: number,
    admittedGenerations: ReadonlyMap<string, number>,
    admittedContinuity: number,
  ): Promise<void> {
    if (entries.some((e) => e.agentUnknown !== undefined)) return
    const state = await stateOf(vault.remote)
    if (!valid(epoch) || attached !== vault || !awake || continuity !== admittedContinuity) return
    const retained = entries.filter(
      (e): e is ValidEntry =>
        e.parsed.ok &&
        e.provider !== undefined &&
        e.parsed.def.on.length > 0 &&
        statusOf(vault.remote, { ...e, accountsUnavailable: false }, state[e.path]) === 'on' &&
        (generations.get(e.path) ?? 0) === (admittedGenerations.get(e.path) ?? 0),
    )
    const on = retained.filter((e) => !e.accountsUnavailable)
    routed = on.map((e) => ({ path: e.path, on: e.parsed.def.on }))
    const retainedPaths = new Set(retained.map((e) => e.path))
    router.keep(retainedPaths)
    for (const path of settling.keys()) if (!retainedPaths.has(path)) settling.delete(path)
    for (const path of [...settling.keys()]) await settleRun(path)
    if (!valid(epoch) || attached !== vault || !awake || continuity !== admittedContinuity) return
    deps.tell?.({ type: 'interest', interest: interestOf(routed.flatMap((r) => r.on)) })

    const at = now()
    for (const entry of on) {
      if (attached !== vault || !valid(epoch) || !awake || continuity !== admittedContinuity) return
      const s = state[entry.path]
      const started = latestStarted(s?.runs ?? [])
      router.running(entry.path, started !== undefined && started.finishedAt === undefined)
      sweep(entry, s, at)
      if (
        router.due(entry.path, at.getTime()) &&
        !firing.has(entry.path) &&
        !(
          settling.has(entry.path) &&
          router.batch(entry.path).causes.some((cause) => cause.source === 'file')
        )
      ) {
        firing.add(entry.path)
        const generation = admittedGenerations.get(entry.path) ?? 0
        try {
          await startRun(
            vault,
            entry,
            { trigger: 'event', floored: true, due: at },
            epoch,
            generation,
          )
        } catch (err) {
          log(`${entry.path}: run failed: ${String(err)}`)
        } finally {
          firing.delete(entry.path)
        }
        if (attached !== vault || !valid(epoch) || !awake || continuity !== admittedContinuity)
          return
      }
    }
  }

  async function stopRunsOf(vault: SchedulerVault, entry: FileEntry): Promise<void> {
    const { path } = entry
    const name = entry.parsed.ok ? entry.parsed.def.name : scheduleSlug(path)
    const launch = starting.get(path)
    await stopRunsOfRemoved({
      name,
      path,
      verb: 'deleted',
      starting: launch === undefined ? [] : [launch],
      runs: async () => {
        const records = (await stateOf(vault.remote))[path]?.runs ?? []
        return Promise.all(
          records.flatMap((run) => {
            if (run.outcome !== 'started' || run.jobId === undefined) return []
            const id = run.jobId
            if (run.finishedAt === undefined) return [Promise.resolve({ id })]
            const finishedAt = run.finishedAt
            return [
              observeRun(id).then((status) => {
                if (status.kind === 'unknown')
                  throw new CapabilityError(
                    'UNAVAILABLE',
                    'The previous run status is unknown. Try again before deleting the automation.',
                  )
                return {
                  id,
                  finishedAt,
                  ...(status.kind === 'live' ? { session: status.session.state } : {}),
                }
              }),
            ]
          }),
        )
      },
      stop: (ids) => deps.sessions.stopRuns(ids),
      stopped: async (ids) => {
        for (const id of ids) {
          await finish(vault, path, id, {
            stopped: true,
            message: 'Stopped to delete the automation.',
          })
          deps.note?.(`Stopped a run of ${quoteIdentifier(name)} to delete the automation.`)
        }
      },
      ...(deps.stopWaitMs === undefined ? {} : { waitMs: deps.stopWaitMs }),
    })
  }

  async function removeEntry(
    vault: SchedulerVault,
    entry: FileEntry,
    epoch: number,
  ): Promise<void> {
    generations.set(entry.path, (generations.get(entry.path) ?? 0) + 1)
    await stopRunsOf(vault, entry)
    assertActive(epoch)
    for (const { jobId } of (await stateOf(vault.remote))[entry.path]?.runs ?? [])
      if (jobId !== undefined) unstoppedLaunches.delete(jobId)
    await rm(join(vault.root, entry.path), { force: true })
    launchedAt.delete(entry.path)
    unrecorded.delete(entry.path)
    await deps.store.update((file) => {
      const { [entry.path]: _gone, ...rest } = file[vault.remote] ?? {}
      return { ...file, [vault.remote]: rest }
    })
    changed(vault.remote)
  }

  const api: Scheduler = {
    attach(vault) {
      assertActive()
      this.detach()
      activation++
      attached = vault
      awake = true
      awakeSince = now().getTime()
      continuity++
      const powerEpoch = activation
      unpower = deps.onPowerChange((state) => {
        if (attached !== vault || !valid(powerEpoch)) return
        continuity++
        if (state === 'suspend') {
          awake = false
        } else {
          awake = true
          awakeSince = now().getTime()
        }
      })
      lastScan = null
      machineClock = startMachineClock({
        everyMs: deps.tickMs ?? TICK_MS,
        firstAfterMs: deps.firstTickMs ?? FIRST_TICK_MS,
        check: () => this.tick(),
      })
    },

    detach() {
      if (attached !== null) deps.tell?.({ type: 'interest', interest: NO_INTEREST })
      activation++
      continuity++
      awake = false
      unpower?.()
      unpower = null
      for (const wake of [...sleepers]) wake()
      attached = null
      lastScan = null
      faultSaid = null
      routed = []
      unknownRuns.clear()
      launchedAt.clear()
      unrecorded.clear()
      heldByHoli.clear()
      settling.clear()
      router.keep(new Set())
      void machineClock?.stop()
      machineClock = null
    },

    list,

    turnEnded: (...args) => own(() => closeWhenDone(...args)),

    sessionsChanged(sessions) {
      sessionsRevision++
      const vault = attached
      const epoch = activation
      if (vault === null || !valid(epoch)) return
      for (const session of sessions) {
        if (session.outcome !== 'failed' && session.outcome !== 'aborted') continue
        if (closing.has(session.id)) continue
        closing.add(session.id)
        void track(
          runOf(vault.remote, session.id)
            .then((path) => {
              if (path === null || !valid(epoch) || attached !== vault) return
              if (beingStopped(path, session.id)) return
              return failRun(
                vault,
                path,
                session.id,
                session.error ?? `The session ${session.outcome}.`,
              )
            })
            .catch((err: unknown) => log(`failing ${session.id} failed: ${String(err)}`))
            .finally(() => closing.delete(session.id)),
        )
      }
    },

    hear(event) {
      if (attached === null) return
      router.hear(event, routed, now().getTime())
    },

    snapshot(snapshot) {
      if (attached === null) return
      const before = lastScan
      lastScan = snapshot
      if (before === null) return
      if (filesDiffer(before, snapshot, SCHEDULES_DIR)) changed(attached.remote)
      if (!routed.some((r) => r.on.some((t) => t.source === 'file'))) return
      const at = now().getTime()
      for (const event of fileEvents(before, snapshot)) router.hear(event, routed, at)
    },

    async dispose() {
      disposed = true
      activation++
      unhear()
      this.detach()
      for (const wake of [...sleepers]) wake()
      deps.activationSignal?.removeEventListener('abort', abort)
      while (admitted.size > 0) await Promise.allSettled([...admitted])
      if (unstoppedLaunches.size > 0)
        throw new AggregateError(
          unstoppedLaunches.values(),
          'Failed to clean up automation launches.',
        )
    },

    async enable(vault, ref, seen) {
      const epoch = activation
      const admittedGenerations = new Map(generations)
      const entry = await findCurrent(vault, ref, epoch)
      const error = errorOf(entry)
      if (error !== null) {
        throw cannotRun(entry, error)
      }
      const ok = entry as ValidEntry
      const def = ok.parsed.def
      if (seen !== undefined && seen !== reviewOf(ok)) {
        throw new CapabilityError(
          'BAD_REQUEST',
          `${quoteIdentifier(def.name)} changed since you looked. Read it again before turning it on.`,
        )
      }
      const previousApproval = (await stateOf(vault.remote))[entry.path]?.approved
      if ((generations.get(entry.path) ?? 0) !== (admittedGenerations.get(entry.path) ?? 0))
        throw new CapabilityError('UNAVAILABLE', 'Schedule approval was cancelled.')
      const newApproval = deps.signApproval(vault.remote, entry.path, fingerprint(ok))
      if (!newApproval)
        throw new CapabilityError(
          'UNAVAILABLE',
          'Unlock system credential storage before turning on this automation.',
        )
      if (previousApproval !== newApproval) {
        generations.set(entry.path, (generations.get(entry.path) ?? 0) + 1)
        routed = routed.filter((route) => route.path !== entry.path)
        router.reset(entry.path)
        launchedAt.delete(entry.path)
      }
      const approvalGeneration = generations.get(entry.path) ?? 0
      const at = now()
      if (
        def.on.length === 0 &&
        def.when?.kind === 'at' &&
        def.when.local.getTime() <= at.getTime()
      ) {
        throw new CapabilityError(
          'BAD_REQUEST',
          `${quoteIdentifier(entry.path)} was for ${def.when.stamp}, which has passed`,
        )
      }
      assertActive(epoch)
      await changeState(
        vault.remote,
        entry.path,
        ({ momentsSince: _, ...s }) => ({
          ...s,
          approved: newApproval,
          approvedAt: at.toISOString(),
          lastRun: at.toISOString(),
        }),
        () => valid(epoch) && (generations.get(entry.path) ?? 0) === approvalGeneration,
      )
      changed(vault.remote)
      if (attached?.remote === vault.remote) await this.tick()
      return one(vault, entry.path)
    },

    async disable(vault, ref) {
      const epoch = activation
      const entry = await findCurrent(vault, ref, epoch)
      assertActive(epoch)
      generations.set(entry.path, (generations.get(entry.path) ?? 0) + 1)
      router.reset(entry.path)
      routed = routed.filter((route) => route.path !== entry.path)
      if ((await stateOf(vault.remote))[entry.path] !== undefined) {
        await changeState(
          vault.remote,
          entry.path,
          ({ approved: _, approvedAt: _at, momentsSince: _moments, ...rest }) => rest,
        )
      }
      changed(vault.remote)
      return one(vault, entry.path)
    },

    async run(vault, ref, door) {
      const epoch = activation
      const admittedGenerations = new Map(generations)
      if (attached?.remote !== vault.remote || !valid(epoch)) {
        throw new CapabilityError('UNAVAILABLE', 'That vault is not open.')
      }
      const entry = await findCurrent(vault, ref, epoch)
      const generation = admittedGenerations.get(entry.path) ?? 0
      if (
        !valid(epoch) ||
        attached?.remote !== vault.remote ||
        (generations.get(entry.path) ?? 0) !== generation
      ) {
        throw new CapabilityError('UNAVAILABLE', 'That automation was cancelled.')
      }
      const status = statusOf(vault.remote, entry, (await stateOf(vault.remote))[entry.path])
      const error = errorOf(entry)
      if (error !== null) {
        throw cannotRun(entry, error)
      }
      if (status !== 'on') {
        throw new CapabilityError(
          'FORBIDDEN',
          status === 'changed'
            ? `${quoteIdentifier(entry.path)} changed since it was turned on. Turn it on again to approve it.`
            : `${quoteIdentifier(entry.path)} is off on this machine. Turn it on first.`,
        )
      }
      if (firing.has(entry.path)) {
        throw new CapabilityError(
          'BAD_REQUEST',
          `${quoteIdentifier(entry.path)} is starting a run already.`,
        )
      }
      if (
        !valid(epoch) ||
        attached?.remote !== vault.remote ||
        (generations.get(entry.path) ?? 0) !== generation
      ) {
        throw new CapabilityError('UNAVAILABLE', 'That automation was cancelled.')
      }
      firing.add(entry.path)
      try {
        return await track(
          startRun(
            vault,
            entry as ValidEntry,
            { trigger: 'manual', floored: door !== 'ui', due: now() },
            epoch,
            generation,
          ),
        )
      } finally {
        firing.delete(entry.path)
      }
    },

    async save(vault, draft, path, revision) {
      const epoch = activation
      const folder = await listSchedulesFolder(vault.root)
      observeFolder(vault, folder instanceof SchedulesFolderFault ? folder : null, epoch)
      if (folder instanceof SchedulesFolderFault) throw folder
      let target = path
      if (target !== undefined) {
        if (!isScheduleFilePath(target)) {
          throw new CapabilityError('BAD_REQUEST', `${target} is not an automation's file`)
        }
      } else {
        const slug = holiSlug(draft.name)
        if (slug === '') {
          throw new CapabilityError('BAD_REQUEST', 'Give it a name with a letter or a digit in it.')
        }
        const taken = new Set(
          folder.names
            .filter((name) => name.endsWith('.md') && name !== '.md')
            .map((name) => scheduleSlug(`${SCHEDULES_DIR}/${name}`)),
        )
        let name = slug
        for (let n = 2; taken.has(name); n++) name = `${slug}-${n}`
        target = `${SCHEDULES_DIR}/${name}.local.md`
      }
      const found = await schedulePath(vault.root, target)
      if ('fault' in found) throw new CapabilityError('BAD_REQUEST', found.message)
      const file = found.abs
      const before =
        path === undefined ? undefined : await readFile(file, 'utf8').catch(() => undefined)
      if (path !== undefined && before === undefined) {
        throw new CapabilityError('NOT_FOUND', `${target} is gone`)
      }
      const held = before === undefined || isBlank(before) ? undefined : before
      const previous = held === undefined ? undefined : parseScheduleFile(held, target)
      if (previous?.ok === false) {
        throw notSaved(
          target,
          `Holi cannot read what the file holds now, and saving would replace it. Correct the file as text, then try again. ${oneLine(previous.error)}`,
        )
      }
      if (
        before !== undefined &&
        revision !== undefined &&
        createHash('sha256').update(before).digest('hex') !== revision
      )
        throw new CapabilityError(
          'CONFLICT',
          'This automation changed on disk. Copy your edits, then reopen it to review the changes.',
        )
      const text = savedText(draft, held, target)
      const parsed = parseScheduleFile(text, target)
      if (!parsed.ok) throw new CapabilityError('BAD_REQUEST', parsed.error)
      const never = neverComesError(parsed.def.when)
      if (never !== null) throw new CapabilityError('BAD_REQUEST', never)
      assertActive(epoch)
      if (
        previous === undefined ||
        scheduleApprovalText(previous.def) !== scheduleApprovalText(parsed.def)
      ) {
        generations.set(target, (generations.get(target) ?? 0) + 1)
        router.reset(target)
      }
      if (
        previous?.ok &&
        neverStartsError(previous.def) !== null &&
        neverStartsError(parsed.def) === null
      ) {
        await changeState(vault.remote, target, ({ runs, lastRun }) => ({
          runs,
          ...(lastRun === undefined ? {} : { lastRun }),
        }))
      }
      const assertCurrent = async () => {
        assertActive(epoch)
        const current = await exactPath(vault.root, target!)
        if (current === null || current !== file)
          throw new CapabilityError('BAD_REQUEST', `${target} is reached through a link`)
        if (before === undefined) {
          const info = await lstat(file).catch(() => null)
          if (info !== null) throw new CapabilityError('BAD_REQUEST', `${target} already exists`)
          return
        }
        if ((await lstat(file)).nlink !== 1) throw notSaved(target!, 'The file has another link.')
        const currentText = await readFile(file, 'utf8').catch(() => null)
        if (currentText !== before)
          throw new CapabilityError('BAD_REQUEST', `${target} changed while it was being saved`)
      }
      try {
        await writeAtomic(vault.root, vaultRelPath(target!), text, assertCurrent)
      } catch (error) {
        if (error instanceof CapabilityError) throw error
        throw notSaved(target, 'Check the folder permissions and available space, then try again.')
      }
      changed(vault.remote)
      const [[written], state] = await Promise.all([
        resolveAll(vault, [{ path: target, text, parsed }]),
        stateOf(vault.remote),
      ])
      const live = attached?.remote === vault.remote ? deps.sessions.sessions() : []
      return summarise(vault.remote, written!, state[target], live, now())
    },

    async remove(vault, ref) {
      const epoch = activation
      const folder = await readSchedules(vault.root)
      observeFolder(vault, folder.fault, epoch)
      const entry = find(folder, ref)
      await deps.store.read()
      assertActive(epoch)
      const under = removing.get(entry.path)
      if (under !== undefined) return under
      const removal = removeEntry(vault, entry, epoch).finally(() => removing.delete(entry.path))
      removing.set(entry.path, removal)
      return removal
    },

    async runsStopping(jobs) {
      for (const job of jobs) heldByHoli.add(job)
    },

    async runsStopped(vault, { jobs, stopped, holi }) {
      try {
        for (const job of stopped) {
          const path = await runOf(vault.remote, job)
          if (path === null || removing.has(path)) continue
          await finish(vault, path, job, {
            stopped: true,
            message: `Stopped to remove the Holi ${quoteIdentifier(holi)}.`,
          })
        }
      } finally {
        for (const job of jobs) heldByHoli.delete(job)
      }
    },

    async tick() {
      if (ticking !== null) return ticking
      ticking = track(
        tickNow().then(
          () => {
            failedCheck = null
          },
          (err: unknown) => {
            const reason = String(err)
            if (reason !== failedCheck) log(`check failed: ${reason}`)
            failedCheck = reason
          },
        ),
      )
      try {
        await ticking
      } finally {
        ticking = null
      }
    },
  }
  const abort = (): void => api.detach()
  deps.activationSignal?.addEventListener('abort', abort, { once: true })
  return {
    ...api,
    list: (...args) => own(() => api.list(...args)),
    enable: (...args) => own(() => api.enable(...args)),
    disable: (...args) => own(() => api.disable(...args)),
    run: (...args) => own(() => api.run(...args)),
    save: (vault, draft, path, revision) =>
      own(() => {
        const save = () => api.save(vault, draft, path, revision)
        return path === undefined || !isScheduleFilePath(path)
          ? save()
          : withFileLocks(vault.root, [vaultRelPath(path)], save)
      }),
    remove: (...args) => own(() => api.remove(...args)),
    runsStopping: (...args) => own(() => api.runsStopping(...args)),
    runsStopped: (...args) => own(() => api.runsStopped(...args)),
  }
}
