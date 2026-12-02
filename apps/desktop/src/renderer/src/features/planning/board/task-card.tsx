// ReUI block: @reui/kanban-board-6 (`npx shadcn@latest view @reui/kanban-board-6` shows the published source)
/**
 * A task on the board: kanban-board-6's ticket card, carrying a task file.
 * The title leads; under it when the task starts and how big it is, in the
 * caption role, then its priority and labels as solid badges. Its SLA chip is
 * the due date (overdue reads as the block's breach risk, due within two days
 * as its watch), and its assignee line the first person the task is for.
 *
 * A done card leads with a success check and mutes its title, unstruck, and
 * drops its priority: the work is finished, so how urgent it was is noise.
 *
 * Right-click opens the card's menu (`useTaskMenu`): the same edits the
 * task's own fields make, without opening it.
 */
import { useState, type ComponentProps } from 'react'
import { stampTime, type Task } from '@holi/shared'
import { CircleCheckIcon, ClockIcon } from 'lucide-react'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from '@/components/ui/context-menu'
import { KanbanItem, KanbanItemHandle } from '@/components/ui/kanban'
import { cn } from '@/lib/cn'
import { ContextMenuActions, type MenuAction } from '@/composites/menu-actions'
import { PersonAvatar } from '@/composites/person-avatar'
import { usePlanningVisible } from '../planning-visibility'
import { PriorityBadge, PrivateMark, TagBadges } from '../task-bits'
import { daysUntil, shortDate } from '@/lib/planning'

import { Item, ItemContent, ItemFooter, ItemHeader } from '@/components/ui/item'

type DueState = 'normal' | 'watch' | 'today' | 'risk' | 'cleared'

const DUE_STATE_VARIANT = {
  normal: 'info',
  watch: 'warning',
  today: 'warning',
  risk: 'destructive',
  cleared: 'success',
} as const satisfies Record<DueState, string>

/** The chip's name, worded like `DateBadge`'s everywhere else. */
const DUE_STATE_LABEL: Record<DueState, (date: string) => string> = {
  normal: (date) => `Due ${date}`,
  watch: (date) => `Due ${date}, soon`,
  today: (date) => `Due today, ${date}`,
  risk: (date) => `Due ${date}, overdue`,
  cleared: (date) => `Was due ${date}`,
}

/** What the board needs to draw one card. */
export interface CardContext {
  today: string
  isOverdue: (task: Task) => boolean
  onOpenTask: (path: string) => void
  /** The card's right-click menu; none on a card being dragged. */
  actions?: (task: Task) => MenuAction[]
}

function dueState(task: Task, context: CardContext, isDone: boolean) {
  if (isDone) return 'cleared'
  if (context.isOverdue(task)) return 'risk'
  const days = task.due !== undefined ? daysUntil(context.today, task.due) : null
  if (days === 0) return 'today'
  return days !== null && days > 0 && days <= 2 ? 'watch' : 'normal'
}

function DueChip({
  due,
  state,
  today,
  className,
}: {
  due: string
  state: DueState
  today: string
  className?: string
}) {
  const day = shortDate(due, today)
  const time = stampTime(due)
  const date = time === null ? day : `${day}, ${time}`
  return (
    <Badge
      variant={DUE_STATE_VARIANT[state]}
      size="lg"
      className={className}
      aria-label={DUE_STATE_LABEL[state](date)}
    >
      <ClockIcon aria-hidden="true" />
      {state === 'today' || state === 'risk' ? (
        <span className="shrink-0 font-semibold">
          {state === 'today' ? 'Due today' : 'Overdue'}
        </span>
      ) : null}
      <span className="shrink-0 font-semibold tabular-nums">{date}</span>
    </Badge>
  )
}

function AssigneeLine({ logins }: { logins: readonly string[] }) {
  const [login] = logins
  if (login === undefined) return null
  const rest = logins.length - 1
  return (
    <div className="flex min-w-0 items-center gap-1.5" aria-label={logins.join(', ')}>
      <PersonAvatar login={login} alt="" className="size-5" />
      <div className="type-caption min-w-0 truncate" aria-hidden="true">
        {login}
        {rest > 0 ? <span className="tabular-nums"> +{rest}</span> : null}
      </div>
    </div>
  )
}

