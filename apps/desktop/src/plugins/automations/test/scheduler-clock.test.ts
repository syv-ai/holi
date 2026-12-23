import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MachineClock, startMachineClock } from '../../../main/plugin-api'
import { createScheduler, FIRST_TICK_MS, TICK_MS, type Scheduler } from '../main/scheduler'

type ClockOptions = Parameters<typeof startMachineClock>[0]

const clocks = vi.hoisted(() => ({
  started: [] as { options: ClockOptions; stop: ReturnType<typeof vi.fn<MachineClock['stop']>> }[],
}))

vi.mock('../../../main/plugin-api', async (original) => ({
  ...(await original<typeof import('../../../main/plugin-api')>()),
  startMachineClock: (options: ClockOptions): MachineClock => {
    const stop = vi.fn<MachineClock['stop']>(async () => {})
    clocks.started.push({ options, stop })
    return { stop }
  },
}))

const VAULT = { remote: 'syv-ai/notes', root: join(tmpdir(), 'holi-scheduler-clock-no-vault') }

let scheduler: Scheduler
let reads: ReturnType<typeof vi.fn<() => Promise<Record<string, never>>>>

beforeEach(() => {
  clocks.started.length = 0
  reads = vi.fn(async () => ({}))
  scheduler = createScheduler({
    store: { read: reads, update: async (change) => change({}) },
    provider: async () => 'claude',
    sessions: {
      launch: async () => ({ ok: false, message: 'no agent in this fixture' }),
      sessions: () => [],
      stop: async () => ({ ok: true }),
      watched: () => false,
      onTurnEnd: () => () => {},
    },
    emit: () => {},
    log: () => {},
    onPowerChange: () => () => {},
  })
})

afterEach(async () => {
  await scheduler.dispose()
})

describe('the automations clock', () => {
  it('starts on attach with its own interval and first delay', () => {
    scheduler.attach(VAULT)
    expect(clocks.started).toHaveLength(1)
    expect(clocks.started[0]!.options).toMatchObject({
      everyMs: TICK_MS,
      firstAfterMs: FIRST_TICK_MS,
    })
  })

  it('checks the attached vault when the clock asks', async () => {
    scheduler.attach(VAULT)
    expect(reads).not.toHaveBeenCalled()
    await clocks.started[0]!.options.check()
    expect(reads).toHaveBeenCalled()
  })

  it('stops its clock on detach', () => {
    scheduler.attach(VAULT)
    scheduler.detach()
    expect(clocks.started[0]!.stop).toHaveBeenCalledTimes(1)
  })

  it('stops the running clock before it starts another for a second attach', () => {
    scheduler.attach(VAULT)
    scheduler.attach(VAULT)
    expect(clocks.started).toHaveLength(2)
    expect(clocks.started[0]!.stop).toHaveBeenCalledTimes(1)
    expect(clocks.started[1]!.stop).not.toHaveBeenCalled()
  })
})
