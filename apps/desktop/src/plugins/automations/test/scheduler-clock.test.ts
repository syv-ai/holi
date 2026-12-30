import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createScheduler,
  FIRST_TICK_MS,
  TICK_MS,
  type Scheduler,
  type SchedulerDeps,
} from '../main/scheduler'

const VAULT = { remote: 'syv-ai/notes', root: join(tmpdir(), 'holi-scheduler-clock-no-vault') }
const GIVEN_EVERY_MS = 7_300
const GIVEN_FIRST_MS = 410
const UNREADABLE = new Error('the automations state cannot be read')

let schedulers: Scheduler[]
let reads: ReturnType<typeof vi.fn<() => Promise<never>>>
let log: ReturnType<typeof vi.fn<(msg: string) => void>>

function scheduler(timing: Pick<SchedulerDeps, 'tickMs' | 'firstTickMs'> = {}): Scheduler {
  const made = createScheduler({
    signApproval: (remote, path, digest) => JSON.stringify([remote, path, digest]),
    store: { read: reads, update: async (change) => change({}) },
    provider: async () => 'claude',
    googleServices: async () => null,
    sessions: {
      launch: async () => ({ ok: false, message: 'no agent in this fixture' }),
      sessions: () => [],
      runStatus: async () => ({ kind: 'gone' }),
      stopRuns: async () => ({ stopped: [], gone: [], failed: [] }),
      stop: async () => ({ ok: true }),
      watched: () => false,
      onTurnEnd: () => () => {},
    },
    emit: () => {},
    log,
    onPowerChange: () => () => {},
    ...timing,
  })
  schedulers.push(made)
  return made
}

beforeEach(() => {
  vi.useFakeTimers()
  schedulers = []
  reads = vi.fn(async () => {
    throw UNREADABLE
  })
  log = vi.fn()
})

afterEach(async () => {
  vi.useRealTimers()
  await Promise.all(schedulers.map((made) => made.dispose()))
})

describe('the automations clock', () => {
  it.each([
    {
      timing: 'the interval and first delay it is given',
      deps: { tickMs: GIVEN_EVERY_MS, firstTickMs: GIVEN_FIRST_MS },
      everyMs: GIVEN_EVERY_MS,
      firstMs: GIVEN_FIRST_MS,
    },
    {
      timing: 'its own interval and first delay',
      deps: {},
      everyMs: TICK_MS,
      firstMs: FIRST_TICK_MS,
    },
  ])('checks an attached vault on $timing', async ({ deps, everyMs, firstMs }) => {
    scheduler(deps).attach(VAULT)
    await vi.advanceTimersByTimeAsync(firstMs - 1)
    expect(reads).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(reads).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(everyMs - firstMs - 1)
    expect(reads).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(reads).toHaveBeenCalledTimes(2)
  })

  it('retries at the next interval but only logs a repeated failure when its reason changes', async () => {
    scheduler().attach(VAULT)
    await vi.advanceTimersByTimeAsync(FIRST_TICK_MS)
    expect(log).toHaveBeenCalledTimes(1)
    expect(log.mock.calls[0]![0]).toContain(UNREADABLE.message)
    await vi.advanceTimersByTimeAsync(TICK_MS)
    expect(reads).toHaveBeenCalledTimes(2)
    expect(log).toHaveBeenCalledTimes(1)
    const changed = new Error('the vault is unavailable')
    reads.mockRejectedValueOnce(changed)
    await vi.advanceTimersByTimeAsync(TICK_MS)
    expect(log).toHaveBeenCalledTimes(2)
    expect(log.mock.calls[1]![0]).toContain(changed.message)
  })

  it('leaves no timer running after detach', () => {
    const made = scheduler()
    made.attach(VAULT)
    expect(vi.getTimerCount()).toBeGreaterThan(0)
    made.detach()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('runs one clock when a vault is attached twice', () => {
    const made = scheduler()
    made.attach(VAULT)
    const timers = vi.getTimerCount()
    made.attach(VAULT)
    expect(vi.getTimerCount()).toBe(timers)
  })
})
