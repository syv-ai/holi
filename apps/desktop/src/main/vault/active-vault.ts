/**
 * A vault runtime: its `GitRepo`, watcher, cached snapshot, and sync loop.
 * `VaultHost` may keep several runtimes alive, while the renderer sees only the
 * selected runtime. See `docs/features/vaults-sync.md`.
 *
 * Two rules the loop is built on, both of which cost data if broken:
 *
 *   - The watcher is a **hint**. `git status` is the truth about what needs
 *     committing and `scanVault` about what is in the vault, so a dropped event
 *     delays work by one tick instead of losing it. An uncommitted file leaves
 *     a tree the next pull cannot merge.
 *   - The snapshot push carries **no path**. Everything downstream re-derives
 *     from it, so an over-eager push is free and a missed one self-heals.
 */
import { emptyVaultSnapshot, SCRATCHPAD_PATH, syncLabel, vaultRelPath } from '@holi/shared'
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { SyncState, VaultSnapshot } from '@holi/shared'
import type { BranchList, GitDeps, GitRepo, PullResult, RepoStatus } from '../git'
import { BranchRefusedError, isIndexLockError, openRepo } from '../git'
import { errorText, type ActivityWrite } from '../activity/log'
import {
  installGitHook,
  partitionBySize,
  writeHeldBackFile,
  type HeldBackFile,
} from './large-files'
import { installMergeDrivers } from './merge-drivers'
import { readMaxCommittedFileBytes } from './vault-settings'
import type { VaultRegistry } from './registry'
import { scanVault, type ScanClaim } from './vault-store'
import { watchVault, type VaultWatcher } from './watcher'
import { writeAtomic } from './vault-files'

const DELIVERY_RESERVATIONS_FILE = '.holi/state/delivery-reservations.local.json'

