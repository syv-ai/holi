import type { PluginCtx } from '../../../../main/plugin-api'
import type { TurnLog, TurnRecord } from './turn-log'

export type TurnVault = Pick<PluginCtx, 'root' | 'pauseSync' | 'commitNow' | 'head'> &
  Partial<Pick<PluginCtx, 'captureFinalization' | 'syncUnderHold'>> & {
    claimManagedTurn?(id: string, turn: ManagedTurn): boolean
  }

export interface ManagedTurn {
  end(signal?: AbortSignal): Promise<TurnRecord>
  forget(): void
}

export function createManagedTurnBrackets() {
  let opening: { id: string; turn?: ManagedTurn } | undefined
  return {
    claimManagedTurn(id: string, turn: ManagedTurn): boolean {
      if (opening?.id !== id || opening.turn !== undefined) return false
      opening.turn = turn
      return true
    },
    begin(id: string, bracket: (id: string, edge: 'begin' | 'forget') => void): ManagedTurn {
      const request: NonNullable<typeof opening> = { id }
      const parent = opening
      opening = request
      try {
        bracket(id, 'begin')
      } finally {
        opening = parent
      }
      const turn = request.turn
      if (turn === undefined) throw new Error(`Could not open the managed turn for ${id}.`)
      let registered = true
      const unregister = () => {
        if (!registered) return
        registered = false
        bracket(id, 'forget')
      }
      return {
        end: (signal) => {
          unregister()
          return turn.end(signal)
        },
        forget: () => {
          unregister()
          turn.forget()
        },
      }
    },
  }
}

export interface TurnCoordinatorDeps {
  vault(): TurnVault | null
  turnLogFor?: (vaultRoot: string) => TurnLog
  settleRetryMs?: number
  drainCapMs?: number
  snapshot?: (vaultRoot: string) => Promise<string | null>
  turnSafetyMs?: number
  waitGraceMs?: number
  syncEveryMs?: number
  readSessions?: () => Promise<void>
  idleConfirmMs?: number
  now?: () => number
  onChange?: () => void
  onTurnEnd?: (sessionId: string) => void
  log?: (msg: string) => void
}

export interface TurnCoordinator {
  begin(sessionId: string): void
  end(sessionId: string): Promise<string | null>
  noteIdle(sessionId: string): void
  noteBusy(sessionId: string, atWork: boolean): void
  noteWaiting(sessionId: string): void
  noteAsked(sessionId: string): void
  forget(sessionId: string): void
  protectPtyTurn(sessionId: string): (() => void) | undefined
  drain(): Promise<void>
  readonly working: ReadonlySet<string>
}

interface Turn {
  sessionId: string
  vault: TurnVault | null
  base: string | null
  finalize: ReturnType<PluginCtx['captureFinalization']>
  basePending: Promise<void>
  managed: boolean
  ptyDraining?: true
  history?: {
    signal?: AbortSignal
    resolve(record: TurnRecord): void
    reject(error: unknown): void
  }
  overlapped: boolean
  pausedSince: number
  seenAt: number
  waitingSince: number | null
  askedAt: number
  incoming: TurnRecord['incoming']
  idleSince: number | null
}

interface RoundMember {
  turn: Turn
  baseRead: Promise<unknown>
}

