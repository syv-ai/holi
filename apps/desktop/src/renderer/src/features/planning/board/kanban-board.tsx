// ReUI block: @reui/kanban-board-4 (`npx shadcn@latest view @reui/kanban-board-4` shows the published source)
/**
 * The board: kanban-board-4's columns, one Frame per status, holding
 * kanban-board-6's cards. The block's column grip is left out, since the
 * columns' order is `.holi/statuses.yaml`'s and the board does not write it.
 * The columns share the pane's width, so the board fits it; only a pane too
 * narrow for every column at its least scrolls sideways.
 */
import { useLayoutEffect, useRef, type ComponentProps } from 'react'
import type { StatusDef, Task } from '@holi/shared'

import { Button } from '@/components/ui/button'
import { Frame, FrameHeader, FrameTitle } from '@/components/ui/frame'
import {
  Kanban,
  KanbanBoard as KanbanBoardPrimitive,
  KanbanColumn,
  KanbanColumnContent,
  KanbanOverlay,
  type KanbanCommitMeta,
} from '@/components/ui/kanban'

import { ScrollArea, ScrollBar } from '@/components/ui/scroll-area'
import { cn } from '@/lib/cn'
import { InlineAdd, type InlineAddState } from '../inline-add'
import { StatusIcon } from '../task-bits'
import { TaskCard, type CardContext } from './task-card'

interface StatusColumnProps extends Omit<
  ComponentProps<typeof KanbanColumn>,
  'value' | 'children'
> {
  status: StatusDef
  tasks: Task[]
  context: CardContext
  onAddTask: (status: string, title: string) => Promise<void>
  inlineAddState: Record<string, InlineAddState>
  onInlineAddStateChange: (status: string, state: InlineAddState) => void
  focused: boolean
  onClear: (tasks: readonly Task[], column: string) => void
}

function StatusColumn({
  status,
  tasks,
  context,
  onAddTask,
  inlineAddState,
  onInlineAddStateChange,
  focused,
  onClear,
  ...props
}: StatusColumnProps) {
  const isDone = status.category === 'completed'
  const addLabel = `Add task to ${status.name}`
  const overdue = tasks.filter(context.isOverdue).length

  return (
    <KanbanColumn
      value={status.id}
      data-column={status.id}
      className="min-w-40 flex-1 basis-0"
      {...props}
    >
      <Frame spacing="sm" role="region" aria-label={`${status.name} tasks`}>
        <FrameHeader>
          <div className="flex min-h-10 items-center gap-2">
            <StatusIcon status={status} className="size-4" />
            <FrameTitle className="min-w-0 flex-1">
              <span className="block truncate">{status.name}</span>
            </FrameTitle>
            {/* Red while the column holds an overdue task. */}
            <span
              className={cn('type-caption tabular-nums', overdue > 0 && 'text-destructive')}
              aria-label={`${tasks.length} ${tasks.length === 1 ? 'task' : 'tasks'}${overdue > 0 ? `, ${overdue} overdue` : ''}`}
            >
              {tasks.length}
            </span>
            {isDone && tasks.length > 0 ? (
              <Button
                type="button"
                variant="ghost-destructive"
                size="xs"
                aria-label={`Clear ${status.name}`}
                onClick={() => onClear(tasks, status.name)}
              >
                Clear
              </Button>
            ) : null}
          </div>
        </FrameHeader>

        <KanbanColumnContent value={status.id}>
          {tasks.map((task) => (
            <TaskCard key={task.path} task={task} context={context} isDone={isDone} />
          ))}
          <InlineAdd
            label={addLabel}
            dashed={tasks.length === 0}
            onAdd={(title) => onAddTask(status.id, title)}
            state={inlineAddState[status.id]}
            onStateChange={(state) => onInlineAddStateChange(status.id, state)}
            focused={focused}
          />
        </KanbanColumnContent>
      </Frame>
    </KanbanColumn>
  )
}

export interface KanbanBoardProps {
  statuses: readonly StatusDef[]
  /** The cards as drawn: the vault's, or the arrangement mid-drag. */
  value: Record<string, Task[]>
  onValueChange: (value: Record<string, Task[]>) => void
  onValueCommit: (value: Record<string, Task[]>, meta: KanbanCommitMeta<Task>) => void
  onDragEnd: () => void
  onDragCancel: () => void
  cancelDrop: () => boolean
  context: CardContext
  onAddTask: (status: string, title: string) => Promise<void>
  inlineAddState: Record<string, InlineAddState>
  onInlineAddStateChange: (status: string, state: InlineAddState) => void
  focused: boolean
  /** Ask, then delete a finished column's cards. */
  onClear: (tasks: readonly Task[], column: string) => void
  /** Scroll is held by the retained planning tab, not the disposable drag surface. */
  scrollPosition: { current: { left: number; top: number } }
}

export function KanbanBoard({
  statuses,
  value,
  onValueChange,
  onValueCommit,
  onDragEnd,
  onDragCancel,
  cancelDrop,
  context,
  onAddTask,
  inlineAddState,
  onInlineAddStateChange,
  focused,
  onClear,
  scrollPosition,
}: KanbanBoardProps) {
  const scrollAreaRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const viewport = scrollAreaRef.current?.querySelector<HTMLElement>(
      '[data-slot="scroll-area-viewport"]',
    )
    if (viewport === undefined || viewport === null) return
    viewport.scrollLeft = scrollPosition.current.left
    viewport.scrollTop = scrollPosition.current.top
    const capture = () => {
      scrollPosition.current = { left: viewport.scrollLeft, top: viewport.scrollTop }
    }
    viewport.addEventListener('scroll', capture)
    return () => viewport.removeEventListener('scroll', capture)
  }, [scrollPosition])

  const find = (path: string) => {
    for (const [column, tasks] of Object.entries(value)) {
      const task = tasks.find((item) => item.path === path)
      if (task) return { column, task }
    }
    return null
  }

  return (
    <Kanban<Task>
      value={value}
      onValueChange={onValueChange}
      getItemValue={(item) => item.path}
      onValueCommit={onValueCommit}
      onDragEnd={onDragEnd}
      onDragCancel={onDragCancel}
      cancelDrop={cancelDrop}
      restoreOnCancel
      // The board fills the pane and scrolls inside it, so a horizontal bar,
      // when a narrow pane needs one, holds the pane's foot however tall a
      // column grows mid-drag.
      className="flex min-h-0 w-full flex-1 flex-col"
    >
      <div ref={scrollAreaRef} className="flex min-h-0 w-full min-w-0 flex-1 flex-col">
        <ScrollArea className="min-h-0 w-full min-w-0 flex-1">
          {/* Room under the columns, so the last card never meets the edge. */}
          <KanbanBoardPrimitive variant="row" className="mb-8">
            {statuses.map((status) => (
              <StatusColumn
                key={status.id}
                status={status}
                tasks={value[status.id] ?? []}
                context={context}
                onAddTask={onAddTask}
                inlineAddState={inlineAddState}
                onInlineAddStateChange={onInlineAddStateChange}
                focused={focused}
                onClear={onClear}
              />
            ))}
          </KanbanBoardPrimitive>
          <ScrollBar orientation="horizontal" />
        </ScrollArea>
      </div>

      <KanbanOverlay>
        {({ value: path, variant }) => {
          if (variant === 'column') return null
          const found = find(String(path))
          if (!found) return null
          const status = statuses.find((s) => s.id === found.column)
          return (
            <TaskCard
              task={found.task}
              context={context}
              isOverlay
              isDone={status?.category === 'completed'}
            />
          )
        }}
      </KanbanOverlay>
    </Kanban>
  )
}
