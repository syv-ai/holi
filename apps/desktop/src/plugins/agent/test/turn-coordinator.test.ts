import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createManagedTurnBrackets,
  createTurnCoordinator,
  type TurnCoordinatorDeps,
  type TurnVault,
} from '../main/host/turn-coordinator'
import { openTurnLog, type TurnLog, type TurnRecord } from '../main/host/turn-log'

import { runGit, type MergeTurns } from '../../../main/plugin-api'
import { worktreeEnd } from '../main/host/worktree-end'

it('waits for the editing turn and excludes incoming files from its peer', async () => {
  const root = await mkdtemp(join(tmpdir(), 'holi-overlap-'))
  try {
    const git = (...args: string[]) => runGit(root, args)
    await git('init', '-q')
    await git('config', 'user.name', 'Ada')
    await git('config', 'user.email', 'ada@example.org')
    await writeFile(join(root, 'plan.md'), 'original')
    await git('add', '.')
    await git('commit', '-qm', 'base')
    let gate!: MergeTurns
    const log = openTurnLog(root)
    const coordinator = createTurnCoordinator({
      vault: () => ({
        root,
        head: () => git('rev-parse', 'HEAD'),
        pauseSync: (_, options) => {
          gate = options!.mergeTurns!
          return () => {}
        },
        commitNow: async () => null,
      }),
      turnLogFor: () => log,
      snapshot: worktreeEnd,
      mergeIdentity: async () => ({
        resolver: 'solver',
        name: (session: string) => session.toUpperCase(),
      }),
    })
    coordinator.begin('other')
    expect(await gate.blocker(['plan.md'])).toBeNull()
    coordinator.begin('writer')
    expect(await gate.blocker(['plan.md'])).toBeNull()
    await writeFile(join(root, 'plan.md'), 'new plan')
    const busy = await gate.blocker(['plan.md'])
    expect(busy).toMatchObject({ name: 'WRITER', path: 'plan.md', session: 'writer' })
    const ready = gate.wait(busy!.turn)
    await coordinator.end('writer')
    await ready
    expect(await gate.blocker(['plan.md'])).toBeNull()
    coordinator.begin('peer')
    await coordinator.end('other')
    expect(await gate.blocker(['plan.md'])).toBeNull()
    await writeFile(join(root, 'peer.md'), 'local')
    await git('add', '.')
    await git('commit', '-qm', 'local')
    const from = await git('rev-parse', 'HEAD')
    await gate.move(async () => {
      await writeFile(join(root, 'plan.md'), '<<<<<<< HEAD')
      return { from, to: (await worktreeEnd(root))! }
    })
    expect(await gate.blocker(['plan.md'], 'merge')).toBeNull()
    coordinator.begin('solver')
    expect(await gate.blocker(['plan.md'], 'merge', true)).toMatchObject({ session: 'solver' })
    await coordinator.end('solver')
    await coordinator.end('peer')
    await coordinator.drain()
    const parts = (await log.list()).filter((p) => p.sessionId === 'peer')
    expect(parts.some((p) => p.incoming?.base === from)).toBe(true)
    for (const part of parts)
      expect(await git('diff', '--name-only', part.base, part.end, '--', 'plan.md')).toBe('')
  } finally {
    await rm(root, { force: true, recursive: true })
  }
})

const VAULT = 'owner/repo'

describe('telling a turn ended', () => {
  const ctx: TurnVault = {
    root: '/work',
    head: () => Promise.resolve('sha'),
    commitNow: () => Promise.resolve(null),
    pauseSync: () => () => {},
    captureFinalization: () => async (work) => work(),
  }

  it('says so on Stop and on a confirmed idle, and not for a session that died', () => {
    let clock = 0
    const ended: string[] = []
    const coordinator = createTurnCoordinator({
      vault: () => ctx,
      log: () => {},
      now: () => clock,
      idleConfirmMs: 1_000,
      onTurnEnd: (id) => ended.push(id),
    })
    coordinator.begin('a')
    coordinator.end('a')
    coordinator.begin('b')
    coordinator.noteIdle('b')
    clock = 1_500
    coordinator.noteIdle('b')
    coordinator.begin('c')
    coordinator.forget('c')
    coordinator.end('d')
    expect(ended).toEqual(['a', 'b'])
  })
})

const settle = () => new Promise((r) => setTimeout(r, 10))

function rig(
  opts: {
    commitNow?: () => Promise<string | null | 'busy'>
    snapshot?: () => Promise<string | null>
    turnSafetyMs?: number
    idleConfirmMs?: number
    drainCapMs?: number
    withLog?: boolean
  } = {},
) {
  let activeRemote: string | null = VAULT
  let head: string | null = 'base-sha'
  let clock = 0
  const startedAt = Date.now()
  const pauses: string[] = []
  let resumes = 0
  const appended: TurnRecord[] = []

  const left = () => Promise.reject(new Error(`${VAULT} is not open`))
  const ctx: TurnVault = {
    root: '/work',
    head: () => (activeRemote === VAULT ? Promise.resolve(head) : left()),
    commitNow: () =>
      activeRemote === VAULT ? (opts.commitNow ?? (() => Promise.resolve('end-sha')))() : left(),
    captureFinalization: () => async (work) => work(),
    pauseSync: (reason) => {
      pauses.push(reason)
      return () => {
        resumes += 1
      }
    },
  }
  const vault = (): TurnVault | null => (activeRemote === null ? null : ctx)

  const coordinator = createTurnCoordinator({
    vault,
    log: () => {},
    now: () => clock + (vi.isFakeTimers() ? Date.now() - startedAt : 0),
    settleRetryMs: 0,
    ...(opts.drainCapMs === undefined ? {} : { drainCapMs: opts.drainCapMs }),
    ...(opts.snapshot === undefined ? {} : { snapshot: opts.snapshot }),
    ...(opts.turnSafetyMs === undefined ? {} : { turnSafetyMs: opts.turnSafetyMs }),
    ...(opts.idleConfirmMs === undefined ? {} : { idleConfirmMs: opts.idleConfirmMs }),
    ...(opts.withLog === false
      ? {}
      : {
          turnLogFor: () => ({
            list: () => Promise.resolve(appended),
            append: async (r: TurnRecord) => {
              appended.unshift(r)
            },
          }),
        }),
  })

  return {
    coordinator,
    appended,
    pauses: () => pauses,
    resumes: () => resumes,
    tick: (ms: number) => (clock += ms),
    setActive: (r: string | null) => (activeRemote = r),
    setHead: (s: string | null) => (head = s),
  }
}

