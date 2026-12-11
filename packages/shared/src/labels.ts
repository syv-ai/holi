import { stampDate, stampEpoch, stampTime } from '@holi/shared'
import type { Task } from './types'

export type VirtualLabel = 'overdue' | 'p0' | 'p1' | 'p2' | 'p3'

const PRIORITY_LABEL = { urgent: 'p0', high: 'p1', medium: 'p2', low: 'p3' } as const

export type IsClosed = (status: string) => boolean
const closedIfDone: IsClosed = (status) => status === 'done'

export function isOverdue(due: string, now: string): boolean {
  const at = stampEpoch(due, 0)
  if (at === null) return false
  if (stampTime(due) !== null) {
    const nowEpoch = stampEpoch(now, 0)
    return nowEpoch !== null && at < nowEpoch
  }
  const today = stampDate(now)
  return today !== null && due < today
}

export function virtualLabels(
  task: Pick<Task, 'due' | 'priority' | 'status'>,
  now: string,
  isClosed: IsClosed = closedIfDone,
): VirtualLabel[] {
  const labels: VirtualLabel[] = []
  if (!isClosed(task.status) && task.due !== undefined && isOverdue(task.due, now)) {
    labels.push('overdue')
  }
  if (task.priority !== undefined) labels.push(PRIORITY_LABEL[task.priority])
  return labels
}

export function allLabels(
  task: Pick<Task, 'due' | 'priority' | 'status' | 'tags'>,
  now: string,
  isClosed: IsClosed = closedIfDone,
): string[] {
  return [...virtualLabels(task, now, isClosed), ...task.tags]
}
