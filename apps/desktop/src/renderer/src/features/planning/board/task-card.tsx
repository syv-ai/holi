// ReUI block: @reui/kanban-board-6 (`npx shadcn@latest view @reui/kanban-board-6` shows the published source)
import { useState, type ComponentProps } from 'react'
import { stampTime, type Task } from '@holi/shared'
import { CircleCheckIcon, ClockIcon } from 'lucide-react'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from '@/components/ui/context-menu'
import { KanbanItem, KanbanItemHandle } from '@/components/ui/kanban'
import { cn } from '@/lib/cn'
import { PersonAvatar } from '@/composites/person-avatar'
import { ContextMenuActions, type MenuAction } from '@/composites/menu-actions'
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

const DUE_STATE_LABEL: Record<DueState, (date: string) => string> = {
  normal: (date) => `Due ${date}`,
  watch: (date) => `Due ${date}, soon`,
  today: (date) => `Due today, ${date}`,
  risk: (date) => `Due ${date}, overdue`,
  cleared: (date) => `Was due ${date}`,
}

export interface CardContext {
  today: string
  isOverdue: (task: Task) => boolean
  onOpenTask: (path: string) => void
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
      variant="interactive"
      data-task={task.path}
      data-done={isDone || undefined}
      className={cn('items-stretch', isOverlay && 'bg-accent')}
    >
      <ItemHeader className="min-w-0 flex-col items-stretch">
        <ItemContent className="min-w-0">
          {}
          <div data-slot="item-title" className="flex min-w-0 items-start gap-2">
            {isDone ? (
              <CircleCheckIcon
                className="text-success mt-0.5 size-4 shrink-0"
                aria-label="Done"
                role="img"
              />
            ) : null}
            {}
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
              <PriorityBadge priority={task.priority} />
            ) : null}
            <TagBadges tags={task.tags} />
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
