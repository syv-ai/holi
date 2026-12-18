import {
  DEFAULT_STATUSES,
  isClosedStatus,
  isOverdue,
  pendingFireTime,
  remindsViewer,
  stampDate,
  stampTime,
} from '@holi/shared'
import type { StatusDef, Task } from '@holi/shared'
import type { ReminderFire, RemindersEvent } from './types'

export interface VaultTasks {
  remote: string
  tasks: Task[]
  statuses?: readonly StatusDef[] | null
}

export type Delivered = Record<string, string>

const COALESCE_THRESHOLD = 3

export interface SweepMark {
  remote: string
  path: string
  fireAt: string
}

export interface FallbackReceipt {
  has(remote: string, path: string, due: string): boolean
}

function dueOccurrence(due: string): string | null {
  const date = stampDate(due)
  if (date === null) return null
  const time = stampTime(due)
  return time === null ? date : `${date}T${time}`
}

export function localNow(): string {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function sweep(
  vaults: VaultTasks[],
  now: string,
  delivered: (remote: string) => Delivered,
  viewer: string | null = null,
  fallbackDelivered: FallbackReceipt = { has: () => false },
): { event: RemindersEvent | null; marks: SweepMark[]; fallbackMarks: SweepMark[] } {
  const fires: ReminderFire[] = []
  const marks: SweepMark[] = []
  const fallbackMarks: SweepMark[] = []

  for (const { remote, tasks, statuses } of vaults) {
    const read = delivered(remote)
    for (const t of tasks) {
      if (!remindsViewer(t, viewer)) continue
      const fire = pendingFireTime(t.status, t.reminder, read[t.path])
      if (fire !== null && fire <= now) {
        fires.push({ remote, path: t.path, title: t.title, fireAt: fire })
        marks.push({ remote, path: t.path, fireAt: fire })
        continue
      }

      const due = t.reminder === undefined ? t.due : undefined
      if (due === undefined || t.reminder !== undefined || fire !== null) continue
      const occurrence = dueOccurrence(due)
      if (
        occurrence === null ||
        statuses === null ||
        isClosedStatus(statuses ?? DEFAULT_STATUSES, t.status) ||
        !isOverdue(occurrence, now) ||
        fallbackDelivered.has(remote, t.path, occurrence)
      )
        continue
      fires.push({
        remote,
        path: t.path,
        title: t.title,
        fireAt: now,
        due: occurrence,
        overdue: true,
      })
      fallbackMarks.push({ remote, path: t.path, fireAt: occurrence })
    }
  }

  if (fires.length === 0) return { event: null, marks: [], fallbackMarks: [] }
  return {
    event: { fires, coalesced: fires.length > COALESCE_THRESHOLD, firedAt: now },
    marks,
    fallbackMarks,
  }
}
