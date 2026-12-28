import { randomUUID } from 'node:crypto'
import { runGit, type MergeTurns, type PluginCtx } from '../../../../main/plugin-api'
import type { TurnLog, TurnRecord } from './turn-log'

export type TurnVault = Pick<PluginCtx, 'root' | 'pauseSync' | 'commitNow' | 'head'> &
  Partial<Pick<PluginCtx, 'captureFinalization' | 'syncUnderHold'>> & {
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
  mergeIdentity?: (
    merge?: string,
  ) => Promise<{ resolver: string | undefined; name: (session: string) => string }>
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
  logicalTurnId: string
  vault: TurnVault | null
  base: string | null
  finalize: ReturnType<PluginCtx['captureFinalization']>
  basePending: Promise<void>
  finished: AbortController
  prior: { from: string; to: string }[]
  startTree?: string
  pausedTree?: string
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
  pausedSince: number
  seenAt: number
  waitingSince: number | null
  askedAt: number
  incoming: TurnRecord['incoming']
  idleSince: number | null
}

interface RoundMember {
  turn: Turn
  successor?: Turn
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
  const safetyReleased = new Set<string>()
  let settling: Turn[] = []
  let release: (() => void) | null = null
  let writing: Promise<void> = Promise.resolve()
  const pending = new Map<Promise<unknown>, readonly Turn[]>()
  const finalizationFailures: { error: unknown; owners: readonly Turn[] }[] = []
  const unrecorded = new Set<Turn>()
  const snapshots = new Set<Promise<string | null | undefined>>()
  let closed = false
  let check: ReturnType<typeof setTimeout> | null = null
  let checking = false
  let lastCheck = -Infinity
  let round: { stop: AbortController; done: Promise<void>; members: RoundMember[] } | null = null
  let abandoned = false
  let abandonRound: () => void = () => {}
  const roundAbandoned = new Promise<void>((resolve) => (abandonRound = resolve))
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
    if (abandoned || deps.snapshot === undefined) return Promise.resolve(undefined)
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
    previous: Turn | undefined,
  ): Promise<void> {
    if (continues !== undefined) await continues.basePending
    const head = continues !== undefined && !besideUnrecorded ? continues.base : await vault.head()
    turn.base = continues === undefined ? head : continues.base
    if (deps.mergeIdentity && !continues) {
      const tree = await takeSnapshot(vault.root)
      if (tree) {
        turn.startTree = tree
        if (previous && !previous.finished.signal.aborted) previous.pausedTree = tree
        if (
          turn.overlapped ||
          (await runGit(vault.root, ['rev-parse', '--quiet', '--verify', 'MERGE_HEAD']).catch(
            () => '',
          ))
        )
          turn.base = tree
      }
    }
    turn.incoming = continues?.incoming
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
    splitFrom?: Turn,
  ): Promise<TurnRecord | null> {
    if (abandoned || turn.base === null || end === null || deps.turnLogFor === undefined)
      return null
    const { peer } = turn
    if (peer !== undefined) {
      await Promise.allSettled([
        round?.members.find((member) => member.turn === peer)?.baseRead ?? peer.basePending,
      ])
      if (abandoned) return null
      if (peer.overlapped || peer.base !== end) turn.overlapped = true
    }
    const record: TurnRecord = {
      base: turn.base,
      end,
      at,
      sessionId: turn.sessionId,
      logicalTurnId: turn.logicalTurnId,
      overlapped: turn.overlapped,
      ...(turn.incoming === undefined ? {} : { incoming: turn.incoming }),
    }
    const turnLog = deps.turnLogFor(vault.root)
    const next = writing.then(() => {
      if (!splitFrom?.continued) turn.history?.signal?.throwIfAborted()
      turn.writing = true
      const unfinished = [...turns.values(), ...settling, ...Array.from(pending.values()).flat()]
      const split = unfinished.filter(
        (owner) => owner.incoming && owner.logicalTurnId !== turn.logicalTurnId,
      )
      if (split.length === 0) return turnLog.append(record)
      return turnLog.append(record, new Set(split.map((owner) => owner.logicalTurnId)))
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
    const snapshot = await takeSnapshot(vault.root)
    if (abandoned || (closed && turn.teardownIgnores)) return null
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
    if (abandoned || deps.turnLogFor === undefined || !hasRecordableTurn())
      return { ...empty, at: new Date().toISOString() }

    const { commit, end } = await batch[0]!.finalize(async () => {
      if (!hasRecordableTurn()) return empty
      let asked = await vault.commitNow('turn')
      if (!hasRecordableTurn()) return empty
      if (asked === 'busy') {
        await new Promise((r) => setTimeout(r, deps.settleRetryMs ?? 1_000))
        if (!hasRecordableTurn()) return empty
        asked = await vault.commitNow('turn')
        if (!hasRecordableTurn()) return empty
      }
      const commit = asked === 'busy' ? null : asked
      const tree = commit === null && deps.mergeIdentity ? await takeSnapshot(vault.root) : null
      return { commit, end: commit ?? tree ?? (await vault.head()) }
    })
    return { commit, end, at: new Date().toISOString() }
  }

  function leave(sessionId: string, record: boolean, ended = record): Promise<string | null> {
    let settled: Promise<string | null> = Promise.resolve(null)
    const turn = turns.get(sessionId)
    if (turn === undefined) return settled
    const latest = [...turns.values()].at(-1) === turn
    turns.delete(sessionId)
    const previous = [...turns.values()].at(-1)
    if (deps.mergeIdentity && latest && previous && turn.vault) {
      const tree = takeSnapshot(turn.vault.root)
      ownership = Promise.all([ownership, tree, turn.basePending, previous.basePending])
        .then(([, end]) => {
          if (!end || !previous.startTree || !previous.pausedTree) return
          if (previous.startTree !== previous.pausedTree)
            previous.prior.push({ from: previous.startTree, to: previous.pausedTree })
          previous.startTree = end
          delete previous.pausedTree
        })
        .catch((err) => log(String(err)))
    }
    turn.finished.abort()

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
      const resume = release
      release = null
      round?.stop.abort()
      if (resume !== null && round !== null) void round.done.then(resume)
      else resume?.()
      const batch = settling
      settling = []
      if (batch.length > 0 && vault !== null) {
        settled = track(settleBatch(vault, batch), batch).catch(() => null)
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
        safetyReleased.add(turn.sessionId)
        void leave(turn.sessionId, true, false)
      }
      const open = [...turns.values()]
      const ready = (turn: Turn): boolean =>
        mayYield(turn) && turn.seenAt >= startedAt && dueAt(turn) <= now()
      if (!round && open.length > 0 && open.every(ready)) await syncRound(open)
    } finally {
      checking = false
      lastCheck = now()
      planCheck()
    }
  }

  async function syncRound(
    open: readonly Turn[],
    move?: Parameters<MergeTurns['move']>[0],
  ): Promise<void> {
    const vault = open[0]!.vault
    const hold = release
    if (!vault) return
    const sync = vault.syncUnderHold
    const execute = move ?? (sync && hold ? () => sync(hold, stop.signal) : null)
    if (!execute) return
    const members = open.map((turn): RoundMember => ({ turn, baseRead: turn.basePending }))
    const basesRead = () => Promise.allSettled(members.map((member) => member.baseRead))
    const stop = new AbortController()
    const limit = setTimeout(() => stop.abort(), turnSafetyMs)
    const done = (async () => {
      await basesRead()
      const came = await execute()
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
    const parts: Promise<TurnRecord | null>[] = []
    for (const turn of open) {
      if (turn.base === null || turn.base === to) continue
      if (turn.startTree) {
        const end = turn.pausedTree ?? from
        if (turn.startTree !== end) turn.prior.push({ from: turn.startTree, to: end })
        if (turn.pausedTree) turn.pausedTree = to
        turn.startTree = to
      }
      const changed = turn.base !== from
      if (changed) parts.push(writeRecord(vault, { ...turn }, from, at, turn))
      turn.incoming = { base: changed ? from : (turn.incoming?.base ?? from), end: to, at }
      turn.base = to
    }
    await Promise.all(parts)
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

  let ownership = Promise.resolve()
  const mergeTurns: MergeTurns = {
    async blocker(paths, merge, abandon) {
      const identity = await deps.mergeIdentity!(merge)
      const blocker = (turn: Turn, path: string) => ({
        path,
        turn: turn.logicalTurnId,
        session: turn.sessionId,
        name: identity.name(turn.sessionId),
      })
      const resolver = identity.resolver && turns.get(identity.resolver)
      if (resolver) return abandon ? blocker(resolver, '') : null
      if (!round) await ownership
      const vault = deps.vault()
      if (!vault || !turns.size) return null
      const open = [...turns.values()]
      await Promise.all(
        open.map(
          (turn) => round?.members.find((m) => m.turn === turn)?.baseRead ?? turn.basePending,
        ),
      )
      const tree = await takeSnapshot(vault.root)
      if (!tree) throw new Error('Could not check which files the agents changed.')
      for (const turn of open) {
        if (turn.finished.signal.aborted) continue
        const from = turn.startTree ?? turn.base
        if (!from) throw new Error('Could not read the start of the active turn.')
        for (const range of [...turn.prior, { from, to: turn.pausedTree ?? tree }]) {
          if (range.from === range.to) continue
          const diff = await runGit(vault.root, [
            'diff',
            '--no-renames',
            '--name-status',
            '-z',
            range.from,
            range.to,
            '--',
          ])
          const changed = new Set(diff.split('\0').filter((_, i) => i % 2 === 1))
          const path = paths.find((path) => changed.has(path))
          if (path && !turn.finished.signal.aborted) return blocker(turn, path)
        }
      }
      return null
    },
    async wait(id) {
      const turn = [...turns.values()].find((t) => t.logicalTurnId === id)
      if (turn)
        await new Promise<void>((resolve) =>
          turn.finished.signal.addEventListener('abort', () => resolve(), { once: true }),
        )
    },
    async move(work) {
      if (round) await round.done
      if (!turns.size) {
        await work()
        return
      }
      let failure: unknown
      await syncRound([...turns.values()], async () => {
        try {
          return await work()
        } catch (error) {
          failure = error
          return null
        }
      })
      if (failure) throw failure
    },
  }

  const api: TurnCoordinator = {
    begin(sessionId) {
      if (closed) return
      if (turns.has(sessionId)) return
      safetyReleased.delete(sessionId)
      const vault = deps.vault()
      const wasEmpty = turns.size === 0
      if (!wasEmpty) for (const open of turns.values()) open.overlapped = true

      const turn: Turn = {
        sessionId,
        logicalTurnId: randomUUID(),
        vault,
        base: null,
        finalize:
          typeof vault?.captureFinalization === 'function'
            ? vault.captureFinalization()
            : async (work) => work(),
        basePending: Promise.resolve(),
        finished: new AbortController(),
        prior: [],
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
        const continues = [...unrecorded].find(
          (t) => t.sessionId === sessionId && t.recording && !t.writing,
        )
        if (continues !== undefined) {
          unrecorded.delete(continues)
          continues.continued = true
          continues.recording?.abort()
          turn.tookOver = true
          turn.logicalTurnId = continues.logicalTurnId
          turn.overlapped ||= continues.overlapped
          turn.peer = continues.peer
        }
        const others = [...unrecorded].filter((t) => t.sessionId !== sessionId)
        for (const other of others) other.peer ??= turn
        for (const earlier of unrecorded) if (!earlier.recording) unrecorded.delete(earlier)
        const previous = [...turns.values()].at(-1)
        const baseRead = turn.finalize(() =>
          readBase(vault, turn, continues, others.length > 0, previous),
        )
        const inherited =
          continues &&
          round?.members.find((member) => (member.successor ?? member.turn) === continues)
        if (inherited) inherited.successor = turn
        else round?.members.push({ turn, baseRead })
        turn.basePending = track(
          round === null
            ? baseRead
            : Promise.race([Promise.all([baseRead, round.done]), roundAbandoned]).then(() => {}),
          [turn],
        )
      }
      turns.set(sessionId, turn)
      if (wasEmpty && vault !== null)
        release = vault.pauseSync('the assistant is working', {
          ...(deps.mergeIdentity ? { mergeTurns } : {}),
          retainOnFailure: process.platform !== 'win32',
        })
      turn.managed = vault?.claimManagedTurn?.(sessionId, managedTurn(turn)) ?? false
      planCheck()
      deps.onChange?.()
    },

    end(sessionId) {
      const turn = turns.get(sessionId)
      if (turn?.managed || turn?.ptyDraining) return Promise.resolve(null)
      if (turn !== undefined) return leave(sessionId, true)
      if (!safetyReleased.delete(sessionId)) return Promise.resolve(null)
      deps.onTurnEnd?.(sessionId)
      return Promise.resolve(null)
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
      for (const turn of turns.values()) turn.finished.abort()
      for (const turn of unrecorded) turn.recording?.abort()
      if (check !== null) clearTimeout(check)
      let timer: ReturnType<typeof setTimeout> | undefined
      const capped = new Promise<void>((resolve, reject) => {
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
  return api
}
