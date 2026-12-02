/**
 * What a board card's right-click menu does, and what clearing a Done column
 * asks first (docs/features/planning.md). Every write is one the rest of
 * planning already makes (a field patch, a delete); this only puts them in a
 * menu. A delete is confirmed before anything is removed, and a failure is a
 * toast.
 */
import { useState, type ReactNode } from 'react'
import {
  columnFor,
  DAY_MS,
  dayAfter,
  formatDate,
  formatWikiLink,
  isPrivateTask,
  localDate,
  parseDate,
  stampTime,
  withTime,
  type StatusDef,
  type Task,
} from '@holi/shared'
import { useAtomValue, useSetAtom } from 'jotai'
import { toast } from 'sonner'

import { Calendar } from '@/components/ui/calendar'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { ConfirmDialog } from '@/composites/confirm-dialog'
import type { MenuAction } from '@/composites/menu-actions'
import { PRIORITIES, stampDay } from '@/lib/planning'
import { canStartConversationAtom, startSessionWithFilesAtom } from '@/state/agents-slots'
import { deleteTasksAtom, patchTaskAtom } from '@/state/tasks'
import { usePlanningVisible } from './planning-visibility'
import { reportError } from './report-error'

/** What a delete removes, and how the dialog names it. */
interface Deleting {
  tasks: readonly Task[]
  title: string
}

/** A day `days` after `day`, both `YYYY-MM-DD`. */
function daysAfter(day: string, days: number): string {
  return formatDate((parseDate(day) ?? 0) + days * DAY_MS)
}

/** `day`, keeping the time of day the task's due date had. */
function dueOn(task: Task, day: string): string {
  const time = task.due === undefined ? null : stampTime(task.due)
  return (time === null ? null : withTime(day, time)) ?? day
}

function deleteSentence(tasks: readonly Task[]): string {
  const local = tasks.filter((t) => isPrivateTask(t.path)).length
  const one = tasks.length === 1
  const leave = one ? 'It leaves the vault' : 'They leave the vault'
  if (local === 0) return `${leave}. Git history keeps ${one ? 'it' : 'them'}.`
  if (local === tasks.length) {
    return `${one ? 'It is' : 'They are'} private to this machine, so nothing keeps a copy.`
  }
  return `${leave}. ${local} of them ${local === 1 ? 'is' : 'are'} private to this machine and cannot be recovered.`
}