describe('the working set', () => {
  it('does not report the safety cap as Stop, but reports a later real Stop', async () => {
    vi.useFakeTimers()
    const ended: string[] = []
    const coordinator = createTurnCoordinator({
      vault: () => null,
      turnSafetyMs: 20,
      readSessions: async () => {},
      onTurnEnd: (id) => ended.push(id),
      log: () => {},
    })
    coordinator.begin('claude-run')
    await vi.advanceTimersByTimeAsync(21)
    expect(ended).toEqual([])
    await coordinator.end('claude-run')
    expect(ended).toEqual(['claude-run'])
    await coordinator.drain()
    vi.useRealTimers()
  })
  it('reports a bounded failure when admitted turn persistence stalls', async () => {
    const r = rig({ commitNow: () => new Promise(() => {}), drainCapMs: 10 })
    r.coordinator.begin('a')
    void r.coordinator.end('a')
    await expect(r.coordinator.drain()).rejects.toThrow('did not drain before teardown timed out')
  })
  it('closes turn admission while joining the base captured by an open turn', async () => {
    let capture!: (sha: string) => void
    let captured = false
    const base = new Promise<string>((resolve) => (capture = resolve))
    const appended: TurnRecord[] = []
    const vault: TurnVault = {
      root: '/captured-vault',
      head: async () => {
        captured = true
        return base
      },
      commitNow: async () => 'settled',
      pauseSync: () => () => {},
    }
    const coordinator = createTurnCoordinator({
      vault: () => vault,
      turnLogFor: () => ({
        list: async () => appended,
        append: async (r) => void appended.push(r),
      }),
      log: () => {},
    })
    coordinator.begin('owned')
    const ending = coordinator.end('owned')
    const draining = coordinator.drain()
    coordinator.begin('late')
    expect(coordinator.working.size).toBe(0)
    let finished = false
    void draining.then(() => (finished = true))
    await settle()
    expect(finished).toBe(false)
    capture('base')
    await Promise.all([ending, draining])
    expect(captured).toBe(true)
    expect(appended).toEqual([expect.objectContaining({ sessionId: 'owned', base: 'base' })])
  })

  it('drains turn records before teardown reports success', async () => {
    let finish!: (sha: string) => void
    const r = rig({ commitNow: () => new Promise<string>((resolve) => (finish = resolve)) })
    r.coordinator.begin('a')
    const ending = r.coordinator.end('a')
    let drained = false
    const draining = r.coordinator.drain().then(() => {
      drained = true
    })
    await settle()
    expect(drained).toBe(false)
    finish('settled-sha')
    await ending
    await draining
    expect(drained).toBe(true)
    expect(r.appended).toEqual([expect.objectContaining({ sessionId: 'a', end: 'settled-sha' })])
  })

  it('pauses on the first session in and resumes on the last one out', async () => {
    const r = rig()
    r.coordinator.begin('a')
    r.coordinator.begin('b')
    expect(r.pauses()).toEqual(['the assistant is working'])
    expect([...r.coordinator.working]).toEqual(['a', 'b'])

    r.coordinator.end('a')
    expect(r.resumes()).toBe(0)
    expect([...r.coordinator.working]).toEqual(['b'])

    r.coordinator.end('b')
    expect(r.resumes()).toBe(1)
    expect(r.coordinator.working.size).toBe(0)
    await settle()
    expect(r.pauses()).toHaveLength(1)
  })

  it('gives two overlapping turns one settle commit and tells them so', async () => {
    const r = rig()
    r.coordinator.begin('a')
    r.coordinator.begin('b')
    r.coordinator.end('a')
    r.coordinator.end('b')
    await settle()

    expect(r.appended).toHaveLength(2)
    const byId = Object.fromEntries(r.appended.map((rec) => [rec.sessionId, rec]))
    expect(byId['a']).toMatchObject({ base: 'base-sha', end: 'end-sha', overlapped: true })
    expect(byId['b']).toMatchObject({ base: 'base-sha', end: 'end-sha', overlapped: true })
  })

  it('records a turn that ends under another one at once, against the working tree', async () => {
    const r = rig({ snapshot: () => Promise.resolve('tree-a') })
    r.coordinator.begin('a')
    r.coordinator.begin('b')
    r.coordinator.end('a')
    await settle()
    expect(r.resumes()).toBe(0)
    expect(r.appended).toEqual([expect.objectContaining({ sessionId: 'a', end: 'tree-a' })])

    r.coordinator.end('b')
    await settle()
    expect(r.appended.map((rec) => [rec.sessionId, rec.end])).toEqual([
      ['b', 'end-sha'],
      ['a', 'tree-a'],
    ])
  })

  it("answers the last turn out's Stop with the settle commit, and no other", async () => {
    const r = rig({ snapshot: () => Promise.resolve('tree-a') })
    r.coordinator.begin('a')
    r.coordinator.begin('b')
    await expect(r.coordinator.end('a')).resolves.toBeNull()
    await expect(r.coordinator.end('b')).resolves.toBe('end-sha')
    await expect(r.coordinator.end('ghost')).resolves.toBeNull()

    const clean = rig({ commitNow: () => Promise.resolve(null) })
    clean.coordinator.begin('a')
    await expect(clean.coordinator.end('a')).resolves.toBeNull()
    expect(clean.appended).toEqual([expect.objectContaining({ end: 'base-sha' })])
  })

  it('ends such a turn at HEAD when the snapshot fails', async () => {
    const r = rig({ snapshot: () => Promise.resolve(null) })
    r.coordinator.begin('a')
    r.coordinator.begin('b')
    r.coordinator.end('a')
    await settle()
    expect(r.appended).toEqual([expect.objectContaining({ sessionId: 'a', end: 'base-sha' })])
  })

  it('does not mark two sequential turns as overlapping', async () => {
    const r = rig()
    r.coordinator.begin('a')
    r.coordinator.end('a')
    await settle()
    r.coordinator.begin('b')
    r.coordinator.end('b')
    await settle()

    expect(r.appended.map((rec) => rec.overlapped)).toEqual([false, false])
    expect(r.resumes()).toBe(2)
  })

  it('ignores a second begin for a session already mid-turn', () => {
    const r = rig()
    r.coordinator.begin('a')
    r.coordinator.begin('a')
    expect(r.pauses()).toHaveLength(1)
    r.coordinator.end('a')
    expect(r.resumes()).toBe(1)
  })

  it('ignores an end for a session that was not in the set', () => {
    const r = rig()
    r.coordinator.end('ghost')
    expect(r.resumes()).toBe(0)
    expect(r.pauses()).toEqual([])
  })
})

