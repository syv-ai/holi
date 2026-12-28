import {
  emptyVaultSnapshot,
  isSecretPath,
  MACHINE_STATE_DIR,
  SCRATCHPAD_PATH,
  syncLabel,
} from '@holi/shared'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { SyncState, VaultSnapshot } from '@holi/shared'
import type { MergeTurns } from '../plugin-api'
import type { GitDeps, GitRepo, PullResult, RepoStatus } from '../git'
import { PullRefusedError, isIndexLockError, isPrivateCommitPath, openRepo } from '../git'
import { errorLine, errorText, type ActivityWrite } from '../activity/log'
import {
  installGitHook,
  partitionBySize,
  writeHeldBackFile,
  type HeldBackFile,
} from './large-files'
import { installMergeDrivers } from './merge-drivers'
import { installLocalExcludes } from './ignore-rules'
import { readMaxCommittedFileBytes } from './vault-settings'
import type { VaultRegistry } from './registry'
import { scanVault, type ScanClaim } from './vault-store'
import { watchVault, type VaultWatcher } from './watcher'
import { readStateFile, writeStateFile } from './state-files'

const DELIVERY_RESERVATIONS_FILE = '.holi/state/delivery-reservations.local.json'

async function readDeliveryReservations(root: string): Promise<Set<string>> {
  const text = await readStateFile(root, DELIVERY_RESERVATIONS_FILE)
  if (text === null) return new Set()
  const parsed: unknown = JSON.parse(text)
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    !('paths' in parsed) ||
    !Array.isArray(parsed.paths) ||
    !parsed.paths.every((path) => typeof path === 'string' && path.length > 0)
  ) {
    throw new Error('Malformed CLI delivery reservations')
  }
  return new Set(parsed.paths)
}

export type { SyncState }

export interface VaultBridgeEnv {
  attach(remote: string, root: string): Promise<void>
  detach(remote: string): Promise<void>
}

export interface SyncTimings {
  rescanDebounceMs: number
  commitQuietMs: number
  healIntervalMs: number
  pullIntervalMs: number
  focusThrottleMs: number
  pushQuietMs: number
  pushBudgetMs: number
  failingAlertMs: number
  commitFailingMs: number
}

const DEFAULT_TIMINGS: SyncTimings = {
  rescanDebounceMs: 200,
  commitQuietMs: 3_000,
  healIntervalMs: 30_000,
  pullIntervalMs: 180_000,
  focusThrottleMs: 30_000,
  pushQuietMs: 15_000,
  pushBudgetMs: 1_000,
  failingAlertMs: 15 * 60_000,
  commitFailingMs: 30_000,
}

/** @public */
export const SYNC_ALERT_FAILURES = 5

export interface ActiveVault {
  readonly remote: string
  readonly root: string
  readonly repo: GitRepo
  snapshot(): VaultSnapshot
  syncState(): SyncState
  refresh(): Promise<void>
  commitNow(source?: 'turn'): Promise<string | null | 'busy'>
  deliverNow(
    path: string,
    verify: () => Promise<boolean>,
    verifyPending?: () => Promise<boolean>,
  ): Promise<boolean>
  pushNow(): Promise<void>
  pushAnyway(oid: string): Promise<void>
  onFocus(): void
  caughtUp(): Promise<boolean>
  pause(reason: string, turns?: MergeTurns): void
  waitForTurn(turn: string): Promise<void>
  drainSync(): Promise<void>
  resume(): void
  syncUnderHold(
    still: () => boolean,
    signal: AbortSignal,
  ): Promise<{ from: string; to: string } | null>
  retry(): Promise<void>
  reconcile(): Promise<ReconcileResult>
  lostByAbandon(): Promise<string[]>
  abandon(agreed: readonly string[]): Promise<AbandonResult>
  commitHeldBack(path: string): Promise<void>
  heldBack(): HeldBackFile[]
  syncInfo(): SyncInfo
  syncNow(): Promise<void>
  close(): Promise<void>
}

type ReconcileResult =
  | ({ kind: 'waiting' } & NonNullable<Awaited<ReturnType<MergeTurns['blocker']>>>)
  | { kind: 'open'; merge: string; paths: string[] }
  | { kind: 'settled' }
  | { kind: 'refused'; reason: string }

type AbandonResult =
  | { kind: 'abandoned'; restored?: string[] }
  | { kind: 'settled' }
  | { kind: 'loses'; paths: string[] }
  | { kind: 'refused'; reason: string }

export interface SyncInfo {
  lastSyncAt: string | null
  lastError: string | null
}

function stateLine(state: SyncState): { message: string; level: 'info' | 'warn' | 'error' } {
  const label = syncLabel(state)
  switch (state.kind) {
    case 'up-to-date':
      return { message: 'Sync: up to date', level: 'info' }
    case 'paused':
      return state.manual
        ? { message: `Sync paused: ${state.reason}`, level: 'info' }
        : { message: `Sync paused: ${state.reason}`, level: 'warn' }
    case 'conflict':
    case 'no-access':
      return { message: `Sync: ${label.text}`, level: 'error' }
    default:
      return { message: `Sync: ${label.text}`, level: label.tone === 'warn' ? 'warn' : 'info' }
  }
}

function blockedReason(status: RepoStatus): string | null {
  if (status.syncBlockedReason) return status.syncBlockedReason
  if (status.detached) return 'detached HEAD — sync paused'
  if (status.merging) return 'a merge is in progress — sync paused'
  if (status.defaultBranch === null) return 'the repository default branch is unknown — sync paused'
  if (status.branch !== status.defaultBranch)
    return `switch to ${status.defaultBranch} to resume sync`
  return null
}

const BUSY = 'Something else is changing this vault. Try again in a moment.'
const UNFINISHED =
  'An earlier merge was left halfway, and a conflicting file was written in since. Abandon that merge first.'

function pausedReason(reason: string): string {
  return `Sync is paused: ${reason}. Try again when that is over.`
}

function commitBlocked(status: RepoStatus): boolean {
  return blockedReason(status) !== null || status.commitBlockedReason !== undefined
}

function commitMessage(paths: string[]): string {
  return paths.length === 1 ? `Update ${paths[0]}` : `Update ${paths.length} files`
}

export function isAutosaveSubject(subject: string): boolean {
  return /^Update \S/.test(subject)
}

