import { randomBytes, randomUUID } from 'node:crypto'
import { documentContextFor, parseDocumentPath } from './document-context'
import type { SessionState, SessionSummary } from '../claude/listing'
import {
  firstSpawnNotice,
  hasBackground,
  isProviderId,
  type AgentProvider,
  type ProviderId,
  type VaultRef,
} from '../provider'
import { bounded } from './bounded'
import { createTurnSignals, type TurnSignals } from './pty-signals'
import type { ActionResult, Geometry, OpenResult, StartResult } from './sessions'
import type { AgentTerminals, PresentationLease } from './terminals'

export const PTY_SESSION_ID = /^p[0-9a-f]{12}$/
/** @public */
export const CONVERSATION_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const PAST_MAX = 50
const FENCED_RESULT_MS = 10 * 60_000

export type HistoryGap = 'unreadable' | 'set-aside'

export interface PastStore {
  read(): Promise<SessionSummary[]>
  write(list: SessionSummary[]): Promise<void>
  setAside?(): boolean
}

export function parsePastFile(raw: unknown): Record<string, SessionSummary[]> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const parsed: Record<string, SessionSummary[]> = {}
  for (const [remote, value] of Object.entries(raw)) {
    if (!Array.isArray(value)) continue
    parsed[remote] = value.filter((row): row is SessionSummary => {
      if (!row || typeof row !== 'object') return false
      const session = row as Partial<SessionSummary>
      return (
        typeof session.id === 'string' &&
        PTY_SESSION_ID.test(session.id) &&
        isProviderId(session.provider) &&
        typeof session.name === 'string' &&
        session.state === 'idle' &&
        typeof session.startedAt === 'number' &&
        Number.isFinite(session.startedAt) &&
        typeof session.conversationId === 'string' &&
        CONVERSATION_ID.test(session.conversationId) &&
        (session.documentPath === undefined || parseDocumentPath(session.documentPath) !== null)
      )
    })
  }
  return parsed
}

const NEW_SESSION = 'New session'

const NAME_MAX = 80

export interface PtySessionsDeps {
  vault: VaultRef
  providers(): readonly AgentProvider[]
  terminals: Pick<AgentTerminals, 'open' | 'close' | 'paste' | 'list' | 'claim' | 'discard'>
  bracket(id: string, edge: 'begin' | 'end' | 'forget'): unknown | Promise<unknown>
  protectPtyTurn?(id: string): (() => void) | undefined
  binDir(provider: AgentProvider): string | null
  onChange(list: SessionSummary[]): void
  past?: PastStore
  onPast?(list: SessionSummary[], gap: HistoryGap | null): void
  idleMs?: number
  log?: (msg: string) => void
  activationSignal?: AbortSignal
}

export interface FenceCopy {
  error?: string
  leftOut?: string
}

/** @public */
export interface Fence {
  dir: string
  state: string
  canLaunch?(): boolean
  turnEnded(): Promise<FenceCopy>
  exited(signal?: AbortSignal): Promise<FenceCopy>
  retire?(signal?: AbortSignal): Promise<void>
}

export interface PtySessions {
  sessions(): SessionSummary[]
  past(): Promise<SessionSummary[]>
  pastGap(): HistoryGap | null
  hasPast(id: string): Promise<boolean>
  reopen(id: string, size: Geometry, lease: PresentationLease): Promise<StartResult>
  duplicate(id: string, size: Geometry, lease: PresentationLease): Promise<StartResult>
  discard(id: string, lease: PresentationLease): Promise<boolean>
  has(id: string): boolean
  ownsTerminal(terminalId: string): boolean
  terminalOf(id: string): string | null
  start(
    provider: ProviderId,
    args: Geometry & {
      login?: boolean
      name?: string
      prompt?: string
      resume?: string
      sessionId?: string
      documentPath?: string
      fork?: string
      fence?: Fence
      onStartupCleanup?(work: Promise<void>): void
    },
    lease: PresentationLease,
  ): Promise<StartResult>
  send(id: string, text: string, lease: PresentationLease): OpenResult
  stop(id: string): Promise<ActionResult>
  bindConversation(
    provider: ProviderId,
    id: string,
    generation: string,
    conversationId: string,
  ): boolean
  completeTurn(
    provider: ProviderId,
    id: string,
    generation: string,
    about: { conversationId: string; name?: string },
  ): boolean
  noteTurn(id: string, active: boolean): void
  noteConversation(id: string, about: { name?: string; conversationId?: string }): void
  noteStatus(id: string, status: { contextPercent?: number; model?: string }): void
  providerOf(id: string): ProviderId | null
  documentContext(
    provider: ProviderId,
    id: string,
    generation: string,
    conversationId: string,
  ): string | null
  leave(): Promise<UnsavedHistory | null>
}