it('gives each managed turn its own receipt in the final flush', async () => {
  const managed = createManagedTurnBrackets()
  const firstFailure = new Error('first turn log append failed')
  let allowWrite!: () => void
  let enterWrite!: () => void
  const writing = new Promise<void>((resolve) => (enterWrite = resolve))
  const writeGate = new Promise<void>((resolve) => (allowWrite = resolve))
  const commitNow = vi.fn(async () => 'settled')
  const onTurnEnd = vi.fn()
  const append = vi.fn(async (record: TurnRecord) => {
    if (record.sessionId === 'first') throw firstFailure
    enterWrite()
    await writeGate
  })
  const coordinator = createTurnCoordinator({
    vault: () => ({
      root: '/work',
      head: async () => 'base',
      commitNow,
      pauseSync: () => () => {},
      claimManagedTurn: managed.claimManagedTurn,
    }),
    turnLogFor: () => ({ list: async () => [], append }),
    onTurnEnd,
    log: () => {},
  })
  const begin = (id: string) => managed.begin(id, (id, edge) => coordinator[edge](id))
  const first = begin('first')
  const second = begin('second')
  const failed = expect(first.end()).rejects.toBe(firstFailure)
  expect(commitNow).not.toHaveBeenCalled()
  const receipt = second.end()
  const settled = vi.fn()
  void receipt.then(settled, settled)
  await writing
  try {
    await failed
    expect(commitNow).toHaveBeenCalledOnce()
    expect(settled).not.toHaveBeenCalled()
    expect(onTurnEnd).not.toHaveBeenCalled()
  } finally {
    allowWrite()
  }
  await expect(receipt).resolves.toMatchObject({ sessionId: 'second', end: 'settled' })
  expect(onTurnEnd.mock.calls).toEqual([['second']])
  await expect(coordinator.drain()).rejects.toMatchObject({ errors: [firstFailure] })
})