/** The block's description line: when the task starts and how big it is. */
function planLine(task: Task, today: string): string | null {
  const parts = [
    task.start !== undefined ? `Starts ${shortDate(task.start, today)}` : null,
    task.estimate ?? null,
  ].filter((part) => part !== null)
  return parts.length > 0 ? parts.join(' · ') : null
}

function TaskItem({
  task,
  context,
  isDone,
  isOverlay,
}: {
  task: Task
  context: CardContext
  isDone: boolean
  isOverlay?: boolean
}) {
  const state = dueState(task, context, isDone)
  const plan = planLine(task, context.today)
  const badges = task.tags.length > 0 || (task.priority !== undefined && !isDone)
  return (
    <Item
      size="sm"
      data-task={task.path}
      data-done={isDone || undefined}
      className={cn('bg-card hover:bg-accent items-stretch', isOverlay && 'bg-accent')}
    >
      <ItemHeader className="min-w-0 flex-col items-stretch">
        <ItemContent className="min-w-0">
          {/* A row of its own rather than ItemTitle, whose one-line clamp
              would beat its flex and close the gap before the lock. */}
          <div data-slot="item-title" className="flex min-w-0 items-start gap-2">
            {isDone ? (
              <CircleCheckIcon
                className="text-success mt-0.5 size-4 shrink-0"
                aria-label="Done"
                role="img"
              />
            ) : null}
            {/* The title opens the task; the rest of the card drags it. */}
            <Button
              type="button"
              variant="text"
              size="inline"
              onClick={() => context.onOpenTask(task.path)}
              className={cn(
                'hover:text-primary min-w-0 shrink text-start leading-5 font-medium',
                isDone && 'text-muted-foreground',
              )}
            >
              <span className="break-words whitespace-normal">{task.title}</span>
            </Button>
            <PrivateMark path={task.path} className="mt-0.5 ms-auto" />
          </div>
          {plan !== null ? <p className="type-caption line-clamp-1">{plan}</p> : null}
        </ItemContent>

        {badges ? (
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            {task.priority !== undefined && !isDone ? (
              <PriorityBadge priority={task.priority} size="lg" />
            ) : null}
            <TagBadges tags={task.tags} size="lg" />
          </div>
        ) : null}
      </ItemHeader>

      {task.assignees.length > 0 || task.due !== undefined ? (
        <ItemFooter className="min-w-0 items-center">
          <AssigneeLine logins={task.assignees} />
          {task.due !== undefined ? (
            <DueChip due={task.due} state={state} today={context.today} className="ml-auto" />
          ) : null}
        </ItemFooter>
      ) : null}
    </Item>
  )
}

interface TaskCardProps extends Omit<ComponentProps<typeof KanbanItem>, 'value' | 'children'> {
  task: Task
  context: CardContext
  isDone?: boolean
  isOverlay?: boolean
}

export function TaskCard({ task, context, isDone = false, isOverlay, ...props }: TaskCardProps) {
  const visible = usePlanningVisible()
  const [menuOpen, setMenuOpen] = useState(false)
  const item = <TaskItem task={task} context={context} isDone={isDone} isOverlay={isOverlay} />
  const actions = isOverlay ? undefined : context.actions

  return (
    <KanbanItem value={task.path} {...props}>
      {isOverlay ? (
        item
      ) : (
        <KanbanItemHandle className="block">
          {actions === undefined ? (
            item
          ) : (
            <ContextMenu open={visible && menuOpen} onOpenChange={setMenuOpen}>
              <ContextMenuTrigger asChild>
                <div>{item}</div>
              </ContextMenuTrigger>
              {visible && menuOpen ? (
                <ContextMenuContent className="w-52" aria-label={`${task.title} actions`}>
                  <ContextMenuActions actions={actions(task)} />
                </ContextMenuContent>
              ) : null}
            </ContextMenu>
          )}
        </KanbanItemHandle>
      )}
    </KanbanItem>
  )
}
