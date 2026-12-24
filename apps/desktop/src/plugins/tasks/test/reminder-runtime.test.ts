import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DeliveredLog } from '../main/reminders/delivered-log'
import { createNotifier } from '../main/reminders/notify'
import {
  createReminderRuntime,
  REMINDER_TICK_MS,
  type ReminderRuntimeDeps,
} from '../main/reminders/runtime'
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
    readForAttempt: (remote) => store.get(remote) ?? {},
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

const corpusOf = (all: () => Promise<VaultTasks[]>): ReminderRuntimeDeps['corpus'] => ({
  read: async (found) => (await all()).forEach(found),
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
      corpus: corpusOf(async () => [firingVault()]),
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

  it('does not publish while receipt settings are unreadable, then recovers', async () => {
    vi.useFakeTimers()
    let recovered = false
    const events: RemindersEvent[] = []
    const stored = makeDelivered()
    const delivered: DeliveredLog = {
      ...stored,
      readForAttempt: (remote) => {
        if (!recovered) throw new Error('settings are unreadable')
        return stored.read(remote)
      },
      fallbackReceipts: () => ({
        has: (remote, path, due) => {
          if (!recovered) throw new Error('settings are unreadable')
          return stored.fallbackReceipts().has(remote, path, due)
        },
      }),
    }
    const rt = createReminderRuntime({
      now: () => NOW,
      corpus: corpusOf(async () => [firingVault()]),
      notifier: { fire: (event) => events.push(event) },
      delivered,
    })
    rt.start()
    await flush()
    expect(events).toHaveLength(0)
    recovered = true
    await vi.advanceTimersByTimeAsync(REMINDER_TICK_MS)
    expect(events).toHaveLength(1)
    rt.close()
  })

  it('does not re-fire on the next tick — the watermark holds', async () => {
    vi.useFakeTimers()
    const events: RemindersEvent[] = []
    const rt = createReminderRuntime({
      now: () => NOW,
      corpus: corpusOf(async () => [firingVault()]),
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
      corpus: corpusOf(async () => [vault]),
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
      corpus: corpusOf(() => gate),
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
      corpus: corpusOf(all),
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
      corpus: corpusOf(async () => []),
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
      corpus: corpusOf(all),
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
      corpus: corpusOf(all),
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
      corpus: corpusOf(all),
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

  describe('when a mark cannot be written', () => {
    const vaultOf = (...tasks: Partial<VaultTasks['tasks'][number]>[]): VaultTasks => ({
      remote: 'o/r',
      tasks: tasks.map((task) => ({ ...firingVault().tasks[0]!, ...task })),
    })
    const twoReminders = vaultOf(
      { path: 'task.a.md', title: 'a' },
      { path: 'task.b.md', title: 'b' },
    )
    const overdue = vaultOf({ path: 'task.late.md', due: '2026-07-27', reminder: undefined })

    function failing(delivered: DeliveredLog, fails: (path: string) => boolean): DeliveredLog {
      const refuse = (path: string): void => {
        if (fails(path)) throw new Error('read-only folder')
      }
      return {
        ...delivered,
        readForAttempt: delivered.readForAttempt,
        markDelivered: (remote, path, fireAt) => {
          refuse(path)
          delivered.markDelivered(remote, path, fireAt)
        },
        markFallback: (remote, path, due) => {
          refuse(path)
          delivered.markFallback(remote, path, due)
        },
      }
    }

    function run(vaults: VaultTasks[], delivered: DeliveredLog) {
      const notified: string[] = []
      const log = vi.fn()
      const rt = createReminderRuntime({
        now: () => NOW,
        corpus: corpusOf(async () => vaults),
        notifier: { fire: (e) => void notified.push(...e.fires.map((f) => f.path)) },
        delivered,
        log,
      })
      rt.start()
      return { rt, notified, log }
    }

    it.each([
      { kind: 'a reminder', vault: vaultOf({}) },
      { kind: 'an overdue task', vault: overdue },
    ])('notifies once for $kind, and records it when writing works again', async ({ vault }) => {
      vi.useFakeTimers()
      const store = makeDelivered()
      let broken = true
      const { rt, notified, log } = run(
        [vault],
        failing(store, () => broken),
      )
      await vi.advanceTimersByTimeAsync(3 * REMINDER_TICK_MS)
      expect(notified).toEqual([vault.tasks[0]!.path])
      expect(log).toHaveBeenCalled()

      broken = false
      await vi.advanceTimersByTimeAsync(REMINDER_TICK_MS)
      rt.close()
      const restarted = run([vault], store)
      await vi.advanceTimersByTimeAsync(REMINDER_TICK_MS)
      restarted.rt.close()
      expect(notified).toHaveLength(1)
      expect(restarted.notified).toEqual([])
    })

    it('notifies once for a task whose earlier reminder is on record', async () => {
      vi.useFakeTimers()
      const delivered = makeDelivered()
      delivered.markDelivered('o/r', 'task.t.md', '2026-07-21T09:00')
      const { rt, notified } = run(
        [firingVault()],
        failing(delivered, () => true),
      )
      await vi.advanceTimersByTimeAsync(3 * REMINDER_TICK_MS)
      expect(notified).toEqual(['task.t.md'])
      rt.close()
    })

    it('notifies for the same overdue task in each vault', async () => {
      vi.useFakeTimers()
      const { rt, notified } = run(
        [overdue, { ...overdue, remote: 'o/other' }],
        failing(makeDelivered(), () => true),
      )
      await vi.advanceTimersByTimeAsync(2 * REMINDER_TICK_MS)
      rt.close()
      expect(notified).toEqual(['task.late.md', 'task.late.md'])
    })

    it('notifies again after a restart when the mark was never written', async () => {
      vi.useFakeTimers()
      const store = makeDelivered()
      for (let start = 0; start < 2; start++) {
        const { rt, notified } = run(
          [vaultOf({})],
          failing(store, () => true),
        )
        await vi.advanceTimersByTimeAsync(REMINDER_TICK_MS)
        rt.close()
        expect(notified).toEqual(['task.t.md'])
      }
    })

    it('records the other reminders of the same check', async () => {
      vi.useFakeTimers()
      const store = makeDelivered()
      const { rt, notified } = run(
        [twoReminders],
        failing(store, (path) => path === 'task.a.md'),
      )
      await vi.advanceTimersByTimeAsync(2 * REMINDER_TICK_MS)
      rt.close()
      expect(notified).toEqual(['task.a.md', 'task.b.md'])
      expect(store.read('o/r')).toEqual({ 'task.b.md': '2026-07-28T09:00' })
    })

    it('still notifies a later reminder of the same task, and records only that one', async () => {
      vi.useFakeTimers()
      const store = makeDelivered()
      let broken = true
      const vault = vaultOf({})
      const { rt, notified } = run(
        [vault],
        failing(store, () => broken),
      )
      await vi.advanceTimersByTimeAsync(REMINDER_TICK_MS)
      vault.tasks[0]!.reminder = '2026-07-28T09:30'
      await vi.advanceTimersByTimeAsync(REMINDER_TICK_MS)
      broken = false
      await vi.advanceTimersByTimeAsync(REMINDER_TICK_MS)
      rt.close()
      expect(notified).toEqual(['task.t.md', 'task.t.md'])
      expect(store.read('o/r')).toEqual({ 'task.t.md': '2026-07-28T09:30' })
    })

    it.each([
      { kind: 'reminder', task: {} },
      { kind: 'overdue task', task: { due: '2026-07-27', reminder: undefined } },
    ])('tries only the $kind whose notification failed again', async ({ task }) => {
      vi.useFakeTimers()
      const shown: string[] = []
      let refused = false
      const rt = createReminderRuntime({
        now: () => NOW,
        corpus: corpusOf(async () => [
          vaultOf(
            { ...task, path: 'task.a.md', title: 'first' },
            { ...task, path: 'task.b.md', title: 'second' },
          ),
        ]),
        notifier: createNotifier({
          open: () => {},
          notify: ({ title }) => {
            if (title.endsWith('first') && !refused) {
              refused = true
              throw new Error('no notification centre')
            }
            shown.push(title)
          },
        }),
        delivered: makeDelivered(),
        log: () => {},
      })
      rt.start()
      await vi.advanceTimersByTimeAsync(2 * REMINDER_TICK_MS)
      rt.close()
      expect(shown).toEqual([expect.stringMatching(/second$/), expect.stringMatching(/first$/)])
    })
  })
})
