/**
 * Stats: the tasks at a glance. Progress and Coming up on the left, Recent
 * activity on the right, read from the task files and git's log. It counts
 * every task: the toolbar's search and filters narrow the other layouts.
 */
import { useEffect, useState, type ReactNode } from 'react'
import { columnFor, isOverdue, type StatusDef, type Task } from '@holi/shared'
import { useAtomValue } from 'jotai'
import { CalendarCheckIcon, PlusIcon } from 'lucide-react'

import { Badge } from '@/components/ui/badge'
import { Frame, FrameHeader, FramePanel, FrameTitle } from '@/components/ui/frame'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/cn'
import { CATEGORY_DOT, comingUp, progressSummary } from '@/lib/planning'
import { relativeTime } from '@/lib/relative-time'
import { trpc } from '@/lib/trpc'
import { historyEpochsAtom } from '@/state/vaults'
import { ProgressStats } from './progress-stats'
import { ActivityTimeline } from './activity-timeline'
import type { ActivityItem } from './activity-data'
import { RegionEmpty, RegionError } from './states'
import { PlanningPeopleStack } from './planning-visibility'
import { DateBadge, PriorityBadge, StatusBadge } from './task-bits'

/** A titled panel: the Stats layout's one container. */
function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Frame className="w-full">
      <FrameHeader className="min-h-9 flex-row items-center justify-between">
        <FrameTitle>{title}</FrameTitle>
      </FrameHeader>
      <FramePanel>{children}</FramePanel>
    </Frame>
  )
}

function LinesSkeleton({ lines = 3 }: { lines?: number }) {
  return (
    <div className="flex flex-col gap-2" role="status" aria-label="Loading">
      {Array.from({ length: lines }, (_, i) => (
        <Skeleton key={i} className={cn('h-4', i === lines - 1 ? 'w-2/3' : 'w-full')} />
      ))}
    </div>
  )
}

export interface PlanningStatsProps {
  tasks: readonly Task[]
  tasksLoading: boolean
  statuses: readonly StatusDef[]
  now: string
  today: string
  onOpenTask: (path: string) => void
  onShowStatus: (status: string) => void
  onNewTask: () => void
  visible: boolean
}

export function PlanningStats({
  tasks,
  tasksLoading,
  statuses,
  now,
  today,
  onOpenTask,
  onShowStatus,
  onNewTask,
  visible,
}: PlanningStatsProps) {
  const summary = progressSummary(tasks, statuses, now)
  const soon = comingUp(tasks, statuses)

  return (
    <div className="grid w-full max-w-6xl grid-cols-1 gap-6 lg:grid-cols-3">
      <div className="flex min-w-0 flex-col gap-6 lg:col-span-2">
        {tasksLoading ? (
          <Section title="Progress">
            <LinesSkeleton lines={4} />
          </Section>
        ) : (
          <ProgressStats
            title="Progress"
            doneLabel="Tasks done"
            done={summary.done}
            total={summary.total}
            percent={summary.percent}
            meta={
              summary.overdue > 0 ? (
                <Badge variant="destructive">{summary.overdue} overdue</Badge>
              ) : null
            }
            buckets={summary.byStatus.map(({ status, count }) => ({
              id: status.id,
              label: status.name,
              value: count,
              dotClassName: CATEGORY_DOT[status.category],
            }))}
            onSelectBucket={onShowStatus}
          />
        )}

        <Section title="Coming up">
          {tasksLoading ? (
            <LinesSkeleton />
          ) : soon.length === 0 ? (
            <RegionEmpty
              icon={CalendarCheckIcon}
              title="Nothing scheduled"
              description="Open tasks with a due date show up here, soonest first."
              action={
                <Button variant="outline" size="sm" onClick={onNewTask}>
                  <PlusIcon data-icon="inline-start" aria-hidden="true" />
                  New task
                </Button>
              }
            />
          ) : (
            <ul className="-my-1 flex flex-col">
              {soon.map((task) => (
                <ComingUpRow
                  key={task.path}
                  task={task}
                  statuses={statuses}
                  now={now}
                  today={today}
                  onOpen={() => onOpenTask(task.path)}
                />
              ))}
            </ul>
          )}
        </Section>
      </div>

      <div className="flex min-w-0 flex-col gap-6">
        <RecentActivity tasks={tasks} onOpen={onOpenTask} visible={visible} />
      </div>
    </div>
  )
}

