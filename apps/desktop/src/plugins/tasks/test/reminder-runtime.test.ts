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
      tickMs: 60_000,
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
      tickMs: 60_000,
    })
    rt.start()
    await flush()
    expect(events).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(60_000)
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
      tickMs: 60_000,
    })
    rt.start()
    await flush()
    await vi.advanceTimersByTimeAsync(60_000)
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
      tickMs: 60_000,
    })
    rt.start()
    rt.close()
    resolveAll([firingVault()])
    await flush()
    expect(events).toHaveLength(0)
  })

  it('checks at start and once more each interval', async () => {
    vi.useFakeTimers()
    const all = vi.fn(async (): Promise<VaultTasks[]> => [])
    const rt = createReminderRuntime({
      corpus: { all },
      notifier: { fire: () => {} },
      delivered: makeDelivered(),
    })
    rt.start()
    expect(all).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(REMINDER_TICK_MS - 1)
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
})
