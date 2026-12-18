import { ANCHOR_HOUR, DAY_MS, formatStamp, parseStamp, stampDate, stampEpoch } from '@holi/shared'
import type { TaskStatus } from './types'

export function pendingFireTime(
  status: TaskStatus,
  reminder: string | undefined,
  remindedAtLocal: string | undefined,
): string | null {
  if (status === 'done' || reminder === undefined) return null
  const epoch = stampEpoch(reminder, ANCHOR_HOUR)
  if (epoch === null) return null
  const fire = formatStamp(epoch, true)
  const last = remindedAtLocal === undefined ? null : stampEpoch(remindedAtLocal, ANCHOR_HOUR)
  if (last !== null && last >= epoch) return null
  return fire
}

export function shiftForRollover(reminder: string, oldDue: string, newDue: string): string | null {
  const at = parseStamp(reminder)
  const from = stampEpoch(stampDate(oldDue) ?? '', 0)
  const to = stampEpoch(stampDate(newDue) ?? '', 0)
  if (at === null || from === null || to === null) return null
  const days = Math.round((to - from) / DAY_MS)
  return formatStamp(at.epoch + days * DAY_MS, at.timed)
}
