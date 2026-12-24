import type { DeliveredLog } from './delivered-log'
import type { Delivered, FallbackReceipt, SweepMark } from './sweep'

export interface Attempts {
  read(remote: string): Delivered
  fallbackReceipts(): FallbackReceipt
  remember(marks: SweepMark[], fallbackMarks: SweepMark[]): void
  write(remotes: ReadonlySet<string>): void
}

const keyOf = (...parts: string[]): string => JSON.stringify(parts)

export function createAttempts(
  delivered: DeliveredLog,
  report: (message: string) => void,
): Attempts {
  const reminders = new Map<string, Delivered>()
  const receipts = new Set<string>()
  const unwritten = new Map<string, { remote: string; write(): void }>()

  return {
    read: (remote) => ({ ...delivered.read(remote), ...reminders.get(remote) }),
    fallbackReceipts() {
      const written = delivered.fallbackReceipts()
      return {
        has: (remote, path, due) =>
          receipts.has(keyOf(remote, path, due)) || written.has(remote, path, due),
      }
    },
    remember(marks, fallbackMarks) {
      for (const { remote, path, fireAt } of marks) {
        reminders.set(remote, { ...reminders.get(remote), [path]: fireAt })
        unwritten.set(keyOf('reminder', remote, path), {
          remote,
          write: () => delivered.markDelivered(remote, path, fireAt),
        })
      }
      for (const { remote, path, fireAt: due } of fallbackMarks) {
        receipts.add(keyOf(remote, path, due))
        unwritten.set(keyOf('overdue', remote, path, due), {
          remote,
          write: () => delivered.markFallback(remote, path, due),
        })
      }
    },
    write(remotes) {
      const failures: unknown[] = []
      for (const [key, mark] of unwritten) {
        if (!remotes.has(mark.remote)) continue
        try {
          mark.write()
          unwritten.delete(key)
        } catch (error) {
          failures.push(error)
        }
      }
      if (failures.length > 0)
        report(`${failures.length} delivered marks not written: ${String(failures[0])}`)
    },
  }
}
