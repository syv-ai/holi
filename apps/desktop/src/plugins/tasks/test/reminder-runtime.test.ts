import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DeliveredLog } from '../main/reminders/delivered-log'
import { createReminderRuntime, REMINDER_TICK_MS } from '../main/reminders/runtime'
import type { Delivered, VaultTasks } from '../main/reminders/sweep'
import type { RemindersEvent } from '../main/reminders/types'

afterEach(() => {
  vi.useRealTimers()
})

function makeDelivered(): DeliveredLog {
  const store = new Map<string, Delivered>()
  const receipts = new Set<string>()
  return {
    read: (remote) => store.get(remote) ?? {},
    markDelivered: (remote, path, fireAt) => {
      store.set(remote, { ...(store.get(remote) ?? {}), [path]: fireAt })
    },
    fallbackReceipts: () => ({
      has: (remote, path, due) => receipts.has(JSON.stringify([remote, path, due])),
    }),
    markFallback: (remote, path, due) => {
      receipts.add(JSON.stringify([remote, path, due]))
    },
  }
}

const NOW = '2026-07-28T10:00'
const GIVEN_TICK_MS = 4_700
const firingVault = (): VaultTasks => ({
  remote: 'o/r',
  tasks: [
    {
      path: 'task.t.md',
      title: 'a task',
      status: 'todo',
      tags: [],
      assignees: [],
      description: '',
      due: '2026-07-29',
      reminder: '2026-07-28T09:00',
    },
  ],
})

const flush = async () => {
  await Promise.resolve()
  await Promise.resolve()
}

describe('createReminderRuntime', () => {
  it('fires once on start and stamps the watermark', async () => {
    const events: RemindersEvent[] = []
    const delivered = makeDelivered()
    const rt = createReminderRuntime({
      now: () => NOW,
      corpus: { all: async () => [firingVault()] },
      notifier: { fire: (e) => events.push(e) },
      delivered,
      tickMs: GIVEN_TICK_MS,
    })
    rt.start()
    await flush()
    expect(events).toHaveLength(1)
    expect(events[0]!.fires[0]!.path).toBe('task.t.md')
    expect(delivered.read('o/r')).toEqual({ 'task.t.md': '2026-07-28T09:00' })
    rt.close()
  })

  it('does not re-fire on the next tick — the watermark holds', async () => {
    vi.useFakeTimers()
    const events: RemindersEvent[] = []
    const rt = createReminderRuntime({
      now: () => NOW,
      corpus: { all: async () => [firingVault()] },
      notifier: { fire: (e) => events.push(e) },
      delivered: makeDelivered(),
      tickMs: GIVEN_TICK_MS,
    })
    rt.start()
    await flush()
    expect(events).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(GIVEN_TICK_MS)
    expect(events).toHaveLength(1)
    rt.close()
  })

  it('marks a fallback attempt once even when the notifier suppresses presentation', async () => {
    vi.useFakeTimers()
    let attempts = 0
    const delivered = makeDelivered()
    const vault: VaultTasks = {
      remote: 'o/r',
      tasks: [
        {
          path: 'task.late.md',
          title: 'late',
          status: 'todo',
          tags: [],
          assignees: [],
          description: '',
          due: '2026-07-27',
        },
      ],
    }
    const rt = createReminderRuntime({
      now: () => '2026-07-28T10:00',
      corpus: { all: async () => [vault] },
      notifier: {
        fire: () => {
          attempts += 1
        },
      },
      delivered,
      tickMs: GIVEN_TICK_MS,
    })
    rt.start()
    await flush()
    await vi.advanceTimersByTimeAsync(GIVEN_TICK_MS)
    expect(attempts).toBe(1)
    rt.close()
  })

  it('does not fire if closed before an in-flight sweep resolves', async () => {
    let resolveAll!: (v: VaultTasks[]) => void
    const gate = new Promise<VaultTasks[]>((r) => {
      resolveAll = r
    })
    const events: RemindersEvent[] = []
    const rt = createReminderRuntime({
      now: () => NOW,
      corpus: { all: () => gate },
      notifier: { fire: (e) => events.push(e) },
      delivered: makeDelivered(),
      tickMs: GIVEN_TICK_MS,
    })
    rt.start()
    rt.close()
    resolveAll([firingVault()])
    await flush()
    expect(events).toHaveLength(0)
  })

  it.each([
    { timing: 'the interval it is given', deps: { tickMs: GIVEN_TICK_MS }, everyMs: GIVEN_TICK_MS },
    { timing: 'its own interval', deps: {}, everyMs: REMINDER_TICK_MS },
  ])('checks at start and once more on $timing', async ({ deps, everyMs }) => {
    vi.useFakeTimers()
    const all = vi.fn(async (): Promise<VaultTasks[]> => [])
    const rt = createReminderRuntime({
      corpus: { all },
      notifier: { fire: () => {} },
      delivered: makeDelivered(),
      ...deps,
    })
    rt.start()
    expect(all).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(everyMs - 1)
    expect(all).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(all).toHaveBeenCalledTimes(2)
    rt.close()
  })

  it('leaves no timer running after close', () => {
    vi.useFakeTimers()
    const rt = createReminderRuntime({
      corpus: { all: async () => [] },
      notifier: { fire: () => {} },
      delivered: makeDelivered(),
    })
    rt.start()
    rt.close()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('runs one loop when started twice, and none when started after close', async () => {
    vi.useFakeTimers()
    const all = vi.fn(async (): Promise<VaultTasks[]> => [])
    const rt = createReminderRuntime({
      corpus: { all },
      notifier: { fire: () => {} },
      delivered: makeDelivered(),
    })
    rt.start()
    rt.start()
    expect(all).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(REMINDER_TICK_MS)
    expect(all).toHaveBeenCalledTimes(2)
    rt.close()
    rt.start()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('logs a check that cannot read the tasks and checks again at the next interval', async () => {
    vi.useFakeTimers()
    const events: RemindersEvent[] = []
    const failure = new Error('vaults unreadable')
    const all = vi
      .fn<() => Promise<VaultTasks[]>>()
      .mockRejectedValueOnce(failure)
      .mockResolvedValue([firingVault()])
    const log = vi.fn()
    const rt = createReminderRuntime({
      now: () => NOW,
      corpus: { all },
      notifier: { fire: (e) => events.push(e) },
      delivered: makeDelivered(),
      log,
    })
    rt.start()
    await flush()
    expect(log).toHaveBeenCalledTimes(1)
    expect(log.mock.calls[0]![0]).toContain(failure.message)
    expect(events).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(REMINDER_TICK_MS)
    expect(log).toHaveBeenCalledTimes(1)
    expect(events).toHaveLength(1)
    rt.close()
  })

  it('keeps checking when the log it reports a failed check to throws', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason)
    }
    process.on('unhandledRejection', onUnhandled)
    const all = vi.fn(async (): Promise<VaultTasks[]> => {
      throw new Error('vaults unreadable')
    })
    const rt = createReminderRuntime({
      corpus: { all },
      notifier: { fire: () => {} },
      delivered: makeDelivered(),
      log: () => {
        throw new Error('the log is closed')
      },
    })
    try {
      rt.start()
      await new Promise((resolve) => setImmediate(resolve))
      await vi.advanceTimersByTimeAsync(REMINDER_TICK_MS)
      await new Promise((resolve) => setImmediate(resolve))
      expect(all).toHaveBeenCalledTimes(2)
      expect(unhandled).toEqual([])
    } finally {
      rt.close()
      process.off('unhandledRejection', onUnhandled)
    }
  })
})