/** @public */
export async function openActiveVault(args: {
  remote: string
  repo: GitRepo
  claims: () => Promise<readonly ScanClaim[]>
  onSnapshot: (snapshot: VaultSnapshot, force?: boolean) => void
  onSyncState: (state: SyncState) => void
  onHeldBack?: (files: HeldBackFile[]) => void
  onCommitted?: (paths: string[] | null) => void
  onPulled?: (range: { from: string; to: string }) => void
  bridgeEnv?: VaultBridgeEnv
  activity?: ActivityWrite
  onSyncFailing?: (text: string) => void
  timings?: Partial<SyncTimings>
}): Promise<ActiveVault> {
  const timings: SyncTimings = { ...DEFAULT_TIMINGS, ...args.timings }
  const root = args.repo.root
  function log(
    channel: 'git' | 'sync',
    level: 'info' | 'warn' | 'error',
    message: string,
    detail?: string,
  ): void {
    args.activity?.({
      channel,
      level,
      message,
      remote: args.remote,
      ...(detail === undefined ? {} : { detail }),
    })
  }
  const rejectedDeliveries = await readDeliveryReservations(root)
  let reservationWriteFailed = false
  function reservationsFailed(what: string, error: unknown): void {
    reservationWriteFailed = true
    console.error(`[vault] delivery reservation ${what} failed:`, error)
    log('sync', 'error', 'Pushes wait until the vault is opened again', errorText(error))
  }
  async function persistReservations(): Promise<void> {
    const written = await writeStateFile(
      root,
      DELIVERY_RESERVATIONS_FILE,
      JSON.stringify({ paths: [...rejectedDeliveries].sort() }),
    )
    if (!written)
      throw new Error(`${DELIVERY_RESERVATIONS_FILE} is a link, or is in a linked folder`)
  }
  async function releaseReservation(path: string): Promise<void> {
    rejectedDeliveries.delete(path)
    try {
      await persistReservations()
    } catch (error) {
      rejectedDeliveries.add(path)
      reservationsFailed('clear', error)
    }
  }
  let maxCommittedFileBytes = await readMaxCommittedFileBytes(root)
  let heldBack: HeldBackFile[] = []
  let heldBackWritten: string | null = null
  async function persistHeldBack(): Promise<void> {
    const key = heldBack
      .map((file) => file.path)
      .sort()
      .join('\\0')
    if (key === heldBackWritten) return
    heldBackWritten = key
    const written = await writeHeldBackFile(root, heldBack).catch((err) => {
      console.error('[vault] held-back list write failed:', err)
      return false
    })
    if (!written) heldBackWritten = null
  }
  async function refreshGitHook(): Promise<void> {
    try {
      const hook = await installGitHook(root, maxCommittedFileBytes)
      if (hook.kind === 'left-alone')
        console.error(`[vault] pre-commit hook left as it is (${hook.reason})`)
    } catch (err) {
      console.error('[vault] pre-commit hook install failed:', err)
    }
  }
  await refreshGitHook()
  await installMergeDrivers(root).catch((err) =>
    console.error('[vault] merge driver install failed:', err),
  )
  await installLocalExcludes(root).catch((err) =>
    console.error('[vault] local excludes install failed:', err),
  )
  async function currentCap(): Promise<number> {
    const cap = await readMaxCommittedFileBytes(root)
    if (cap !== maxCommittedFileBytes) {
      maxCommittedFileBytes = cap
      await refreshGitHook()
    }
    return cap
  }

  let closed = false
  const closing = new AbortController()
  let claimed: readonly ScanClaim[] = await args.claims()
  let cached: VaultSnapshot = await scanVault(root, claimed)
  let state: SyncState = { kind: 'up-to-date' }
  let scanning = false
  let scanRun: Promise<void> | null = null
  let rescanQueued = false
  let rescanTimer: NodeJS.Timeout | null = null
  let committing = false
  let commitRun: Promise<string | null> | null = null
  let resumeRun: Promise<string | null> | null = null
  let commitTimer: NodeJS.Timeout | null = null
  let pushTimer: NodeJS.Timeout | null = null
  let manualPause: string | null = null
  let mergeTurns: MergeTurns | undefined
  const mayReconcile = () => manualPause === null || mergeTurns !== undefined
  const notPaused = (): boolean => manualPause === null
  let syncing: 'pulling' | null = null
  let pullRun: Promise<PullResult | null> | null = null
  let heldPush: Extract<SyncState, { kind: 'markers' }> | null = null
  let pushInFlight = false
  let pushRun: Promise<boolean> | null = null
  let pushFollowUp: Promise<boolean> | null = null
  let deliveryVerifying = false
  let lastFocusPull = 0
  let offline = false
  let permissionDenied = false
  let conflictPaths: string[] | null = null
  let pullRefused: string | null = null
  let reconciling: NonNullable<RepoStatus['ownMerge']> | null = null
  let abandoning = false
  let abandonRun: Promise<AbandonResult> | null = null
  let reconcileRun: Promise<ReconcileResult> | null = null
  let maintenanceInFlight = 0
  let lastSyncAt: string | null = null
  let lastError: string | null = null
  let commitFailure: { text: string; since: number; reason: string | null } | null = null
  let loggedState: string | null = null

  function noteSynced(): void {
    lastSyncAt = new Date().toISOString()
    lastError = null
  }

  let failures = 0
  let failingSince: number | null = null
  let failingTimer: NodeJS.Timeout | null = null
  let alerted = false

  function noteFailure(how: 'counted' | 'network' = 'counted'): void {
    if (closed) return
    if (how === 'counted') failures++
    failingSince ??= Date.now()
    if (alerted) return
    if (failures >= SYNC_ALERT_FAILURES) alertFailing()
    else failingTimer ??= setTimeout(alertFailing, timings.failingAlertMs)
  }

  function stillFailing(): boolean {
    return conflictPaths !== null || permissionDenied || lastError !== null
  }

  function alertFailing(): void {
    if (failingTimer !== null) clearTimeout(failingTimer)
    failingTimer = null
    if (closed || alerted || failingSince === null) return
    if (!stillFailing()) {
      noteGotThrough()
      return
    }
    alerted = true
    const minutes = Math.max(1, Math.round((Date.now() - failingSince) / 60_000))
    const cause =
      conflictPaths !== null
        ? `${conflictPaths.length} file${conflictPaths.length === 1 ? '' : 's'} conflict: ${conflictPaths.join(', ')}`
        : (lastError ?? 'see the activity log')
    const text =
      failures === 0
        ? `Sync has failed for ${minutes} min: ${cause}`
        : `Sync has failed ${failures} time${failures === 1 ? '' : 's'} in ${minutes} min: ${cause}`
    log('sync', 'error', text)
    args.onSyncFailing?.(text)
  }

  function noteGotThrough(): void {
    if (conflictPaths !== null) return
    if (failingTimer !== null) clearTimeout(failingTimer)
    failingTimer = null
    if (alerted) log('sync', 'info', 'Sync is getting through again')
    failures = 0
    failingSince = null
    alerted = false
  }
  let settleCaughtUp: (ok: boolean) => void = () => {}
  let isCaughtUp = false
  const caughtUp = new Promise<boolean>((resolve) => {
    settleCaughtUp = (ok) => {
      isCaughtUp = true
      resolve(ok)
    }
  })
  function setState(next: SyncState): void {
    if (next.kind !== 'pulling' && next.kind !== 'unsynced') {
      const line = stateLine(next)
      if (line.message !== loggedState) {
        if (loggedState !== null || next.kind !== 'up-to-date') {
          log('sync', line.level, line.message)
        }
        loggedState = line.message
      }
    }
    if (JSON.stringify(next) === JSON.stringify(state)) return
    state = next
    if (!closed) args.onSyncState(next)
  }

  async function rescan(force = false): Promise<void> {
    if (closed) return
    if (rescanTimer !== null) {
      clearTimeout(rescanTimer)
      rescanTimer = null
    }
    if (scanning) {
      rescanQueued = true
      if (force && scanRun !== null) {
        await scanRun
        if ((rescanQueued || rescanTimer !== null) && !closed) {
          if (rescanTimer !== null) clearTimeout(rescanTimer)
          rescanTimer = null
          rescanQueued = false
          await rescan(true)
        } else if (scanRun !== null) {
          await scanRun
        }
      }
      return
    }
    scanning = true
    const run = (async () => {
      try {
        cached = await args
          .claims()
          .then((claims) => {
            claimed = claims
            return scanVault(root, claims)
          })
          .catch(() => emptyVaultSnapshot())
        if (!closed) args.onSnapshot(cached, force)
      } finally {
        scanning = false
        if (rescanQueued && !closed) {
          rescanQueued = false
          rescanTimer ??= setTimeout(() => {
            rescanTimer = null
            void rescan()
          }, timings.rescanDebounceMs)
        }
      }
    })()
    scanRun = run
    try {
      await run
    } finally {
      if (scanRun === run) scanRun = null
    }
  }

  function followMerge(status: RepoStatus): void {
    if (abandoning) return
    const before = reconciling
    reconciling = status.ownMerge ?? null
    if (reconciling !== null) conflictPaths = reconciling.paths
    if (reconciling !== null || before === null) return
    conflictPaths = null
    const { from } = before
    void args.repo
      .head()
      .then((to) => {
        if (to !== null && to !== from && !closed) args.onPulled?.({ from, to })
      })
      .catch((err) => console.error('[vault] head after reconcile:', err))
    schedulePush()
  }

  function computeState(status: RepoStatus | null): SyncState {
    if (status !== null) followMerge(status)
    if (reconciling !== null) {
      const { paths, inPlace } = reconciling
      const moving = abandoning || reconcileRun !== null
      return { kind: 'reconciling', paths, ...(inPlace || moving ? {} : { halfway: true }) }
    }
    if (mergeTurns && conflictPaths) return { kind: 'conflict', paths: conflictPaths }
    if (manualPause !== null) return { kind: 'paused', reason: manualPause, manual: true }
    const blocked = status === null ? null : blockedReason(status)
    if (blocked !== null) return { kind: 'paused', reason: blocked }
    if (conflictPaths !== null) return { kind: 'conflict', paths: conflictPaths }
    if (status?.commitBlockedReason !== undefined)
      return { kind: 'paused', reason: status.commitBlockedReason }
    if (pullRefused !== null) return { kind: 'paused', reason: pullRefused }
    if (commitFailure !== null && commitFailure.reason !== null)
      return { kind: 'paused', reason: commitFailure.reason, commitFailing: true }
    if (status === null) return state
    if (syncing !== null) return { kind: 'pulling' }
    if (permissionDenied) return { kind: 'no-access' }
    if (offline) return { kind: 'offline', count: status.ahead }
    if (heldPush !== null && status.ahead > 0) return heldPush
    if (status.ahead > 0 || status.behind > 0) {
      return { kind: 'unsynced', ahead: status.ahead, behind: status.behind }
    }
    return { kind: 'up-to-date' }
  }

  async function refreshState(): Promise<void> {
    if (closed) return
    const status = await args.repo.status().catch(() => null)
    const next = computeState(status)
    if (status !== null && next.kind === 'up-to-date') noteGotThrough()
    setState(next)
  }

  async function maybeCommit(
    duringPull = false,
    duringDelivery = false,
    may = notPaused,
  ): Promise<string | null> {
    if (closed || !may() || (deliveryVerifying && !duringDelivery)) return null
    if (!duringPull && (pullRun !== null || committing || reconcileRun !== null)) {
      scheduleCommit()
      return null
    }
    if (committing) return null
    if (pullRun !== null && !duringPull) return null
    committing = true
    let landed: (sha: string | null) => void = () => {}
    commitRun = new Promise((resolve) => (landed = resolve))
    let sha: string | null = null
    try {
      let status = await args.repo.status()
      if (status.ownMerge?.inPlace === false) {
        await args.repo.forgetDroppedMerge()
        status = await args.repo.status()
      }
      const sizes = new Map<string, number>()
      await Promise.all(
        status.dirtyPaths.map(async (p) => {
          const size = await stat(join(root, p))
            .then((s) => s.size)
            .catch(() => null)
          if (size !== null) sizes.set(p, size)
        }),
      )
      const partitioned = partitionBySize(
        status.dirtyPaths,
        (p) => sizes.get(p) ?? null,
        await currentCap(),
      )
      heldBack = partitioned.heldBack
      args.onHeldBack?.(heldBack)
      await persistHeldBack()

      if (commitBlocked(status) || partitioned.commit.length === 0) {
        commitFailure = null
        setState(computeState(status))
        return null
      }
      const latest = await args.repo.status()
      if (commitBlocked(latest) || !may()) {
        setState(computeState(latest))
        return null
      }
      const message = commitMessage(partitioned.commit)
      sha = await args.repo.commitAll(message, partitioned.commit)
      commitFailure = null
      if (sha !== null) {
        log(
          'git',
          'info',
          `Committed ${sha.slice(0, 7)} ${message}`,
          partitioned.commit.length > 1 ? partitioned.commit.slice(0, 50).join('\n') : undefined,
        )
      }
      await refreshState()
      if (sha !== null && !closed) args.onCommitted?.(partitioned.commit)
      if (sha !== null) schedulePush()
      return sha
    } catch (err) {
      console.error('[vault] commit failed:', err)
      const text = errorText(err)
      if (text !== commitFailure?.text) log('git', 'error', 'Commit failed', text)
      const since = commitFailure?.since ?? performance.now()
      const lasting = performance.now() - since >= timings.commitFailingMs
      commitFailure = { text, since, reason: lasting ? `cannot commit: ${errorLine(err)}` : null }
      await refreshState()
      sha = null
      return null
    } finally {
      committing = false
      resumeRun = null
      commitRun = null
      landed(sha)
    }
  }

  async function refreshDefaultBranch(
    status: RepoStatus,
    signal?: AbortSignal,
  ): Promise<RepoStatus | null> {
    if (
      status.detached ||
      status.merging ||
      (status.defaultBranch !== null && status.branch === status.defaultBranch)
    )
      return status
    try {
      await args.repo.refreshDefaultBranch(signal)
    } catch (error) {
      if (signal?.aborted) return null
      console.error('[vault] default branch refresh failed:', error)
      return status
    }
    return args.repo.status().catch(() => null)
  }

  function leaveMerge(agreed: readonly string[]): Promise<AbandonResult> {
    if (closed || abandonRun !== null) return Promise.resolve({ kind: 'refused', reason: BUSY })
    abandonRun = performAbandon(agreed).finally(() => {
      abandonRun = null
    })
    return abandonRun
  }

  let joinMove: ((turns: MergeTurns) => void) | undefined

  async function trackMove<T>(
    work: () => Promise<T>,
    range: (result: T) => { from: string; to: string } | null,
  ): Promise<T> {
    if (mergeTurns) {
      let result!: T
      await mergeTurns.move(async () => {
        result = await work()
        return range(result)
      })
      return result
    }
    let finish!: (range: { from: string; to: string } | null) => void
    const moved = new Promise<{ from: string; to: string } | null>((resolve) => {
      finish = resolve
    })
    let joined: Promise<void> | undefined
    joinMove = (turns) => {
      joined ??= turns.move(() => moved)
    }
    try {
      const result = await work()
      finish(range(result))
      return result
    } finally {
      joinMove = undefined
      finish(null)
      await joined
    }
  }

  async function performAbandon(agreed: readonly string[]): Promise<AbandonResult> {
    maintenanceInFlight++
    abandoning = true
    try {
      const merge = reconciling
      if (merge && mergeTurns) {
        const busy = await mergeTurns.blocker(merge.paths, merge.id, true)
        if (busy)
          return {
            kind: 'refused',
            reason: busy.path
              ? '“' + busy.name + '” is working on ' + busy.path + '. Stop that turn first.'
              : '“' + busy.name + '” is resolving this merge. Stop that turn first.',
          }
      }
      if (!mayReconcile() || closed) return { kind: 'refused', reason: BUSY }
      const result = await trackMove(
        () => args.repo.abortMerge(agreed),
        (out) => (out.kind === 'aborted' && merge ? { from: merge.tree, to: merge.from } : null),
      )
      if (result.kind === 'loses') return result
      if (result.kind === 'busy') return { kind: 'refused', reason: result.locked ?? BUSY }
      if (result.kind === 'no-merge') return { kind: 'settled' }
      log('git', 'info', 'Merge abandoned: the conflict is waiting again')
      reconciling = null
      const { restored } = result
      if (restored === undefined) return { kind: 'abandoned' }
      log(
        'git',
        'error',
        'Files that were missing, empty or cut short after a halfway merge are put back whole',
        restored.join('\n'),
      )
      return { kind: 'abandoned', restored }
    } catch (error) {
      console.error('[vault] abandon failed:', error)
      log('git', 'error', 'The merge could not be abandoned', errorText(error))
      return { kind: 'refused', reason: errorLine(error) }
    } finally {
      abandoning = false
      await refreshState()
      maintenanceInFlight--
    }
  }

  async function takeOutUnfinished(): Promise<AbandonResult | null> {
    await refreshState()
    return reconciling?.inPlace === false ? leaveMerge([]) : null
  }

  function openMerge(): Extract<ReconcileResult, { kind: 'open' }> | null {
    return reconciling?.inPlace === true
      ? { kind: 'open', merge: reconciling.id, paths: reconciling.paths }
      : null
  }

  async function runReconcile(): Promise<ReconcileResult> {
    while (!closed && (committing || pullRun !== null || pushInFlight || deliveryVerifying)) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    if (closed) return { kind: 'refused', reason: 'This vault is no longer open.' }
    const left = await takeOutUnfinished()
    if (left?.kind === 'refused') return left
    if (reconciling !== null) return openMerge() ?? { kind: 'refused', reason: UNFINISHED }
    pullRefused = null
    let failure: string | null = null
    let waiting: ReconcileResult | undefined
    const mayOpen = async (paths: string[]) => {
      const busy = await mergeTurns?.blocker(paths)
      if (busy) {
        conflictPaths = paths
        waiting = { kind: 'waiting', ...busy }
      }
      return !busy && mayReconcile() && !closed
    }
    if (conflictPaths && !(await mayOpen(conflictPaths)))
      return waiting ?? { kind: 'refused', reason: BUSY }
    const result = await trackMove(
      () =>
        maybePull(mayReconcile, undefined, () =>
          args.repo.remerge({ signal: closing.signal, mayOpen }).catch((error: unknown) => {
            failure = errorLine(error)
            throw error
          }),
        ),
      (pulled) =>
        pulled?.kind === 'merged'
          ? pulled
          : reconciling?.inPlace
            ? { from: reconciling.from, to: reconciling.tree }
            : null,
    )
    if (waiting) return waiting
    if (result === null) {
      const paused = state.kind === 'paused' ? state.reason : BUSY
      return { kind: 'refused', reason: failure ?? pullRefused ?? paused }
    }
    if (result.kind !== 'conflict') return { kind: 'settled' }
    return openMerge() ?? { kind: 'refused', reason: BUSY }
  }

  function maybePull(
    may = notPaused,
    signal?: AbortSignal,
    reconcile?: () => Promise<PullResult>,
  ): Promise<PullResult | null> {
    if (
      closed ||
      pullRun !== null ||
      committing ||
      deliveryVerifying ||
      !may() ||
      (conflictPaths !== null && reconcile === undefined)
    ) {
      return Promise.resolve(null)
    }
    const stop = signal ? AbortSignal.any([signal, closing.signal]) : closing.signal
    pullRun = performPull(may, stop, reconcile).finally(() => {
      pullRun = null
    })
    return pullRun
  }

  async function performPull(
    may: () => boolean,
    signal: AbortSignal,
    reconcile?: () => Promise<PullResult>,
  ): Promise<PullResult | null> {
    try {
      let status = await args.repo.status().catch(() => null)
      if (status === null) return null
      if (blockedReason(status) !== null) {
        if (!may() || (conflictPaths !== null && reconcile === undefined)) {
          setState(computeState(status))
          return null
        }
        status = await refreshDefaultBranch(status, signal)
        if (status === null || blockedReason(status) !== null) {
          if (status !== null) setState(computeState(status))
          return null
        }
      }

      if (status.dirty) await maybeCommit(true, false, may)

      status = await args.repo.status().catch(() => null)
      if (status === null || blockedReason(status) !== null || !may()) {
        if (status !== null) setState(computeState(status))
        return null
      }
      syncing = 'pulling'
      await refreshState()
      if (signal.aborted) return null
      const result = await (reconcile ? reconcile() : args.repo.pull({ signal }))
      offline = false
      noteSynced()
      const held = new Set(heldBack.map((f) => f.path))
      const refused: Partial<Extract<PullResult, { kind: 'conflict' }>> =
        result.kind === 'conflict' ? result : {}
      const overwrites = refused.overwrites ?? []
      const shared = overwrites.filter((p) => !isPrivateCommitPath(p))
      const local = overwrites.filter(isPrivateCommitPath)
      const localOnly = refused.localOnly ?? []
      const refusals: [string, string[]][] = [
        ['held back as too large, and changed on the remote', shared.filter((p) => held.has(p))],
        [
          'changed here but not committed, and changed on the remote',
          shared.filter((p) => !held.has(p)),
        ],
        ['a local file, which Holi never commits, changed here and on the remote', local],
        ['kept only on this computer, and in the way of a change on the remote', localOnly],
        ['deleted here but not committed, and changed on the remote', refused.deletedHere ?? []],
      ]
      const reasons = refusals
        .filter(([, files]) => files.length > 0)
        .map(([why, files]) => `${why}: ${files.join(', ')}`)
      if (reasons.length === 0 && refused.overwrites !== undefined)
        reasons.push('git refused, because the incoming changes meet something in the vault folder')
      if (reasons.length > 0 && refused.paths !== undefined && refused.paths.length > 0)
        reasons.push(`in conflict, to settle after that: ${refused.paths.join(', ')}`)
      const advice =
        local.length + localOnly.length === 0
          ? ''
          : '. Move your copy out of the vault to pull again'
      pullRefused = reasons.length === 0 ? null : `cannot pull: ${reasons.join('; ')}${advice}`
      if (pullRefused !== null) {
        lastError = pullRefused
        noteFailure()
      }
      if (result.kind !== 'conflict') settleCaughtUp(true)
      if (result.kind !== 'conflict' || pullRefused !== null) conflictPaths = null
      if (result.kind !== 'conflict' && !permissionDenied) noteGotThrough()
      if (result.kind === 'conflict') {
        if (result.paths.length === 0 || pullRefused !== null) return null
        if (reconcile !== undefined) {
          log(
            'git',
            'info',
            `Reconciling ${result.paths.length} conflicted file${result.paths.length === 1 ? '' : 's'}`,
            result.paths.join('\n'),
          )
          return result
        }
        conflictPaths = result.paths
        noteFailure()
        log(
          'git',
          'error',
          `Merge conflict in ${result.paths.length} file${result.paths.length === 1 ? '' : 's'}; nothing was merged`,
          result.paths.join('\n'),
        )
      }
      if (result.kind === 'merged') {
        log(
          'git',
          'info',
          `Pulled and merged ${result.commits} commit${result.commits === 1 ? '' : 's'} from origin`,
        )
        if (result.restored.length > 0) {
          log(
            'git',
            'info',
            'Local files deleted here are back, because they were changed on the remote',
            result.restored.join('\n'),
          )
        }
        await rescan()
        if (!closed) {
          args.onCommitted?.(null)
          args.onPulled?.({ from: result.from, to: result.to })
        }
        schedulePush()
      }
      return result
    } catch (err) {
      if (signal?.aborted) return null
      console.error('[vault] pull failed:', err)
      const text = errorText(err)
      if (text !== lastError) log('git', 'warn', 'Pull failed', text)
      lastError = text
      if (err instanceof PullRefusedError) {
        offline = false
        pullRefused = text
        noteFailure()
      } else if (!isIndexLockError(err)) {
        offline = true
        noteFailure('network')
      }
      return null
    } finally {
      syncing = null
      await refreshState()
    }
  }

  function scheduleCommit(): void {
    if (closed) return
    if (commitTimer !== null) clearTimeout(commitTimer)
    commitTimer = setTimeout(() => {
      commitTimer = null
      void maybeCommit()
    }, timings.commitQuietMs)
  }

  function schedulePush(): void {
    if (closed || deliveryVerifying || reservationWriteFailed || rejectedDeliveries.size > 0) return
    if (pushTimer !== null) clearTimeout(pushTimer)
    pushTimer = setTimeout(() => {
      pushTimer = null
      if (pullRun !== null || committing) {
        schedulePush()
        return
      }
      void pushNow()
    }, timings.pushQuietMs)
  }

  function pushNow(
    duringDelivery = false,
    deliveryPath?: string,
    may = notPaused,
    approvedOid?: string,
  ): Promise<boolean> {
    if (
      closed ||
      !may() ||
      conflictPaths !== null ||
      (deliveryVerifying && !duringDelivery) ||
      reservationWriteFailed ||
      (rejectedDeliveries.size > 0 &&
        !(
          duringDelivery &&
          deliveryPath !== undefined &&
          rejectedDeliveries.size === 1 &&
          rejectedDeliveries.has(deliveryPath)
        ))
    )
      return Promise.resolve(false)
    if (pullRun !== null || committing) return Promise.resolve(false)
    if (pushInFlight) {
      if (approvedOid !== undefined) return Promise.resolve(false)
      pushFollowUp ??= pushRun!.then(() => {
        pushFollowUp = null
        return pushNow(false, undefined, may)
      })
      return pushFollowUp
    }
    pushInFlight = true
    pushRun = runPush(duringDelivery ? deliveryPath : undefined, may, approvedOid).finally(() => {
      pushRun = null
    })
    return pushRun
  }

  async function runPush(
    deliveryPath?: string,
    may = notPaused,
    approvedOid?: string,
  ): Promise<boolean> {
    try {
      let status = await args.repo.status().catch(() => null)
      if (status === null || !may() || conflictPaths !== null) {
        if (status !== null) setState(computeState(status))
        return false
      }
      if (blockedReason(status) !== null) {
        status = await refreshDefaultBranch(status)
        if (status === null || blockedReason(status) !== null || !may()) {
          if (status !== null) setState(computeState(status))
          return false
        }
      }
      if (
        rejectedDeliveries.size > 0 &&
        !(
          deliveryPath !== undefined &&
          rejectedDeliveries.size === 1 &&
          rejectedDeliveries.has(deliveryPath)
        )
      )
        return false
      if (status.commitBlockedReason !== undefined && status.behind > 0) return false
      let result = await args.repo.push(approvedOid)
      if (result.kind === 'rejected' && result.reason === 'non-fast-forward') {
        log('git', 'info', 'Push rejected: the remote moved, pulling first')
        const pulled = await maybePull()
        if (pulled === null && !offline && pullRefused === null) {
          const text = 'Push rejected and the pull could not run yet; the next pull retries'
          if (text !== lastError) log('git', 'warn', text)
          lastError = text
          noteFailure()
        }
        if (pulled?.kind !== 'merged') return false
        if (
          rejectedDeliveries.size > 0 &&
          !(
            deliveryPath !== undefined &&
            rejectedDeliveries.size === 1 &&
            rejectedDeliveries.has(deliveryPath)
          )
        )
          return false
        result = await args.repo.push()
      }
      heldPush = result.kind === 'markers' ? result : null
      if (heldPush !== null) {
        offline = false
        permissionDenied = false
        return false
      }
      const succeeded = result.kind === 'pushed' || result.kind === 'nothing-to-push'
      if (succeeded) {
        offline = false
        permissionDenied = false
        noteSynced()
        noteGotThrough()
        if (result.kind === 'pushed') {
          log(
            'git',
            'info',
            `Pushed ${result.commits} commit${result.commits === 1 ? '' : 's'} to origin/${result.branch}`,
          )
        }
      } else if (result.kind === 'rejected' && result.reason === 'permission') {
        if (!permissionDenied) {
          log('git', 'error', 'Push refused: no write access to the repository')
        }
        permissionDenied = true
        lastError = 'no write access'
      }
      if (result.kind === 'rejected') noteFailure()
      return succeeded
    } catch (err) {
      console.error('[vault] push failed:', err)
      const text = errorText(err)
      if (text !== lastError) log('git', 'error', 'Push failed', text)
      lastError = text
      if (!isIndexLockError(err)) {
        offline = true
        noteFailure('network')
      }
      return false
    } finally {
      try {
        await refreshState()
      } finally {
        pushInFlight = false
      }
    }
  }

  let watcher: VaultWatcher | null = null
  let heal: NodeJS.Timeout | null = null
  let pullTimer: NodeJS.Timeout | null = null
  try {
    try {
      await args.bridgeEnv?.attach(args.remote, root)
    } catch (err) {
      console.error('[vault] bridge attach failed:', err)
      await args.bridgeEnv
        ?.detach(args.remote)
        .catch((cleanupError) =>
          console.error('[vault] bridge detach after failed attach:', cleanupError),
        )
    }
    await takeOutUnfinished()
    watcher = await watchVault({
      root,
      debounceMs: timings.rescanDebounceMs,
      watches: (rel, directory) =>
        rel === SCRATCHPAD_PATH ||
        (rel.endsWith('.md') && claimed.some((c) => c.match(rel))) ||
        (/\.local\./.test(rel) &&
          !isSecretPath(rel) &&
          rel !== MACHINE_STATE_DIR &&
          !rel.startsWith(`${MACHINE_STATE_DIR}/`) &&
          (directory || rel.endsWith('.md'))),
      onChange: () => {
        void rescan()
        scheduleCommit()
      },
    })

    void rescan()
    scheduleCommit()

    heal = setInterval(() => {
      void rescan()
      void maybeCommit()
    }, timings.healIntervalMs)

    pullTimer = setInterval(() => void maybePull(), timings.pullIntervalMs)

    await maybeCommit()

    if (!closed) args.onSyncState(state)

    void pushNow()

    async function retry(source?: 'resume') {
      if (manualPause !== null && conflictPaths !== null) return
      if (!reconciling) conflictPaths = null
      while (commitRun !== null) await commitRun
      if (source === 'resume' && commitTimer !== null) {
        clearTimeout(commitTimer)
        commitTimer = null
      }
      const attempt = maybeCommit()
      if (source === 'resume') resumeRun = commitRun
      await attempt
      while (commitRun !== null) await commitRun
      await maybePull()
      await refreshState()
    }

    const api: ActiveVault = {
      remote: args.remote,
      root,
      repo: args.repo,
      snapshot: () => cached,
      syncState: () => state,
      heldBack: () => heldBack,
      async commitHeldBack(path) {
        while (!closed && (committing || pullRun !== null || pushInFlight || deliveryVerifying)) {
          await new Promise((resolve) => setTimeout(resolve, 10))
        }
        if (closed || pushInFlight || manualPause !== null || conflictPaths !== null) {
          throw new Error('Vault sync is busy; try again')
        }
        committing = true
        let landed: (sha: string | null) => void = () => {}
        commitRun = new Promise((resolve) => (landed = resolve))
        let sha: string | null = null
        try {
          const beforeCommit = await args.repo.status()
          if (blockedReason(beforeCommit) !== null || manualPause !== null)
            throw new Error('Vault sync is paused; held-back files cannot be committed')
          sha = await args.repo.commitFileNoVerify(path)
          const status = await args.repo.status()
          const sizes = new Map<string, number>()
          await Promise.all(
            status.dirtyPaths.map(async (dirty) => {
              const size = await stat(join(root, dirty))
                .then((s) => s.size)
                .catch(() => null)
              if (size !== null) sizes.set(dirty, size)
            }),
          )
          heldBack = partitionBySize(
            status.dirtyPaths,
            (dirty) => sizes.get(dirty) ?? null,
            await currentCap(),
          ).heldBack
          if (!closed) args.onHeldBack?.(heldBack)
          await persistHeldBack()
          await rescan(true)
          await refreshState()
          if (sha !== null && !closed) {
            args.onCommitted?.([path])
            schedulePush()
          }
        } finally {
          committing = false
          commitRun = null
          landed(sha)
        }
      },
      syncInfo: () => ({ lastSyncAt, lastError }),
      async syncNow() {
        if (closed) return
        try {
          if (commitTimer !== null) {
            clearTimeout(commitTimer)
            commitTimer = null
          }
          await maybeCommit()
          await maybePull()
          await pushNow()
        } catch (err) {
          console.error('[vault] sync now failed:', err)
        }
      },
      refresh: () => rescan(true),
      async commitNow(source) {
        if (commitTimer !== null && !(source === 'turn' && resumeRun !== null)) {
          clearTimeout(commitTimer)
          commitTimer = null
        }
        let ran: string | null = null
        while (commitRun !== null) {
          const settling = source === 'turn' && commitRun === resumeRun
          ran = (await commitRun) ?? ran
          if (settling && commitFailure === null) return ran
        }
        const busy = pullRun !== null || deliveryVerifying
        return (await maybeCommit()) ?? ran ?? (busy ? 'busy' : null)
      },
      async deliverNow(path, verify, verifyPending) {
        const waitForSync = async () => {
          while (!closed && (committing || pullRun !== null || pushInFlight)) {
            await new Promise((resolve) => setTimeout(resolve, 10))
          }
        }
        if (commitTimer !== null) {
          clearTimeout(commitTimer)
          commitTimer = null
        }
        while (!closed && deliveryVerifying) {
          await new Promise((resolve) => setTimeout(resolve, 10))
        }
        if (closed) return false
        deliveryVerifying = true
        const alreadyReserved = rejectedDeliveries.has(path)
        rejectedDeliveries.add(path)
        try {
          try {
            await persistReservations()
          } catch (error) {
            reservationsFailed('write', error)
            return false
          }
          if (pushTimer !== null) clearTimeout(pushTimer)
          pushTimer = null
          await waitForSync()
          if (closed) return false
          const status = await args.repo.status().catch(() => null)
          if (status === null || blockedReason(status) !== null || manualPause !== null)
            return false
          if (status.commitBlockedReason !== undefined) {
            if (!alreadyReserved) await releaseReservation(path)
            return false
          }
          const headBeforeCommit =
            alreadyReserved || !verifyPending
              ? undefined
              : await args.repo.head().catch(() => undefined)
          const previousFailure = commitFailure
          await maybeCommit(false, true)
          await waitForSync()
          if (closed) return false
          const afterCommit = await args.repo.status().catch(() => null)
          if (afterCommit === null || blockedReason(afterCommit) !== null || manualPause !== null)
            return false
          if (
            commitFailure !== null &&
            commitFailure !== previousFailure &&
            headBeforeCommit !== undefined &&
            afterCommit.dirtyPaths.includes(path) &&
            (await verifyPending?.()) &&
            (await args.repo.head().catch(() => undefined)) === headBeforeCommit
          ) {
            await releaseReservation(path)
            return false
          }
          if (!(await verify())) {
            scheduleCommit()
            return false
          }
          scheduleCommit()
          const pushed = await pushNow(true, path)
          if (!pushed) {
            await releaseReservation(path)
            return false
          }
          await waitForSync()
          if (closed) return false
          const latest = await args.repo.status().catch(() => null)
          if (latest === null || blockedReason(latest) !== null || manualPause !== null)
            return false
          if (latest.dirty) {
            await maybeCommit(false, true)
            await waitForSync()
            if (closed || !(await verify())) return false
          }
          rejectedDeliveries.delete(path)
          try {
            await persistReservations()
          } catch (error) {
            rejectedDeliveries.add(path)
            reservationsFailed('clear', error)
            return false
          }
          schedulePush()
          const finalStatus = await args.repo.status().catch(() => null)
          if (finalStatus === null || blockedReason(finalStatus) !== null || manualPause !== null)
            return false
          if (finalStatus.ahead > 0) {
            if (!(await pushNow(true, path))) return false
            await waitForSync()
          }
          return !closed
        } finally {
          deliveryVerifying = false
          if (rejectedDeliveries.size === 0) schedulePush()
        }
      },
      async pushAnyway(oid) {
        if (state.kind !== 'markers' || state.oid !== oid)
          throw new Error('Review the current files before pushing.')
        if (!(await pushNow(false, undefined, notPaused, oid)))
          throw new Error('Push stopped. Check the sync panel and try again.')
      },
      async pushNow() {
        await pushNow()
      },
      onFocus() {
        if (pullRun !== null) return
        const now = Date.now()
        if (now - lastFocusPull < timings.focusThrottleMs) return
        lastFocusPull = now
        void maybePull().then(() => pushNow())
      },
      caughtUp() {
        if (!isCaughtUp && !closed) void maybePull().then(() => pushNow())
        return caughtUp
      },
      async waitForTurn(turn) {
        await mergeTurns?.wait(turn)
      },
      pause(reason, turns) {
        resumeRun = null
        manualPause = reason
        mergeTurns = turns
        if (turns) joinMove?.(turns)
        if (reconciling === null) setState(computeState(null))
      },
      async drainSync() {
        while (
          !closed &&
          (committing ||
            pullRun !== null ||
            pushInFlight ||
            deliveryVerifying ||
            maintenanceInFlight > 0)
        ) {
          await new Promise((resolve) => setTimeout(resolve, 10))
        }
        if (closed) throw new Error('vault closed while waiting for sync to drain')
      },
      async syncUnderHold(still, signal) {
        const pulled = await maybePull(still, signal)
        void pushNow(false, undefined, () => still() || notPaused())
        return pulled?.kind === 'merged' ? { from: pulled.from, to: pulled.to } : null
      },
      resume() {
        manualPause = null
        mergeTurns = undefined
        void retry('resume').catch((err) => console.error('[vault] retry failed:', err))
      },
      retry,
      async reconcile() {
        if (closed) return { kind: 'refused', reason: 'This vault is no longer open.' }
        await refreshState()
        if (closed || abandonRun !== null) return { kind: 'refused', reason: BUSY }
        const open = openMerge()
        if (open !== null) {
          const busy = await mergeTurns?.blocker(open.paths, open.merge)
          return busy ? { kind: 'waiting', ...busy } : open
        }
        if (manualPause !== null && !mergeTurns)
          return { kind: 'refused', reason: pausedReason(manualPause) }
        maintenanceInFlight++
        try {
          reconcileRun ??= runReconcile().finally(() => (reconcileRun = null))
          const result = await reconcileRun
          if (reconciling?.inPlace === false) await refreshState()
          return result
        } finally {
          maintenanceInFlight--
        }
      },
      lostByAbandon: () => args.repo.lostByAbort(),
      async abandon(agreed) {
        if (closed) return { kind: 'refused', reason: 'This vault is no longer open.' }
        if (abandoning) return { kind: 'refused', reason: BUSY }
        if (manualPause !== null && !mergeTurns)
          return { kind: 'refused', reason: pausedReason(manualPause) }
        if (reconciling === null) return { kind: 'settled' }
        return leaveMerge(agreed)
      },

      async close() {
        closed = true
        closing.abort()
        settleCaughtUp(false)
        if (heal !== null) clearInterval(heal)
        if (pullTimer !== null) clearInterval(pullTimer)
        if (rescanTimer !== null) clearTimeout(rescanTimer)
        if (commitTimer !== null) clearTimeout(commitTimer)
        commitTimer = null
        if (pushTimer !== null) clearTimeout(pushTimer)
        pushTimer = null
        if (failingTimer !== null) clearTimeout(failingTimer)
        failingTimer = null
        const cleanupErrors: unknown[] = []
        try {
          await Promise.all([pullRun, reconcileRun, abandonRun])
        } catch (error) {
          cleanupErrors.push(error)
        }
        try {
          await watcher?.close()
        } catch (error) {
          cleanupErrors.push(error)
        }
        try {
          await args.bridgeEnv?.detach(args.remote)
        } catch (error) {
          cleanupErrors.push(error)
        }
        if (cleanupErrors.length > 0) {
          throw new AggregateError(cleanupErrors, `Could not fully close ${args.remote}`)
        }
      },
    }
    return api
  } catch (error) {
    closed = true
    settleCaughtUp(false)
    if (heal !== null) clearInterval(heal)
    if (pullTimer !== null) clearInterval(pullTimer)
    if (rescanTimer !== null) clearTimeout(rescanTimer)
    if (commitTimer !== null) clearTimeout(commitTimer)
    if (pushTimer !== null) clearTimeout(pushTimer)
    if (failingTimer !== null) clearTimeout(failingTimer)
    const cleanupErrors: unknown[] = []
    try {
      await watcher?.close()
    } catch (cleanupError) {
      cleanupErrors.push(cleanupError)
    }
    try {
      await args.bridgeEnv?.detach(args.remote)
    } catch (cleanupError) {
      cleanupErrors.push(cleanupError)
    }
    if (cleanupErrors.length > 0) {
      throw new AggregateError([error, ...cleanupErrors], 'Vault startup and cleanup failed')
    }
    throw error
  }
}

