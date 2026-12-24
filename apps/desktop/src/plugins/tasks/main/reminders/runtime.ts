import { startMachineClock, type MachineClock } from '../../../../main/plugin-api'
import { createAttempts } from './attempts'
import { createDeliveredLog } from './delivered-log'
import type { DeliveredLog } from './delivered-log'
import { RemindersNotShownError } from './notify'
import { localNow, sweep } from './sweep'
import type { SweepMark, VaultTasks } from './sweep'
import type { RemindersEvent } from './types'

/** @public */
export const REMINDER_TICK_MS = 60_000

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
  log?: (message: string) => void
}

export function createReminderRuntime(deps: ReminderRuntimeDeps): ReminderRuntime {
  const now = deps.now ?? localNow
  const tickMs = deps.tickMs ?? REMINDER_TICK_MS
  const log = deps.log ?? ((message: string) => console.warn(`[reminders] ${message}`))
  const report = (message: string): void => {
    try {
      log(message)
    } catch {
      return
    }
  }
  const attempts = createAttempts(deps.delivered, report)
  let closed = false
  let clock: MachineClock | null = null
  let checking: Promise<void> | null = null

  function show(event: RemindersEvent): (mark: SweepMark) => boolean {
    try {
      deps.notifier.fire(event)
      return () => true
    } catch (error) {
      report(`notification failed: ${String(error)}`)
      const notShown = error instanceof RemindersNotShownError ? error.fires : event.fires
      return (mark) => !notShown.some((f) => f.remote === mark.remote && f.path === mark.path)
    }
  }

  async function checkNow(): Promise<void> {
    const vaults = await deps.corpus.all()
    if (closed) return
    const { event, marks, fallbackMarks } = sweep(
      vaults,
      now(),
      attempts.read,
      deps.viewerLogin?.() ?? null,
      attempts.fallbackReceipts(),
    )
    if (event) {
      const shown = show(event)
      attempts.remember(marks.filter(shown), fallbackMarks.filter(shown))
    }
    attempts.write(new Set(vaults.map((v) => v.remote)))
  }

  async function check(): Promise<void> {
    if (checking !== null) return checking
    checking = checkNow().catch((error: unknown) => {
      if (!closed) report(`check failed: ${String(error)}`)
    })
    try {
      await checking
    } finally {
      checking = null
    }
  }

  return {
    start() {
      if (closed || clock !== null) return
      clock = startMachineClock({
        everyMs: tickMs,
        check,
      })
    },
    close() {
      closed = true
      void clock?.stop()
      clock = null
    },
  }
}

export { createDeliveredLog }
