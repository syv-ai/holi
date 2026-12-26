import type { PluginCtx } from '../../../../main/plugin-api'
import type { TurnLog, TurnRecord } from './turn-log'

export type TurnVault = Pick<PluginCtx, 'root' | 'pauseSync' | 'commitNow' | 'head'> &
  Partial<Pick<PluginCtx, 'captureFinalization'>> & {
    claimManagedTurn?(id: string, turn: ManagedTurn): boolean
  }

type TurnSettlement = 'recorded' | 'late' | 'failed'

export interface ManagedTurn {
  end(signal?: AbortSignal): Promise<TurnRecord>
  settle(until: Promise<unknown>): Promise<TurnSettlement>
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
        settle: (until) => {
          unregister()
          return turn.settle(until)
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
  teardownIgnores?: true
  told?: true
  recording?: AbortController
  writing?: true
  tookOver?: true
  continued?: true
  peer?: Turn
  history?: {
    signal?: AbortSignal
    resolve(record: TurnRecord): void
    reject(error: unknown): void
  }
  overlapped: boolean
  safety: ReturnType<typeof setTimeout> | null
  idleSince: number | null
}

export function createTurnCoordinator(deps: TurnCoordinatorDeps): TurnCoordinator {
  const log = deps.log ?? ((msg: string) => console.log(`[turn] ${msg}`))
  const turnSafetyMs = deps.turnSafetyMs ?? 600_000
  const idleConfirmMs = deps.idleConfirmMs ?? 1_000
  const drainCapMs = deps.drainCapMs ?? 5_000
  const now = deps.now ?? (() => Date.now())

  const turns = new Map<string, Turn>()
  let settling: Turn[] = []
  let release: (() => void) | null = null
  let writing: Promise<void> = Promise.resolve()
  const pending = new Map<Promise<unknown>, readonly Turn[]>()
  const finalizationFailures: { error: unknown; owners: readonly Turn[] }[] = []
  const unrecorded = new Set<Turn>()
  const snapshots = new Set<Promise<string | null | undefined>>()
  let closed = false
  function track<T>(promise: Promise<T>, owners: readonly Turn[]): Promise<T> {
    pending.set(promise, owners)
    void promise.then(
      () => pending.delete(promise),
      (error: unknown) => {
        finalizationFailures.push({ error, owners })
        pending.delete(promise)
      },
    )
    return promise
  }
  const holdsTeardown = (owners: readonly Turn[]): boolean =>
    owners.some((turn) => !turn.teardownIgnores)
  const teardownWaitsFor = (): Promise<unknown>[] =>
    [...pending].flatMap(([promise, owners]) => (holdsTeardown(owners) ? [promise] : []))

  function takeSnapshot(root: string): Promise<string | null | undefined> {
    if (closed || deps.snapshot === undefined) return Promise.resolve(undefined)
    let operation: Promise<string | null>
    try {
      operation = deps.snapshot(root)
    } catch (error) {
      return Promise.reject(error)
    }
    let tracked: Promise<string | null | undefined>
    tracked = Promise.resolve(operation).finally(() => snapshots.delete(tracked))
    snapshots.add(tracked)
    return tracked
  }

  function tellEnded(turn: Turn): void {
    if (turn.told) return
    turn.told = true
    try {
      deps.onTurnEnd?.(turn.sessionId)
    } catch (error) {
      log(`turn end listener failed for ${turn.sessionId}: ${String(error)}`)
    }
  }

  async function readBase(
    vault: TurnVault,
    turn: Turn,
    continues: Turn | undefined,
    besideUnrecorded: boolean,
  ): Promise<void> {
    if (continues !== undefined) await continues.basePending
    const head = continues !== undefined && !besideUnrecorded ? continues.base : await vault.head()
    turn.base = continues === undefined ? head : continues.base
    turn.overlapped ||= continues?.overlapped ?? false
    if (
      !besideUnrecorded ||
      closed ||
      (!turn.continued && (turn.recording?.signal.aborted || turn.history?.signal?.aborted))
    )
      return
    const tree = await takeSnapshot(vault.root).catch(() => null)
    if (head === null || tree !== head) turn.overlapped = true
  }

  async function writeRecord(
    vault: TurnVault,
    turn: Turn,
    end: string | null,
    at: string,
  ): Promise<TurnRecord | null> {
    if (turn.base === null || end === null || deps.turnLogFor === undefined) return null
    const { peer } = turn
    if (peer !== undefined) {
      await Promise.allSettled([peer.basePending])
      if (peer.overlapped || peer.base !== end) turn.overlapped = true
    }
    const record: TurnRecord = {
      base: turn.base,
      end,
      at,
      sessionId: turn.sessionId,
      overlapped: turn.overlapped,
    }
    const turnLog = deps.turnLogFor(vault.root)
    const next = writing.then(() => {
      turn.history?.signal?.throwIfAborted()
      turn.writing = true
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
    const snapshot = await takeSnapshot(vault.root)
    if (closed) return null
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
          [turn],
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

  function leave(sessionId: string, record: boolean): Promise<string | null> {
    let settled: Promise<string | null> = Promise.resolve(null)
    const turn = turns.get(sessionId)
    if (turn === undefined) return settled
    if (turn.safety !== null) clearTimeout(turn.safety)
    turns.delete(sessionId)

    const vault = turn.vault
    if (record && turns.size > 0 && deps.snapshot !== undefined) {
      if (vault !== null) {
        void track(
          persist(turn, () => recordNow(vault, turn)),
          [turn],
        ).catch(() => {})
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
        settled = track(settleBatch(vault, batch), batch).catch(() => null)
      }
    }
    deps.onChange?.()
    if (record && !turn.managed) deps.onTurnEnd?.(sessionId)
    return settled
  }

  function managedTurn(turn: Turn): ManagedTurn {
    const { sessionId } = turn
    let ending: Promise<TurnRecord> | undefined
    const handle: ManagedTurn = {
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
            tellEnded(turn)
            return record
          }),
          [turn],
        )
        try {
          void leave(sessionId, true)
        } catch (error) {
          turn.history?.reject(error)
        }
        return ending
      },
      async settle(until) {
        turn.teardownIgnores = true
        const abandon = new AbortController()
        turn.recording = abandon
        unrecorded.add(turn)
        const recording = handle.end(abandon.signal).then(
          (): TurnSettlement => {
            delete turn.recording
            unrecorded.delete(turn)
            return 'recorded'
          },
          (): TurnSettlement => {
            delete turn.recording
            return 'failed'
          },
        )
        const settlement = await Promise.race([recording, until.then((): TurnSettlement => 'late')])
        tellEnded(turn)
        return settlement
      },
      forget() {
        if (turns.get(sessionId) !== turn) return
        if (turn.tookOver) {
          turn.told = true
          void handle.settle(new Promise(() => {}))
        } else void leave(sessionId, false)
      },
    }
    return handle
  }