export interface VaultHost {
  active(): ActiveVault | null
  prepare(remote: string, preparation?: (coldStart: boolean) => Promise<void>): Promise<void>
  open(
    remote: string,
    prepare?: (coldStart: boolean) => Promise<void>,
    ready?: (vault: ActiveVault) => Promise<void>,
  ): Promise<ActiveVault>
  getOrOpen(remote: string): Promise<ActiveVault>
  withRuntime<T>(
    remote: string,
    preparation: (coldStart: boolean) => Promise<void>,
    operation: (vault: ActiveVault) => Promise<T>,
  ): Promise<T>
  get(remote: string): ActiveVault | null
  close(): Promise<void>
  close(remote: string): Promise<void>
  remove(remote: string, afterClose?: () => Promise<void>): Promise<void>
  closeAll(): Promise<void>
}

export function createVaultHost(args: {
  registry: VaultRegistry
  beforeOpen?: (remote: string) => Promise<void>
  prepareClone?: (remote: string) => Promise<void>
  resolveDefaultBranch?: (remote: string) => Promise<string | null>
  gitDeps?: GitDeps
  commitProvenance?: (remote: string, root: string) => NonNullable<GitDeps['commitProvenance']>
  claims: (root: string) => Promise<readonly ScanClaim[]>
  onSnapshot: (remote: string, snapshot: VaultSnapshot, force?: boolean) => void
  onSyncState: (remote: string, state: SyncState) => void
  onHeldBack?: (remote: string, files: HeldBackFile[]) => void
  onCommitted?: (remote: string, paths: string[] | null) => void
  onPulled?: (vault: { remote: string; root: string }, range: { from: string; to: string }) => void
  onSyncFailing?: (remote: string, text: string) => void
  bridgeEnv?: VaultBridgeEnv
  activity?: ActivityWrite
  onLeave?: (remote: string) => Promise<void>
  timings?: Partial<SyncTimings>
}): VaultHost {
  let current: ActiveVault | null = null
  const runtimes = new Map<string, ActiveVault>()
  const starts = new Map<string, Promise<ActiveVault>>()
  const startPreparations = new Map<string, Promise<void>>()
  const preparedStarts = new Map<string, GitRepo>()
  const closeFailures = new Map<string, unknown>()
  const locks = new Map<string, Promise<unknown>>()
  const closeQueues = new Map<string, Promise<unknown>>()
  let selectionQueue: Promise<unknown> = Promise.resolve()
  let closingAll: Promise<void> | null = null
  let rejectingStarts = false
  const admitted = new Set<Promise<unknown>>()
  const inFlightCloses = new Set<Promise<unknown>>()
  const stopCallbacks = new Map<string, () => void>()

  function serialise<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const previous = locks.get(key) ?? Promise.resolve()
    const run = previous.then(fn, fn)
    const settled = run.catch(() => {})
    locks.set(key, settled)
    void settled.then(() => {
      if (locks.get(key) === settled) locks.delete(key)
    })
    return run
  }
  function admit<T>(fn: () => Promise<T>): Promise<T> {
    if (rejectingStarts) return Promise.reject(new Error('Vault host is closing'))
    const run = fn()
    admitted.add(run)
    void run.finally(() => admitted.delete(run)).catch(() => {})
    return run
  }
  function trackClose<T>(run: Promise<T>): Promise<T> {
    inFlightCloses.add(run)
    void run.finally(() => inFlightCloses.delete(run)).catch(() => {})
    return run
  }
  function notify(callback: () => void): void {
    try {
      callback()
    } catch (error) {
      console.error('[vault] observer failed:', error)
    }
  }
  function serialiseSelection<T>(fn: () => Promise<T>): Promise<T> {
    const run = selectionQueue.then(fn, fn)
    selectionQueue = run.catch(() => {})
    return run
  }
  function serialiseClose(
    remote: string,
    priorSelection: Promise<unknown>,
    unregister = false,
    afterClose?: () => Promise<void>,
  ): Promise<void> {
    const previous = closeQueues.get(remote) ?? Promise.resolve()
    const run = previous
      .then(() => priorSelection)
      .then(() =>
        serialise(remote, async () => {
          await closeRuntime(remote)
          await afterClose?.()
          if (unregister) await args.registry.remove(remote)
        }),
      )
    const settled = run.catch(() => {})
    closeQueues.set(remote, settled)
    void settled.then(() => {
      if (closeQueues.get(remote) === settled) closeQueues.delete(remote)
    })
    return run
  }

  const pushBudgetMs = args.timings?.pushBudgetMs ?? DEFAULT_TIMINGS.pushBudgetMs

  async function closeRuntime(remote: string): Promise<void> {
    const priorFailure = closeFailures.get(remote)
    if (priorFailure !== undefined) throw priorFailure
    const vault = runtimes.get(remote)
    if (vault === undefined) return
    const errors: unknown[] = []
    try {
      await args.onLeave?.(remote)
    } catch (err) {
      console.error('[vault] leave hook failed:', err)
      throw err
    }
    if (current === vault) current = null
    runtimes.delete(remote)
    preparedStarts.delete(remote)
    stopCallbacks.get(remote)?.()
    stopCallbacks.delete(remote)
    try {
      args.activity?.({ channel: 'sync', message: `Closed ${vault.remote}`, remote: vault.remote })
    } catch (err) {
      errors.push(err)
    }
    try {
      await vault.commitNow()
    } catch (err) {
      console.error('[vault] flush on switch failed:', err)
      errors.push(err)
    }
    let budgetTimer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        Promise.resolve().then(() => vault.pushNow()),
        new Promise<void>((resolve) => {
          budgetTimer = setTimeout(resolve, pushBudgetMs)
        }),
      ])
    } catch (err) {
      errors.push(err)
    } finally {
      if (budgetTimer !== undefined) clearTimeout(budgetTimer)
    }
    try {
      await vault.close()
    } catch (err) {
      errors.push(err)
    }
    if (errors.length > 0) {
      const failure = new AggregateError(errors, `Could not cleanly close ${remote}`)
      closeFailures.set(remote, failure)
      throw failure
    }
  }

  async function start(remote: string): Promise<ActiveVault> {
    const closeFailure = closeFailures.get(remote)
    if (closeFailure !== undefined) throw closeFailure
    const existing = runtimes.get(remote)
    if (existing !== undefined) return existing
    const pending = starts.get(remote)
    if (pending !== undefined) return pending
    const opening = (async () => {
      let repo = preparedStarts.get(remote)
      if (repo === undefined) {
        await args.beforeOpen?.(remote)
        const entry = (await args.registry.list()).find((e) => e.remote === remote)
        if (!entry) throw new Error(`no such vault: ${remote}`)
        repo = openRepo(entry.path, {
          ...args.gitDeps,
          ...(args.resolveDefaultBranch === undefined
            ? {}
            : { resolveDefaultBranch: () => args.resolveDefaultBranch!(remote) }),
          ...(args.commitProvenance === undefined
            ? {}
            : { commitProvenance: args.commitProvenance(remote, entry.path) }),
        })
        const result = await repo.prepareDefaultBranch()
        if (result.kind === 'ready') await args.prepareClone?.(remote)
        preparedStarts.set(remote, repo)
      }
      preparedStarts.delete(remote)
      const entry = (await args.registry.list()).find((e) => e.remote === remote)
      if (!entry) throw new Error(`no such vault: ${remote}`)
      let callbacksEnabled = true
      const safely = (callback: () => void) => {
        try {
          callback()
        } catch (error) {
          console.error('[vault] observer failed:', error)
        }
      }
      const vault = await openActiveVault({
        remote,
        repo,
        claims: () => args.claims(entry.path),
        onSnapshot: (snapshot, force) => {
          if (callbacksEnabled) safely(() => args.onSnapshot(remote, snapshot, force))
        },
        onSyncState: (state) => {
          if (callbacksEnabled) safely(() => args.onSyncState(remote, state))
        },
        onHeldBack: (files) => {
          if (callbacksEnabled) safely(() => args.onHeldBack?.(remote, files))
        },
        onCommitted: (paths) => {
          if (callbacksEnabled) safely(() => args.onCommitted?.(remote, paths))
        },
        onPulled: (range) => {
          if (callbacksEnabled) safely(() => args.onPulled?.({ remote, root: entry.path }, range))
        },
        onSyncFailing: (text) => {
          if (callbacksEnabled) safely(() => args.onSyncFailing?.(remote, text))
        },
        bridgeEnv: args.bridgeEnv,
        ...(args.activity === undefined ? {} : { activity: args.activity }),
        timings: args.timings,
      })
      stopCallbacks.set(remote, () => {
        callbacksEnabled = false
      })
      runtimes.set(remote, vault)
      try {
        args.activity?.({ channel: 'sync', message: `Opened ${remote}`, remote })
      } catch (error) {
        console.error('[vault] open activity failed:', error)
      }
      return vault
    })()
    starts.set(remote, opening)
    try {
      return await opening
    } finally {
      if (starts.get(remote) === opening) starts.delete(remote)
    }
  }

  async function prepareLocked(
    remote: string,
    preparation?: (coldStart: boolean) => Promise<void>,
  ): Promise<void> {
    const closeFailure = closeFailures.get(remote)
    if (closeFailure !== undefined) throw closeFailure
    if (runtimes.has(remote)) {
      await preparation?.(false)
      return
    }
    if (preparedStarts.has(remote)) return
    await args.beforeOpen?.(remote)
    await preparation?.(true)
    const entry = (await args.registry.list()).find((e) => e.remote === remote)
    if (!entry) throw new Error(`no such vault: ${remote}`)
    const repo = openRepo(entry.path, {
      ...args.gitDeps,
      ...(args.resolveDefaultBranch === undefined
        ? {}
        : { resolveDefaultBranch: () => args.resolveDefaultBranch!(remote) }),
      ...(args.commitProvenance === undefined
        ? {}
        : { commitProvenance: args.commitProvenance(remote, entry.path) }),
    })
    const result = await repo.prepareDefaultBranch()
    if (result.kind === 'ready') await args.prepareClone?.(remote)
    preparedStarts.set(remote, repo)
  }

  async function prepareForOpen(
    remote: string,
    preparation?: (coldStart: boolean) => Promise<void>,
  ): Promise<void> {
    const closeFailure = closeFailures.get(remote)
    if (closeFailure !== undefined) throw closeFailure
    const starting = starts.get(remote)
    if (starting !== undefined) {
      await starting
      return
    }
    if (runtimes.has(remote)) {
      await serialise(remote, () => prepareLocked(remote, preparation))
      return
    }
    if (preparedStarts.has(remote)) return
    const pending = startPreparations.get(remote)
    if (pending !== undefined) return pending
    const opening = serialise(remote, () => prepareLocked(remote, preparation))
    const settled = opening.finally(() => {
      if (startPreparations.get(remote) === settled) startPreparations.delete(remote)
    })
    startPreparations.set(remote, settled)
    return settled
  }

  return {
    active: () => current,
    prepare: (remote, preparation) => {
      const priorClose = closeQueues.get(remote) ?? Promise.resolve()
      return admit(() => priorClose.then(() => prepareForOpen(remote, preparation)))
    },
    get: (remote) => runtimes.get(remote) ?? null,
    getOrOpen: (remote) => {
      const priorClose = closeQueues.get(remote) ?? Promise.resolve()
      return admit(() => priorClose.then(() => serialise(remote, () => start(remote))))
    },
    withRuntime: (remote, preparation, operation) => {
      const priorClose = closeQueues.get(remote) ?? Promise.resolve()
      return admit(() =>
        priorClose.then(() =>
          serialise(remote, async () => {
            await prepareLocked(remote, preparation)
            return operation(await start(remote))
          }),
        ),
      )
    },
    open: (remote, preparation, ready) => {
      const priorClose = closeQueues.get(remote) ?? Promise.resolve()
      return admit(() => {
        const preparing = priorClose.then(() => prepareForOpen(remote, preparation))
        void preparing.catch(() => {})
        return serialiseSelection(async () => {
          await preparing
          if (!runtimes.has(remote) && !preparedStarts.has(remote)) {
            await prepareForOpen(remote, preparation)
          }
          const vault = await serialise(remote, async () => {
            const runtime = await start(remote)
            current = runtime
            await ready?.(runtime)
            return runtime
          })
          notify(() => args.onSnapshot(remote, vault.snapshot(), true))
          notify(() => args.onSyncState(remote, vault.syncState()))
          notify(() => args.onHeldBack?.(remote, vault.heldBack()))
          return vault
        })
      })
    },
    close: (remote?: string) =>
      trackClose(
        remote === undefined
          ? serialiseSelection(async () => {
              const selected = current?.remote
              if (selected !== undefined) await serialise(selected, () => closeRuntime(selected))
            })
          : serialiseClose(remote, selectionQueue).finally(() => {
              preparedStarts.delete(remote)
            }),
      ),
    remove: (remote, afterClose) =>
      trackClose(
        serialiseClose(remote, selectionQueue, true, afterClose).finally(() => {
          preparedStarts.delete(remote)
        }),
      ),
    closeAll: () => {
      if (closingAll !== null) return closingAll
      rejectingStarts = true
      const run = (async () => {
        await Promise.allSettled([...admitted])
        await Promise.allSettled([...inFlightCloses])
        await serialiseSelection(async () => {})
        const remotes = [...new Set([...runtimes.keys(), ...closeFailures.keys()])]
        const results = await Promise.allSettled(
          remotes.map((remote) => serialise(remote, () => closeRuntime(remote))),
        )
        preparedStarts.clear()
        const errors = results.flatMap((result) =>
          result.status === 'rejected' ? [result.reason] : [],
        )
        if (errors.length > 0) throw new AggregateError(errors, 'Could not close all vaults')
      })()
      closingAll = run.finally(() => {
        closingAll = null
        rejectingStarts = false
      })
      return closingAll
    },
  }
}
