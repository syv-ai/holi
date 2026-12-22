import { startMachineClock, type MachineClock } from '../../../../main/plugin-api'
import { createDeliveredLog } from './delivered-log'
import type { DeliveredLog } from './delivered-log'
import { localNow, sweep } from './sweep'
import type { VaultTasks } from './sweep'
import type { RemindersEvent } from './types'

export interface ReminderRuntime {
  start(): void
  close(): void
}

export interface ReminderRuntimeDeps {
  now?: () => string
  corpus: { all(): Promise<VaultTasks[]> }
  notifier: { fire(event: RemindersEvent): void }
  delivered: DeliveredLog
  tickMs?: number
  viewerLogin?: () => string | null
}

export function createReminderRuntime(deps: ReminderRuntimeDeps): ReminderRuntime {
  const now = deps.now ?? localNow
  const tickMs = deps.tickMs ?? 60_000
  let closed = false
  let clock: MachineClock | null = null

  async function tick(): Promise<void> {
    if (closed) return
    const vaults = await deps.corpus.all()
    if (closed) return
    const { event, marks, fallbackMarks } = sweep(
      vaults,
      now(),
      (remote) => deps.delivered.read(remote),
      deps.viewerLogin?.() ?? null,
      deps.delivered.fallbackReceipts(),
    )
    if (!event) return
    deps.notifier.fire(event)
    for (const m of marks) deps.delivered.markDelivered(m.remote, m.path, m.fireAt)
    for (const m of fallbackMarks) deps.delivered.markFallback(m.remote, m.path, m.fireAt)
  }

  return {
    start() {
      clock = startMachineClock({ everyMs: tickMs, check: tick })
    },
    close() {
      closed = true
      void clock?.stop()
      clock = null
    },
  }
}

export { createDeliveredLog }