function ComingUpRow({
  task,
  statuses,
  now,
  today,
  onOpen,
}: {
  task: Task
  statuses: readonly StatusDef[]
  now: string
  today: string
  onOpen: () => void
}) {
  const status = columnFor(statuses, task.status)
  const overdue = task.due !== undefined && isOverdue(task.due, now)
  return (
    <li className="-mx-2">
      <Button
        type="button"
        variant="ghost"
        size="inline"
        onClick={onOpen}
        className="w-full justify-start text-left"
      >
        <span className="flex w-full min-w-0 items-center gap-3 px-2 py-1.5">
          <span className="min-w-0 flex-1 truncate text-sm font-medium">{task.title}</span>
          <span className="hidden sm:inline-flex">
            <StatusBadge status={status} />
          </span>
          {task.priority !== undefined ? (
            <span className="hidden md:inline-flex">
              <PriorityBadge priority={task.priority} />
            </span>
          ) : null}
          <PlanningPeopleStack logins={task.assignees} max={2} />
          <DateBadge stamp={task.due!} today={today} overdue={overdue} label="Due" />
        </span>
      </Button>
    </li>
  )
}

/** One line in place of an empty state, where there is nothing to do next. */
function Quiet({ children }: { children: ReactNode }) {
  return <p className="text-muted-foreground text-sm">{children}</p>
}

type Activity =
  | { state: 'loading' }
  | { state: 'error'; message: string }
  | { state: 'ready'; items: ActivityItem[] }

/** What changed lately: commits that touched a task file, newest first.
 *  Autosave commits name only the file, so the verb is "changed" until
 *  commits say more. */
function RecentActivity({
  tasks,
  onOpen,
  visible,
}: {
  tasks: readonly Task[]
  onOpen: (path: string) => void
  visible: boolean
}) {
  const epochs = useAtomValue(historyEpochsAtom)
  const [retry, setRetry] = useState(0)
  const [activity, setActivity] = useState<Activity>({ state: 'loading' })
  const titles = new Map(tasks.map((t) => [t.path, t.title]))

  useEffect(() => {
    if (!visible) return
    let live = true
    setActivity((current) => (current.state === 'ready' ? current : { state: 'loading' }))
    trpc.history.activity
      .query()
      .then((entries) => {
        if (!live) return
        const items: ActivityItem[] = []
        for (const { commit, files } of entries) {
          for (const path of files) {
            if (!/(^|\/)task\.[^/]*\.md$/.test(path)) continue
            items.push({
              id: items.length + 1,
              actor: commit.author,
              action: 'changed',
              target: path,
              path,
              date: relativeTime(commit.date),
              dateTime: commit.date,
            })
            if (items.length >= 8) break
          }
          if (items.length >= 8) break
        }
        setActivity({ state: 'ready', items })
      })
      .catch((err: unknown) => {
        if (live) {
          setActivity({
            state: 'error',
            message: err instanceof Error ? err.message : String(err),
          })
        }
      })
    return () => {
      live = false
    }
  }, [epochs.all, retry, visible])

  return (
    <Section title="Recent activity">
      {activity.state === 'loading' ? (
        <LinesSkeleton lines={4} />
      ) : activity.state === 'error' ? (
        <RegionError
          title="History could not be read"
          message={activity.message}
          onRetry={() => setRetry((n) => n + 1)}
        />
      ) : activity.items.length === 0 ? (
        <Quiet>No changes to tasks yet.</Quiet>
      ) : (
        <ActivityTimeline
          items={activity.items.map((item) => ({
            ...item,
            target: titles.get(item.path!) ?? item.target.split('/').at(-1)!,
            path: item.path !== undefined && titles.has(item.path) ? item.path : undefined,
          }))}
          onOpen={onOpen}
        />
      )}
    </Section>
  )
}
