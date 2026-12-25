import type { PluginCtx } from '../../../../main/plugin-api'
import type { TurnLog, TurnRecord } from './turn-log'

export type TurnVault = Pick<PluginCtx, 'root' | 'pauseSync' | 'commitNow' | 'head'> &
  Partial<Pick<PluginCtx, 'captureFinalization'>> & {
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
  noteBusy(sessionId: string): void
  noteWaiting(sessionId: string): void
  resume(sessionId: string): void
  forget(sessionId: string): void
  protectPtyTurn(sessionId: string): (() => void) | undefined
  drain(): Promise<void>
  readonly working: ReadonlySet<string>
  readonly away: ReadonlySet<string>
}

const RESUME_SEEN_MS = 5_000

interface Away {
  hadTurn: boolean
  waitingSince: number | null
  idleSince: number | null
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
  safety: ReturnType<typeof setTimeout> | null
  waiting: ReturnType<typeof setTimeout> | null
  waited: TurnRecord['waited']
  idleSince: number | null
}

export function createTurnCoordinator(deps: TurnCoordinatorDeps): TurnCoordinator {
  const log = deps.log ?? ((msg: string) => console.log(`[turn] ${msg}`))
  const turnSafetyMs = deps.turnSafetyMs ?? 600_000
  const waitGraceMs = deps.waitGraceMs ?? 30_000
  const idleConfirmMs = deps.idleConfirmMs ?? 1_000
  const drainCapMs = deps.drainCapMs ?? 5_000
  const now = deps.now ?? (() => Date.now())

  const turns = new Map<string, Turn>()
  const away = new Map<string, Away>()
  let settling: Turn[] = []
  let release: (() => void) | null = null
  let writing: Promise<void> = Promise.resolve()
  const pending = new Set<Promise<unknown>>()
  const finalizationFailures = new Set<unknown>()
  let closed = false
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
    if (turn.base === null || end === null || deps.turnLogFor === undefined) return null
    const record: TurnRecord = {
      base: turn.base,
      end,
      at,
      sessionId: turn.sessionId,
      overlapped: turn.overlapped,
      ...(turn.waited === undefined ? {} : { waited: turn.waited }),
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
    if (deps.turnLogFor === undefined || turn.base === null) return null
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
    if (deps.turnLogFor === undefined || !hasRecordableTurn())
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
    if (turn.safety !== null) clearTimeout(turn.safety)
    if (turn.waiting !== null) clearTimeout(turn.waiting)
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
      release?.()
      release = null
      const batch = settling
      settling = []
      if (batch.length > 0 && vault !== null) {
        settled = track(settleBatch(vault, batch)).catch(() => null)
      }
    }
    deps.onChange?.()
    if (ended && !turn.managed) deps.onTurnEnd?.(sessionId)
    return settled
  }

  function giveBack(sessionId: string, waitingSince: number | null): void {
    away.set(sessionId, { hadTurn: true, waitingSince, idleSince: null })
    void leave(sessionId, true, false)
  }

  function endAway(sessionId: string, left: Away): Promise<string | null> {
    if (left.waitingSince !== null) {
      begin(sessionId)
      return leave(sessionId, true)
    }
    away.delete(sessionId)
    deps.onTurnEnd?.(sessionId)
    return Promise.resolve(null)
  }

  function idleConfirmed(candidate: { idleSince: number | null }): boolean {
    const at = now()
    if (candidate.idleSince !== null) return at - candidate.idleSince >= idleConfirmMs
    candidate.idleSince = at
    return false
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

  function begin(sessionId: string): void {
    if (closed) return
    if (turns.has(sessionId)) return
    const since = away.get(sessionId)?.waitingSince ?? null
    away.delete(sessionId)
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
      safety: null,
      waiting: null,
      waited:
        since === null
          ? undefined
          : {
              from: new Date(since).toISOString(),
              to: new Date(Math.max(since, now() - RESUME_SEEN_MS)).toISOString(),
            },
      idleSince: null,
    }
    if (vault !== null && deps.turnLogFor !== undefined) {
      turn.basePending = track(
        turn
          .finalize(() => vault.head())
          .then((sha) => {
            turn.base = sha
          }),
      )
    }
    if (wasEmpty && vault !== null)
      release = vault.pauseSync('the assistant is working', {
        retainOnFailure: process.platform !== 'win32',
      })
    turns.set(sessionId, turn)
    turn.managed = vault?.claimManagedTurn?.(sessionId, managedTurn(turn)) ?? false
    if (!turn.managed) {
      turn.safety = setTimeout(() => {
        log(`session ${sessionId} released by the ${turnSafetyMs}ms safety cap`)
        giveBack(sessionId, null)
      }, turnSafetyMs)
    }
    deps.onChange?.()
  }

  return {
    begin,

    end(sessionId) {
      const turn = turns.get(sessionId)
      const left = away.get(sessionId)
      if (turn === undefined && left !== undefined) return endAway(sessionId, left)
      return turn?.managed || turn?.ptyDraining ? Promise.resolve(null) : leave(sessionId, true)
    },

    noteBusy(sessionId) {
      const turn = turns.get(sessionId)
      const known = turn ?? away.get(sessionId)
      if (known !== undefined) known.idleSince = null
      if (turn === undefined || turn.waiting === null) return
      clearTimeout(turn.waiting)
      turn.waiting = null
    },

    noteWaiting(sessionId) {
      if (closed) return
      const turn = turns.get(sessionId)
      if (turn === undefined) {
        const left = away.get(sessionId)
        away.set(sessionId, {
          hadTurn: left?.hadTurn ?? false,
          waitingSince: left?.waitingSince ?? now(),
          idleSince: null,
        })
        return
      }
      if (turn.managed || turn.ptyDraining) return
      turn.idleSince = null
      turn.waiting ??= setTimeout(() => {
        log(`session ${sessionId} gave sync back after waiting ${waitGraceMs}ms for an answer`)
        giveBack(sessionId, now())
      }, waitGraceMs)
    },

    resume(sessionId) {
      if ((away.get(sessionId)?.waitingSince ?? null) !== null) begin(sessionId)
    },

    noteIdle(sessionId) {
      const turn = turns.get(sessionId)
      if (turn === undefined) {
        const left = away.get(sessionId)
        if (left === undefined || !idleConfirmed(left)) return
        if (left.hadTurn) void endAway(sessionId, left)
        else away.delete(sessionId)
        return
      }
      if (turn.managed || turn.ptyDraining || !idleConfirmed(turn)) return
      log(`session ${sessionId} released by a confirmed idle`)
      void leave(sessionId, true)
    },

    forget(sessionId) {
      away.delete(sessionId)
      const turn = turns.get(sessionId)
      if (!turn?.managed && !turn?.ptyDraining) void leave(sessionId, false)
    },

    protectPtyTurn(sessionId) {
      const turn = turns.get(sessionId)
      if (!turn || turn.managed || turn.ptyDraining) return
      turn.ptyDraining = true
      if (turn.safety !== null) clearTimeout(turn.safety)
      turn.safety = null
      return () => {
        if (turns.get(sessionId) === turn) void leave(sessionId, false)
      }
    },

    async drain() {
      closed = true
      away.clear()
      let timer: ReturnType<typeof setTimeout> | undefined
      const bounded = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('Agent turn history did not drain before teardown timed out.')),
          drainCapMs,
        )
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

    get away() {
      return new Set(away.keys())
    },
  }
}
