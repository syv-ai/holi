import type { RunPermissions } from '@holi/shared'
import {
  CapabilityError,
  UnconfirmedOwnedProgramError,
  type AgentRunStatus,
  type EndedRuns,
  type PluginCtx,
} from '../../../../main/plugin-api'
import type { VaultCliTarget } from '../claude/cli'
import type { ClaudeRow, SessionSummary } from '../claude/listing'
import type { SessionChannel } from '../claude/messaging'
import { firstSpawnNotice, type BackgroundProvider } from '../provider'
import { documentContextFor, parseDocumentPath } from './document-context'
import {
  openDocumentAssociations,
  type DocumentAssociations,
} from '../claude/document-associations'
import {
  createClaudeLaunchAdmission,
  unconfirmed,
  type CliCreation,
  type Failure,
  type Unconfirmed,
} from './claude-launch-admission'
import { ContextSnapshot, type FocusInput } from './context-snapshot'
import { createLateSessionCleanup } from './late-session-cleanup'
import { admitAgentSessions, createOwnedOperationTracker } from './session-admission'
import type { AgentTerminals, PresentationLease } from './terminals'
import { createTurnCoordinator, type TurnCoordinator, type TurnVault } from './turn-coordinator'
import type { TurnLog } from './turn-log'

const IDLE_RECHECK_MS = 1_100
const LEAVE_CAP_MS = 5_000
const PENDING_ABSENCE_GRACE_MS = 5_000

export type ActionResult = { ok: true } | Failure | Unconfirmed
export type OpenResult = { ok: true; terminalId: string } | Failure | Unconfirmed
export type StartResult =
  { ok: true; sessionId: string; terminalId: string } | Failure | Unconfirmed
type LaunchResult = { ok: true; sessionId: string } | Failure | Unconfirmed

export interface Geometry {
  cols?: number
  rows?: number
}

/** @public */
export type AgentVault = Pick<PluginCtx, 'remote' | 'root'> & TurnVault

