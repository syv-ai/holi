import { describe, expect, it, vi } from 'vitest'
import {
  createManagedTurnBrackets,
  createTurnCoordinator,
  type TurnVault,
} from '../main/host/turn-coordinator'
import type { TurnRecord } from '../main/host/turn-log'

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
    waitGraceMs?: number
    idleConfirmMs?: number
    drainCapMs?: number
    withLog?: boolean
  } = {},
) {
  let activeRemote: string | null = VAULT
  let head: string | null = 'base-sha'
  let clock = 0
  const pauses: string[] = []
  let resumes = 0
  const appended: TurnRecord[] = []
  const ended: string[] = []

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
    now: () => clock,
    settleRetryMs: 0,
    onTurnEnd: (id) => ended.push(id),
    ...(opts.waitGraceMs === undefined ? {} : { waitGraceMs: opts.waitGraceMs }),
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
    ended,
    pauses: () => pauses,
    resumes: () => resumes,
    tick: (ms: number) => (clock += ms),
    setActive: (r: string | null) => (activeRemote = r),
    setHead: (s: string | null) => (head = s),
  }
}

describe('the working set', () => {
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
      expect(r.ended).toEqual([])
      await r.coordinator.end('a')
      expect(r.ended).toEqual(['a'])
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('a turn that waits for an answer', () => {
  const waited = async (opts: Parameters<typeof rig>[0] = {}) => {
    const r = rig({ waitGraceMs: 20, idleConfirmMs: 1000, ...opts })
    r.coordinator.begin('a')
    r.coordinator.noteWaiting('a')
    await vi.waitFor(() => expect(r.coordinator.working.size).toBe(0))
    await settle()
    return r
  }

  it('gives sync back with its first half recorded, and opens a second one when it goes on', async () => {
    const r = await waited()
    expect(r.resumes()).toBe(1)
    expect(r.appended).toMatchObject([{ sessionId: 'a', base: 'base-sha', end: 'end-sha' }])
    expect(r.ended).toEqual([])

    r.tick(60_000)
    r.setHead('pulled-sha')
    r.coordinator.noteWaiting('a')
    r.coordinator.resume('a')
    r.coordinator.resume('a')
    expect([...r.coordinator.working]).toEqual(['a'])
    expect(r.pauses()).toHaveLength(2)
    await r.coordinator.end('a')
    await settle()
    expect(r.appended).toHaveLength(2)
    expect(r.appended[0]).toMatchObject({
      base: 'pulled-sha',
      waited: { from: new Date(0).toISOString(), to: new Date(55_000).toISOString() },
    })
    expect(r.ended).toEqual(['a'])
    expect(r.resumes()).toBe(2)
  })

  it('stays one turn when the answer comes at once', async () => {
    const r = rig({ waitGraceMs: 20 })
    r.coordinator.begin('a')
    r.coordinator.noteWaiting('a')
    r.coordinator.noteBusy('a')
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect([...r.coordinator.working]).toEqual(['a'])
    expect(r.resumes()).toBe(0)
    r.coordinator.forget('a')
  })

  it('records what it did when it ends before it was seen going on', async () => {
    const r = await waited()
    await r.coordinator.end('a')
    await settle()
    expect(r.appended).toHaveLength(2)
    expect(r.appended[0]!.waited).toBeDefined()
    expect(r.ended).toEqual(['a'])
    expect(r.resumes()).toBe(2)
  })

  it('is over once when the answer was no and it reads idle', async () => {
    const r = await waited()
    r.coordinator.noteIdle('a')
    expect(r.ended).toEqual([])
    r.tick(1000)
    r.coordinator.noteIdle('a')
    r.tick(1000)
    r.coordinator.noteIdle('a')
    expect(r.ended).toEqual(['a'])
    expect(r.coordinator.working.size).toBe(0)
  })

  it('leaves the vault paused for another session that works', async () => {
    const r = rig({ waitGraceMs: 20, snapshot: async () => 'tree-sha' })
    for (const id of ['a', 'b', 'c']) r.coordinator.begin(id)
    r.coordinator.noteWaiting('a')
    r.coordinator.noteWaiting('b')
    await vi.waitFor(() => expect([...r.coordinator.working]).toEqual(['c']))
    expect(r.resumes()).toBe(0)
    await r.coordinator.end('c')
    expect(r.resumes()).toBe(1)
  })

  it('opens nothing after it was forgotten', async () => {
    const r = await waited()
    r.coordinator.forget('a')
    r.coordinator.resume('a')
    expect(r.coordinator.working.size).toBe(0)
    expect(r.ended).toEqual([])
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
    r.coordinator.noteBusy('a')
    r.coordinator.noteIdle('a')
    expect([...r.coordinator.working]).toEqual(['a'])

    r.tick(1000)
    r.coordinator.noteIdle('a')
    expect(r.coordinator.working.size).toBe(0)
  })

  it('is a no-op to note a session that is not mid-turn busy', () => {
    const r = rig()
    expect(() => r.coordinator.noteBusy('ghost')).not.toThrow()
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