describe('a turn that ended before it was recorded', () => {
  const flush = () => new Promise((resolve) => setImmediate(resolve))

  function unrecordedRig(
    over: Partial<TurnCoordinatorDeps> & { head?: () => Promise<string> } = {},
  ) {
    const { head: readHead, ...deps } = over
    const managed = createManagedTurnBrackets()
    const commits: { land(sha: string | null): void; fail(error: Error): void }[] = []
    const appended: TurnRecord[] = []
    const onTurnEnd = vi.fn()
    let head = 'base'
    let tree = 'base'
    const coordinator = createTurnCoordinator({
      vault: () => ({
        root: '/work',
        head: readHead ?? (async () => head),
        commitNow: () =>
          new Promise((resolve, reject) => {
            commits.push({ land: resolve, fail: reject })
          }),
        pauseSync: () => () => {},
        claimManagedTurn: managed.claimManagedTurn,
      }),
      snapshot: async () => tree,
      turnLogFor: () => ({
        list: async () => appended,
        append: async (record) => void appended.push(record),
      }),
      onTurnEnd,
      log: () => {},
      ...deps,
    })
    const run = (id: string) => managed.begin(id, (id, edge) => coordinator[edge](id))
    const late = async (id: string) => {
      const turn = run(id)
      await flush()
      expect(await turn.settle(Promise.resolve())).toBe('late')
    }
    return {
      coordinator,
      commits,
      appended,
      onTurnEnd,
      run,
      late,
      never: new Promise<never>(() => {}),
      vault: (next: { head: string; tree: string }) => ({ head, tree } = next),
    }
  }

  it('drains an admitted snapshot before teardown and skips its late record', async () => {
    let enterSnapshot!: () => void
    let finishSnapshot!: (sha: string) => void
    const snapshotStarted = new Promise<void>((resolve) => (enterSnapshot = resolve))
    const snapshot = new Promise<string>((resolve) => (finishSnapshot = resolve))
    const r = unrecordedRig({
      snapshot: async () => {
        enterSnapshot()
        return snapshot
      },
    })
    const ending = r.run('a')
    r.run('b')
    await ending.settle(Promise.resolve())
    await snapshotStarted

    let drained = false
    const draining = r.coordinator.drain().then(() => {
      drained = true
    })
    await flush()
    expect(drained).toBe(false)

    finishSnapshot('tree')
    await draining
    expect(r.appended).toEqual([])
  })

  it('is recorded once when its commit lands late, and told once', async () => {
    const r = unrecordedRig()
    await r.late('a')
    expect(r.onTurnEnd.mock.calls).toEqual([['a']])
    r.commits[0]!.land('end')
    await flush()
    expect(r.appended).toEqual([
      expect.objectContaining({ sessionId: 'a', base: 'base', end: 'end', overlapped: false }),
    ])
    expect(r.onTurnEnd).toHaveBeenCalledOnce()
    r.vault({ head: 'end', tree: 'end' })
    r.coordinator.begin('b')
    void r.coordinator.end('b')
    await flush()
    r.commits[1]!.land('end-b')
    await flush()
    expect(r.appended[1]).toMatchObject({ sessionId: 'b', base: 'end', overlapped: false })
  })

  it.each(['lands', 'fails'] as const)(
    'does not hold leaving, and records nothing when its commit then %s',
    async (mode) => {
      const r = unrecordedRig()
      await r.late('a')
      await r.coordinator.drain()
      if (mode === 'lands') r.commits[0]!.land('end')
      else r.commits[0]!.fail(new Error('index locked'))
      await flush()
      expect(r.appended).toEqual([])
      expect(r.commits).toHaveLength(1)
    },
  )

  it('is late, not lost, when a listener to its end throws', async () => {
    const r = unrecordedRig({
      onTurnEnd: () => {
        throw new Error('listener')
      },
    })
    await r.late('a')
    r.commits[0]!.land('end')
    await flush()
    expect(r.appended).toHaveLength(1)
    await r.coordinator.drain()
  })

  it('is recorded when a listener to its end throws', async () => {
    const r = unrecordedRig({
      onTurnEnd: () => {
        throw new Error('listener')
      },
    })
    const turn = r.run('a')
    await flush()
    const settled = turn.settle(r.never)
    await flush()
    r.commits[0]!.land('end')
    expect(await settled).toBe('recorded')
    await r.coordinator.drain()
  })

  it.each(['during it', 'while it is recorded', 'after it was late'] as const)(
    'hands on that another session had a turn %s',
    async (when) => {
      const r = unrecordedRig()
      const peer = async () => {
        r.coordinator.begin('peer')
        void r.coordinator.end('peer')
        await flush()
      }
      const turn = r.run('a')
      await flush()
      if (when === 'during it') await peer()
      let deadline!: () => void
      const settled = turn.settle(new Promise<void>((resolve) => (deadline = resolve)))
      await flush()
      if (when === 'while it is recorded') await peer()
      deadline()
      expect(await settled).toBe('late')
      if (when === 'after it was late') await peer()
      r.vault({ head: 'middle', tree: 'middle' })
      const next = r.run('a')
      await flush()
      for (const commit of r.commits) commit.land('middle')
      await flush()
      const recorded = next.settle(r.never)
      await flush()
      r.commits.at(-1)!.land('end')
      expect(await recorded).toBe('recorded')
      expect(r.appended.filter((record) => record.sessionId === 'a')).toEqual([
        expect.objectContaining({ base: 'base', end: 'end', overlapped: true }),
      ])
    },
  )

  function heldLogRig() {
    const appended: TurnRecord[] = []
    let write!: () => void
    const held = new Promise<void>((resolve) => (write = resolve))
    const r = unrecordedRig({
      turnLogFor: () => ({
        list: async () => appended,
        append: async (record) => {
          await held
          appended.push(record)
        },
      }),
    })
    return { ...r, appended, write }
  }

  it('keeps its own record when that is being written as the next turn starts', async () => {
    const r = heldLogRig()
    await r.late('a')
    r.commits[0]!.land('middle')
    await flush()
    r.vault({ head: 'middle', tree: 'middle' })
    const next = r.run('a')
    await flush()
    r.write()
    const settled = next.settle(r.never)
    await flush()
    r.commits[1]!.land('end')
    expect(await settled).toBe('recorded')
    expect(r.appended.map(({ base, end }) => [base, end])).toEqual([
      ['base', 'middle'],
      ['middle', 'end'],
    ])
  })

  it('is written before leaving is done when its write has begun', async () => {
    const r = heldLogRig()
    await r.late('a')
    r.commits[0]!.land('end')
    await flush()
    const drained = vi.fn()
    const draining = r.coordinator.drain().then(drained)
    await flush()
    expect(drained).not.toHaveBeenCalled()
    r.write()
    await draining
    expect(r.appended).toHaveLength(1)
  })

  it("holds the leaving for another session's turn all the same", async () => {
    const r = unrecordedRig()
    await r.late('a')
    r.coordinator.begin('b')
    void r.coordinator.end('b')
    await flush()
    const drained = vi.fn()
    const draining = r.coordinator.drain().then(drained)
    r.commits[0]!.land('late')
    await flush()
    expect(drained).not.toHaveBeenCalled()
    r.commits[1]!.land('end')
    await draining
    expect(r.appended.map((t) => t.sessionId)).toEqual(['b'])
  })

  it('shares its range with another session that starts before it is recorded', async () => {
    const r = unrecordedRig()
    await r.late('a')
    r.vault({ head: 'base', tree: 'unsaved' })
    r.coordinator.begin('b')
    await flush()
    r.commits[0]!.land(null)
    await flush()
    void r.coordinator.end('b')
    await flush()
    r.commits[1]!.land('end')
    await flush()
    expect(r.appended).toEqual([
      expect.objectContaining({ sessionId: 'a', end: 'base', overlapped: true }),
      expect.objectContaining({ sessionId: 'b', end: 'end', overlapped: true }),
    ])
  })

  it('keeps the original base and overlap when its head read finishes after takeover', async () => {
    let resolveHead!: (sha: string) => void
    const firstHead = new Promise<string>((resolve) => (resolveHead = resolve))
    let reads = 0
    let snapshots = 0
    const r = unrecordedRig({
      head: async () => (++reads === 2 ? firstHead : reads === 3 ? 'newer-head' : 'base'),
      snapshot: async () => (snapshots++ === 0 ? 'dirty-tree' : 'newer-head'),
    })
    const peer = r.run('peer')
    await flush()
    expect(await peer.settle(Promise.resolve())).toBe('late')
    const first = r.run('a')
    await flush()
    const late = first.settle(Promise.resolve())
    await flush()
    expect(await late).toBe('late')

    const next = r.run('a')
    await flush()
    resolveHead('original-base')
    await flush()
    const settled = next.settle(r.never)
    await flush()
    r.commits[1]!.land('end')
    expect(await settled).toBe('recorded')
    expect(r.appended).toContainEqual(
      expect.objectContaining({
        sessionId: 'a',
        base: 'original-base',
        end: 'end',
        overlapped: true,
      }),
    )
    expect(snapshots).toBe(2)
  })

  it('does not snapshot for overlap after draining begins during a head read', async () => {
    let resolveFollowupHead!: (sha: string) => void
    const followupHead = new Promise<string>((resolve) => (resolveFollowupHead = resolve))
    let reads = 0
    const snapshot = vi.fn(async () => 'working-tree')
    const r = unrecordedRig({
      head: async () => {
        reads += 1
        return reads === 3 ? followupHead : 'base'
      },
      snapshot,
    })
    const first = r.run('a')
    await flush()
    expect(await first.settle(Promise.resolve())).toBe('late')
    const other = r.run('b')
    await flush()
    expect(await other.settle(Promise.resolve())).toBe('late')
    r.run('a')
    await flush()
    const draining = r.coordinator.drain()
    resolveFollowupHead('base')
    await draining
    expect(snapshot).toHaveBeenCalledOnce()
  })

  it('is taken over by the next turn of its own session, from its own start', async () => {
    const r = unrecordedRig()
    await r.late('a')
    r.vault({ head: 'middle', tree: 'middle' })
    const next = r.run('a')
    await flush()
    r.commits[0]!.land('middle')
    await flush()
    expect(r.appended).toEqual([])
    const settled = next.settle(r.never)
    await flush()
    r.commits[1]!.land('end')
    expect(await settled).toBe('recorded')
    expect(r.appended).toEqual([
      expect.objectContaining({ sessionId: 'a', base: 'base', end: 'end', overlapped: false }),
    ])
    expect(r.onTurnEnd.mock.calls).toEqual([['a'], ['a']])
  })

  it('is recorded when the turn that took it over never ran', async () => {
    const r = unrecordedRig()
    await r.late('a')
    const next = r.run('a')
    await flush()
    next.forget()
    r.commits[0]!.land('end')
    await flush()
    r.commits[1]!.land('end')
    await flush()
    expect(r.appended).toEqual([
      expect.objectContaining({ sessionId: 'a', base: 'base', end: 'end', overlapped: false }),
    ])
    expect(r.onTurnEnd.mock.calls).toEqual([['a']])
    await r.coordinator.drain()
  })

  it.each([
    { holds: 'only its own changes', end: 'saved', overlapped: false },
    { holds: "the other session's too", end: 'later', overlapped: true },
  ])(
    'beside a session that started once its changes were committed holds $holds',
    async ({ end, overlapped }) => {
      const r = unrecordedRig()
      await r.late('a')
      r.vault({ head: 'saved', tree: 'saved' })
      r.coordinator.begin('b')
      await flush()
      r.commits[0]!.land(end)
      await flush()
      expect(r.appended).toEqual([expect.objectContaining({ sessionId: 'a', end, overlapped })])
    },
  )

  it('leaves the next session unmarked once it is recorded', async () => {
    const r = unrecordedRig()
    const turn = r.run('a')
    await flush()
    const settled = turn.settle(r.never)
    await flush()
    r.commits[0]!.land('end')
    expect(await settled).toBe('recorded')
    r.vault({ head: 'end', tree: 'unsaved' })
    r.coordinator.begin('b')
    void r.coordinator.end('b')
    await flush()
    r.commits[1]!.land('end-b')
    await flush()
    expect(r.appended[1]).toMatchObject({ sessionId: 'b', overlapped: false })
  })

  async function failedRig() {
    const r = unrecordedRig()
    const turn = r.run('a')
    await flush()
    const settled = turn.settle(r.never)
    await flush()
    r.commits[0]!.fail(new Error('index locked'))
    expect(await settled).toBe('failed')
    r.vault({ head: 'saved', tree: 'unsaved' })
    return r
  }

  it('that failed is not taken over by the next turn of its session', async () => {
    const r = await failedRig()
    const next = r.run('a')
    await flush()
    const settled = next.settle(r.never)
    await flush()
    r.commits[1]!.land('end')
    expect(await settled).toBe('recorded')
    expect(r.appended).toEqual([expect.objectContaining({ base: 'saved', end: 'end' })])
  })

  it('that failed marks only the first turn after it', async () => {
    const r = await failedRig()
    for (const [at, id] of ['b', 'c'].entries()) {
      r.coordinator.begin(id)
      void r.coordinator.end(id)
      await flush()
      r.commits[at + 1]!.land('saved')
      await flush()
    }
    expect(r.appended.map((record) => [record.sessionId, record.overlapped])).toEqual([
      ['b', true],
      ['c', false],
    ])
  })

  it.each(['unsaved', 'saved'] as const)(
    'that failed marks the next session only while its changes are %s',
    async (mode) => {
      const r = await failedRig()
      r.vault({ head: 'saved', tree: mode })
      r.coordinator.begin('b')
      void r.coordinator.end('b')
      await flush()
      r.commits[1]!.land('end')
      await flush()
      expect(r.appended).toEqual([
        expect.objectContaining({
          sessionId: 'b',
          base: 'saved',
          overlapped: mode === 'unsaved',
        }),
      ])
      await r.coordinator.drain()
    },
  )
})