export function useTaskMenu({
  statuses,
  people,
  today,
  onOpenTask,
  onMove,
}: {
  statuses: readonly StatusDef[]
  /** Everyone a task can be assigned to. */
  people: readonly string[]
  today: string
  onOpenTask: (path: string) => void
  onMove: (task: Task, status: string) => void
}): {
  /** The card's menu. */
  actions: (task: Task) => MenuAction[]
  /** Ask, then delete every one of `tasks`: a Done column's Clear. */
  clear: (tasks: readonly Task[], column: string) => void
  /** The dialogs the menu opens, to render once beside the board. */
  dialogs: ReactNode
} {
  const visible = usePlanningVisible()
  const patch = useSetAtom(patchTaskAtom)
  const remove = useSetAtom(deleteTasksAtom)
  const canStartSession = useAtomValue(canStartConversationAtom)
  const startSession = useSetAtom(startSessionWithFilesAtom)
  const [deleting, setDeleting] = useState<Deleting | null>(null)
  const [picking, setPicking] = useState<Task | null>(null)

  const write = (task: Task, fields: Record<string, unknown>) => {
    patch(task.path, fields).catch(reportError('The task could not be saved'))
  }

  const copyLink = async (task: Task) => {
    try {
      await navigator.clipboard.writeText(formatWikiLink(task.path))
      toast.success('Link copied', { description: task.title })
    } catch {
      toast.error('Copy failed', { description: 'The clipboard could not be written.' })
    }
  }

  const actions = (task: Task): MenuAction[] => {
    const column = columnFor(statuses, task.status).id
    const due: MenuAction[] = [
      { kind: 'item', label: 'Today', run: () => write(task, { due: dueOn(task, today) }) },
      {
        kind: 'item',
        label: 'Tomorrow',
        run: () => write(task, { due: dueOn(task, dayAfter(today)) }),
      },
      {
        kind: 'item',
        label: 'Next week',
        run: () => write(task, { due: dueOn(task, daysAfter(today, 7)) }),
      },
      { kind: 'separator' },
      { kind: 'item', label: 'Pick…', run: () => setPicking(task) },
      ...(task.due === undefined
        ? []
        : ([
            { kind: 'item', label: 'No due date', run: () => write(task, { due: null }) },
          ] satisfies MenuAction[])),
    ]
    return [
      {
        kind: 'sub',
        label: 'Move to',
        items: statuses.map((status) => ({
          kind: 'check',
          label: status.name,
          checked: status.id === column,
          toggle: () => {
            if (status.id !== column) onMove(task, status.id)
          },
        })),
      },
      { kind: 'item', label: 'Open beside', run: () => onOpenTask(task.path) },
      { kind: 'separator' },
      ...(people.length > 0
        ? ([
            {
              kind: 'sub',
              label: 'Assign',
              items: people.map((login) => {
                const on = task.assignees.includes(login)
                return {
                  kind: 'check',
                  label: login,
                  checked: on,
                  toggle: () =>
                    write(task, {
                      assignees: on
                        ? task.assignees.filter((l) => l !== login)
                        : [...task.assignees, login],
                    }),
                }
              }),
            },
          ] satisfies MenuAction[])
        : []),
      { kind: 'sub', label: 'Due date', items: due },
      {
        kind: 'sub',
        label: 'Priority',
        items: [
          ...PRIORITIES.map((priority): MenuAction => ({
            kind: 'check',
            label: priority.name,
            checked: task.priority === priority.id,
            toggle: () => write(task, { priority: priority.id }),
          })),
          {
            kind: 'check',
            label: 'No priority',
            checked: task.priority === undefined,
            toggle: () => write(task, { priority: null }),
          },
        ],
      },
      { kind: 'separator' },
      ...(canStartSession
        ? ([
            {
              kind: 'item',
              label: 'Start session with this task',
              run: () => void startSession([{ path: task.path, folder: false }]),
            },
          ] satisfies MenuAction[])
        : []),
      { kind: 'item', label: 'Copy link', run: () => void copyLink(task) },
      { kind: 'separator' },
      {
        kind: 'item',
        label: 'Delete',
        destructive: true,
        run: () => setDeleting({ tasks: [task], title: `Delete “${task.title}”?` }),
      },
    ]
  }

  const clear = (tasks: readonly Task[], column: string) => {
    if (tasks.length === 0) return
    const count = tasks.length === 1 ? '1 task' : `${tasks.length} tasks`
    setDeleting({ tasks, title: `Delete the ${count} in ${column}?` })
  }

  const dialogs = (
    <>
      <ConfirmDialog
        open={visible && deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null)
        }}
        size="sm"
        destructive
        title={deleting?.title ?? ''}
        description={deleting === null ? undefined : deleteSentence(deleting.tasks)}
        confirmLabel="Delete"
        onConfirm={() =>
          deleting === null ? undefined : remove(deleting.tasks.map((t) => t.path))
        }
      />
      <Dialog
        open={visible && picking !== null}
        onOpenChange={(open) => {
          if (!open) setPicking(null)
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Due date</DialogTitle>
            <DialogDescription>{picking?.title}</DialogDescription>
          </DialogHeader>
          <Calendar
            mode="single"
            className="mx-auto"
            selected={stampDay(picking?.due)}
            defaultMonth={stampDay(picking?.due ?? today)}
            onSelect={(day) => {
              if (day !== undefined && picking !== null) {
                write(picking, { due: dueOn(picking, localDate(day)) })
              }
              setPicking(null)
            }}
          />
        </DialogContent>
      </Dialog>
    </>
  )

  return { actions, clear, dialogs }
}