export interface UnsavedHistory {
  sessions: SessionSummary[]
  error: unknown
}

interface PastChange {
  apply(rows: SessionSummary[]): SessionSummary[]
  closed?: SessionSummary
}

interface Finalization {
  pending: Set<Promise<unknown>>
  failures: Set<unknown>
}

interface Session {
  finalization: Finalization
  id: string
  provider: ProviderId
  name: string | null
  startedAt: number
  documentPath?: string
  terminalId: string
  conversationId?: string
  ownership: {
    generation: string
    revoked: boolean
    boundConversationId?: string
    expectedConversationId?: string
  }
  signIn: boolean
  persistConversation: boolean
  programStatus?: import('./terminal-appearance').ProgramStatus
  signals: TurnSignals
  copy?: FenceCopy
  contextPercent?: number
  model?: string
  copying?: boolean
  draining?: boolean
  forgetTurn?: boolean
  turnCopies: number
  forgetWithProof?: () => void
  exitWork?: Promise<void>
  closeWork?: Promise<void>
}

/** @public */
export function nameOf(text: string): string | null {
  const line = text.trim().split('\n', 1)[0]?.trim() ?? ''
  if (line === '') return null
  return line.length > NAME_MAX ? `${line.slice(0, NAME_MAX - 1)}…` : line
}