describe('the safety cap', () => {
  it('guards only the draining PTY turn against the cap, listing, and teardown', async () => {
    vi.useFakeTimers()
    try {
      const r = rig({ turnSafetyMs: 50, idleConfirmMs: 10, withLog: false })
      const c = r.coordinator
      expect(c.protectPtyTurn('idle PTY')).toBeUndefined()
      c.begin('a')
      c.begin('b')
      const proved = c.protectPtyTurn('a')!
      c.forget('a')
      await expect(c.end('a')).resolves.toBeNull()
      c.noteIdle('a')
      r.tick(15)
      c.noteIdle('a')
      await vi.advanceTimersByTimeAsync(50)
      await c.drain()
      expect([...c.working]).toEqual(['a'])
      expect(r.resumes()).toBe(0)
      proved()
      proved()
      expect([...c.working]).toEqual([])
      expect(r.resumes()).toBe(1)
      expect(r.appended).toEqual([])
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('caps each session on its own clock and still resumes the vault once', async () => {
    vi.useFakeTimers()
    try {
      const r = rig({ turnSafetyMs: 50 })
      r.coordinator.begin('a')
      r.coordinator.begin('b')
      await vi.advanceTimersByTimeAsync(60)
      expect(r.coordinator.working.size).toBe(0)
      expect(r.resumes()).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not resume the vault under a session that is still working', async () => {
    vi.useFakeTimers()
    try {
      const r = rig({ turnSafetyMs: 50 })
      r.coordinator.begin('a')
      await vi.advanceTimersByTimeAsync(30)
      r.coordinator.begin('b')
      await vi.advanceTimersByTimeAsync(25)
      expect([...r.coordinator.working]).toEqual(['b'])
      expect(r.resumes()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('records a capped turn the same way as one that stopped', async () => {
    vi.useFakeTimers()
    try {
      const r = rig({ turnSafetyMs: 50 })
      r.coordinator.begin('a')
      await vi.advanceTimersByTimeAsync(60)
      vi.useRealTimers()
      await settle()
      expect(r.appended[0]).toMatchObject({ base: 'base-sha', end: 'end-sha', sessionId: 'a' })
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('a confirmed idle', () => {
  it('releases a session whose Stop never arrived', async () => {
    const r = rig({ idleConfirmMs: 1000 })
    r.coordinator.begin('a')
    r.coordinator.noteIdle('a')
    expect([...r.coordinator.working]).toEqual(['a'])
    r.tick(1000)
    r.coordinator.noteIdle('a')
    expect(r.coordinator.working.size).toBe(0)
    expect(r.resumes()).toBe(1)
    await settle()
    expect(r.appended[0]).toMatchObject({ sessionId: 'a', end: 'end-sha' })
  })

  it('does not release on two readings taken too close together', () => {
    const r = rig({ idleConfirmMs: 1000 })
    r.coordinator.begin('a')
    r.coordinator.noteIdle('a')
    r.tick(50)
    r.coordinator.noteIdle('a')
    expect([...r.coordinator.working]).toEqual(['a'])
  })

  it('needs the two readings CONSECUTIVE, so a busy one in between resets it', () => {
    const r = rig({ idleConfirmMs: 1000 })
    r.coordinator.begin('a')
    r.coordinator.noteIdle('a')
    r.tick(5000)
    r.coordinator.noteBusy('a', true)
    r.coordinator.noteIdle('a')
    expect([...r.coordinator.working]).toEqual(['a'])

    r.tick(1000)
    r.coordinator.noteIdle('a')
    expect(r.coordinator.working.size).toBe(0)
  })

  it('is a no-op to note a session that is not mid-turn busy', () => {
    const r = rig()
    expect(() => r.coordinator.noteBusy('ghost', true)).not.toThrow()
  })

  it('starts a new turn with no idle candidacy carried over', () => {
    const r = rig({ idleConfirmMs: 1000 })
    r.coordinator.begin('a')
    r.coordinator.noteIdle('a')
    r.tick(5000)
    r.coordinator.end('a')
    r.coordinator.begin('a')
    r.coordinator.noteIdle('a')
    expect([...r.coordinator.working]).toEqual(['a'])
  })

  it('is a no-op for a session that is not mid-turn', () => {
    const r = rig()
    r.coordinator.noteIdle('a')
    r.tick(5000)
    r.coordinator.noteIdle('a')
    expect(r.resumes()).toBe(0)
  })
})

describe('a session that died', () => {
  it('leaves the set at once and records nothing', async () => {
    const r = rig()
    r.coordinator.begin('a')
    r.coordinator.forget('a')
    expect(r.coordinator.working.size).toBe(0)
    expect(r.resumes()).toBe(1)
    await settle()
    expect(r.appended).toEqual([])
  })

  it('still lets the surviving session settle its own turn', async () => {
    const r = rig()
    r.coordinator.begin('a')
    r.coordinator.begin('b')
    r.coordinator.forget('a')
    r.coordinator.end('b')
    await settle()
    expect(r.appended.map((rec) => rec.sessionId)).toEqual(['b'])
    expect(r.appended[0]).toMatchObject({ overlapped: true })
  })
})

describe('what is not recorded', () => {
  it('resumes the vault even when the commit throws', async () => {
    const r = rig({ commitNow: () => Promise.reject(new Error('index.lock')) })
    r.coordinator.begin('a')
    r.coordinator.end('a')
    await settle()
    expect(r.resumes()).toBe(1)
    expect(r.appended).toEqual([])
  })

  it('records nothing for a vault that is no longer the one the turn ran in', async () => {
    const r = rig()
    r.coordinator.begin('a')
    r.setActive('someone/else')
    r.coordinator.end('a')
    await settle()
    expect(r.appended).toEqual([])
  })

  it('records nothing when there is no log to record into', async () => {
    const r = rig({ withLog: false })
    r.coordinator.begin('a')
    r.coordinator.end('a')
    await settle()
    expect(r.appended).toEqual([])
  })

  it('records nothing when the vault has no commits yet', async () => {
    const r = rig()
    r.setHead(null)
    r.coordinator.begin('a')
    r.coordinator.end('a')
    await settle()
    expect(r.appended).toEqual([])
  })

  it('falls back to head() when the turn committed nothing, asking once', async () => {
    let asks = 0
    const r = rig({ commitNow: () => (asks++, Promise.resolve(null)) })
    r.coordinator.begin('a')
    r.coordinator.end('a')
    await settle()
    expect(r.appended[0]).toMatchObject({ base: 'base-sha', end: 'base-sha' })
    expect(asks).toBe(1)
  })

  it("asks again when the resume's own pull refused the commit", async () => {
    let asks = 0
    const r = rig({ commitNow: () => Promise.resolve(asks++ === 0 ? 'busy' : 'settle-sha') })
    r.coordinator.begin('a')
    r.coordinator.end('a')
    await settle()
    await settle()
    expect(r.appended[0]).toMatchObject({ base: 'base-sha', end: 'settle-sha' })
  })

  it('does nothing at all with no vault open', async () => {
    const r = rig()
    r.setActive(null)
    r.coordinator.begin('a')
    expect([...r.coordinator.working]).toEqual(['a'])
    r.coordinator.end('a')
    await settle()
    expect(r.appended).toEqual([])
  })
})

describe('sync while a session waits or runs long', () => {
  const GRACE = 30_000
  const EVERY = 60_000
  const CAP = 600_000

  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  type Status = 'busy' | 'waiting' | 'shell'

  function waitRig(syncUnderHold?: TurnVault['syncUnderHold'], snapshots = false, log?: TurnLog) {
    const managed = createManagedTurnBrackets()
    const listing = new Map<string, Status>()
    const records: TurnRecord[] = []
    const ended: string[] = []
    let readable = true
    let resumes = 0
    let head = 'base'
    const sync = vi.fn(syncUnderHold ?? (async () => null))
    const read = (): void => {
      if (!readable) return
      for (const [id, status] of listing) {
        if (status === 'waiting') coordinator.noteWaiting(id)
        else coordinator.noteBusy(id, status === 'busy')
      }
    }
    const coordinator = createTurnCoordinator({
      vault: () => ({
        root: '/work',
        head: async () => head,
        commitNow: async () => null,
        pauseSync: () => () => void resumes++,
        syncUnderHold: sync,
        claimManagedTurn: managed.claimManagedTurn,
      }),
      turnLogFor: () =>
        log ?? {
          list: async () => records,
          append: async (record) => void records.unshift(record),
        },
      readSessions: async () => read(),
      ...(snapshots ? { snapshot: async () => head } : {}),
      waitGraceMs: GRACE,
      syncEveryMs: EVERY,
      turnSafetyMs: CAP,
      onTurnEnd: (id) => ended.push(id),
      log: () => {},
    })
    return {
      coordinator,
      records,
      ended,
      sync,
      run: () => managed.begin('job', (id, edge) => coordinator[edge](id)),
      resumes: () => resumes,
      setHead: (sha: string) => (head = sha),
      setReadable: (value: boolean) => (readable = value),
      see: (id: string, status: Status) => {
        listing.set(id, status)
        read()
      },
      pass: (ms: number) => vi.advanceTimersByTimeAsync(ms),
    }
  }

  it.each([1, 2])('keeps both sides of a merge across %i late job takeovers', async (count) => {
    let finish!: (came: { from: string; to: string }) => void
    const t = waitRig(() => new Promise((resolve) => (finish = resolve)), true)
    t.see('a', 'waiting')
    await t.pass(GRACE)
    for (let i = 0; i < count; i++) {
      expect(await t.run().settle(Promise.resolve())).toBe('late')
    }
    const next = t.run()
    await t.pass(0)
    t.setHead('theirs')
    finish({ from: 'mine', to: 'theirs' })
    await t.pass(0)
    expect(t.records.filter((record) => record.sessionId === 'job')).toEqual([
      expect.objectContaining({ base: 'base', end: 'mine' }),
    ])
    t.setHead('end')
    expect(await next.end()).toMatchObject({
      base: 'theirs',
      end: 'end',
      incoming: { base: 'mine', end: 'theirs' },
    })
    await t.coordinator.end('a')
  })

  it('records both waiting sessions when leaving after a merge', async () => {
    const t = waitRig(async () => ({ from: 'base', to: 'theirs' }), true)
    t.see('a', 'waiting')
    t.see('b', 'waiting')
    await t.pass(GRACE)
    t.setHead('end')
    t.coordinator.forget('a')
    t.coordinator.forget('b')
    await t.coordinator.drain()
    expect(t.records.map((record) => record.sessionId).sort()).toEqual(['a', 'b'])
    for (const record of t.records) expect(record).toMatchObject({ base: 'theirs', end: 'end' })
  })

  it('syncs in rounds and keeps the turn open', async () => {
    const t = waitRig()
    t.coordinator.begin('a')
    t.see('a', 'waiting')
    await t.pass(GRACE - 1)
    expect(t.sync).not.toHaveBeenCalled()
    await t.pass(1)
    expect(t.sync).toHaveBeenCalledTimes(1)
    await t.pass(EVERY)
    expect(t.sync).toHaveBeenCalledTimes(2)
    await t.pass(CAP * 2)
    expect(t.coordinator.working).toEqual(new Set(['a']))
    expect(t.resumes()).toBe(0)
  })

  it('counts from the newest prompt', async () => {
    const t = waitRig()
    t.see('a', 'waiting')
    await t.pass(GRACE - 1)
    t.coordinator.noteAsked('a')
    t.see('a', 'waiting')
    await t.pass(GRACE - 1)
    expect(t.sync).not.toHaveBeenCalled()
    await t.pass(1)
    expect(t.sync).toHaveBeenCalledTimes(1)
  })

  it('does not let repeated readings of one prompt start the wait again', async () => {
    const t = waitRig()
    t.see('a', 'waiting')
    await t.pass(GRACE - 1)
    t.see('a', 'waiting')
    await t.pass(1)
    expect(t.sync).toHaveBeenCalledTimes(1)
  })

  it('syncs nothing until a fresh listing says the session still waits', async () => {
    const t = waitRig()
    t.see('a', 'waiting')
    t.setReadable(false)
    await t.pass(GRACE)
    expect(t.sync).not.toHaveBeenCalled()
    t.setReadable(true)
    await t.pass(EVERY)
    expect(t.sync).toHaveBeenCalledTimes(1)
  })

  it('syncs nothing while another session is at work', async () => {
    const t = waitRig()
    t.coordinator.begin('b')
    t.see('b', 'busy')
    t.see('a', 'waiting')
    await t.pass(GRACE + EVERY)
    expect(t.sync).not.toHaveBeenCalled()
    void t.coordinator.end('b')
    await t.pass(EVERY)
    expect(t.sync).toHaveBeenCalled()
  })

  it('stops the rounds once the session goes on', async () => {
    const t = waitRig()
    t.see('a', 'waiting')
    await t.pass(GRACE)
    t.see('a', 'busy')
    await t.pass(EVERY * 3)
    expect(t.sync).toHaveBeenCalledTimes(1)
  })

  it('keeps a waiting turn intact across 51 other completed turns', async () => {
    const root = await mkdtemp(join(tmpdir(), 'holi-waiting-turn-'))
    try {
      const log = openTurnLog(root)
      const t = waitRig(async () => ({ from: 'mine', to: 'theirs' }), true, log)
      t.coordinator.begin('a')
      t.see('a', 'waiting')
      await t.pass(GRACE)
      t.setHead('theirs')
      for (let n = 0; n < 51; n++) {
        const id = 'other-' + n
        t.coordinator.begin(id)
        await t.pass(0)
        t.setHead('other-end-' + n)
        await t.coordinator.end(id)
        await t.pass(0)
      }
      t.setHead('end')
      await t.coordinator.end('a')
      const records = await openTurnLog(root).list()
      expect(records.filter((r) => r.sessionId === 'a')).toMatchObject([
        { base: 'theirs', end: 'end' },
        { base: 'base', end: 'mine' },
      ])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('keeps what a pull brought out of the records around it', async () => {
    const t = waitRig(async () => ({ from: 'mine', to: 'theirs' }))
    t.coordinator.begin('a')
    t.see('a', 'waiting')
    await t.pass(GRACE)
    t.see('a', 'busy')
    t.setHead('end')
    await t.coordinator.end('a')
    expect(t.records).toMatchObject([
      { base: 'theirs', end: 'end', incoming: { base: 'mine', end: 'theirs' } },
      { base: 'base', end: 'mine' },
    ])
    expect(t.records[1]).not.toHaveProperty('incoming')
    expect(t.ended).toEqual(['a'])
  })

  it('writes no record for a wait in which only others changed something', async () => {
    let at = 0
    const t = waitRig(async () => ({ from: at === 0 ? 'base' : `pull${at}`, to: `pull${++at}` }))
    t.see('a', 'waiting')
    await t.pass(GRACE + EVERY * 2)
    expect(t.sync).toHaveBeenCalledTimes(3)
    expect(t.records).toEqual([])
    t.setHead('end')
    await t.coordinator.end('a')
    expect(t.records).toMatchObject([
      { base: 'pull3', end: 'end', incoming: { base: 'base', end: 'pull3' } },
    ])
  })

  it('settles a turn that ends during a round after the round', async () => {
    let finish!: (came: { from: string; to: string }) => void
    const t = waitRig(() => new Promise((resolve) => (finish = resolve)))
    t.see('a', 'waiting')
    await t.pass(GRACE)
    t.setHead('end')
    const settled = t.coordinator.end('a')
    await t.pass(0)
    expect(t.resumes()).toBe(0)
    finish({ from: 'mine', to: 'theirs' })
    await settled
    expect(t.resumes()).toBe(1)
    expect(t.records.map(({ base, end }) => [base, end])).toEqual([
      ['theirs', 'end'],
      ['base', 'mine'],
    ])
  })

  const untilAborted: TurnVault['syncUnderHold'] = (_hold, signal) =>
    new Promise((resolve) => signal.addEventListener('abort', () => resolve(null)))

  it('gives sync back when a turn ends while a round hangs', async () => {
    const t = waitRig(untilAborted)
    t.see('a', 'waiting')
    await t.pass(GRACE)
    t.setHead('end')
    await t.coordinator.end('a')
    expect(t.resumes()).toBe(1)
    expect(t.records).toMatchObject([{ base: 'base', end: 'end' }])
    await expect(t.coordinator.drain()).resolves.toBeUndefined()
  })

  it('calls a round off when the answer comes, and ends one that hangs', async () => {
    const t = waitRig(untilAborted)
    t.see('a', 'waiting')
    await t.pass(GRACE)
    const signal = () => t.sync.mock.calls.at(-1)![1]
    expect(signal().aborted).toBe(false)
    t.see('a', 'busy')
    expect(signal().aborted).toBe(true)
    t.see('a', 'waiting')
    await t.pass(EVERY)
    expect(t.sync).toHaveBeenCalledTimes(2)
    await t.pass(CAP + EVERY)
    expect(t.sync).toHaveBeenCalledTimes(3)
  })

  it('splits the record of every open turn, and starts a new one after the round', async () => {
    let finish!: (came: { from: string; to: string }) => void
    const t = waitRig(() => new Promise((resolve) => (finish = resolve)))
    t.see('a', 'waiting')
    t.see('b', 'waiting')
    await t.pass(GRACE)
    t.setHead('mine')
    t.coordinator.begin('c')
    await t.pass(0)
    t.setHead('theirs')
    finish({ from: 'mine', to: 'theirs' })
    await t.pass(0)
    t.setHead('end')
    for (const id of ['a', 'b', 'c']) await t.coordinator.end(id)
    const of = (id: string) =>
      t.records.filter((record) => record.sessionId === id).map(({ base, end }) => [base, end])
    for (const id of ['a', 'b'])
      expect(of(id)).toEqual([
        ['theirs', 'end'],
        ['base', 'mine'],
      ])
    expect(of('c')).toEqual([['theirs', 'end']])
    const parts = t.records.filter((record) => record.sessionId === 'a')
    expect(parts[0]?.logicalTurnId).toBeDefined()
    expect(parts[1]?.logicalTurnId).toBe(parts[0]?.logicalTurnId)
    expect(t.records.find((record) => record.sessionId === 'b')?.logicalTurnId).not.toBe(
      parts[0]?.logicalTurnId,
    )
  })

  it.each([
    [
      'merges',
      { from: 'own', to: 'theirs' },
      [
        ['theirs', 'end'],
        ['base', 'own'],
      ],
    ],
    ['brings nothing', null, [['base', 'end']]],
  ])(
    'records what a session committed itself during a round that %s',
    async (_name, came, expected) => {
      let finish!: (came: { from: string; to: string } | null) => void
      const t = waitRig(() => new Promise((resolve) => (finish = resolve)), true)
      t.see('a', 'waiting')
      await t.pass(GRACE)
      t.coordinator.begin('b')
      await t.pass(0)
      t.setHead('own')
      const ended = t.coordinator.end('b')
      finish(came)
      t.setHead('end')
      await t.pass(0)
      await t.coordinator.end('a')
      await ended
      const of = t.records.filter((record) => record.sessionId === 'b')
      expect(of.map(({ base, end }) => [base, end])).toEqual(expected)
    },
  )

  it('does not split a turn that began after the merge of a round', async () => {
    let finish!: (came: { from: string; to: string }) => void
    const t = waitRig(() => new Promise((resolve) => (finish = resolve)))
    t.see('a', 'waiting')
    await t.pass(GRACE)
    t.setHead('theirs')
    t.coordinator.begin('b')
    finish({ from: 'mine', to: 'theirs' })
    await t.pass(0)
    t.setHead('end')
    for (const id of ['a', 'b']) await t.coordinator.end(id)
    const of = t.records.filter((record) => record.sessionId === 'b')
    expect(of).toMatchObject([{ base: 'theirs', end: 'end' }])
    expect(of[0]).not.toHaveProperty('incoming')
  })

  it.each(['forget', 'end'] as const)(
    'drains when a vault is left with a turn (%s) during a round that is still finishing',
    async (how) => {
      let finish!: (came: { from: string; to: string }) => void
      const t = waitRig(() => new Promise((resolve) => (finish = resolve)))
      t.see('a', 'waiting')
      await t.pass(GRACE)
      t.coordinator.begin('b')
      const ended = [t.coordinator[how]('a'), t.coordinator[how]('b')]
      const drained = expect(t.coordinator.drain()).resolves.toBeUndefined()
      await t.pass(EVERY)
      await drained
      await Promise.all(ended)
      finish({ from: 'mine', to: 'theirs' })
      await t.pass(0)
      expect(t.records).toEqual([])
    },
  )

  it('keeps a session the listing shows at work in its turn past the cap', async () => {
    const t = waitRig()
    t.coordinator.begin('a')
    t.see('a', 'busy')
    await t.pass(CAP - 1)
    expect(t.sync).not.toHaveBeenCalled()
    await t.pass(1 + EVERY)
    expect(t.sync).toHaveBeenCalledTimes(2)
    expect(t.coordinator.working).toEqual(new Set(['a']))
    expect(t.ended).toEqual([])
  })

  it('releases a session at the cap when nothing confirms it is at work', async () => {
    const t = waitRig()
    t.coordinator.begin('a')
    t.see('a', 'shell')
    await t.pass(CAP)
    expect(t.coordinator.working).toEqual(new Set())
    expect(t.resumes()).toBe(1)
    expect(t.ended).toEqual([])
  })

  it('does not release a session it saw at work over one failed reading', async () => {
    const t = waitRig()
    t.coordinator.begin('a')
    await t.pass(EVERY)
    t.see('a', 'busy')
    t.setReadable(false)
    await t.pass(CAP - EVERY)
    expect(t.coordinator.working).toEqual(new Set(['a']))
    expect(t.sync).not.toHaveBeenCalled()
    await t.pass(EVERY * 2)
    expect(t.coordinator.working).toEqual(new Set())
  })

  it('gives a run that goes on after a long wait a full pause again', async () => {
    const t = waitRig()
    t.see('a', 'waiting')
    await t.pass(CAP * 2)
    t.see('a', 'busy')
    t.sync.mockClear()
    await t.pass(CAP - EVERY * 2)
    expect(t.sync).not.toHaveBeenCalled()
  })

  it('records a waiting session that went away after a pull, without telling its end', async () => {
    const t = waitRig(async () => ({ from: 'base', to: 'theirs' }))
    t.see('a', 'waiting')
    await t.pass(GRACE)
    t.setHead('theirs')
    t.coordinator.forget('a')
    await t.pass(0)
    expect(t.records).toMatchObject([{ incoming: { base: 'base', end: 'theirs' } }])
    expect(t.ended).toEqual([])
  })
})