  return {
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
        safety: null,
        idleSince: null,
      }
      if (vault !== null && deps.turnLogFor !== undefined) {
        const continues = [...unrecorded].find(
          (t) => t.sessionId === sessionId && t.recording && !t.writing,
        )
        if (continues !== undefined) {
          unrecorded.delete(continues)
          continues.continued = true
          continues.recording?.abort()
          turn.tookOver = true
          turn.overlapped ||= continues.overlapped
          turn.peer = continues.peer
        }
        const others = [...unrecorded].filter((t) => t.sessionId !== sessionId)
        for (const other of others) other.peer ??= turn
        for (const earlier of unrecorded) if (!earlier.recording) unrecorded.delete(earlier)
        turn.basePending = track(
          turn.finalize(() => readBase(vault, turn, continues, others.length > 0)),
          [turn],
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
          void leave(sessionId, true)
        }, turnSafetyMs)
      }
      deps.onChange?.()
    },

    end(sessionId) {
      const turn = turns.get(sessionId)
      return turn?.managed || turn?.ptyDraining ? Promise.resolve(null) : leave(sessionId, true)
    },

    noteBusy(sessionId) {
      const turn = turns.get(sessionId)
      if (turn !== undefined) turn.idleSince = null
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
      for (const turn of unrecorded) turn.recording?.abort()
      let timer: ReturnType<typeof setTimeout> | undefined
      const capped = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('Agent turn history did not drain before teardown timed out.')),
          drainCapMs,
        )
      })
      try {
        await Promise.race([
          (async () => {
            for (let waits = teardownWaitsFor(); waits.length > 0; waits = teardownWaitsFor())
              await Promise.allSettled(waits)
          })(),
          capped,
        ])
      } finally {
        if (timer !== undefined) clearTimeout(timer)
      }
      while (snapshots.size > 0) await Promise.allSettled([...snapshots])
      const failures = new Set(
        finalizationFailures.flatMap(({ error, owners }) => (holdsTeardown(owners) ? [error] : [])),
      )
      if (failures.size > 0)
        throw new AggregateError([...failures], 'Could not finalize agent turn history.')
      await writing
    },

    get working() {
      return new Set(turns.keys())
    },
  }
}