export function createPtySessions(deps: PtySessionsDeps): PtySessions {
  const log = deps.log ?? ((msg: string) => console.log(`[agent-pty] ${msg}`))
  const sessions = new Map<string, Session>()
  const protectTurns = process.platform !== 'win32'
  const finishedFences = new Map<
    string,
    { row: SessionSummary; timer?: ReturnType<typeof setTimeout> }
  >()
  const memoryPast: PastStore = (() => {
    let rows: SessionSummary[] = []
    return {
      read: async () => rows,
      write: async (next) => {
        rows = next
      },
    }
  })()
  const pastStore = deps.past ?? memoryPast
  let pastQueue: Promise<unknown> = Promise.resolve()
  let storedPast: SessionSummary[] | undefined
  let pastUnreadable = false
  let pastSaveFailed = false
  let lastPastPushed: string | undefined
  const pendingPast: PastChange[] = []
  const withPending = (rows: SessionSummary[]): SessionSummary[] =>
    pendingPast.reduce((changed, { apply }) => apply(changed), rows)
  const pastGap = (): HistoryGap | null =>
    pastUnreadable || pastSaveFailed
      ? 'unreadable'
      : pastStore.setAside?.() === true
        ? 'set-aside'
        : null
  function pushPast(): void {
    if (storedPast === undefined && !pastUnreadable && !pastSaveFailed) return
    const visible = withPending(storedPast ?? []).filter(({ id }) => !sessions.has(id))
    const gap = pastGap()
    const encoded = JSON.stringify([visible, gap])
    if (encoded === lastPastPushed) return
    deps.onPast?.(visible, gap)
    lastPastPushed = encoded
  }
  async function readPast(): Promise<SessionSummary[]> {
    const wasUnreadable = pastUnreadable
    let rows: SessionSummary[]
    try {
      rows = await bounded(pastStore.read(), 'PTY history read')
      storedPast ??= rows
      pastUnreadable = false
    } catch (err) {
      log(`closed sessions: ${String(err)}`)
      rows = storedPast ?? []
      pastUnreadable = true
    }
    if (pastUnreadable !== wasUnreadable) pushPast()
    return rows
  }
  const flushPast = (): Promise<void> => {
    const next = pastQueue.then(async () => {
      const batch = pendingPast.slice()
      if (batch.length === 0) return
      let stored: SessionSummary[]
      try {
        stored = await pastStore.read()
      } catch (error) {
        pastUnreadable = true
        throw error
      }
      const rows = batch.reduce((rows, { apply }) => apply(rows), stored)
      try {
        await pastStore.write(rows)
      } catch (error) {
        pastSaveFailed = true
        throw error
      }
      pendingPast.splice(0, batch.length)
      storedPast = rows
      const recovered = pastUnreadable || pastSaveFailed
      pastUnreadable = false
      pastSaveFailed = false
      if (recovered) presentSettled(pushPast)
    })
    pastQueue = next.catch((err: unknown) => {
      presentSettled(pushPast)
      log(`closed sessions: ${String(err)}`)
    })
    return next
  }
  const changePast = (change: PastChange): Promise<void> => {
    pendingPast.push(change)
    return flushPast()
  }
  async function settlePast(): Promise<UnsavedHistory | null> {
    const failure = await bounded(
      flushPast().then(
        () => null,
        (error: unknown) => ({ error }),
      ),
      'PTY history retry',
    )
    if (failure === null) return null
    const kept = await bounded(pastStore.read(), 'PTY history read').catch(() => [])
    const listed = new Set(kept.map(({ id, conversationId }) => `${id} ${conversationId}`))
    const unsaved = new Map<string, SessionSummary>()
    for (const { closed } of pendingPast)
      if (closed !== undefined && !listed.has(`${closed.id} ${closed.conversationId}`))
        unsaved.set(closed.id, closed)
    return { sessions: [...unsaved.values()], error: failure.error }
  }

  const reopening = new Set<string>()
  const trackFinalizer = <T>(owner: Finalization, promise: Promise<T>): Promise<T> => {
    owner.pending.add(promise)
    void promise.then(
      () => {
        owner.pending.delete(promise)
      },
      (err: unknown) => {
        owner.failures.add(err)
        owner.pending.delete(promise)
      },
    )
    return promise
  }
  const signingIn = new Map<ProviderId, { lease: PresentationLease; work: Promise<StartResult> }>()
  const configured = new Map<ProviderId, Promise<{ dir: string } | null>>()
  let left = deps.activationSignal?.aborted === true
  const starting = new Set<Promise<StartResult>>()
  const ownershipRecords = new Set<{
    generation: string
    revoked: boolean
    expectedConversationId?: string
  }>()
  deps.activationSignal?.addEventListener(
    'abort',
    () => {
      left = true
      for (const record of ownershipRecords) record.revoked = true
      for (const s of sessions.values()) fenceAdmission(s)
    },
    { once: true },
  )
  let lastPushed = ''

  const runBracket = (owner: Finalization, id: string, edge: 'begin' | 'end' | 'forget'): void => {
    let work: Promise<unknown>
    try {
      work = Promise.resolve(deps.bracket(id, edge))
    } catch (err) {
      owner.failures.add(err)
      return
    }
    void trackFinalizer(owner, work)
  }

  const stateOf = (s: Session): SessionState =>
    s.copying
      ? 'working'
      : s.programStatus?.state === 'blocked'
        ? 'needs-you'
        : s.programStatus?.state === 'working'
          ? 'working'
          : s.signals.inTurn
            ? 'working'
            : 'idle'

  const nameFor = (s: Session, lastTitle?: string): string => {
    if (s.name !== null) return s.name
    const title = (
      lastTitle ??
      deps.terminals.list().find((t) => t.id === s.terminalId)?.title ??
      ''
    ).trim()
    return title === '' ? NEW_SESSION : title
  }

  const summaries = (): SessionSummary[] => [
    ...[...sessions.values()]
      .filter((s) => !finishedFences.has(s.id))
      .map((s) => ({
        id: s.id,
        provider: s.provider,
        name: nameFor(s),
        state: stateOf(s),
        ...(s.programStatus?.state === 'blocked'
          ? { waitingFor: s.programStatus.message ?? 'an answer' }
          : {}),
        startedAt: s.startedAt,
        ...(s.conversationId === undefined ? {} : { conversationId: s.conversationId }),
        ...(s.documentPath === undefined ? {} : { documentPath: s.documentPath }),
        ...(s.copy?.error === undefined ? {} : { outcome: 'failed' as const, error: s.copy.error }),
        ...(s.copy?.leftOut === undefined ? {} : { message: s.copy.leftOut }),
        ...(s.contextPercent === undefined ? {} : { contextPercent: s.contextPercent }),
        ...(s.model === undefined ? {} : { model: s.model }),
        ...(s.copying ? { copying: true } : {}),
        ...(s.signIn ? { signIn: true } : {}),
      })),
    ...[...finishedFences.values()].map(({ row }) => row),
  ]

  function push(): void {
    const next = summaries()
    const encoded = JSON.stringify(next)
    if (encoded === lastPushed) return
    deps.onChange(next)
    lastPushed = encoded
  }

  function liveOwnedSession(provider: ProviderId, id: string, generation: string): Session | null {
    const s = sessions.get(id)
    if (
      left ||
      s === undefined ||
      s.draining ||
      s.provider !== provider ||
      s.ownership.revoked ||
      s.ownership.generation !== generation
    )
      return null
    return s
  }

  function fenceAdmission(s: Session): void {
    if (s.draining) return
    s.ownership.revoked = true
    s.draining = true
    s.forgetTurn = s.signals.inTurn || (protectTurns && s.turnCopies > 0)
    if (s.forgetTurn && protectTurns) s.forgetWithProof = deps.protectPtyTurn?.(s.id)
    s.signals.dispose()
  }

  async function joinFinalizers(owner: Finalization): Promise<void> {
    while (owner.pending.size > 0) await Promise.allSettled([...owner.pending])
  }

  function assertFinalized(owner: Finalization): void {
    if (owner.failures.size === 1) throw [...owner.failures][0]
    if (owner.failures.size > 1)
      throw new AggregateError([...owner.failures], 'PTY session finalization failed.')
  }

  async function saveClosed(s: Session, lastTitle?: string): Promise<void> {
    if (!s.persistConversation || s.conversationId === undefined) return
    const closed: SessionSummary = {
      id: s.id,
      provider: s.provider,
      name: nameFor(s, lastTitle),
      state: 'idle',
      startedAt: s.startedAt,
      conversationId: s.conversationId,
      ...(s.documentPath === undefined ? {} : { documentPath: s.documentPath }),
    }
    await changePast({
      closed,
      apply: (rows) => [closed, ...rows.filter((p) => p.id !== s.id)].slice(0, PAST_MAX),
    }).catch(() => {})
  }

  function presentSettled(update: () => void): void {
    try {
      update()
    } catch (error) {
      log(`settled session: ${String(error)}`)
    }
  }

  function retire(s: Session): void {
    s.programStatus = undefined
    s.signals.status(null)
    s.ownership.revoked = true
    ownershipRecords.delete(s.ownership)
    sessions.delete(s.id)
    presentSettled(push)
    presentSettled(pushPast)
  }

  function configure(provider: AgentProvider): Promise<{ dir: string } | null> {
    let pending = configured.get(provider.id)
    if (pending === undefined) {
      pending = provider.configure(deps.vault).catch((err: unknown) => {
        log(`${provider.id} unconfigured: ${String(err)}`)
        configured.delete(provider.id)
        return null
      })
      configured.set(provider.id, pending)
    }
    return pending
  }

  const gone = { ok: false as const, message: 'That session has ended.' }

  type StartArgs = Parameters<PtySessions['start']>[1]

  function track(start: Promise<StartResult>): Promise<StartResult> {
    starting.add(start)
    void start.then(
      () => starting.delete(start),
      () => starting.delete(start),
    )
    return start
  }

  async function startNow(
    providerId: ProviderId,
    {
      login,
      name,
      prompt,
      resume,
      fence,
      cols,
      rows,
      sessionId,
      fork,
      documentPath,
      onStartupCleanup,
    }: StartArgs,
    lease: PresentationLease,
  ): Promise<StartResult> {
    if (left || !lease()) return { ok: false, message: 'That vault has been left.' }
    const provider = deps.providers().find((p) => p.id === providerId)
    if (provider === undefined) {
      return {
        ok: false,
        message: `${providerId} is not an agent on this machine. Choose one in Settings, General, Agents.`,
      }
    }
    if (documentPath !== undefined) {
      if (
        provider.custom === true ||
        fence !== undefined ||
        login === true ||
        provider.capabilities.documentContext !== true
      )
        return { ok: false, message: 'Document context is unavailable for this session.' }
      if (documentContextFor(deps.vault.root, documentPath) === null)
        return { ok: false, message: 'That document is unavailable.' }
    }
    const refused =
      provider.refuses?.({
        ...(prompt === undefined ? {} : { prompt }),
        ...(resume === undefined ? {} : { resume }),
      }) ?? null
    if (refused !== null) return { ok: false, message: refused }
    const signIn = login === true
    if (hasBackground(provider) !== signIn) {
      return {
        ok: false,
        message: signIn
          ? `${provider.label} signs in inside its sessions.`
          : `${provider.label} sessions run in the background, not here.`,
      }
    }
    const config = await configure(provider)
    if (left || !lease()) return { ok: false, message: 'That vault has been left.' }
    if (config === null) {
      return { ok: false, message: `${provider.label} could not be set up for this vault.` }
    }
    if (fence !== undefined && provider.capabilities.fenced === undefined) {
      return { ok: false, message: `${provider.label} cannot run fenced to a folder.` }
    }
    if (resume !== undefined && resume !== 'pick' && !CONVERSATION_ID.test(resume)) {
      return { ok: false, message: 'That is not a valid conversation id.' }
    }
    if (fork !== undefined && !CONVERSATION_ID.test(fork)) {
      return { ok: false, message: 'That is not a valid conversation id.' }
    }
    if (sessionId !== undefined && !PTY_SESSION_ID.test(sessionId)) {
      return { ok: false, message: 'That is not a valid Holi session id.' }
    }
    const id = sessionId ?? `p${randomBytes(6).toString('hex')}`
    if (sessions.has(id) || finishedFences.has(id))
      return { ok: false, message: 'That session is already open.' }
    const ownershipRecord: Session['ownership'] = {
      generation: randomBytes(16).toString('hex'),
      revoked: false,
    }
    ownershipRecords.add(ownershipRecord)
    const owner: Finalization = { pending: new Set(), failures: new Set() }
    const conversationId =
      resume !== undefined && resume !== 'pick'
        ? resume
        : provider.namesConversation === true && (fork !== undefined || resume === undefined)
          ? randomUUID()
          : undefined
    if (provider.id === 'codex' && resume !== undefined && resume !== 'pick') {
      ownershipRecord.expectedConversationId = resume
    }
    const terminalConversationId =
      provider.id === 'codex' && resume !== undefined ? undefined : conversationId
    const target = {
      root: deps.vault.root,
      configDir: config.dir,
      binDir: fence === undefined ? deps.binDir(provider) : null,
    }
    let session: Session | null = null
    const signals = createTurnSignals({
      ...(deps.idleMs === undefined ? {} : { idleMs: deps.idleMs }),
      onBegin: () => {
        if (session !== null) {
          session.copy = undefined
          session.copying = false
        }
        runBracket(owner, id, 'begin')
        push()
      },
      onEnd: () => {
        if (session?.draining) return
        const close = (): void => {
          runBracket(owner, id, 'end')
          push()
        }
        if (fence === undefined) close()
        else {
          if (session !== null) {
            session.copying = true
            session.turnCopies += 1
          }
          let copyWork: Promise<FenceCopy>
          try {
            copyWork = Promise.resolve(fence.turnEnded())
          } catch (err) {
            copyWork = Promise.reject(err)
          }
          const completion = copyWork
            .then(
              (copy) => {
                if (session !== null && !session.draining) session.copy = copy
              },
              (err: unknown) => {
                owner.failures.add(err)
                if (session !== null && !session.draining) session.copy = { error: String(err) }
              },
            )
            .finally(() => {
              if (session !== null) {
                session.turnCopies -= 1
                if (session.forgetWithProof) return
                if (!session.draining) session.copying = false
              }
              close()
            })
          void trackFinalizer(owner, completion)
          push()
        }
      },
    })
    let command: ReturnType<AgentProvider['terminal']>
    try {
      command = provider.terminal(target, {
        session: id,
        generation: ownershipRecord.generation,
        ...(signIn ? { login: true } : {}),
        ...(fence === undefined ? {} : { fence: { dir: fence.dir, state: fence.state } }),
        ...(prompt === undefined ? {} : { prompt }),
        ...(resume === undefined ? {} : { resume }),
        ...(fork === undefined ? {} : { fork }),
        ...(terminalConversationId === undefined ? {} : { conversation: terminalConversationId }),
        ...(documentPath === undefined
          ? {}
          : {
              appendSystemPrompt: documentContextFor(deps.vault.root, documentPath)!
                .appendSystemPrompt,
            }),
      })
    } catch (err) {
      ownershipRecord.revoked = true
      ownershipRecords.delete(ownershipRecord)
      signals.dispose()
      return { ok: false, message: (err as Error).message }
    }
    if (resume !== undefined && resume !== 'pick' && provider.canResume !== undefined) {
      let available = false
      try {
        available = command !== null && (await provider.canResume(command, target.root, resume))
      } catch {
        available = false
      }
      if (left || !lease()) {
        ownershipRecord.revoked = true
        ownershipRecords.delete(ownershipRecord)
        signals.dispose()
        return { ok: false, message: 'That vault has been left.' }
      }
      if (!available) {
        ownershipRecord.revoked = true
        ownershipRecords.delete(ownershipRecord)
        signals.dispose()
        return { ok: false, message: 'That native conversation is no longer available.' }
      }
    }
    let notice: string | undefined
    try {
      notice = await firstSpawnNotice(provider, config.dir)
    } catch (err) {
      ownershipRecord.revoked = true
      ownershipRecords.delete(ownershipRecord)
      signals.dispose()
      return { ok: false, message: (err as Error).message }
    }
    if (left || !lease()) {
      ownershipRecord.revoked = true
      ownershipRecords.delete(ownershipRecord)
      signals.dispose()
      return { ok: false, message: 'That vault has been left.' }
    }
    if (sessions.has(id) || finishedFences.has(id)) {
      ownershipRecord.revoked = true
      ownershipRecords.delete(ownershipRecord)
      signals.dispose()
      return { ok: false, message: 'That session is already open.' }
    }
    if (fence?.canLaunch?.() === false) {
      ownershipRecord.revoked = true
      ownershipRecords.delete(ownershipRecord)
      signals.dispose()
      return { ok: false, message: 'Fenced launch admission closed.' }
    }
    let finalRow: SessionSummary | undefined
    let finalCopyActive = false
    let keepTranscript = provider.id === 'pi' && fence === undefined
    let piTitle: string | undefined
    function forgetWithProof(s: Session): void {
      const forget = s.forgetWithProof
      s.forgetWithProof = undefined
      if (forget === undefined) return
      s.forgetTurn = false
      forget()
    }
    let opened: ReturnType<typeof deps.terminals.open>
    try {
      opened = deps.terminals.open({
        lease,
        remote: deps.vault.remote,
        cwd: fence?.dir ?? deps.vault.root,
        command,
        notInstalled: provider.notInstalled,
        attach: id,
        retainOnExit: keepTranscript,
        ...(cols === undefined ? {} : { cols }),
        ...(rows === undefined ? {} : { rows }),
        ...(notice === undefined ? {} : { notice }),
        ...(onStartupCleanup === undefined ? {} : { onStartupCleanup }),
        onDraining: (physical) => {
          ownershipRecord.revoked = true
          const s = session
          if (s === null) return
          fenceAdmission(s)
          if (fence === undefined && s.forgetWithProof && physical) {
            void trackFinalizer(
              owner,
              physical.then(
                () => forgetWithProof(s),
                () => {},
              ),
            )
          }
        },
        onInput: (data) => {
          if (signIn) return
          const s = session
          if (s === null || s.draining) return
          if (s.programStatus?.state === 'blocked') return
          s.signals.input(data)
        },
        onOutput: (data) => {
          if (!signIn) session?.signals.output(data)
        },
        onProgramStatus: (status) => {
          const s = session
          if (signIn || s === null || s.draining || sessions.get(id) !== s) return
          s.programStatus = status ?? undefined
          s.signals.status(status?.state ?? null)
          push()
        },
        onExitAbandoned: () => {
          const s = session
          if (fence === undefined || s === null || !s.forgetWithProof) return
          if (!finalCopyActive) {
            void joinFinalizers(owner)
              .then(() => forgetWithProof(s))
              .catch((error: unknown) => log(`abandoned fenced turn: ${String(error)}`))
          }
        },
        onExit: (lastTitle, signal, nonAdmission) => {
          const s = session
          if (s === null || sessions.get(id) !== s) return
          if (s.exitWork !== undefined) return s.exitWork
          fenceAdmission(s)
          const forgetLegacy = () => {
            if (!s.forgetTurn || s.forgetWithProof) return
            s.forgetTurn = false
            runBracket(owner, id, 'forget')
          }
          const finish = async () => {
            if (nonAdmission) {
              keepTranscript = false
              s.persistConversation = false
              forgetLegacy()
              await joinFinalizers(owner)
              assertFinalized(owner)
              signal?.throwIfAborted()
              await fence?.retire?.(signal)
              signal?.throwIfAborted()
              return
            }
            if (fence === undefined) {
              forgetLegacy()
              if (keepTranscript) piTitle = lastTitle
              await joinFinalizers(owner)
              assertFinalized(owner)
              signal?.throwIfAborted()
              if (!keepTranscript) await saveClosed(s, lastTitle)
              signal?.throwIfAborted()
              return
            }

            s.copying = true
            push()
            let copy: FenceCopy
            try {
              if (owner.pending.size > 0) await joinFinalizers(owner)
              signal?.throwIfAborted()
              finalCopyActive = true
              copy = await fence.exited(signal)
              signal?.throwIfAborted()
              finalCopyActive = false
              forgetLegacy()
              await joinFinalizers(owner)
              assertFinalized(owner)
              signal?.throwIfAborted()
              await fence.retire?.(signal)
            } catch (error) {
              signal?.throwIfAborted()
              forgetLegacy()
              await joinFinalizers(owner)
              signal?.throwIfAborted()
              finalCopyActive = false
              presentSettled(() => forgetWithProof(s))
              finishedFences.set(id, { row: fenceRow({ error: String(error) }) })
              try {
                push()
              } catch (presentationError) {
                throw new AggregateError([error, presentationError], 'PTY finalization failed.', {
                  cause: error,
                })
              }
              throw error
            }
            signal?.throwIfAborted()
            finalRow = fenceRow(copy)
          }
          const fenceRow = (copy: FenceCopy): SessionSummary => ({
            id,
            provider: s.provider,
            name: nameFor(s, lastTitle),
            state: 'idle',
            startedAt: s.startedAt,
            closed: true,
            outcome: copy.error === undefined ? 'completed' : 'failed',
            ...(copy.error === undefined ? {} : { error: copy.error }),
            ...(copy.leftOut === undefined ? {} : { message: copy.leftOut }),
          })
          const work = finish()
          s.exitWork = work
          void work.catch(() => {})
          return work
        },
        onRetired: () => {
          const s = session
          if (s === null || sessions.get(id) !== s) return
          if (fence !== undefined) presentSettled(() => forgetWithProof(s))
          if (keepTranscript) {
            if (s.name === null && piTitle !== undefined) s.name = nameOf(piTitle)
            s.programStatus = undefined
            s.signals.status(null)
            presentSettled(push)
            return
          }
          if (finalRow !== undefined) {
            const timer =
              finalRow.error === undefined && finalRow.message === undefined
                ? setTimeout(() => {
                    finishedFences.delete(id)
                    push()
                  }, FENCED_RESULT_MS)
                : undefined
            finishedFences.set(id, { row: finalRow, timer })
          }
          retire(s)
        },
      })
    } catch (err) {
      ownershipRecord.revoked = true
      ownershipRecords.delete(ownershipRecord)
      signals.dispose()
      return { ok: false, message: (err as Error).message }
    }
    if (!opened.ok) {
      ownershipRecord.revoked = true
      signals.dispose()
      return opened
    }
    session = {
      finalization: owner,
      id,
      provider: provider.id,
      name:
        (name === undefined ? null : nameOf(name)) ??
        (prompt === undefined ? null : nameOf(prompt)),
      startedAt: Date.now(),
      ...(documentPath === undefined ? {} : { documentPath }),
      terminalId: opened.id,
      ...(conversationId === undefined ? {} : { conversationId }),
      ownership: ownershipRecord,
      signIn,
      persistConversation: fence === undefined,
      signals,
      turnCopies: 0,
    }
    sessions.set(id, session)
    if (left || !lease() || ownershipRecord.revoked) fenceAdmission(session)
    if (left || !lease()) fenceAdmission(session)
    else if (prompt !== undefined && prompt.trim() !== '') signals.begin()
    push()
    if (!lease()) {
      await api.discard(id, lease)
      return gone
    }
    return { ok: true, sessionId: id, terminalId: opened.id }
  }

  function closeSession(s: Session): Promise<void> {
    fenceAdmission(s)
    return (s.closeWork ??= (async () => {
      await deps.terminals.close(s.terminalId)
      await bounded(
        (async () => {
          await s.exitWork
          if (sessions.get(s.id) !== s) return
          await joinFinalizers(s.finalization)
          assertFinalized(s.finalization)
          await saveClosed(s)
        })(),
        'PTY session finalization',
      )
      if (sessions.get(s.id) === s) retire(s)
    })())
  }

  const api: PtySessions = {
    sessions: () => summaries(),
    async past() {
      await bounded(
        pastQueue.then(() => undefined),
        'PTY history persistence',
      )
      const open = new Set(sessions.keys())
      const rows = await readPast()
      const listed = withPending(rows).filter((p) => !open.has(p.id))
      if (!left && !pastUnreadable && pendingPast.length > 0) void flushPast().catch(() => {})
      return listed
    },
    pastGap,
    async hasPast(id) {
      return (await api.past()).some((p) => p.id === id)
    },
    async reopen(id, size, lease) {
      if (left || !lease()) return { ok: false, message: 'That vault has been left.' }
      if (sessions.has(id) || reopening.has(id)) {
        return { ok: false, message: 'That session is open already.' }
      }
      reopening.add(id)
      try {
        const past = (await api.past()).find((p) => p.id === id)
        if (!lease()) return gone
        if (!past || typeof past.conversationId !== 'string') {
          return { ok: false, message: 'That session cannot be reopened.' }
        }
        const result = await api.start(
          past.provider,
          {
            ...size,
            name: past.name,
            resume: past.conversationId,
            sessionId: past.id,
            ...(past.documentPath === undefined ? {} : { documentPath: past.documentPath }),
          },
          lease,
        )
        const open = sessions.get(id)
        if (result.ok && open !== undefined && !open.draining && past.provider !== 'codex') {
          await bounded(
            changePast({ apply: (rows) => rows.filter((p) => p.id !== id) }).catch(() => {}),
            'PTY history persistence',
          )
          pushPast()
        }
        if (!lease()) {
          if (result.ok) await api.discard(result.sessionId, lease)
          return gone
        }
        return result
      } finally {
        reopening.delete(id)
      }
    },
    async duplicate(id, size, lease) {
      if (!lease()) return gone
      const source = sessions.get(id)
      const providerId = source?.provider
      const conversation = source?.conversationId
      if (!providerId || !conversation)
        return { ok: false, message: 'That session cannot be duplicated.' }
      const provider = deps.providers().find((p) => p.id === providerId)
      if (!provider?.namesConversation)
        return { ok: false, message: `${provider?.label ?? providerId} cannot be copied.` }
      return api.start(
        providerId,
        {
          ...size,
          name: source === undefined ? NEW_SESSION : nameFor(source),
          fork: conversation,
          ...(source.documentPath === undefined ? {} : { documentPath: source.documentPath }),
        },
        lease,
      )
    },
    has: (id) => sessions.has(id),
    ownsTerminal: (terminalId) => [...sessions.values()].some((s) => s.terminalId === terminalId),
    terminalOf: (id) => sessions.get(id)?.terminalId ?? null,

    async start(providerId, args, lease) {
      if (left || !lease()) return gone
      if (args.login !== true) return track(startNow(providerId, args, lease))
      const running = [...sessions.values()].find((s) => s.signIn && s.provider === providerId)
      if (running !== undefined) {
        return deps.terminals.claim(running.terminalId, lease)
          ? { ok: true, sessionId: running.id, terminalId: running.terminalId }
          : gone
      }
      const previous = signingIn.get(providerId)
      if (previous !== undefined) {
        const result = await previous.work
        if (left || !lease()) return gone
        if (!previous.lease()) return api.start(providerId, args, lease)
        return result.ok && !deps.terminals.claim(result.terminalId, lease) ? gone : result
      }
      const work = track(startNow(providerId, args, lease)).finally(() => {
        if (signingIn.get(providerId)?.work === work) signingIn.delete(providerId)
      })
      signingIn.set(providerId, { lease, work })
      return work
    },

    send(id, text, lease) {
      const s = sessions.get(id)
      if (
        s === undefined ||
        s.draining ||
        !deps.terminals.claim(s.terminalId, lease) ||
        !deps.terminals.paste(s.terminalId, text, lease)
      )
        return gone
      return { ok: true, terminalId: s.terminalId }
    },

    async discard(id, lease) {
      const s = sessions.get(id)
      if (s === undefined || !(await deps.terminals.discard(s.terminalId, lease))) return false
      await closeSession(s)
      return true
    },

    async stop(id) {
      const s = sessions.get(id)
      if (s === undefined) return gone
      await closeSession(s)
      return { ok: true }
    },

    bindConversation(providerId, id, generation, conversationId) {
      const s = liveOwnedSession(providerId, id, generation)
      if (
        s === null ||
        !CONVERSATION_ID.test(conversationId) ||
        (s.ownership.expectedConversationId !== undefined &&
          s.ownership.boundConversationId === undefined &&
          s.ownership.expectedConversationId !== conversationId)
      )
        return false
      s.ownership.boundConversationId = conversationId
      s.ownership.expectedConversationId = undefined
      s.conversationId = conversationId
      push()
      return true
    },

    completeTurn(providerId, id, generation, about) {
      const s = liveOwnedSession(providerId, id, generation)
      if (
        s === null ||
        s.signals.native ||
        !CONVERSATION_ID.test(about.conversationId) ||
        s.ownership.boundConversationId !== about.conversationId
      )
        return false
      if (s.name === null && about.name !== undefined) s.name = nameOf(about.name)
      s.conversationId = about.conversationId
      s.signals.end()
      push()
      return true
    },

    noteTurn(id, active) {
      const s = sessions.get(id)
      if (s === undefined || s.draining) return
      if (active) s.signals.begin()
      else {
        s.signals.end()
      }
      push()
    },

    noteConversation(id, about) {
      const s = sessions.get(id)
      if (s === undefined || s.draining) return
      if (s.name === null && about.name !== undefined) s.name = nameOf(about.name)
      if (about.conversationId !== undefined && CONVERSATION_ID.test(about.conversationId))
        s.conversationId = about.conversationId
      push()
    },

    noteStatus(id, status) {
      const s = sessions.get(id)
      if (s === undefined) return
      if (status.contextPercent !== undefined) s.contextPercent = status.contextPercent
      if (status.model !== undefined) s.model = status.model
      push()
    },

    providerOf: (id) => sessions.get(id)?.provider ?? null,
    documentContext(provider, id, generation, conversationId) {
      const s = liveOwnedSession(provider, id, generation)
      if (!s || s.documentPath === undefined || s.ownership.boundConversationId !== conversationId)
        return null
      return documentContextFor(deps.vault.root, s.documentPath) === null
        ? null
        : `The user opened this Codex session from the document ${JSON.stringify(s.documentPath)}.`
    },

    async leave() {
      left = true
      const results = await Promise.allSettled([
        bounded(Promise.all([...starting]), 'PTY session starts'),
        ...[...sessions.values()].map(closeSession),
      ])
      const errors = results.flatMap((result) =>
        result.status === 'rejected' ? [result.reason] : [],
      )
      const unsaved = await settlePast().catch((err: unknown) => {
        errors.push(err)
        return null
      })
      if (errors.length > 0) {
        if (unsaved !== null) errors.push(unsaved.error)
        throw new AggregateError(errors, 'PTY sessions did not drain.')
      }
      for (const { timer } of finishedFences.values()) if (timer) clearTimeout(timer)
      finishedFences.clear()
      push()
      return unsaved
    },
  }
  return api
}