export interface AgentSessionsDeps {
  emit(remote: string, name: string, payload: unknown): void
  publish?(name: string, payload: unknown): void
  activationSignal?: AbortSignal
  provider: Pick<
    BackgroundProvider,
    'id' | 'installed' | 'notInstalled' | 'configure' | 'terminal' | 'firstSpawn' | 'capabilities'
  >
  terminals: AgentTerminals
  binDir(): string | null
  turnLogFor?: (vaultRoot: string) => TurnLog
  snapshot?: (vaultRoot: string) => Promise<string | null>
  turnSafetyMs?: number
  waitGraceMs?: number
  syncEveryMs?: number
  idleRecheckMs?: number
  idleConfirmMs?: number
  leaveCapMs?: number
  alive?: (pid: number) => boolean
  log?: (msg: string) => void
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

export interface AgentSessions {
  ensure(vault?: AgentVault): Promise<void>
  sessions(): SessionSummary[]
  past(): SessionSummary[]
  refresh(): Promise<boolean>
  open(
    args: Geometry & { attach?: string; fork?: string },
    lease: PresentationLease,
  ): Promise<OpenResult>
  start(
    args: Geometry & {
      name?: string
      prompt?: string
      model?: string
      allow?: readonly string[]
      appendSystemPrompt?: string
      documentPath?: string
    },
    lease: PresentationLease,
  ): Promise<StartResult>
  launch(args: {
    name: string
    prompt: string
    model?: string
    allow?: readonly string[]
    deny?: readonly string[]
    appendSystemPrompt?: string
    mcpConfig?: string
    permissions?: RunPermissions
    reportToken?: string
  }): Promise<LaunchResult>
  watched(id: string): boolean
  onTurnEnd(listener: (id: string, pending: number | null) => void): () => void
  onSessions(listener: (sessions: SessionSummary[]) => void): () => void
  send(
    args: Geometry & { text: string; target: string | 'new' },
    lease: PresentationLease,
  ): Promise<OpenResult>
  stop(id: string): Promise<ActionResult>
  goneRuns(ids: readonly string[]): Promise<string[]>
  runStatus(id: string): Promise<AgentRunStatus>
  stopRuns(ids: readonly string[]): Promise<EndedRuns>
  respawn(id: string, lease: PresentationLease): Promise<ActionResult>
  duplicate(
    id: string,
    geometry: Geometry | undefined,
    lease: PresentationLease,
  ): Promise<StartResult>
  noteTurn(
    remote: string,
    jobId: string,
    active: boolean,
    pending?: number | null,
    pid?: number,
  ): Promise<string | null>
  noteAsked(remote: string, jobId: string): void
  noteStatus(remote: string, jobId: string, status: unknown): void
  noteChannel(remote: string, jobId: string, channel: SessionChannel): void
  message(id: string, text: string): Promise<void>
  setFocus(focus: FocusInput): void
  bracket(id: string, edge: 'begin' | 'end' | 'forget'): unknown | Promise<string | null>
  leave(opts?: { stopSessions?: boolean }): Promise<void>
}

interface Current {
  remote: string
  root: string
  vault: AgentVault
  configDir: string
  documentAssociations: DocumentAssociations
  spawnChecked: boolean
  unwatch: () => void
  seeded: boolean
}

export function createAgentSessions(deps: AgentSessionsDeps): AgentSessions & {
  protectPtyTurn(id: string): (() => void) | undefined
} {
  const log = deps.log ?? ((msg: string) => console.log(`[agent] ${msg}`))
  const provider = deps.provider
  const bg = provider.capabilities.background
  const statusReader = provider.capabilities.status
  let current: Current | null = null
  let attached: AgentVault | null = null
  let activating: Promise<Current | null> | null = null
  let leaving: Promise<void> | null = null
  let drainFailure: AggregateError | null = null
  const activationSignal = deps.activationSignal
  let admissionClosed = activationSignal?.aborted ?? false
  const lifetime = new AbortController()
  const commitSignal = activationSignal
    ? AbortSignal.any([activationSignal, lifetime.signal])
    : lifetime.signal
  const lateCleanup = createLateSessionCleanup()
  const documentCreations = new Map<string, () => boolean>()
  let identifying = false
  let focusStop: Promise<void> | null = null
  let focusStopFailure: unknown | null = null
  function revoke(): void {
    if (admissionClosed) return
    admissionClosed = true
    lifetime.abort()
    if (idleRecheck !== null) {
      clearTimeout(idleRecheck)
      idleRecheck = null
    }
    if (focusWriter !== null && focusStop === null) {
      focusStop = focusWriter.snapshot.stop().catch((error: unknown) => {
        focusStopFailure = error
      })
    }
  }
  activationSignal?.addEventListener('abort', revoke, { once: true })
  const inventory = {
    rows: [] as ClaudeRow[],
    listed: new Set<string>(),
    pending: new Set<string>(),
    pendingSince: new Map<string, number>(),
    uncertain: new Map<string, Unconfirmed>(),
    acting: new Set<string>(),
    unpublished: new Set<string>(),
    unprompted: new Set<string>(),
    revision: 0,
  }
  const admission = createClaudeLaunchAdmission(
    inventory,
    lateCleanup,
    deps.terminals,
    commitSignal,
  )
  let lastPushed = ''
  let lastPast = ''
  let idleRecheck: ReturnType<typeof setTimeout> | null = null
  let focusWriter: { root: string; snapshot: ContextSnapshot } | null = null
  const bracketed = new Set<string>()
  const contextPercent = new Map<string, number>()
  const modelName = new Map<string, string>()
  const channels = new Map<string, SessionChannel>()
  const earlyStatus = new Map<string, unknown>()
  const earlyChannels = new Map<string, SessionChannel>()
  let listedLive = new Set<string>()

  const turnEnds = new Set<(id: string, pending: number | null) => void>()
  const sessionListeners = new Set<(sessions: SessionSummary[]) => void>()
  const stopPending = new Map<string, number>()
  const workingPid = new Map<string, { hook?: number; listing?: number }>()
  const alive = deps.alive ?? processAlive
  const hasProcess = (id: string) => {
    const known = workingPid.get(id)
    return [known?.hook, known?.listing].some((pid) => pid !== undefined && alive(pid))
  }

  const coordinator: TurnCoordinator = createTurnCoordinator({
    vault: () => current?.vault ?? attached,
    ...(deps.turnLogFor === undefined ? {} : { turnLogFor: deps.turnLogFor }),
    ...(deps.snapshot === undefined ? {} : { snapshot: deps.snapshot }),
    ...(deps.turnSafetyMs === undefined ? {} : { turnSafetyMs: deps.turnSafetyMs }),
    ...(deps.waitGraceMs === undefined ? {} : { waitGraceMs: deps.waitGraceMs }),
    ...(deps.syncEveryMs === undefined ? {} : { syncEveryMs: deps.syncEveryMs }),
    readSessions: async () => {
      await refresh()
    },
    ...(deps.idleConfirmMs === undefined ? {} : { idleConfirmMs: deps.idleConfirmMs }),
    onChange: () => push(),
    onTurnEnd: (id) => {
      const pending = stopPending.get(id) ?? null
      stopPending.delete(id)
      for (const listener of turnEnds) listener(id, pending)
      deps.publish?.('turn-end', { id, pending })
    },
    log,
  })

  function applyStatus(jobId: string, report: unknown): void {
    const percent = statusReader?.contextPercent(report) ?? null
    if (percent === null) contextPercent.delete(jobId)
    else contextPercent.set(jobId, percent)
    const model = statusReader?.model(report) ?? null
    if (model !== null) modelName.set(jobId, model)
  }

  const live = (): ClaudeRow[] => inventory.rows.filter((row) => bg.isLive(row))
  const past = (): SessionSummary[] =>
    inventory.rows
      .filter((row) => !bg.isLive(row))
      .map((row) => ({
        provider: provider.id,
        ...bg.summarise(row, new Set()),
        ...(current?.documentAssociations.get(row.id) !== undefined &&
        documentContextFor(current.root, current.documentAssociations.get(row.id)!) !== null
          ? { documentPath: current.documentAssociations.get(row.id) }
          : {}),
      }))
  const summaries = (): SessionSummary[] =>
    live().map((row) => {
      const percent = contextPercent.get(row.id)
      const model = modelName.get(row.id)
      return {
        provider: provider.id,
        ...(current?.documentAssociations.get(row.id) !== undefined &&
        documentContextFor(current.root, current.documentAssociations.get(row.id)!) !== null
          ? { documentPath: current.documentAssociations.get(row.id) }
          : {}),
        ...bg.summarise(row, coordinator.working, {
          ...(percent === undefined ? {} : { contextPercent: percent }),
          ...(model === undefined ? {} : { model }),
        }),
      }
    })

  function push(remote = current?.remote): void {
    if (remote === undefined) return
    const next = summaries()
    const encoded = JSON.stringify(next)
    if (encoded === lastPushed) return
    lastPushed = encoded
    deps.emit(remote, 'sessions', next)
    if (remote === current?.remote) deps.publish?.('sessions', next)
    for (const listener of sessionListeners) listener(next)
  }

  function pushPast(remote = current?.remote): void {
    if (remote === undefined) return
    const next = past()
    const encoded = JSON.stringify(next)
    if (encoded === lastPast) return
    lastPast = encoded
    deps.emit(remote, 'history', next)
  }

  const targetOf = (c: Current): VaultCliTarget => ({
    root: c.root,
    configDir: c.configDir,
    binDir: deps.binDir(),
  })

  const admittedFor = (c: Current | null, owner: AgentVault | null): c is Current =>
    c !== null &&
    !admissionClosed &&
    !activationSignal?.aborted &&
    leaving === null &&
    attached === owner &&
    owner !== null &&
    current === c

  function trackPendingShutdown(id: string): void {
    inventory.revision++
    inventory.pending.add(id)
    inventory.pendingSince.set(id, Date.now())
  }

  function confirmStopped(id: string): void {
    inventory.revision++
    inventory.pending.delete(id)
    inventory.pendingSince.delete(id)
    workingPid.delete(id)
    inventory.listed.delete(id)
  }

  async function stopProvider(target: VaultCliTarget, id: string): Promise<void> {
    const result = await bg.cli.stop(target, id)
    if (!result.ok)
      throw result.error ?? new Error(`Could not stop session ${id}: ${result.message}`)
    confirmStopped(id)
  }

  const vaultClosed = { ok: false as const, message: 'The vault closed as the session started.' }

  function createBackground(
    c: Current,
    target: VaultCliTarget,
    create: () => Promise<CliCreation>,
    terminal: Geometry & { lease: PresentationLease },
    blank?: boolean,
    documentPath?: string,
  ): Promise<StartResult>
  function createBackground(
    c: Current,
    target: VaultCliTarget,
    create: () => Promise<CliCreation>,
  ): Promise<LaunchResult>
  async function createBackground(
    c: Current,
    target: VaultCliTarget,
    create: () => Promise<CliCreation>,
    terminal?: Geometry & { lease: PresentationLease },
    blank = false,
    documentPath?: string,
  ): Promise<Failure | Unconfirmed | { ok: true; sessionId: string; terminalId?: string }> {
    const originalDocument =
      documentPath === undefined ? undefined : documentContextFor(c.root, documentPath)
    const documentAvailable = () =>
      originalDocument === undefined || originalDocument?.isCurrent() === true
    const documentMissing: Failure = {
      ok: false,
      message: 'The original document is no longer available.',
    }
    const presented = () => terminal === undefined || terminal.lease()
    if (!presented()) return vaultClosed
    const alreadyBlocked = admission.creationBlock()
    if (alreadyBlocked) return alreadyBlocked
    const unlock = await admission.acquire()
    if (unlock === null) return vaultClosed
    let createdId: string | undefined
    let released = false
    const releaseAdmission = () => {
      if (released) return
      released = true
      if (identifying) inventory.revision++
      identifying = false
      unlock()
    }
    try {
      if (!admittedFor(c, c.vault) || !presented()) return vaultClosed
      if (!documentAvailable()) return documentMissing
      const blocked = admission.creationBlock()
      if (blocked) return blocked
      identifying = true
      const result = await create()
      if (!result.ok) {
        if (!result.cleanupUnconfirmed) return result
        const failure = admission.retainFailedReceipt(result)
        if (!admittedFor(c, c.vault) || !presented())
          await admission.revokeUnconfirmed(failure.error)
        return failure
      }
      const { id, lease } = result
      const occupied = admission.rejectCollision(
        result,
        c.documentAssociations.get(result.id) !== undefined,
      )
      if (occupied !== undefined) return await occupied
      createdId = id
      documentCreations.set(id, documentAvailable)
      let tracked = false
      let committed = false
      let associated = false
      let terminalId: string | undefined
      async function closeTerminal(): Promise<boolean> {
        if (terminalId === undefined) return true
        try {
          return await deps.terminals.discard(terminalId, terminal!.lease)
        } catch (error) {
          lateCleanup.recordFailure(error)
          if (error instanceof Error && !admittedFor(c, c.vault))
            await admission.revokeUnconfirmed(error)
          throw error
        }
      }
      const discard = async (
        failure: Failure,
        commandError = failure.error,
      ): Promise<Failure | Unconfirmed> => {
        if (!(await closeTerminal())) return failure
        if (associated) {
          try {
            await c.documentAssociations.delete(id)
            associated = false
          } catch (error) {
            lateCleanup.recordFailure(error)
            log(`Could not remove document association for ${id}: ${String(error)}`)
          }
        }
        inventory.unprompted.delete(id)
        try {
          if (lease !== undefined && !committed) {
            await lateCleanup.revoke(lease)
            if (tracked) {
              inventory.pending.delete(id)
              inventory.pendingSince.delete(id)
              inventory.revision++
            }
          } else await lateCleanup.track(() => stopProvider(target, id))
        } catch (cause) {
          const unresolved = admission.retainFailure(
            unconfirmed(cause, id, committed ? undefined : lease, commandError),
            true,
          )
          if (!admittedFor(c, c.vault) || !presented())
            await admission.revokeUnconfirmed(unresolved.error)
          return unresolved
        }
        inventory.unpublished.delete(id)
        releaseAdmission()
        await refresh()
        return failure
      }
      if (!admittedFor(c, c.vault) || !presented()) return await discard(vaultClosed)
      if (!documentAvailable()) return await discard(documentMissing)
      const openFailure = (error: unknown): Failure => ({
        ok: false,
        message: error instanceof Error ? error.message : 'Could not open session.',
        ...(error instanceof Error ? { error } : {}),
      })
      let notice: string | undefined
      try {
        if (terminal !== undefined) notice = await prepareOpen(c)
      } catch (error) {
        const occupied = admission.rejectCollision(
          result,
          c.documentAssociations.get(result.id) !== undefined,
        )
        if (occupied !== undefined) return await occupied
        return await discard(openFailure(error))
      }
      const refused = admission.rejectCollision(
        result,
        c.documentAssociations.get(result.id) !== undefined,
      )
      if (refused !== undefined) return await refused
      if (!admittedFor(c, c.vault) || !presented()) return await discard(vaultClosed)
      if (!documentAvailable()) return await discard(documentMissing)
      if (lease !== undefined || documentPath !== undefined) inventory.unpublished.add(id)
      trackPendingShutdown(id)
      tracked = true
      identifying = false
      if (blank) inventory.unprompted.add(id)
      if (lease !== undefined) {
        try {
          await lease.commit(commitSignal)
          committed = true
          inventory.revision++
        } catch (cause) {
          if (commitSignal.aborted && cause === commitSignal.reason)
            return await discard(
              vaultClosed,
              cause instanceof Error ? cause : new Error(vaultClosed.message, { cause }),
            )
          let revoked: PromiseSettledResult<void>
          try {
            await lateCleanup.revoke(lease)
            revoked = { status: 'fulfilled', value: undefined }
          } catch (reason) {
            revoked = { status: 'rejected', reason }
          }
          return admission.rejectCommit(id, lease, cause, revoked)
        }
        if (!admittedFor(c, c.vault) || !presented()) return await discard(vaultClosed)
        if (!documentAvailable()) return await discard(documentMissing)
      }
      if (terminal !== undefined) {
        try {
          const opened = openPrepared(c, { ...terminal, attach: id }, terminal.lease, notice)
          if (!opened.ok) return await discard(opened)
          terminalId = opened.terminalId
        } catch (error) {
          return await discard(openFailure(error))
        }
      }
      if (!admittedFor(c, c.vault) || !presented()) return await discard(vaultClosed)
      if (!documentAvailable()) return await discard(documentMissing)
      if (documentPath !== undefined) {
        try {
          await c.documentAssociations.set(id, documentPath)
          associated = true
        } catch (error) {
          return await discard({
            ok: false,
            message: 'Could not save the document association.',
            ...(error instanceof Error ? { error } : {}),
          })
        }
      }
      if (!admittedFor(c, c.vault) || !presented()) return await discard(vaultClosed)
      if (!documentAvailable()) return await discard(documentMissing)
      inventory.unpublished.delete(id)
      releaseAdmission()
      if (admittedFor(c, c.vault) && presented()) await refresh()
      if (!admittedFor(c, c.vault) || !presented()) return await discard(vaultClosed)
      if (!documentAvailable()) return await discard(documentMissing)
      return { ok: true, sessionId: id, ...(terminalId === undefined ? {} : { terminalId }) }
    } finally {
      if (createdId !== undefined) documentCreations.delete(createdId)
      releaseAdmission()
    }
  }

  async function changeSession(
    c: Current,
    id: string,
    action: 'stop' | 'respawn',
    presentation?: PresentationLease,
  ): Promise<ActionResult> {
    const presented = () => presentation === undefined || presentation()
    if (!presented()) return vaultClosed
    const failure = inventory.uncertain.get(id)
    if (failure) return failure
    const blocked = admission.inventoryFailure()
    if (blocked) {
      const known =
        action === 'respawn'
          ? admission.canResume(blocked, id)
          : inventory.listed.has(id) || inventory.pending.has(id)
      if (!known) return blocked
    }
    if (inventory.unpublished.has(id) || inventory.acting.has(id))
      return { ok: false, message: `Session ${id} is still changing.` }
    inventory.acting.add(id)
    const target = targetOf(c)
    try {
      const path = c.documentAssociations.get(id)
      if (action === 'respawn' && path !== undefined && documentContextFor(c.root, path) === null)
        return { ok: false, message: 'The original document is no longer available.' }
      const result = await bg.cli[action](target, id)
      if (!result.ok && result.cleanupUnconfirmed) {
        const failure = admission.retainFailure({ ...result, sessionId: id })
        if (!admittedFor(c, c.vault)) await admission.revokeUnconfirmed(failure.error)
        return failure
      }
      if (result.ok) {
        if (action === 'respawn') trackPendingShutdown(id)
        else confirmStopped(id)
      }
      if (admittedFor(c, c.vault) && presented()) await refresh()
      if (!result.ok || (admittedFor(c, c.vault) && presented())) return result
      if (action === 'respawn') {
        try {
          await lateCleanup.track(() => stopProvider(target, id))
        } catch (cause) {
          const failure = admission.retainFailure(unconfirmed(cause, id))
          await admission.revokeUnconfirmed(failure.error)
          return failure
        }
      }
      return { ok: false, message: `The vault was left before ${action} completed.` }
    } finally {
      inventory.acting.delete(id)
    }
  }

  const stopping = new Map<string, Promise<ActionResult>>()

  function stopSession(c: Current, id: string): Promise<ActionResult> {
    const under = stopping.get(id)
    if (under !== undefined) return under
    const work = changeSession(c, id, 'stop').finally(() => stopping.delete(id))
    stopping.set(id, work)
    return work
  }

  async function activate(vault: AgentVault): Promise<Current | null> {
    const config = await provider
      .configure({ remote: vault.remote, root: vault.root })
      .catch((err: unknown) => {
        log(`config directory unresolved: ${String(err)}`)
        return null
      })
    if (config === null || admissionClosed || activationSignal?.aborted) return null
    const documentAssociations = await openDocumentAssociations(config.dir)
    if (admissionClosed || activationSignal?.aborted) return null
    const next: Current = {
      remote: vault.remote,
      root: vault.root,
      vault,
      configDir: config.dir,
      spawnChecked: false,
      unwatch: () => {},
      documentAssociations,
      seeded: false,
    }
    next.unwatch = bg.watch(
      config.dir,
      () => {
        if (!admissionClosed) void refresh()
      },
      log,
    )
    for (const [id, report] of earlyStatus) applyStatus(id, report)
    earlyStatus.clear()
    for (const [id, channel] of earlyChannels) channels.set(id, channel)
    earlyChannels.clear()
    return next
  }

  async function ensureCurrent(): Promise<Current | null> {
    if (admissionClosed || activationSignal?.aborted || leaving !== null) return null
    const vault = attached
    if (vault === null) return null
    if (current?.remote === vault.remote) return current
    if (activating !== null) return activating
    const previous = current
    activating = (async () => {
      if (previous !== null) await release(previous)
      return activate(vault)
    })()
    try {
      current = await activating
    } finally {
      activating = null
    }
    if (current !== null) await refresh()
    return current
  }

  let reading: Promise<boolean> | null = null
  let readAgain = false

  async function readOnce(): Promise<boolean> {
    const c = current
    if (c === null) return false
    const before = inventory.revision
    let stdout: string | null
    try {
      stdout = await bg.cli.list(targetOf(c))
    } catch (error) {
      if (error instanceof UnconfirmedOwnedProgramError) {
        admission.retainListingFailure(error)
        await admission.revokeUnconfirmed(error)
      }
      throw error
    }
    if (
      stdout === null ||
      !admittedFor(c, c.vault) ||
      identifying ||
      before !== inventory.revision ||
      admission.inventoryFailure()
    )
      return false
    inventory.rows = bg
      .parseListing(stdout, c.root)
      .filter(
        (row) => !inventory.unpublished.has(row.id) && documentCreations.get(row.id)?.() !== false,
      )
    const liveRows = live()
    const liveIds = new Set(liveRows.map((r) => r.id))
    inventory.listed = new Set(liveIds)
    for (const id of liveIds) {
      inventory.pending.delete(id)
      inventory.pendingSince.delete(id)
    }
    for (const id of inventory.pending) {
      const started = inventory.pendingSince.get(id)
      if (
        started !== undefined &&
        Date.now() - started >= PENDING_ABSENCE_GRACE_MS &&
        !hasProcess(id) &&
        !coordinator.working.has(id) &&
        !bracketed.has(id) &&
        !inventory.unpublished.has(id) &&
        !inventory.acting.has(id)
      ) {
        inventory.pending.delete(id)
        inventory.pendingSince.delete(id)
      }
    }

    if (!c.seeded) {
      c.seeded = true
      for (const row of liveRows) {
        if (row.status === 'busy' || row.status === 'shell') coordinator.begin(row.id)
      }
    }

    for (const row of liveRows) {
      if (row.pid === undefined || !coordinator.working.has(row.id)) continue
      workingPid.set(row.id, { ...workingPid.get(row.id), listing: row.pid })
    }
    for (const id of coordinator.working) {
      if (bracketed.has(id) || liveIds.has(id)) continue
      if (!hasProcess(id)) coordinator.forget(id)
    }
    for (const id of workingPid.keys())
      if (!coordinator.working.has(id) && !hasProcess(id)) workingPid.delete(id)
    for (const id of contextPercent.keys()) if (!liveIds.has(id)) contextPercent.delete(id)
    for (const id of modelName.keys()) if (!liveIds.has(id)) modelName.delete(id)
    for (const id of channels.keys())
      if (listedLive.has(id) && !liveIds.has(id)) channels.delete(id)
    listedLive = liveIds

    let wantsRecheck = false
    for (const row of liveRows) {
      if (row.status !== undefined && row.status !== 'idle') inventory.unprompted.delete(row.id)
      if (row.status === 'waiting') {
        coordinator.noteWaiting(row.id)
        continue
      }
      if (row.status !== 'idle') {
        coordinator.noteBusy(
          row.id,
          row.status === 'busy' && row.pid !== undefined && alive(row.pid),
        )
        continue
      }
      if (!coordinator.working.has(row.id)) continue
      coordinator.noteIdle(row.id)
      if (coordinator.working.has(row.id)) wantsRecheck = true
    }
    if (wantsRecheck && idleRecheck === null) {
      idleRecheck = setTimeout(() => {
        idleRecheck = null
        void refresh()
      }, deps.idleRecheckMs ?? IDLE_RECHECK_MS)
    }
    push()
    pushPast()
    return true
  }

  async function refresh(): Promise<boolean> {
    if (admissionClosed) return false
    if (reading !== null) {
      readAgain = true
      return reading
    }
    if (admission.inventoryFailure()) return false
    reading = (async () => {
      let read: boolean
      do {
        readAgain = false
        read = await readOnce().catch((err: unknown) => {
          log(`refresh failed: ${String(err)}`)
          return false
        })
      } while (readAgain && !admissionClosed && !admission.inventoryFailure())
      return read
    })()
    try {
      return await reading
    } finally {
      reading = null
    }
  }

  async function release(c: Current): Promise<void> {
    const unwatch = c.unwatch
    c.unwatch = () => {}
    unwatch()
  }

  async function prepareOpen(c: Current): Promise<string | undefined> {
    if (c.spawnChecked) return undefined
    c.spawnChecked = true
    return firstSpawnNotice(provider, c.configDir)
  }

  async function openOn(
    c: Current,
    args: Geometry & { attach?: string; fork?: string },
    lease: PresentationLease,
  ) {
    if (!lease()) return vaultClosed
    const notice = await prepareOpen(c)
    if (!lease()) return vaultClosed
    if (args.attach !== undefined && inventory.unpublished.has(args.attach))
      return { ok: false as const, message: `Session ${args.attach} is still changing.` }
    return openPrepared(c, args, lease, notice)
  }

  function openPrepared(
    c: Current,
    args: Geometry & { attach?: string; fork?: string },
    lease: PresentationLease,
    notice?: string,
  ): { ok: true; terminalId: string } | Failure {
    if (!admittedFor(c, c.vault) || !lease())
      return { ok: false, message: 'The vault was left before the terminal opened.' }
    const target = targetOf(c)
    const path = args.attach === undefined ? undefined : c.documentAssociations.get(args.attach)
    if (path !== undefined && documentContextFor(c.root, path) === null)
      return { ok: false, message: 'The original document is no longer available.' }
    const res = deps.terminals.open({
      remote: c.remote,
      cwd: target.root,
      command: provider.terminal(target, {
        ...(args.attach === undefined ? {} : { attach: args.attach }),
        ...(args.fork === undefined ? {} : { fork: args.fork }),
      }),
      notInstalled: provider.notInstalled,
      ...(args.attach === undefined ? {} : { attach: args.attach }),
      ...(args.cols === undefined ? {} : { cols: args.cols }),
      ...(args.rows === undefined ? {} : { rows: args.rows }),
      ...(notice === undefined ? {} : { notice }),
      lease,
    })
    return res.ok ? { ok: true, terminalId: res.id } : res
  }

  const noVault = { ok: false as const, message: 'No vault is open.' }
  const unlisted = {
    ok: false as const,
    message: 'Claude Code did not say which sessions are running.',
  }
  const running = (id: string): boolean =>
    inventory.pending.has(id) || live().some((row) => row.id === id)

  const api: AgentSessions = {
    async ensure(vault) {
      if (vault !== undefined) {
        if (
          attached !== null &&
          (attached.remote !== vault.remote || attached.root !== vault.root)
        ) {
          throw new Error('Agent session activation cannot change vault owner.')
        }
        attached ??= vault
      }
      await ensureCurrent()
    },

    sessions: summaries,
    past,
    refresh,

    async open(args, lease) {
      const owner = attached
      const c = await ensureCurrent()
      if (!admittedFor(c, owner) || !lease()) return noVault
      const notice = await prepareOpen(c)
      if (!lease()) return noVault
      if (args.attach !== undefined && inventory.unpublished.has(args.attach))
        return { ok: false, message: `Session ${args.attach} is still changing.` }
      if (args.attach !== undefined && provider.id === 'claude') {
        if (!documentCreations.has(args.attach)) {
          const listed = await refresh()
          if (!admittedFor(c, owner) || !lease()) return noVault
          const known = inventory.rows.some((row) => row.id === args.attach)
          const blocked = admission.inventoryFailure()
          if (
            !listed &&
            !(known && blocked !== undefined && admission.canResume(blocked, args.attach))
          )
            return unlisted
          if (!known)
            return { ok: false, message: `Claude Code session ${args.attach} is unavailable.` }
        }
      }
      if (args.fork !== undefined) {
        const source = inventory.rows.find((row) => row.sessionId === args.fork)
        if (source !== undefined && c.documentAssociations.get(source.id) !== undefined) {
          const copied = await api.duplicate(source.id, { cols: args.cols, rows: args.rows }, lease)
          return copied.ok ? { ok: true, terminalId: copied.terminalId } : copied
        }
      }
      return openPrepared(c, args, lease, notice)
    },

    async start(
      { name, prompt, model, allow, appendSystemPrompt, documentPath, cols, rows: r },
      lease,
    ) {
      const owner = attached
      const c = await ensureCurrent()
      if (!admittedFor(c, owner) || !lease())
        return { ok: false, message: 'The vault changed before the session started.' }
      const target = targetOf(c)
      const parsedDocumentPath =
        documentPath === undefined ? undefined : parseDocumentPath(documentPath)
      if (documentPath !== undefined && parsedDocumentPath === null)
        return { ok: false, message: 'That document path is not safe to use.' }
      const documentContext =
        parsedDocumentPath === undefined
          ? null
          : documentContextFor(c.vault.root, parsedDocumentPath)
      if (parsedDocumentPath !== undefined && documentContext === null)
        return { ok: false, message: 'That document is no longer available.' }
      const effectiveSystemPrompt = [appendSystemPrompt, documentContext?.appendSystemPrompt]
        .filter((part): part is string => part !== undefined)
        .join('\n\n')
      const options = {
        ...(name === undefined ? {} : { name }),
        ...(prompt === undefined ? {} : { prompt }),
        ...(model === undefined ? {} : { model }),
        ...(allow === undefined ? {} : { allow: [...allow] }),
        ...(effectiveSystemPrompt.length === 0
          ? {}
          : { appendSystemPrompt: effectiveSystemPrompt }),
        ...(parsedDocumentPath === undefined ? {} : { documentPath: parsedDocumentPath }),
      }
      return createBackground(
        c,
        target,
        () => bg.cli.startBg(target, options),
        { cols, rows: r, lease },
        prompt === undefined && parsedDocumentPath === undefined,
        parsedDocumentPath ?? undefined,
      )
    },

    async launch({
      name,
      prompt,
      model,
      allow,
      deny,
      appendSystemPrompt,
      mcpConfig,
      permissions = 'asking',
      reportToken,
    }) {
      const owner = attached
      const c = await ensureCurrent()
      if (!admittedFor(c, owner)) return noVault
      const target = targetOf(c)
      const options = {
        name,
        prompt,
        ...(model === undefined ? {} : { model }),
        ...(allow === undefined ? {} : { allow: [...allow] }),
        ...(deny === undefined ? {} : { deny: [...deny] }),
        ...(appendSystemPrompt === undefined ? {} : { appendSystemPrompt }),
        ...(mcpConfig === undefined ? {} : { mcpConfig }),
        ...(reportToken === undefined ? {} : { reportToken }),
        permissions,
      }
      return createBackground(c, target, () => bg.cli.startBg(target, options))
    },

    watched: (id) => !admissionClosed && deps.terminals.launchedFor(id) !== null,

    onTurnEnd(listener) {
      turnEnds.add(listener)
      return () => turnEnds.delete(listener)
    },
    onSessions(listener) {
      sessionListeners.add(listener)
      return () => void sessionListeners.delete(listener)
    },

    async send({ text, target, cols, rows: r }, lease) {
      const owner = attached
      const c = await ensureCurrent()
      if (!admittedFor(c, owner) || !lease()) return noVault
      let terminalId: string
      if (target === 'new') {
        const started = await api.start({ name: text, cols, rows: r }, lease)
        if (!started.ok) return started
        terminalId = started.terminalId
      } else {
        if (!live().some((row) => row.id === target)) {
          return { ok: false, message: 'That session has ended. Pick another one.' }
        }
        const existing = deps.terminals.launchedFor(target)
        if (existing !== null) terminalId = existing
        else {
          const opened = await openOn(c, { attach: target, cols, rows: r }, lease)
          if (!opened.ok) return opened
          terminalId = opened.terminalId
        }
      }
      if (!admittedFor(c, owner) || !lease())
        return { ok: false, message: 'The vault was left before the message was sent.' }
      if (
        !deps.terminals.claim(terminalId, lease) ||
        !deps.terminals.paste(terminalId, text, lease)
      )
        return vaultClosed
      return { ok: true, terminalId }
    },

    async stop(id) {
      const owner = attached
      const c = await ensureCurrent()
      return admittedFor(c, owner) ? stopSession(c, id) : noVault
    },

    async goneRuns(ids) {
      const owner = attached
      const c = await ensureCurrent()
      if (!admittedFor(c, owner)) return []
      const read = await refresh()
      return read || !provider.installed()
        ? ids.filter((id) => !running(id) && !hasProcess(id))
        : []
    },

    async runStatus(id) {
      const owner = attached
      const c = await ensureCurrent()
      if (!admittedFor(c, owner)) return { kind: 'unknown' }
      const read = await refresh()
      if (!admittedFor(c, owner)) return { kind: 'unknown' }
      if (!read)
        return !provider.installed() &&
          !running(id) &&
          !hasProcess(id) &&
          !coordinator.working.has(id)
          ? { kind: 'gone' }
          : { kind: 'unknown' }
      const row = inventory.rows.find((item) => item.id === id)
      if (row === undefined || !bg.isLive(row))
        return hasProcess(id) ||
          inventory.pending.has(id) ||
          coordinator.working.has(id) ||
          inventory.unpublished.has(id) ||
          inventory.acting.has(id)
          ? { kind: 'unknown' }
          : row?.state === 'failed'
            ? { kind: 'gone', outcome: 'failed' }
            : { kind: 'gone' }
      const session = bg.summarise(row, coordinator.working)
      return {
        kind: 'live',
        session: {
          id: row.id,
          name: session.name,
          provider: provider.id,
          state: session.state,
          ...(session.outcome === undefined ? {} : { outcome: session.outcome }),
          ...(session.error === undefined ? {} : { error: session.error }),
        },
      }
    },

    async stopRuns(ids) {
      const owner = attached
      const c = await ensureCurrent()
      if (!admittedFor(c, owner)) throw new CapabilityError('UNAVAILABLE', noVault.message)
      const gone = await api.goneRuns(ids)
      const answers = await Promise.all(
        ids
          .filter((id) => !gone.includes(id))
          .map(async (id) => ({ id, result: running(id) ? await stopSession(c, id) : unlisted })),
      )
      const stopped = answers.flatMap(({ id, result }) => (result.ok ? [id] : []))
      const refused = answers.flatMap(({ id, result }) =>
        result.ok ? [] : [{ id, message: result.message }],
      )
      const read = refused.length > 0 && (await refresh())
      const ended = ({ id }: { id: string }): boolean => {
        const pid = inventory.rows.find((row) => row.id === id)?.pid
        return read && !hasProcess(id) && (!running(id) || (pid !== undefined && !alive(pid)))
      }
      return {
        stopped,
        gone: [...gone, ...refused.filter(ended).map(({ id }) => id)],
        failed: refused.filter((run) => !ended(run)),
      }
    },

    async respawn(id, lease) {
      const owner = attached
      const c = await ensureCurrent()
      return admittedFor(c, owner) && lease() ? changeSession(c, id, 'respawn', lease) : noVault
    },

    async duplicate(id, geometry = {}, lease) {
      const owner = attached
      const c = await ensureCurrent()
      if (!admittedFor(c, owner) || !lease()) return noVault
      const blocked = admission.creationBlock()
      if (blocked) return blocked
      const row = inventory.rows.find((r) => r.id === id)
      const conversation = row?.sessionId
      if (row === undefined || conversation === undefined) {
        return { ok: false, message: 'Claude Code has not said which conversation this is yet.' }
      }
      const label = bg.summarise(row, coordinator.working).name
      const name = label === 'New session' ? undefined : `${label} (copy)`
      const target = targetOf(c)
      const documentPath = c.documentAssociations.get(id)
      const context = documentPath === undefined ? null : documentContextFor(c.root, documentPath)
      if (documentPath !== undefined && context === null)
        return { ok: false, message: 'The original document is no longer available.' }
      return createBackground(
        c,
        target,
        () => bg.cli.forkBg(target, conversation, name),
        { ...geometry, lease },
        false,
        documentPath,
      )
    },

    async noteTurn(remote, jobId, active, pending = null, pid) {
      if (attached?.remote !== remote) return null
      if (current === null) await ensureCurrent()
      if (current?.remote !== remote) return null
      let settled: Promise<string | null> = Promise.resolve(null)
      inventory.revision++
      if (active) inventory.unprompted.delete(jobId)
      if (active && pid !== undefined)
        workingPid.set(jobId, { ...workingPid.get(jobId), hook: pid })
      if (active) coordinator.begin(jobId)
      else {
        if (pending !== null) stopPending.set(jobId, pending)
        settled = coordinator.end(jobId)
        stopPending.delete(jobId)
      }
      void refresh()
      return settled
    },

    noteAsked(remote, jobId) {
      if (current?.remote === remote) coordinator.noteAsked(jobId)
    },

    noteStatus(remote, jobId, report) {
      if (attached?.remote !== remote) return
      if (current === null) {
        earlyStatus.set(jobId, report)
        return
      }
      if (current.remote !== remote) return
      applyStatus(jobId, report)
      push()
    },

    noteChannel(remote, jobId, channel) {
      if (attached?.remote !== remote) return
      if (current === null) {
        earlyChannels.set(jobId, channel)
        return
      }
      if (current.remote === remote) channels.set(jobId, channel)
    },

    async message(id, text) {
      const owner = attached
      const c = await ensureCurrent()
      if (!admittedFor(c, owner)) throw new CapabilityError('UNAVAILABLE', noVault.message)
      if (!live().some((row) => row.id === id)) {
        throw new CapabilityError('NOT_FOUND', `no running session ${id}`)
      }
      const channel = channels.get(id)
      if (channel === undefined) {
        throw new CapabilityError(
          'UNAVAILABLE',
          `session ${id} has not said where it takes messages`,
          "it says so as it starts and at each turn through the vault's turn-signal hook; " +
            'run `holi skills update` if the vault predates it',
        )
      }
      try {
        await bg.message(channel, text, lifetime.signal)
        if (admissionClosed || current !== c)
          throw new CapabilityError(
            'UNAVAILABLE',
            'The vault was left before the message completed.',
          )
      } catch (error) {
        if (channels.get(id) === channel) channels.delete(id)
        throw error
      }
    },

    setFocus(focus) {
      const vault = attached
      if (vault === null) return
      if (admissionClosed) return
      if (focusWriter?.root !== vault.root) {
        if (focusWriter !== null) {
          focusStop = focusWriter.snapshot.stop().catch((error: unknown) => {
            focusStopFailure = error
          })
        }
        focusWriter = { root: vault.root, snapshot: new ContextSnapshot({ workRoot: vault.root }) }
        focusStop = null
        focusStopFailure = null
      }
      focusWriter.snapshot.setFocus(focus)
    },

    bracket(id, edge) {
      if (edge === 'begin') {
        if (admissionClosed || activationSignal?.aborted) return
        bracketed.add(id)
        coordinator.begin(id)
        return
      }
      if (edge === 'end') {
        if (!bracketed.delete(id)) return null
        return coordinator.end(id)
      }
      bracketed.delete(id)
      coordinator.forget(id)
    },

    async leave({ stopSessions = true } = {}) {
      if (leaving !== null) return leaving
      if (drainFailure !== null) throw drainFailure
      revoke()
      const unwatch = current?.unwatch
      if (current !== null) current.unwatch = () => {}
      try {
        unwatch?.()
      } catch (error) {
        lateCleanup.recordFailure(error)
      }
      leaving = leaveNow(stopSessions)
      try {
        await leaving
      } finally {
        leaving = null
      }
    },
  }

  async function leaveNow(stopSessions: boolean): Promise<void> {
    const failures: unknown[] = []
    if (activating !== null) {
      try {
        await activating
      } catch (error) {
        failures.push(error)
      }
    }
    attached = null
    while (operations.pending.size > 0 || lateCleanup.pending.length > 0 || reading !== null) {
      await Promise.allSettled([
        ...operations.pending,
        ...lateCleanup.pending,
        ...(reading === null ? [] : [reading]),
      ])
    }
    await Promise.all(
      lateCleanup
        .failures()
        .flatMap((error) => (error instanceof Error ? [admission.revokeUnconfirmed(error)] : [])),
    )
    const c = current
    if (c === null) {
      try {
        await coordinator.drain()
      } catch (error) {
        failures.push(error)
      }
      try {
        await focusStop
      } catch (error) {
        failures.push(error)
      }
      if (focusStopFailure !== null) failures.push(focusStopFailure)
      focusStop = null
      focusStopFailure = null
      focusWriter = null
      finishDrain(failures)
      return
    }
    if (stopSessions) {
      const shutdownIds = new Set([
        ...inventory.listed,
        ...inventory.pending,
        ...inventory.uncertain.keys(),
      ])
      const stops = Promise.allSettled(
        [...shutdownIds]
          .filter((id) => !inventory.uncertain.has(id) && !inventory.unpublished.has(id))
          .map(async (id) => {
            const target = targetOf(c)
            try {
              await stopProvider(target, id)
            } catch (error) {
              if (error instanceof UnconfirmedOwnedProgramError) {
                admission.retainFailure(unconfirmed(error, id))
                await admission.revokeUnconfirmed(error)
                return
              }
              throw error
            }
            if (inventory.unprompted.has(id)) {
              const removed = await bg.cli.rm(target, id)
              if (!removed.ok) {
                if (removed.cleanupUnconfirmed) {
                  admission.retainFailure(unconfirmed(removed.error, id))
                  await admission.revokeUnconfirmed(removed.error)
                  return
                }
                throw (
                  removed.error ?? new Error(`Could not remove session ${id}: ${removed.message}`)
                )
              }
            }
          }),
      )
      let timer: ReturnType<typeof setTimeout> | undefined
      const timedOut =
        process.platform === 'win32'
          ? null
          : new Promise<never>((_, reject) => {
              timer = setTimeout(
                () =>
                  reject(new Error('Agent sessions did not stop before vault teardown timed out.')),
                deps.leaveCapMs ?? LEAVE_CAP_MS,
              )
            })
      try {
        const results = await (timedOut === null ? stops : Promise.race([stops, timedOut]))
        failures.push(
          ...results
            .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
            .map((result) => result.reason),
        )
      } catch (error) {
        failures.push(error)
      } finally {
        if (timer !== undefined) clearTimeout(timer)
      }
    }
    try {
      await deps.terminals.closeAll()
    } catch (error) {
      failures.push(error)
    }
    for (const id of [...coordinator.working]) coordinator.forget(id)
    try {
      await coordinator.drain()
    } catch (error) {
      failures.push(error)
    }
    bracketed.clear()
    workingPid.clear()
    inventory.unprompted.clear()
    contextPercent.clear()
    modelName.clear()
    channels.clear()
    earlyStatus.clear()
    earlyChannels.clear()
    listedLive = new Set()
    if (idleRecheck !== null) {
      clearTimeout(idleRecheck)
      idleRecheck = null
    }
    try {
      await (focusStop ?? focusWriter?.snapshot.stop())
    } catch (error) {
      focusStopFailure ??= error
    }
    if (focusStopFailure !== null) failures.push(focusStopFailure)
    focusStopFailure = null
    focusStop = null
    focusWriter = null
    current = null
    inventory.rows = []
    try {
      await release(c)
    } catch (error) {
      failures.push(error)
    }
    push(c.remote)
    pushPast(c.remote)
    finishDrain(failures)
  }

  function finishDrain(failures: unknown[]): void {
    const all = [...new Set([...failures, ...lateCleanup.failures()])]
    if (all.length > 0) {
      drainFailure = new AggregateError(all, 'Agent session teardown failed.')
      throw drainFailure
    }
  }
  const operations = createOwnedOperationTracker(
    () => !admissionClosed && !activationSignal?.aborted && leaving === null,
  )
  return {
    ...admitAgentSessions(
      api,
      operations,
      () => admissionClosed || deps.activationSignal?.aborted === true,
    ),
    protectPtyTurn(id) {
      if (!bracketed.has(id)) return
      const release = coordinator.protectPtyTurn(id)
      if (!release) return
      return () => {
        bracketed.delete(id)
        release()
      }
    },
  }
}