export function createTurnCoordinator(deps: TurnCoordinatorDeps): TurnCoordinator {
  const log = deps.log ?? ((msg: string) => console.log(`[turn] ${msg}`))
  const turnSafetyMs = deps.turnSafetyMs ?? 600_000
  const waitGraceMs = deps.waitGraceMs ?? 30_000
  const syncEveryMs = deps.syncEveryMs ?? 60_000
  const idleConfirmMs = deps.idleConfirmMs ?? 1_000
  const drainCapMs = deps.drainCapMs ?? 5_000
  const now = deps.now ?? (() => Date.now())

  const turns = new Map<string, Turn>()
  let settling: Turn[] = []
  let release: (() => void) | null = null
  let writing: Promise<void> = Promise.resolve()
  const pending = new Set<Promise<unknown>>()
  const finalizationFailures = new Set<unknown>()
  let closed = false
  let check: ReturnType<typeof setTimeout> | null = null
  let checking = false
  let lastCheck = -Infinity
  let round: { stop: AbortController; done: Promise<void>; members: RoundMember[] } | null = null
  let abandoned = false
  let abandonRound: () => void = () => {}
  const roundAbandoned = new Promise<void>((resolve) => (abandonRound = resolve))
  function track<T>(promise: Promise<T>): Promise<T> {
    pending.add(promise)
    void promise.then(
      () => pending.delete(promise),
      (err: unknown) => {
        finalizationFailures.add(err)
        pending.delete(promise)
      },
    )
    return promise
  }

  async function writeRecord(
    vault: TurnVault,
    turn: Turn,
    end: string | null,
    at: string,
  ): Promise<TurnRecord | null> {
    if (abandoned || turn.base === null || end === null || deps.turnLogFor === undefined)
      return null
    const record: TurnRecord = {
      base: turn.base,
      end,
      at,
      sessionId: turn.sessionId,
      overlapped: turn.overlapped,
      ...(turn.incoming === undefined ? {} : { incoming: turn.incoming }),
    }
    const turnLog = deps.turnLogFor(vault.root)
    const next = writing.then(() => {
      turn.history?.signal?.throwIfAborted()
      return turnLog.append(record)
    })
    writing = next.catch(() => {})
    await next
    return record
  }

  async function persist(turn: Turn, work: () => Promise<TurnRecord | null>): Promise<void> {
    try {
      const record = await work()
      if (turn.history !== undefined) {
        turn.history.signal?.throwIfAborted()
        if (record === null) throw new Error(`No turn history was written for ${turn.sessionId}.`)
        turn.history.resolve(record)
      }
    } catch (err) {
      turn.history?.reject(err)
      log(`turn record failed: ${String(err)}`)
      throw err
    }
  }

  async function recordNow(vault: TurnVault, turn: Turn): Promise<TurnRecord | null> {
    await turn.basePending
    if (abandoned || deps.turnLogFor === undefined || turn.base === null) return null
    turn.history?.signal?.throwIfAborted()
    const snapshot = await deps.snapshot?.(vault.root)
    if (snapshot == null && turn.managed)
      throw new Error(`Could not snapshot the working tree for ${turn.sessionId}.`)
    const end = snapshot ?? (await turn.finalize(() => vault.head()))
    return writeRecord(vault, turn, end, new Date().toISOString())
  }

  async function settleBatch(vault: TurnVault, batch: Turn[]): Promise<string | null> {
    const range = settleRange(vault, batch)
    const results = await Promise.allSettled(
      batch.map((turn) =>
        track(
          persist(turn, async () => {
            await turn.basePending
            if (turn.base === null) return null
            const { end, at } = await range
            return writeRecord(vault, turn, end, at)
          }),
        ),
      ),
    )
    const { commit } = await range
    return results.some((result) => result.status === 'rejected') ? null : commit
  }

  async function settleRange(vault: TurnVault, batch: Turn[]) {
    await Promise.allSettled(batch.map((turn) => turn.basePending))
    const empty = { commit: null, end: null }
    const hasRecordableTurn = () =>
      batch.some((turn) => turn.base !== null && !turn.history?.signal?.aborted)
    if (abandoned || deps.turnLogFor === undefined || !hasRecordableTurn())
      return { ...empty, at: new Date().toISOString() }

    const { commit, end } = await batch[0]!.finalize(async () => {
      if (!hasRecordableTurn()) return empty
      let asked = await vault.commitNow()
      if (!hasRecordableTurn()) return empty
      if (asked === 'busy') {
        await new Promise((r) => setTimeout(r, deps.settleRetryMs ?? 1_000))
        if (!hasRecordableTurn()) return empty
        asked = await vault.commitNow()
        if (!hasRecordableTurn()) return empty
      }
      const commit = asked === 'busy' ? null : asked
      return { commit, end: commit ?? (await vault.head()) }
    })
    return { commit, end, at: new Date().toISOString() }
  }

  function leave(sessionId: string, record: boolean, ended = record): Promise<string | null> {
    let settled: Promise<string | null> = Promise.resolve(null)
    const turn = turns.get(sessionId)
    if (turn === undefined) return settled
    turns.delete(sessionId)

    const vault = turn.vault
    if (record && turns.size > 0 && deps.snapshot !== undefined) {
      if (vault !== null) {
        void track(persist(turn, () => recordNow(vault, turn))).catch(() => {})
      }
    } else if (record) {
      settling.push(turn)
    }

    if (turns.size === 0) {
      const resume = release
      release = null
      round?.stop.abort()
      if (resume !== null && round !== null) void round.done.then(resume)
      else resume?.()
      const batch = settling
      settling = []
      if (batch.length > 0 && vault !== null) {
        settled = track(settleBatch(vault, batch)).catch(() => null)
      }
    }
    planCheck()
    deps.onChange?.()
    if (ended && !turn.managed) deps.onTurnEnd?.(sessionId)
    return settled
  }

  const mayYield = (turn: Turn): boolean => !turn.managed && turn.ptyDraining !== true

  const dueAt = (turn: Turn): number =>
    Math.min(
      turn.pausedSince + turnSafetyMs,
      turn.waitingSince === null
        ? Infinity
        : Math.max(turn.waitingSince, turn.askedAt) + waitGraceMs,
    )

  function planCheck(): void {
    if (check !== null) clearTimeout(check)
    check = null
    if (closed || checking) return
    const due = Math.min(...[...turns.values()].filter(mayYield).map(dueAt))
    if (due === Infinity) return
    check = setTimeout(
      () => void checkOpenTurns(),
      Math.max(0, Math.max(due, lastCheck + syncEveryMs) - now()),
    )
  }

  async function checkOpenTurns(): Promise<void> {
    checking = true
    const startedAt = now()
    try {
      await deps.readSessions?.()
      if (closed) return
      for (const turn of [...turns.values()]) {
        if (!mayYield(turn) || now() < turn.seenAt + turnSafetyMs) continue
        log(`session ${turn.sessionId} released by the ${turnSafetyMs}ms safety cap`)
        void leave(turn.sessionId, true)
      }
      const open = [...turns.values()]
      const ready = (turn: Turn): boolean =>
        mayYield(turn) && turn.seenAt >= startedAt && dueAt(turn) <= now()
      if (open.length > 0 && open.every(ready)) await syncRound(open)
    } finally {
      checking = false
      lastCheck = now()
      planCheck()
    }
  }

  async function syncRound(open: readonly Turn[]): Promise<void> {
    const vault = open[0]!.vault
    const hold = release
    if (vault?.syncUnderHold === undefined || hold === null) return
    const sync = vault.syncUnderHold
    const members = open.map((turn): RoundMember => ({ turn, baseRead: turn.basePending }))
    const basesRead = () => Promise.allSettled(members.map((member) => member.baseRead))
    const stop = new AbortController()
    const limit = setTimeout(() => stop.abort(), turnSafetyMs)
    const done = (async () => {
      await basesRead()
      const came = await sync(hold, stop.signal)
      if (came === null) return
      await basesRead()
      await splitTurns(
        vault,
        members.map((member) => member.turn),
        came,
      )
    })()
      .catch((err: unknown) => log(`sync round failed: ${String(err)}`))
      .finally(() => {
        clearTimeout(limit)
        round = null
      })
    round = { stop, done, members }
    for (const turn of open) turn.basePending = Promise.race([done, roundAbandoned])
    await done
  }

  async function splitTurns(
    vault: TurnVault,
    open: readonly Turn[],
    { from, to }: { from: string; to: string },
  ): Promise<void> {
    const at = new Date(now()).toISOString()
    const parts: Turn[] = []
    for (const turn of open) {
      if (turn.base === null || turn.base === to) continue
      const changed = turn.base !== from
      if (changed) parts.push({ ...turn })
      turn.incoming = { base: changed ? from : (turn.incoming?.base ?? from), end: to, at }
      turn.base = to
    }
    await Promise.all(parts.map((part) => writeRecord(vault, part, from, at)))
  }

  function managedTurn(turn: Turn): ManagedTurn {
    const { sessionId } = turn
    let ending: Promise<TurnRecord> | undefined
    return {
      end(signal) {
        if (ending !== undefined) return ending
        if (turns.get(sessionId) !== turn)
          return Promise.reject(new Error(`The managed turn for ${sessionId} is no longer open.`))
        const persisted = new Promise<TurnRecord>((resolve, reject) => {
          turn.history = { signal, resolve, reject }
        })
        ending = track(
          persisted.then((record) => {
            signal?.throwIfAborted()
            deps.onTurnEnd?.(sessionId)
            return record
          }),
        )
        try {
          void leave(sessionId, true)
        } catch (error) {
          turn.history?.reject(error)
        }
        return ending
      },
      forget() {
        if (turns.get(sessionId) === turn) void leave(sessionId, false)
      },
    }
  }

  const api: TurnCoordinator = {
    begin(sessionId) {
      if (closed) return
      if (turns.has(sessionId)) return
      const vault = deps.vault()
      const wasEmpty = turns.size === 0
      if (!wasEmpty) for (const open of turns.values()) open.overlapped = true

      const turn: Turn = {
        sessionId,
        vault,
        base: null,
        finalize:
          typeof vault?.captureFinalization === 'function'
            ? vault.captureFinalization()
            : async (work) => work(),
        basePending: Promise.resolve(),
        managed: false,
        overlapped: !wasEmpty,
        pausedSince: now(),
        seenAt: now(),
        waitingSince: null,
        askedAt: -Infinity,
        incoming: undefined,
        idleSince: null,
      }
      if (vault !== null && deps.turnLogFor !== undefined) {
        const baseRead = turn
          .finalize(() => vault.head())
          .then((sha) => {
            turn.base = sha
          })
        round?.members.push({ turn, baseRead })
        turn.basePending = track(
          round === null
            ? baseRead
            : Promise.race([Promise.all([baseRead, round.done]), roundAbandoned]).then(() => {}),
        )
      }
      if (wasEmpty && vault !== null)
        release = vault.pauseSync('the assistant is working', {
          retainOnFailure: process.platform !== 'win32',
        })
      turns.set(sessionId, turn)
      turn.managed = vault?.claimManagedTurn?.(sessionId, managedTurn(turn)) ?? false
      planCheck()
      deps.onChange?.()
    },

    end(sessionId) {
      const turn = turns.get(sessionId)
      return turn?.managed || turn?.ptyDraining ? Promise.resolve(null) : leave(sessionId, true)
    },

    noteBusy(sessionId, atWork) {
      const turn = turns.get(sessionId)
      if (turn === undefined) return
      turn.idleSince = null
      if (turn.waitingSince !== null) round?.stop.abort()
      turn.waitingSince = null
      if (atWork) turn.seenAt = now()
      planCheck()
    },

    noteWaiting(sessionId) {
      api.begin(sessionId)
      const turn = turns.get(sessionId)
      if (turn === undefined) return
      turn.idleSince = null
      const at = now()
      turn.waitingSince ??= at
      turn.pausedSince = at
      turn.seenAt = at
      planCheck()
    },

    noteAsked(sessionId) {
      const turn = turns.get(sessionId)
      if (turn === undefined) return
      turn.askedAt = now()
      planCheck()
    },

    noteIdle(sessionId) {
      const turn = turns.get(sessionId)
      if (turn === undefined || turn.managed || turn.ptyDraining) return
      const at = now()
      if (turn.idleSince === null) {
        turn.idleSince = at
        return
      }
      if (at - turn.idleSince < idleConfirmMs) return
      log(`session ${sessionId} released by a confirmed idle`)
      void leave(sessionId, true)
    },

    forget(sessionId) {
      const turn = turns.get(sessionId)
      if (turn !== undefined && mayYield(turn))
        void leave(sessionId, turn.incoming !== undefined || round !== null, false)
    },

    protectPtyTurn(sessionId) {
      const turn = turns.get(sessionId)
      if (!turn || turn.managed || turn.ptyDraining) return
      turn.ptyDraining = true
      planCheck()
      return () => {
        if (turns.get(sessionId) === turn) void leave(sessionId, false)
      }
    },

    async drain() {
      closed = true
      if (check !== null) clearTimeout(check)
      let timer: ReturnType<typeof setTimeout> | undefined
      const bounded = new Promise<void>((resolve, reject) => {
        timer = setTimeout(() => {
          if (round === null)
            return reject(new Error('Agent turn history did not drain before teardown timed out.'))
          log('left while a sync round was finishing; the turns in it get no record')
          abandoned = true
          abandonRound()
          resolve()
        }, drainCapMs)
      })
      try {
        await Promise.race([
          (async () => {
            while (pending.size > 0) await Promise.allSettled([...pending])
            await writing
          })(),
          bounded,
        ])
      } finally {
        if (timer !== undefined) clearTimeout(timer)
      }
      if (finalizationFailures.size > 0)
        throw new AggregateError(
          [...finalizationFailures],
          'Could not finalize agent turn history.',
        )
    },

    get working() {
      return new Set(turns.keys())
    },
  }
  return api
}