async function readDeliveryReservations(root: string): Promise<Set<string>> {
  let text: string
  try {
    text = await readFile(join(root, DELIVERY_RESERVATIONS_FILE), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new Set()
    throw error
  }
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

// The sync indicator's vocabulary lives in shared, beside the words for it
// (`sync-state.ts`), so the nav and the agent's `holi sync status` agree.
// `computeState` below decides which state is in force.
export type { SyncState }

/** What a vault's open and close do to its `bridge.local.env`. */
export interface VaultBridgeEnv {
  attach(remote: string, root: string): Promise<void>
  detach(remote: string): Promise<void>
}

export interface SyncTimings {
  /** Quiet before a rescan. Short: the file tree has to feel live. */
  rescanDebounceMs: number
  /** Quiet before the commit check. `features/vaults-sync.md`. */
  commitQuietMs: number
  /** The backstop. Rescans AND commits, whatever the watcher did or did not say. */
  healIntervalMs: number
  pullIntervalMs: number
  /** So alt-tabbing does not fetch in a loop. */
  focusThrottleMs: number
  /** Quiet before a coalesced background push. Longer than the commit debounce:
   *  a landed commit is already durable on disk, so nothing is lost by batching
   *  a burst of them into one push. `features/vaults-sync.md`. */
  pushQuietMs: number
  /** How long quit and a vault switch wait for a best-effort push. The work is
   *  already committed, so an unreachable remote must never hang either. */
  pushBudgetMs: number
  /** How long sync may keep failing, without one attempt getting through,
   *  before it says so loudly (`SYNC_ALERT_FAILURES` is the other trigger). */
  failingAlertMs: number
}

const DEFAULT_TIMINGS: SyncTimings = {
  rescanDebounceMs: 200,
  commitQuietMs: 3_000,
  healIntervalMs: 30_000,
  pullIntervalMs: 180_000,
  focusThrottleMs: 30_000,
  pushQuietMs: 15_000,
  pushBudgetMs: 1_000,
  // Five pull ticks: a short outage stays quiet, and a vault stuck for good
  // is said within the hour.
  failingAlertMs: 15 * 60_000,
}

/**
 * Failed sync attempts in a row that alert at once, ahead of `failingAlertMs`.
 * An attempt is a pull or a push that git refused (a conflict, a held-back
 * file in the way, a rejected push); pushes come with every commit burst and
 * every focus, so such a loop reaches five in minutes while someone works.
 * A network failure is not counted, only timed: offline, every autosave burst
 * fails a push, and a short outage while editing must stay quiet.
 * @public exported for its test
 */
export const SYNC_ALERT_FAILURES = 5

export interface ActiveVault {
  readonly remote: string
  readonly root: string
  readonly repo: GitRepo
  /** The cache. Never touches the disk. */
  snapshot(): VaultSnapshot
  syncState(): SyncState
  /** Rescan now and push. */
  refresh(): Promise<void>
  /** Commit whatever is dirty, now; drain any commit already running first. */
  commitNow(): Promise<string | null | 'busy'>
  /** Drain commits, verify their content, then push and wait for in-flight work. */
  deliverNow(path: string, verify: () => Promise<boolean>): Promise<boolean>
  /**
   * Push local commits now, best-effort. Recovers from a non-fast-forward
   * rejection by pulling inline and retrying (a conflicting pull routes to the
   * conflict path); records `offline` on a network failure and `no-access` on a
   * permission rejection. **Never rejects** — it catches internally, so it is
   * safe to `Promise.race` against a timeout on quit and vault switch.
   */
  pushNow(): Promise<void>
  /** Window focus. Throttled internally. */
  onFocus(): void
  /**
   * Resolves true once a pull has merged or found nothing new, the first time,
   * and false if the vault closes first; never rejects. Asking starts a pull
   * when none has caught up yet. What has to see the remote's state before it
   * writes waits on this, such as the skills update on open.
   */
  caughtUp(): Promise<boolean>
  /** Stops both loops while an agent turn holds the vault. */
  pause(reason: string): void
  /** Resolve once already-admitted Git mutations drain. Call after pausing admission. */
  drainSync(): Promise<void>
  /** Lift the pause, then `retry`. */
  resume(): void
  /**
   * Clear a sticky conflict, then commit and pull. A conflict that is still
   * real latches again on that pull. A reconcile in progress keeps its paths:
   * it ends on its own signal.
   */
  retry(): Promise<void>
  /**
   * Re-run the merge so the conflict is back in the working tree (markers +
   * MERGE_HEAD) for the agent to resolve, and return the conflicted paths.
   * Returns `{paths:[]}` and clears the banner when the merge now applies
   * cleanly. Holds nothing: the resulting `merging` state suspends the loops
   * (`blockedReason`), and the agent's merge commit lets them resume.
   */
  reconcile(): Promise<{ paths: string[] }>
  /** Take the merge back out of the tree, returning to the state the reconcile
   *  started from: a clean tree with the conflict still waiting. */
  abandon(): Promise<void>
  /** Commit one held-back path through the active commit lifecycle. */
  commitHeldBack(path: string): Promise<void>
  /** Files the autosave held out of the last commit for being over the size cap
   *  (the large-file gate). Derived each commit tick, never stored on disk. */
  heldBack(): HeldBackFile[]
  /** When the remote last answered (a pull or a push that got through), and
   *  what the last failed attempt said, for the status bar. */
  syncInfo(): SyncInfo
  /**
   * The status bar's sync item: commit, pull, then push, now, as the loop
   * would. Declines what the loop would decline (a conflict, a pause), and
   * never throws.
   */
  syncNow(): Promise<void>
  /** The branch picker's list: local and remote branches, nothing fetched. */
  branches(): Promise<BranchList>
  /** Fetch `origin` for the picker. Debounced: a fetch in the last
   *  `FETCH_DEBOUNCE_MS`, or a pull already fetching, is enough. Never throws;
   *  offline just leaves the refs as they were. */
  fetchBranches(): Promise<void>
  /**
   * Switch the vault to another branch, or create one at HEAD (`create`).
   * Settles the tree through autosave first and holds the sync loop while git
   * switches. Refuses (`BranchRefusedError`, in words) during a conflict, a
   * reconcile, a pause or a merge, or when a file will not commit.
   */
  switchBranch(name: string, opts?: { create?: boolean }): Promise<void>
  close(): Promise<void>
}

/** How recent a fetch the branch picker accepts instead of fetching again. */
const FETCH_DEBOUNCE_MS = 15_000
/** How long a switch waits for a commit, pull or push already running. */
const SWITCH_WAIT_MS = 5_000

/** What the status bar says about sync beyond its state. */
export interface SyncInfo {
  /** ISO instant the remote last answered a pull or a push, or null. */
  lastSyncAt: string | null
  /** The last network failure's text (scrubbed by the log), cleared by the
   *  next success. */
  lastError: string | null
}

/** A sync state as one line of the activity log, with its level. */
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

/**
 * Why sync must not run right now, or null.
 *
 * Holi refuses to sync a repo whose state it does not own, but only *sync*:
 * the vault stays open and editable, because someone resolving a merge by
 * hand should not lose access to their notes. Being on a branch other than
 * the default is not a reason: sync follows the checked-out branch
 * (`docs/features/vaults-sync.md`).
 *
 * `unborn` is deliberately NOT a reason: a repo `github.createRepo` just made
 * has no commits, and its first autosave has to land.
 */
function blockedReason(status: RepoStatus): string | null {
  if (status.detached) return 'detached HEAD — sync paused'
  if (status.merging) return 'a merge is in progress — sync paused'
  return null
}

/** `Update <path>` for one file, a count for several. Unremarkable on purpose. */
function commitMessage(paths: string[]): string {
  return paths.length === 1 ? `Update ${paths[0]}` : `Update ${paths.length} files`
}

/** Whether a subject is one `commitMessage` writes: an autosave of what the
 *  person typed, rather than a commit someone (or an agent) worded. */
export function isAutosaveSubject(subject: string): boolean {
  return /^Update \S/.test(subject)
}

/** @public exported for its test */
export async function openActiveVault(args: {
  remote: string
  repo: GitRepo
  /** What the scanner claims in this vault, asked on every scan: the plugins
   *  it runs can change while it is open. */
  claims: () => Promise<readonly ScanClaim[]>
  onSnapshot: (snapshot: VaultSnapshot, force?: boolean) => void
  onSyncState: (state: SyncState) => void
  /** The large-file gate's held-back set, pushed every commit tick (including
   *  empty, so a resolved file clears the surface). */
  onHeldBack?: (files: HeldBackFile[]) => void
  /**
   * History moved: the paths an autosave commit took, or null after a merged
   * pull, which may have touched any file. Whatever shows a file's last or
   * first commit refetches on it, because nothing on disk changes when a file
   * is committed, so the snapshot says nothing.
   */
  onCommitted?: (paths: string[] | null) => void
  /** A pull or a reconcile merged teammates' commits in: HEAD before and
   *  after it. What came in is the difference (a new comment that mentions
   *  you, say). A merge someone runs in a terminal is not seen. */
  onPulled?: (range: { from: string; to: string }) => void
  /** Where this vault finds the running Holi: its `bridge.local.env`. */
  bridgeEnv?: VaultBridgeEnv
  /** The activity log (`activity/log.ts`): each commit, merge, push and
   *  sync-state change, never the quiet ticks. */
  activity?: ActivityWrite
  /** Sync has kept failing (`SYNC_ALERT_FAILURES`, `failingAlertMs`): once
   *  per run of failures, with what is in the way. The activity log has the
   *  same words as an error line. */
  onSyncFailing?: (text: string) => void
  timings?: Partial<SyncTimings>
}): Promise<ActiveVault> {
  const timings: SyncTimings = { ...DEFAULT_TIMINGS, ...args.timings }
  const root = args.repo.root
  /** One line in the activity log, about this vault. */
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
  // Read quarantine before any open-time push can be armed. Invalid state is a
  // hard open failure: treating it as empty could publish an unverified note.
  const rejectedDeliveries = await readDeliveryReservations(root)
  let reservationWriteFailed = false
  async function persistReservations(): Promise<void> {
    await writeAtomic(
      root,
      vaultRelPath(DELIVERY_RESERVATIONS_FILE),
      JSON.stringify({ paths: [...rejectedDeliveries].sort() }),
    )
  }
  // The size cap is a synced setting the settings pane edits while the vault is
  // open, so every commit re-reads it (`currentCap`).
  let maxCommittedFileBytes = await readMaxCommittedFileBytes(root)
  let heldBack: HeldBackFile[] = []
  // The held-back paths as last written for the agent's prompt hook. Null until
  // the first write, so a file a previous run left behind is replaced (or
  // removed) by the first commit tick.
  let heldBackWritten: string | null = null
  async function persistHeldBack(): Promise<void> {
    const key = heldBack
      .map((file) => file.path)
      .sort()
      .join('\\0')
    if (key === heldBackWritten) return
    heldBackWritten = key
    await writeHeldBackFile(root, heldBack).catch((err) => {
      heldBackWritten = null
      console.error('[vault] held-back list write failed:', err)
    })
  }
  // The same gate for the agent's own commits: a machine-local pre-commit hook,
  // regenerated each open so a threshold change takes effect. Best-effort: a
  // failed install must not block opening the vault.
  await installGitHook(root, maxCommittedFileBytes).catch((err) =>
    console.error('[vault] pre-commit hook install failed:', err),
  )
  // App records merge field by field, through a driver that asks us, so two
  // people editing one record do not pause sync. Machine-local and
  // best-effort, like the hook: without it git merges the text.
  await installMergeDrivers(root).catch((err) =>
    console.error('[vault] merge driver install failed:', err),
  )
  // Tell that hook, the merge driver and every command in the vault how to
  // reach us. Rewritten every open because the port is ephemeral and moves on
  // every restart; best-effort for the same reason as the install above.
  /** The cap as the settings file says now. When it moved, the git hook the
   *  agent's commits go through has the old number baked in, so reinstall it. */
  async function currentCap(): Promise<number> {
    const cap = await readMaxCommittedFileBytes(root)
    if (cap !== maxCommittedFileBytes) {
      maxCommittedFileBytes = cap
      await installGitHook(root, cap).catch((err) =>
        console.error('[vault] pre-commit hook install failed:', err),
      )
    }
    return cap
  }

  let closed = false
  /** The claims the last scan ran with: the watcher watches a local file one
   *  of them takes (a private task), as it watches any note. */
  let claimed: readonly ScanClaim[] = await args.claims()
  let cached: VaultSnapshot = await scanVault(root, claimed)
  let state: SyncState = { kind: 'up-to-date' }
  let scanning = false
  let scanRun: Promise<void> | null = null
  let rescanQueued = false
  let rescanTimer: NodeJS.Timeout | null = null
  let committing = false
  /** The commit currently admitted, drained by explicit commit points. */
  let commitRun: Promise<string | null> | null = null
  let commitTimer: NodeJS.Timeout | null = null
  let pushTimer: NodeJS.Timeout | null = null
  /** Set by `pause()`. Distinct from the status-derived pause,
   *  which clears itself the moment the user switches back to the branch. */
  let manualPause: string | null = null
  let syncing: 'pulling' | null = null
  /** Claimed synchronously by `maybePull`. Separate from `syncing`, which is
   *  for display and is only set once a pull is really going to happen. */
  let pullInFlight = false
  /** Claimed synchronously by `pushNow`, so two pushes cannot run one `git push`
   *  against the same refs. Its recovery pull releases this before delegating to
   *  `maybePull` (see there), which is why `maybePull`'s guard does NOT check it. */
  let pushInFlight = false
  /** The running push, and the one follow-up push a request that arrived
   *  meanwhile is waiting on. Requests coalesce into that single follow-up. */
  let pushRun: Promise<boolean> | null = null
  let pushFollowUp: Promise<boolean> | null = null
  // A CLI delivery owns verification between committing and deciding whether
  // that commit is eligible to leave. A failed check quarantines pushes until
  // that path passes a later verification.
  let deliveryVerifying = false
  let lastFocusPull = 0
  /** The last network attempt failed. A flag rather than a state, so the
   *  `finally` that clears `syncing` cannot overwrite it. */
  let offline = false
  /** A push was rejected because the user cannot write to the remote. Its own
   *  flag and state, because "you lost write access" and
   *  "you are offline" send someone to two entirely different places. Cleared
   *  only by a push that succeeds. */
  let permissionDenied = false
  /**
   * The conflict banner, and it is **sticky**: ignore it and you keep working
   * on a clean tree, so it must survive every autosave commit meanwhile.
   *
   * It is also what pauses auto-pull for this vault: without that the loop
   * retries and re-aborts the same merge every interval, forever.
   */
  let conflictPaths: string[] | null = null
  /** Why the last pull could not start and will not on its own: a held-back
   *  file the incoming side changed. Not a pause on pulling, which goes on
   *  trying every tick; set and cleared by each pull that reaches git. */
  let pullRefused: string | null = null
  /** A reconcile the user asked for is running: `reconcile()` put the conflict
   *  back in the tree and it has not been finished or abandoned yet. Distinct
   *  from `conflictPaths` alone, which is also the sticky banner over a clean
   *  tree, and from a merge someone started in a terminal, which is neither. */
  let reconciling = false
  /** User-requested git mutations admitted before a sync hold; included in drain. */
  let maintenanceInFlight = 0
  /** When the remote last answered, and the last failure's words. */
  let lastSyncAt: string | null = null
  let lastError: string | null = null
  /** When the branch picker last fetched, for its debounce. */
  let lastFetchAt = 0
  /** The last state the log was told, as its line: `pulling` comes and goes
   *  every few minutes and says nothing, so the log hears only where the
   *  state settles, and only when that differs. */
  let loggedState: string | null = null

  function noteSynced(): void {
    lastSyncAt = new Date().toISOString()
    lastError = null
  }

  /**
   * The alert for sync that keeps failing: a loop that retries quietly can
   * leave work off the remote for days. A run of failures starts at the first
   * failed pull or push and ends when one gets through (`noteGotThrough`): a
   * pull that reached the remote and merged or found nothing, a push it
   * accepted, or a state read up to date. It alerts once, at
   * `SYNC_ALERT_FAILURES` counted attempts or after `failingAlertMs`,
   * whichever comes first; the timer covers the network, which is timed and
   * not counted, and a conflict, which stops the very attempts that would
   * count. When the timer fires on a run that is no longer failing (a blip,
   * then pulls that got through with nothing pushed since), the run just ends.
   */
  let failures = 0
  let failingSince: number | null = null
  let failingTimer: NodeJS.Timeout | null = null
  let alerted = false

  /** `network`: the remote could not be reached; timed, not counted. */
  function noteFailure(how: 'counted' | 'network' = 'counted'): void {
    if (closed) return
    if (how === 'counted') failures++
    failingSince ??= Date.now()
    if (alerted) return
    if (failures >= SYNC_ALERT_FAILURES) alertFailing()
    else failingTimer ??= setTimeout(alertFailing, timings.failingAlertMs)
  }

  /** Something is in the way right now, not only earlier in the run: the
   *  last attempt failed (`lastError`, cleared by any that got through, and
   *  set by offline, a refused pull and no access alike) or a conflict waits. */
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
    // A run of network failures only is timed, so it has no count to give.
    const text =
      failures === 0
        ? `Sync has failed for ${minutes} min: ${cause}`
        : `Sync has failed ${failures} time${failures === 1 ? '' : 's'} in ${minutes} min: ${cause}`
    log('sync', 'error', text)
    args.onSyncFailing?.(text)
  }

  /** A pull or push got through: the run of failures, and its alert, end. */
  function noteGotThrough(): void {
    if (failingTimer !== null) clearTimeout(failingTimer)
    failingTimer = null
    if (alerted) log('sync', 'info', 'Sync is getting through again')
    failures = 0
    failingSince = null
    alerted = false
  }
  /** Settles `caughtUp()`: true on the first pull that is not a conflict,
   *  false on close. */
  let settleCaughtUp: (ok: boolean) => void = () => {}
  let isCaughtUp = false
  const caughtUp = new Promise<boolean>((resolve) => {
    settleCaughtUp = (ok) => {
      isCaughtUp = true
      resolve(ok)
    }
  })
  /** HEAD when that reconcile began: what its merge brought in is the
   *  difference once it lands (`onPulled`). */
  let reconcileFrom: string | null = null

  function setState(next: SyncState): void {
    // `pulling` and `unsynced` come and go with every pull and every commit,
    // and the commit, pull and push lines already say what happened.
    if (next.kind !== 'pulling' && next.kind !== 'unsynced') {
      const line = stateLine(next)
      if (line.message !== loggedState) {
        // The first reading at open is not news unless it is bad.
        if (loggedState !== null || next.kind !== 'up-to-date') {
          log('sync', line.level, line.message)
        }
        loggedState = line.message
      }
    }
    // Only on a real change: the panel would otherwise re-render on every tick.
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
        // Mutations use refresh as a consistency guarantee: when it resolves,
        // even a scan already in progress must have observed the mutation.
        await scanRun
        if ((rescanQueued || rescanTimer !== null) && !closed) {
          if (rescanTimer !== null) clearTimeout(rescanTimer)
          rescanTimer = null
          rescanQueued = false
          await rescan(true)
        } else if (scanRun !== null) {
          // Another force-refresh may have claimed the queued scan first.
          await scanRun
        }
      }
      return
    }
    scanning = true
    const run = (async () => {
      try {
        // A vault directory can vanish under us (a user deleting the clone in
        // Finder), and a throw here must not take the heal loop down with it. An
        // empty vault is the honest reading of an absent one.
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
          // Bound watcher-triggered follow-up scans to the watcher cadence.
          // Events during one scan coalesce without concurrent scans or a
          // tight rescan loop under a noisy watcher. Explicit refreshes bypass
          // this delay and wait for their follow-up above.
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

  /**
   * End a reconcile once the tree is clean.
   *
   * Nothing tells Holi the agent has finished: **the merge commit is the
   * signal**, and this is the only place a fresh `status` is read on every
   * tick. Without it the vault stays latched on `conflictPaths` after the merge
   * lands, with autosave and auto-pull off.
   *
   * Only a reconcile clears this way. A sticky banner over a clean tree (the
   * aborted auto-pull) has no merge to finish, and clearing it would drop the
   * one thing telling the user a teammate's change is still waiting.
   */
  function settleReconcile(status: RepoStatus): void {
    if (!reconciling || status.merging) return
    reconciling = false
    conflictPaths = null
    // The merge landed (or was given up, and HEAD did not move): either way
    // what came in is the difference, as after a clean pull.
    const from = reconcileFrom
    reconcileFrom = null
    if (from !== null) {
      void args.repo
        .head()
        .then((to) => {
          if (to !== null && to !== from && !closed) args.onPulled?.({ from, to })
        })
        .catch((err) => console.error('[vault] head after reconcile:', err))
    }
    // The merge commit is work the remote does not have. Coalesced, not
    // immediate: the reconcile's last write may still be settling.
    schedulePush()
  }

  /**
   * The one place a sync state is decided, so the loops cannot overwrite each
   * other's answers. Order is priority order, and it is load-bearing:
   *
   *   - A reconcile outranks everything; the user asked for it.
   *   - The conflict banner outranks the ordinary states, or the next autosave
   *     commit would silently clear a banner the user has not dealt with
   *     (it is non-blocking, not transient).
   *   - Being blocked (detached, mid-merge) outranks progress reporting:
   *     nothing is going to happen, so an `offline` count would be a promise
   *     we do not keep.
   */
  function computeState(status: RepoStatus): SyncState {
    settleReconcile(status)
    if (reconciling && conflictPaths !== null) {
      return { kind: 'reconciling', paths: conflictPaths }
    }
    if (manualPause !== null) return { kind: 'paused', reason: manualPause, manual: true }
    // Being blocked outranks the conflict banner. Of the two facts, the pause
    // is the one that costs something to miss. An
    // unnoticed conflict is a teammate's change *waiting*, still there when you
    // switch back; an unnoticed pause means autosave is off and your edits are
    // piling up uncommitted while the indicator implies they are safe.
    const blocked = blockedReason(status)
    if (blocked !== null) return { kind: 'paused', reason: blocked }
    if (conflictPaths !== null) return { kind: 'conflict', paths: conflictPaths }
    if (pullRefused !== null) return { kind: 'paused', reason: pullRefused }
    if (syncing !== null) return { kind: 'pulling' }
    // A permission refusal outranks offline: it does not clear when the network
    // returns, and telling someone to check their wifi for a rights problem
    // wastes their time.
    if (permissionDenied) return { kind: 'no-access' }
    if (offline) return { kind: 'offline', count: status.ahead }
    // Not caught up is said, not called up to date: a vault ahead or behind
    // its remote with nothing failing is the push or pull that has not run
    // yet, or one that keeps declining. The label is quiet and the log does
    // not hear it (`setState`), so an autosave's few seconds ahead before its
    // coalesced push neither warns nor writes a line.
    if (status.ahead > 0 || status.behind > 0) {
      return { kind: 'unsynced', ahead: status.ahead, behind: status.behind }
    }
    return { kind: 'up-to-date' }
  }

  async function refreshState(): Promise<void> {
    if (closed) return
    // `status()` can fail on a vault whose directory vanished; `offline` is the
    // wrong word for it, but a stale state is worse than an imprecise one.
    const status = await args.repo.status().catch(() => null)
    if (status === null) return
    const next = computeState(status)
    // Caught up both ways is the plainest proof sync got through.
    if (next.kind === 'up-to-date') noteGotThrough()
    setState(next)
  }

  /**
   * The commit half of the loop. It asks `git status` rather than trusting the
   * watcher, so a dropped event delays a commit by one heal tick instead of
   * losing it (see the file header).
   */
  async function maybeCommit(duringPull = false, duringDelivery = false): Promise<string | null> {
    if (closed || manualPause !== null || (deliveryVerifying && !duringDelivery)) return null
    // A watcher debounce can expire while a pull or commit owns git's index.
    // Keep that autosave pending; otherwise the hint is consumed and only the
    // much slower heal tick will notice the still-dirty tree.
    if ((!duringPull && pullInFlight) || (committing && !duringPull)) {
      scheduleCommit()
      return null
    }
    if (committing) return null
    /**
     * A commit must not run while a pull is merging: `git commit` and
     * `git merge` both take `.git/index.lock`, so an autosave landing inside a
     * merge fails outright and may leave the merge half-done. The pull path
     * calls this deliberately (to get a clean tree before merging) and passes
     * `duringPull`, which is safe because it is sequenced, not concurrent.
     *
     * A plain `git push` is deliberately NOT guarded against: it does not take
     * the index lock, so a commit during one just rides the next push. The
     * push's recovery *pull* does lock the index, but it sets `pullInFlight`.
     */
    if (pullInFlight && !duringPull) return null
    committing = true
    let landed: (sha: string | null) => void = () => {}
    commitRun = new Promise((resolve) => (landed = resolve))
    let sha: string | null = null
    try {
      const status = await args.repo.status()
      // The large-file gate: split the dirty paths by size and commit only the
      // ones under the cap. Oversized files stay unstaged and unpushed: nothing
      // large is pushed automatically. A path with no file (a deletion) has no
      // size and always commits.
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
      // Push the surface every tick, even when empty, so a resolved file clears it.
      args.onHeldBack?.(heldBack)
      await persistHeldBack()

      // An all-held-back tree is effectively clean: commit nothing, and let the
      // sync state read up-to-date rather than perpetually dirty (the held-back
      // files are untracked and would otherwise peg `status.dirty` forever).
      if (blockedReason(status) !== null || partitioned.commit.length === 0) {
        setState(computeState(status))
        return null
      }
      const message = commitMessage(partitioned.commit)
      sha = await args.repo.commitAll(message, partitioned.commit)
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
      // A commit that landed is work the remote does not have yet. Arm the
      // coalescer rather than pushing now, so a burst of commits (a board drag,
      // an agent turn) becomes one push. The leave points push immediately.
      if (sha !== null) schedulePush()
      return sha
    } catch (err) {
      console.error('[vault] commit failed:', err)
      log('git', 'error', 'Commit failed', errorText(err))
      sha = null
      return null
    } finally {
      committing = false
      commitRun = null
      landed(sha)
    }
  }

  /**
   * Fetch and merge, if that is allowed right now.
   *
   * Returns null when it declined rather than throwing, because every caller is
   * a timer and a timer has no handler.
   */
  async function maybePull(): Promise<PullResult | null> {
    // The conflict pause is `conflictPaths`: without it the loop re-runs the
    // same doomed merge every interval and aborts it every time.
    // `committing` is part of the guard for the same reason `pullInFlight` is
    // part of the commit's: both loops run git against one index, and even a
    // `git status` refreshes (and therefore locks) it. Deferring a pull by one
    // tick costs nothing; overlapping them costs a failed command.
    if (
      closed ||
      pullInFlight ||
      committing ||
      deliveryVerifying ||
      manualPause !== null ||
      conflictPaths !== null
    ) {
      return null
    }
    // Claimed synchronously, before the first await. Checking a guard before an
    // await and setting it after one is not a guard at all: every tick that
    // arrives while `status()` is resolving walks straight through it, and with
    // an interval shorter than a fetch that is all of them.
    pullInFlight = true
    try {
      let status = await args.repo.status().catch(() => null)
      if (status === null) return null
      if (blockedReason(status) !== null) {
        setState(computeState(status))
        return null
      }

      /**
       * A pull needs a clean tree, but there is always a window up to
       * `commitQuietMs` wide where an edit is on disk and not yet committed,
       * and a pull tick can land inside it. `git merge` then refuses outright
       * ("your local changes would be overwritten"), which surfaces as a
       * **conflict with an empty path list**. Committing first avoids that.
       */
      if (status.dirty) {
        await maybeCommit(true)
        status = await args.repo.status().catch(() => null)
        // Still dirty means something declined to commit it (a reconcile, a
        // detached HEAD). Leave the pull for a later tick rather than making
        // git refuse it.
        //
        // **Except a held-back file**, which no tick will ever commit, and
        // which the commit gate already reads as clean. Waiting on one skipped
        // every pull while it sat there, so every push failed non-fast-forward
        // under an up-to-date state. `git merge` minds an uncommitted file only
        // when the merge would overwrite it.
        const held = new Set(heldBack.map((f) => f.path))
        if (status === null || status.dirtyPaths.some((p) => !held.has(p))) return null
      }

      syncing = 'pulling'
      await refreshState()
      const result = await args.repo.pull()
      offline = false
      noteSynced()
      // A held-back file the incoming side changed is in the merge's way for
      // as long as it is held back, so that refusal is not transient like a
      // typing race: it is said, naming the file, until a pull gets past it.
      const held = new Set(heldBack.map((f) => f.path))
      const inTheWay = result.kind === 'conflict' ? (result.overwrites ?? []) : []
      const stuck = inTheWay.filter((p) => held.has(p))
      pullRefused =
        stuck.length === 0
          ? null
          : `cannot pull: held back as too large, and changed on the remote: ${stuck.join(', ')}`
      if (pullRefused !== null) {
        lastError = pullRefused
        noteFailure()
      }
      if (result.kind !== 'conflict') settleCaughtUp(true)
      // The remote answered and the merge went in (or there was none): the
      // run ends, unless pushing is refused for access, which no pull mends.
      if (result.kind !== 'conflict' && !permissionDenied) noteGotThrough()
      if (result.kind === 'conflict') {
        /**
         * **A conflict naming no paths is not a conflict.**
         *
         * `git merge` reports unmerged paths only once it has started merging.
         * When it refuses up front (the tree changed between the check above and
         * the merge, i.e. someone typed) this comes back as
         * `{kind:'conflict', paths:[]}`.
         *
         * Latching the sticky conflict pause on that would disable auto-pull
         * *permanently* for a conflict no reconcile can resolve. Treat it as
         * transient and try again on the next tick.
         */
        if (result.paths.length === 0) return null
        conflictPaths = result.paths
        // Counted once: a held-back refusal naming these paths already was.
        if (pullRefused === null) noteFailure()
        log(
          'git',
          'error',
          `Merge conflict in ${result.paths.length} file${result.paths.length === 1 ? '' : 's'}; merge aborted`,
          result.paths.join('\n'),
        )
      }
      // A clean merge is silent: no notification, no dialog. The tree
      // updates itself because the merge wrote files and the watcher saw it,
      // but rescan directly too: a merge is exactly the burst most likely to
      // land inside a coalescing window.
      if (result.kind === 'merged') {
        log(
          'git',
          'info',
          `Pulled and merged ${result.commits} commit${result.commits === 1 ? '' : 's'} from origin`,
        )
        await rescan()
        if (!closed) {
          args.onCommitted?.(null)
          args.onPulled?.({ from: result.from, to: result.to })
        }
        // A merge writes a merge commit, which the remote does not have. Push
        // it, coalesced rather than immediate because we are inside the pull's
        // `pullInFlight` guard here; `pushNow` would decline until it clears.
        schedulePush()
      }
      return result
    } catch (err) {
      // Offline is the ordinary case here, not an exception worth shouting
      // about: a laptop on a plane hits this every interval. Recorded as a flag
      // rather than set directly, so the `finally` below cannot overwrite it.
      console.error('[vault] pull failed:', err)
      // Most failures here really are the network, but a lock the user's own git
      // held briefly is not. Calling it offline sends someone to look at their
      // wifi for a problem that ended before they looked.
      const text = errorText(err)
      // Logged when it starts failing, or fails differently: a laptop on a
      // plane fails every interval, and that is one line, not forty.
      if (text !== lastError) log('git', 'warn', 'Pull failed', text)
      lastError = text
      // A lock someone else held is contention that ends by itself.
      if (!isIndexLockError(err)) {
        offline = true
        noteFailure('network')
      }
      return null
    } finally {
      syncing = null
      try {
        await refreshState()
      } finally {
        pullInFlight = false
      }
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

  /** Coalesce a burst of commits into one background push. Re-armed on every
   *  landed commit, so continuous typing pushes a handful of times rather than
   *  once per idle debounce. */
  function schedulePush(): void {
    if (closed || deliveryVerifying || reservationWriteFailed || rejectedDeliveries.size > 0) return
    if (pushTimer !== null) clearTimeout(pushTimer)
    pushTimer = setTimeout(() => {
      pushTimer = null
      // A scheduled push can expire while a status/commit or pull owns the
      // index. Keep its intent until that work settles; explicit pushNow still
      // declines immediately at its existing single-flight guard.
      if (pullInFlight || committing) {
        schedulePush()
        return
      }
      void pushNow()
    }, timings.pushQuietMs)
  }

  /**
   * Push local commits now, best-effort. Called by the coalescer, the leave
   * points (⌘S, vault switch, quit), and after coming back to the app.
   *
   * The failure taxonomy is the whole point:
   *   - **non-fast-forward** → pull inline, then retry once. A conflicting pull
   *     routes into the existing conflict path via `maybePull`.
   *   - **network** → `offline`; the coalescer, focus and the pull loop retry.
   *   - **permission** → `no-access`, never dressed as offline.
   *
   * A request that arrives while a push is running follows it: it resolves
   * only after one more push, so a commit that landed after the running push
   * started is on the remote when an explicit caller (⌘S) is told so. Any number
   * of such requests share that one follow-up. A pull or commit in flight still
   * declines: a merging pull schedules its own push, and a commit re-arms the
   * coalescer, so neither strands work.
   *
   * Never throws: every path is caught, so quit and vault switch can race it
   * against a timeout without risking an unhandled rejection.
   */
  function pushNow(duringDelivery = false): Promise<boolean> {
    // A reconcile owns the tree; a sticky conflict means the remote has moved
    // under us and only a reconcile clears it. Pushing into either is wrong.
    if (
      closed ||
      manualPause !== null ||
      conflictPaths !== null ||
      (deliveryVerifying && !duringDelivery) ||
      reservationWriteFailed ||
      rejectedDeliveries.size > 0
    )
      return Promise.resolve(false)
    // Single-flight against itself, the pull loop, and a commit, all of which
    // touch refs or the index. Claimed synchronously, before the first await.
    if (pullInFlight || committing) return Promise.resolve(false)
    if (pushInFlight) {
      // `pushRun` never rejects, so the follow-up cannot either. It re-checks
      // the gates above when it runs, so a quarantine set meanwhile still holds.
      pushFollowUp ??= pushRun!.then(() => {
        pushFollowUp = null
        return pushNow(duringDelivery)
      })
      return pushFollowUp
    }
    pushInFlight = true
    pushRun = runPush().finally(() => {
      pushRun = null
    })
    return pushRun
  }

  async function runPush(): Promise<boolean> {
    try {
      let result = await args.repo.push()
      if (result.kind === 'rejected' && result.reason === 'non-fast-forward') {
        log('git', 'info', 'Push rejected: the remote moved, pulling first')
        // The remote moved. The push guard stays held through the pull: the
        // pull does not ask it, and `maybePull` drops `pullInFlight` before
        // its last await, so releasing it here let the merge's own scheduled
        // push run beside the retry below.
        const pulled = await maybePull()
        // Anything but a clean merge (a conflict, or a declined tick) is now
        // owned by `maybePull`'s state. Do not retry or the state fights it.
        // A declined pull is said once, though, not left silent: the next
        // pull tick tries again, and until then the work is not on the remote.
        // A pull that failed (offline) or was refused has said so itself.
        if (pulled === null && !offline && pullRefused === null) {
          const text = 'Push rejected and the pull could not run yet; the next pull retries'
          if (text !== lastError) log('git', 'warn', text)
          lastError = text
          noteFailure()
        }
        if (pulled?.kind !== 'merged') return false
        result = await args.repo.push()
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
      // A second non-fast-forward here (someone pushed again in the last few
      // milliseconds) is left for the next tick rather than looped on, and
      // counts as a failure, as a refusal does.
      if (result.kind === 'rejected') noteFailure()
      return succeeded
    } catch (err) {
      console.error('[vault] push failed:', err)
      const text = errorText(err)
      if (text !== lastError) log('git', 'error', 'Push failed', text)
      lastError = text
      // Mirrors `maybePull`: a lock the user's own git briefly held is contention,
      // not the network, and calling it offline sends someone to check their wifi.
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
      // Attach may have made some contributions before failing.
      await args.bridgeEnv
        ?.detach(args.remote)
        .catch((cleanupError) =>
          console.error('[vault] bridge detach after failed attach:', cleanupError),
        )
    }
    watcher = await watchVault({
      root,
      debounceMs: timings.rescanDebounceMs,
      watches: (rel) =>
        rel === SCRATCHPAD_PATH || (rel.endsWith('.md') && claimed.some((c) => c.match(rel))),
      onChange: () => {
        // The tree updates promptly; the commit waits for the edits to stop. Two
        // debounces off one signal, because they answer different questions.
        void rescan()
        scheduleCommit()
      },
    })

    // The backstop. Deliberately does the same work the watcher triggers, rather
    // than something cheaper: the whole point is that it does not trust what the
    // watcher did or did not say.
    // Close the gap between the opening scan and the watcher's OS-listening
    // confirmation. Changes in that window may be in neither the snapshot nor
    // the event stream, so refresh both the view and the commit loop now.
    void rescan()
    scheduleCommit()

    heal = setInterval(() => {
      void rescan()
      void maybeCommit()
    }, timings.healIntervalMs)

    pullTimer = setInterval(() => void maybePull(), timings.pullIntervalMs)

    /**
     * A vault can be dirty the moment it opens, and nothing will report it.
     *
     * Seeding writes `AGENTS.md` and friends *before* this function is called, so
     * no filesystem event fires for them; a session that quit mid-edit reopens
     * the same way. Without this the tree would sit uncommitted, and
     * unmergeable, for up to a whole heal interval.
     *
     * This also establishes the opening sync state as a reading, not a claim:
     * the indicator must never say synced when it is not.
     */
    await maybeCommit()

    /**
     * Announce the opening state, whatever it turned out to be.
     *
     * Unconditional rather than routed through `setState`, which pushes only on
     * a change: a fresh vault starts at `up-to-date`, and the renderer holds one
     * sync state for the whole app, so an equal value is exactly the case that
     * needs sending. The renderer's copy belongs to the previous vault.
     */
    if (!closed) args.onSyncState(state)

    // Drain anything a killed quit or a prior offline session left unpushed. The
    // opening `maybeCommit` above may also have just committed a dirty-on-open
    // tree; either way, get it to the remote. Fire-and-forget: an unreachable
    // remote must not delay the vault being usable.
    void pushNow()

    const api: ActiveVault = {
      remote: args.remote,
      root,
      repo: args.repo,
      snapshot: () => cached,
      syncState: () => state,
      heldBack: () => heldBack,
      async commitHeldBack(path) {
        while (!closed && (committing || pullInFlight || pushInFlight || deliveryVerifying)) {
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
        // Sequenced like `retry`, so one step does not lose to another's guard.
        // Unlike `retry`, a sticky conflict stays: only Try again clears it.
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
      branches: () => args.repo.branches(),
      async fetchBranches() {
        // A pull is fetching right now, and that fetch is the fresh refs.
        if (closed || pullInFlight || Date.now() - lastFetchAt < FETCH_DEBOUNCE_MS) return
        lastFetchAt = Date.now()
        await args.repo.fetch().catch((err) => {
          // Offline is ordinary here; the picker lists what it already knows.
          console.error('[vault] branch fetch failed:', err)
          lastFetchAt = 0
        })
      },
      async switchBranch(name, opts = {}) {
        if (closed) throw new BranchRefusedError('The vault is closing')
        // In the order the sync item would name them, and refused in words: each
        // is a state the person has to finish before the tree can change.
        if (reconciling) {
          throw new BranchRefusedError('A reconcile is in progress. Finish or abandon it first.')
        }
        if (conflictPaths !== null) {
          throw new BranchRefusedError('A merge conflict is waiting. Resolve it before switching.')
        }
        if (manualPause !== null) {
          throw new BranchRefusedError(`Sync is paused (${manualPause}). Switch when it resumes.`)
        }
        const before = await args.repo.status()
        if (manualPause !== null) {
          throw new BranchRefusedError(`Sync is paused (${manualPause}). Switch when it resumes.`)
        }
        const blocked = blockedReason(before)
        if (blocked !== null) {
          throw new BranchRefusedError(
            before.detached
              ? 'HEAD is detached. Check out a branch from the terminal first.'
              : 'A merge is in progress. Finish or abort it first.',
          )
        }
        // A commit, pull or push already running finishes first rather than
        // having the tree change under it.
        const deadline = Date.now() + SWITCH_WAIT_MS
        while (pullInFlight || pushInFlight || committing) {
          if (Date.now() > deadline) {
            throw new BranchRefusedError('Sync is busy. Try again in a moment.')
          }
          await new Promise((r) => setTimeout(r, 50))
        }
        if (manualPause !== null) {
          throw new BranchRefusedError(`Sync is paused (${manualPause}). Switch when it resumes.`)
        }
        // The switch holds the loop exactly as a pull does: the commit below
        // runs inside the hold (`duringPull`), and every other commit, pull,
        // push and focus pull declines until the new tree is in place.
        pullInFlight = true
        try {
          if (commitTimer !== null) {
            clearTimeout(commitTimer)
            commitTimer = null
          }
          // Settle the tree the way autosave does, size gate and hooks included.
          await maybeCommit(true)
          try {
            await args.repo.switchBranch(name, opts)
          } catch (err) {
            if (!(err instanceof BranchRefusedError)) {
              log('git', 'error', `Could not switch to ${name}`, errorText(err))
            }
            throw err
          }
          log('git', 'info', opts.create ? `Created branch ${name}` : `Switched to branch ${name}`)
        } finally {
          pullInFlight = false
        }
        // Everything after is what a merged pull does: the tree moved under the
        // vault, so rescan, tell history, and read the state again.
        await rescan()
        if (!closed) args.onCommitted?.(null)
        await refreshState()
        // A branch that already has commits origin lacks gets them pushed.
        schedulePush()
      },
      refresh: () => rescan(true),
      async commitNow() {
        // ⌘S, a vault switch, quit, and a turn's settle commit. Skips the timer
        // entirely: a real commit point rather than a placebo.
        if (commitTimer !== null) {
          clearTimeout(commitTimer)
          commitTimer = null
        }
        // A commit already running may have read status before the caller's last
        // write. Drain it, then commit anything it did not take; return the newest
        // sha that landed so the caller knows the work reached git.
        let ran: string | null = null
        while (commitRun !== null) ran = (await commitRun) ?? ran
        const busy = pullInFlight || deliveryVerifying
        return (await maybeCommit()) ?? ran ?? (busy ? 'busy' : null)
      },
      async deliverNow(path, verify) {
        const waitForSync = async () => {
          while (!closed && (committing || pullInFlight || pushInFlight)) {
            await new Promise((resolve) => setTimeout(resolve, 10))
          }
        }
        // Deliveries share the same verification guard. Wait for the current one
        // before claiming it, so one delivery cannot release another's guard.
        if (commitTimer !== null) {
          clearTimeout(commitTimer)
          commitTimer = null
        }
        // Serialize delivery verifications and claim before the first sync wait,
        // so a due push timer and background pull cannot race the verification.
        while (!closed && deliveryVerifying) {
          await new Promise((resolve) => setTimeout(resolve, 10))
        }
        if (closed) return false
        deliveryVerifying = true
        // Reserve before committing or verifying. If the process dies at any
        // point in delivery, openActiveVault restores this path's push block.
        rejectedDeliveries.add(path)
        try {
          try {
            await persistReservations()
          } catch (error) {
            reservationWriteFailed = true
            console.error('[vault] delivery reservation write failed:', error)
            return false
          }
          if (pushTimer !== null) clearTimeout(pushTimer)
          pushTimer = null
          await waitForSync()
          if (closed) return false
          const status = await args.repo.status().catch(() => null)
          if (status === null || blockedReason(status) !== null || manualPause !== null)
            return false
          await maybeCommit(false, true)
          await waitForSync()
          if (closed) return false
          const afterCommit = await args.repo.status().catch(() => null)
          if (afterCommit === null || blockedReason(afterCommit) !== null || manualPause !== null)
            return false
          if (!(await verify())) {
            scheduleCommit()
            return false
          }
          rejectedDeliveries.delete(path)
          try {
            await persistReservations()
          } catch (error) {
            rejectedDeliveries.add(path)
            reservationWriteFailed = true
            console.error('[vault] delivery reservation clear failed:', error)
            return false
          }
          // A watcher tick that fired during verification may have declined to
          // commit. Resume unrelated edits; no automatic push may run while any
          // previously rejected path remains quarantined.
          scheduleCommit()
          schedulePush()
          const pushed = await pushNow(true)
          if (!pushed) return false
          await waitForSync()
          if (closed) return false
          const latest = await args.repo.status().catch(() => null)
          if (latest === null || blockedReason(latest) !== null || manualPause !== null)
            return false
          if (latest.dirty) {
            // Quarantine before the follow-up commit: if its verification rejects,
            // no timer or reopened vault may publish that commit.
            rejectedDeliveries.add(path)
            try {
              await persistReservations()
            } catch (error) {
              reservationWriteFailed = true
              console.error('[vault] delivery reservation write failed:', error)
              return false
            }
            if ((await maybeCommit(false, true)) !== null) {
              await waitForSync()
              if (closed || !(await verify())) return false
              rejectedDeliveries.delete(path)
              try {
                await persistReservations()
              } catch (error) {
                rejectedDeliveries.add(path)
                reservationWriteFailed = true
                console.error('[vault] delivery reservation clear failed:', error)
                return false
              }
              schedulePush()
            }
          }
          const finalStatus = await args.repo.status().catch(() => null)
          if (finalStatus === null || blockedReason(finalStatus) !== null || manualPause !== null)
            return false
          if (finalStatus.ahead > 0) {
            if (!(await pushNow(true))) return false
            await waitForSync()
          }
          return !closed
        } finally {
          deliveryVerifying = false
          if (rejectedDeliveries.size === 0) schedulePush()
        }
      },
      async pushNow() {
        await pushNow()
      },
      onFocus() {
        // A fetch is already running, so this focus needs neither a pull nor a
        // throttle window of its own. Checked before stamping, or a focus that
        // did nothing would buy a whole throttle window of silence.
        if (pullInFlight) return
        // Throttled, or every alt-tab is a fetch.
        const now = Date.now()
        if (now - lastFocusPull < timings.focusThrottleMs) return
        lastFocusPull = now
        // Pull, then drain the backlog: coming back to the app is exactly when an
        // offline session's unpushed commits should leave. `pushNow` declines
        // while the pull is in flight, hence the chain.
        void maybePull().then(() => pushNow())
      },
      caughtUp() {
        // A declined pull leaves it waiting: the next tick or focus tries again.
        if (!isCaughtUp && !closed) void maybePull().then(() => pushNow())
        return caughtUp
      },
      pause(reason) {
        manualPause = reason
        setState({ kind: 'paused', reason, manual: true })
      },
      async drainSync() {
        while (
          !closed &&
          (committing ||
            pullInFlight ||
            pushInFlight ||
            deliveryVerifying ||
            maintenanceInFlight > 0)
        ) {
          await new Promise((resolve) => setTimeout(resolve, 10))
        }
        if (closed) throw new Error('vault closed while waiting for sync to drain')
      },
      resume() {
        manualPause = null
        void api.retry().catch((err) => console.error('[vault] retry failed:', err))
      },
      async retry() {
        // The conflict pause has to go, and this (a turn ending, or "Try
        // again") is the only thing that clears it. It is sticky on purpose, but
        // sticky with no way out strands the vault: no pull is ever attempted
        // again, even once resolved. The pull below latches it again if the
        // conflict is still real.
        //
        // **Except during a reconcile**, which runs *through* the agent: the turn
        // ending is not the merge being finished, and dropping the paths here
        // would take the editor's locks off files that still hold markers. The
        // reconcile ends on its own signal — see `settleReconcile`.
        if (!reconciling) conflictPaths = null
        // Sequenced, not fired together: run concurrently, one simply loses to the
        // other's guard and silently does nothing.
        await maybeCommit()
        // A settle commit requested just behind this one may have woken and
        // started another commit. Drain it before pulling so remote changes don't
        // wait for the next sync tick.
        while (commitRun !== null) await commitRun
        await maybePull()
        await refreshState()
      },
      async reconcile() {
        if (closed || manualPause !== null) return { paths: [] }
        maintenanceInFlight++
        try {
          const from = await args.repo.head().catch(() => null)
          if (closed || manualPause !== null) return { paths: [] }
          const result = await args.repo.remerge()
          if (result.kind === 'conflict') {
            log(
              'git',
              'info',
              `Reconciling ${result.paths.length} conflicted file${result.paths.length === 1 ? '' : 's'}`,
              result.paths.join('\n'),
            )
            // Markers + MERGE_HEAD are now in the tree; refresh the (fresh) paths.
            conflictPaths = result.paths
            reconciling = true
            reconcileFrom = from
            await refreshState()
            return { paths: result.paths }
          }
          // It merged clean (or was already up-to-date): clear the sticky banner and
          // return to normal. A merge commit, if any, still needs pushing.
          conflictPaths = null
          await rescan()
          if (result.kind === 'merged' && !closed) {
            args.onPulled?.({ from: result.from, to: result.to })
          }
          schedulePush()
          await refreshState()
          return { paths: [] }
        } finally {
          maintenanceInFlight--
        }
      },
      /**
       * The reconcile's escape hatch.
       *
       * `git merge --abort` returns the tree to the commit the reconcile started
       * from, so nothing is at risk, and the conflict it was called on is still
       * a conflict, which is why this restores the banner rather than clearing
       * it. Clearing would report a teammate's waiting change as dealt with.
       */
      async abandon() {
        if (closed || manualPause !== null || !reconciling) return
        maintenanceInFlight++
        try {
          if (closed || manualPause !== null) return
          await args.repo.abortMerge()
          log('git', 'info', 'Merge abandoned: the conflict is waiting again')
          reconciling = false
          reconcileFrom = null
          await refreshState()
        } finally {
          maintenanceInFlight--
        }
      },

      async close() {
        closed = true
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
          await watcher?.close()
        } catch (error) {
          cleanupErrors.push(error)
        }
        // Leave no stale port behind: a terminal commit after Holi quits would
        // otherwise spend its curl timeout on a socket nobody is listening to.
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

/**
 * The host owns multiple open vault runtimes; the UI has one selected runtime.
 * Selection ordering and per-vault lifecycle work live here.
 */
export interface VaultHost {
  active(): ActiveVault | null
  /** Share cold-start preparation without starting or selecting the runtime. */
  prepare(remote: string, preparation?: (coldStart: boolean) => Promise<void>): Promise<void>
  /** Open and select a vault, admitting cold-start work before selection. */
  open(
    remote: string,
    prepare?: (coldStart: boolean) => Promise<void>,
    ready?: (vault: ActiveVault) => Promise<void>,
  ): Promise<ActiveVault>
  /** Get an existing runtime or start one without changing the selected vault. */
  getOrOpen(remote: string): Promise<ActiveVault>
  /** Run startup work while this remote's lifetime cannot be closed or removed. */
  withRuntime<T>(
    remote: string,
    preparation: (coldStart: boolean) => Promise<void>,
    operation: (vault: ActiveVault) => Promise<T>,
  ): Promise<T>
  /** Look up a running runtime without starting it. */
  get(remote: string): ActiveVault | null
  /** Close the selected runtime, preserving switch/quit behavior. */
  close(): Promise<void>
  /** Close one runtime without affecting another. */
  close(remote: string): Promise<void>
  /** Drain this lifetime and unregister it under the same per-remote lock. */
  remove(remote: string, afterClose?: () => Promise<void>): Promise<void>
  /** Drain starts and close every runtime. */
  closeAll(): Promise<void>
}

export function createVaultHost(args: {
  registry: VaultRegistry
  /** Work required before a vault can start its plugins or agent. */
  beforeOpen?: (remote: string) => Promise<void>
  /** Default cold-clone preparation when the caller does not supply seeding work. */
  prepareClone?: (remote: string) => Promise<void>
  gitDeps?: GitDeps
  /** Per-managed-vault provenance recorder; absent means no records are made. */
  commitProvenance?: (remote: string, root: string) => NonNullable<GitDeps['commitProvenance']>
  /** What the scanner claims in the vault at `root` (`openActiveVault`). */
  claims: (root: string) => Promise<readonly ScanClaim[]>
  onSnapshot: (remote: string, snapshot: VaultSnapshot, force?: boolean) => void
  onSyncState: (remote: string, state: SyncState) => void
  onHeldBack?: (remote: string, files: HeldBackFile[]) => void
  onCommitted?: (remote: string, paths: string[] | null) => void
  /** A pull merged commits into the open vault `remote`, at `root`. */
  onPulled?: (vault: { remote: string; root: string }, range: { from: string; to: string }) => void
  /** Sync in the open vault `remote` has kept failing (`openActiveVault`). */
  onSyncFailing?: (remote: string, text: string) => void
  /** Writes each opened vault's `bridge.local.env`, and deletes it when the
   *  vault closes (`bridge/env-file.ts`). */
  bridgeEnv?: VaultBridgeEnv
  /** The activity log, handed to each vault it opens. */
  activity?: ActivityWrite
  /**
   * Let go of whatever is running against this vault, before it closes.
   *
   * The agent's sessions are the reason it exists. `VaultHost` may hold several
   * runtimes, while only one is selected. A session left running in the selected
   * vault being closed has no repo, no watcher and no sync loop behind it; and its
   * teardown resumes the sync loop and may take a settle commit, both of which
   * have to land in the vault it actually ran in. So this is awaited while that
   * vault is still `active()`, ahead of the flush.
   *
   * Not called on a re-open of the vault that is already open: that is the
   * renderer asking for a fresh picture, not a switch.
   */
  onLeave?: (remote: string) => Promise<void>
  timings?: Partial<SyncTimings>
}): VaultHost {
  let current: ActiveVault | null = null
  const runtimes = new Map<string, ActiveVault>()
  const starts = new Map<string, Promise<ActiveVault>>()
  const startPreparations = new Map<string, Promise<void>>()
  const preparedStarts = new Set<string>()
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
      if (!preparedStarts.delete(remote)) {
        await args.beforeOpen?.(remote)
        await args.prepareClone?.(remote)
      }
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
        repo: openRepo(entry.path, {
          ...args.gitDeps,
          ...(args.commitProvenance === undefined
            ? {}
            : { commitProvenance: args.commitProvenance(remote, entry.path) }),
        }),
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
        // Reporting is observational; it must not turn a live runtime into a
        // rejected start that callers cannot subsequently close.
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
    if (preparation) await preparation(true)
    else await args.prepareClone?.(remote)
    preparedStarts.add(remote)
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
            if (!(await args.registry.list()).some((entry) => entry.remote === remote))
              throw new Error(`no such vault: ${remote}`)
            await prepareLocked(remote, preparation)
            return operation(await start(remote))
          }),
        ),
      )
    },
    open: (remote, preparation, ready) => {
      const priorClose = closeQueues.get(remote) ?? Promise.resolve()
      return admit(() => {
        // Prepare independent remotes concurrently, but reserve selection now so
        // a later close cannot overtake an open still awaiting prerequisites.
        const preparing = priorClose.then(() => prepareForOpen(remote, preparation))
        void preparing.catch(() => {})
        return serialiseSelection(async () => {
          await preparing
          // An earlier selection may have closed a runtime that was live when
          // this request's preparation was admitted. Prepare that new lifetime.
          if (!runtimes.has(remote) && !preparedStarts.has(remote)) {
            await prepareForOpen(remote, preparation)
          }
          const vault = await serialise(remote, async () => {
            const runtime = await start(remote)
            current = runtime
            await ready?.(runtime)
            return runtime
          })
          // Startup callbacks can precede the runtime's insertion into `runtimes`.
          // Replay its authoritative view after selection so those first updates survive.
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
              // A cold preparation is only valid for the runtime lifetime it
              // preceded, even when no runtime ever made it to closeRuntime.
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
        // Operations are registered at admission, before they can queue behind a
        // remote lock. Drain that fixed cohort before taking the runtime snapshot.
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
