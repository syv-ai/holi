import { nextDueCatchup } from './recurrence'
import { shiftForRollover } from './reminder'
import type { Task, TaskStatus } from './types'

export interface Completion {
  status: TaskStatus
  due?: string
  reminder?: string
}

export interface CompletionStatuses {
  done: TaskStatus
  reopen: TaskStatus
}

export function completeTask(
  task: Pick<Task, 'due' | 'recurrence' | 'reminder'>,
  today: string,
  statuses: CompletionStatuses = { done: 'done', reopen: 'todo' },
): Completion {
  const rolled =
    task.recurrence !== undefined && task.due !== undefined
      ? nextDueCatchup(task.due, task.recurrence, today)
      : null
  if (rolled === null) return { status: statuses.done }
  if (task.reminder === undefined) return { status: statuses.reopen, due: rolled }
  const reminder = shiftForRollover(task.reminder, task.due!, rolled) ?? task.reminder
  return { status: statuses.reopen, due: rolled, reminder }
}
