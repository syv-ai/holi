import type { DeliveredLog } from './delivered-log'
import type { Delivered, FallbackReceipt, SweepMark } from './sweep'

export interface Attempts {
  read(remote: string): Delivered
  fallbackReceipts(): FallbackReceipt
  remember(marks: SweepMark[], fallbackMarks: SweepMark[]): void
  write(remote: string): void
}

const keyOf = (...parts: string[]): string => JSON.stringify(parts)

const validTimestamp = (value: unknown): value is string =>
  typeof value === 'string' && Number.isFinite(Date.parse(value))

function latest(left: Delivered, right: Delivered = {}): Delivered {
  const result: Delivered = {}
  for (const [path, timestamp] of Object.entries({ ...left, ...right })) {
    const other = left[path]
    if (!validTimestamp(timestamp)) {
      if (validTimestamp(other)) result[path] = other
    } else if (!validTimestamp(other) || Date.parse(timestamp) >= Date.parse(other)) {
      result[path] = timestamp
    } else {
      result[path] = other
    }
  }
  return result
}

export function createAttempts(
  delivered: DeliveredLog,
  report: (message: string) => void,
): Attempts {
  const reminders = new Map<string, Delivered>()
  const receipts = new Set<string>()
  const unwritten = new Map<
    string,
    { remote: string; path: string; fireAt: string; kind: 'reminder' | 'overdue'; write(): void }
  >()

  return {
    read(remote) {
      const durable = delivered.readForAttempt(remote)
      const pending = reminders.get(remote) ?? {}
      const merged = latest(durable, pending)
      reminders.set(remote, merged)
      for (const [key, mark] of unwritten) {
        const durableTimestamp = durable[mark.path]
        if (
          mark.remote === remote &&
          mark.kind === 'reminder' &&
          validTimestamp(durableTimestamp) &&
          Date.parse(durableTimestamp) >= Date.parse(mark.fireAt)
        )
          unwritten.delete(key)
      }
      return merged
    },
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
          path,
          fireAt,
          kind: 'reminder',
          write: () => delivered.markDelivered(remote, path, fireAt),
        })
      }
      for (const { remote, path, fireAt: due } of fallbackMarks) {
        receipts.add(keyOf(remote, path, due))
        unwritten.set(keyOf('overdue', remote, path, due), {
          remote,
          path,
          fireAt: due,
          kind: 'overdue',
          write: () => delivered.markFallback(remote, path, due),
        })
      }
    },
    write(remote) {
      const failures: unknown[] = []
      for (const [key, mark] of unwritten) {
        if (mark.remote !== remote) continue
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
