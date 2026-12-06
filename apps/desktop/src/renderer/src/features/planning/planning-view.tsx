/**
 * The planning view (docs/features/planning.md): the vault as one ongoing
 * project. One toolbar over the tasks in the layout the person picks from
 * it: Board (the default), List, Table or Stats. A task opens beside the
 * view, in a split, so the board stays in sight.
 *
 * Tasks are the vault's task files and the columns are its statuses
 * (`.holi/statuses.yaml`); every write goes through the same task writes the
 * rest of Holi uses, then the vault is re-read. Nothing here keeps a copy of
 * a task: a drag keeps its arrangement only until its write lands.
 */
import { useMemo, useRef, useState } from 'react'
import { useShortcutHandlers } from '@/hooks/use-shortcuts'
import { columnFor, isOverdue, openingStatus, type Task } from '@holi/shared'
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import { ListTodoIcon, PlusIcon } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { EMPTY_PLANNING_FILTER, groupByStatus, matchesPlanningFilter } from '@/lib/planning'
import { nowAtom, todayAtom } from '@/state/clock'
import { memberLoginsAtom } from '@/state/members'
import {
  boardColumnsAtom,
  planningFilterAtom,
  planningLayoutAtom,
  planningSortAtom,
  statusesAtom,
  toggleBoardColumnAtom,
} from '@/state/planning'
import {
  createTaskAtom,
  setTaskStatusAtom,
  taskProjectsAtom,
  taskTagsAtom,
  tasksAtom,
} from '@/state/tasks'
import { snapshotLoadedAtom } from '@/state/vaults'
import { TaskGridView } from './grid/task-grid-view'
import { KanbanBoard } from './board/kanban-board'
import { NewTaskDialog, type NewTaskInput } from './new-task-dialog'
import type { InlineAddState } from './inline-add'
import { PlanningStats } from './planning-stats'
import { usePlanningNotices } from './planning-notices'
import { reportError } from './report-error'
import { NoMatches, RegionEmpty, TasksSkeleton } from './states'
import { usePlanningBoardDrag } from './use-planning-board-drag'
import { PlanningVisibilityContext } from './planning-visibility'
import { PanelBody } from './panel-body'
import { PlanningToolbar } from './planning-toolbar'
import { useTaskMenu } from './use-task-menu'

function PlanningViewContent({
  onOpenTask,
  visible = true,
  focused = visible,
}: {
  /** Opens a vault path beside the view, in a split. */
  onOpenTask: (path: string) => void
  /** Hidden retained tabs keep state but do not own active UI. */
  visible?: boolean
  /** Displayed but unfocused split members must not take foreground focus. */
  focused?: boolean
}) {
  const taskMap = useAtomValue(tasksAtom)
  const loaded = useAtomValue(snapshotLoadedAtom)
  const statuses = useAtomValue(statusesAtom)
  const columns = useAtomValue(boardColumnsAtom)
  const toggleColumn = useSetAtom(toggleBoardColumnAtom)
  const people = useAtomValue(memberLoginsAtom)
  const tags = useAtomValue(taskTagsAtom)
  const projects = useAtomValue(taskProjectsAtom)
  const now = useAtomValue(nowAtom)
  const today = useAtomValue(todayAtom)
  const [layout, setLayout] = useAtom(planningLayoutAtom)
  const [filter, setFilter] = useAtom(planningFilterAtom)
  const [sort, setSort] = useAtom(planningSortAtom)
  const createTask = useSetAtom(createTaskAtom)
  const setStatus = useSetAtom(setTaskStatusAtom)

  const [newTask, setNewTask] = useState<{ status: string } | null>(null)
  const [inlineAddState, setInlineAddState] = useState<Record<string, InlineAddState>>({})
  const boardScrollPosition = useRef({ left: 0, top: 0 })

  const tasks = useMemo(() => [...taskMap.values()], [taskMap])
  const shown = useMemo(
    () => tasks.filter((t) => matchesPlanningFilter(t, filter)),
    [tasks, filter],
  )
  const resting = useMemo(() => groupByStatus(shown, statuses, sort), [shown, statuses, sort])
  const board = usePlanningBoardDrag({ taskMap, statuses, sort, resting })
  const overdue = (task: Task) =>
    task.due !== undefined &&
    columnFor(statuses, task.status).category !== 'completed' &&
    isOverdue(task.due, now)

  const selectedFolder = filter.projects.length === 1 ? filter.projects[0]! : ''
  const addTask = async (status: string, title: string) => {
    try {
      await createTask({ title, status, folder: selectedFolder })
    } catch (err) {
      reportError('The task could not be created')(err)
      throw err
    }
  }

  const createFromDialog = async (input: NewTaskInput) => {
    const path = await createTask(input)
    if (path) onOpenTask(path)
  }

  const moveTo = (task: Task, status: string) => {
    setStatus(task.path, status).catch(reportError('The task could not be moved'))
  }

  const openNewTask = (status = openingStatus(statuses).id) => setNewTask({ status })
  useShortcutHandlers({ 'tab.new': visible && focused ? () => openNewTask() : undefined })
  const menu = useTaskMenu({ statuses, people, today, onOpenTask, onMove: moveTo })

  const noTasks = loaded && tasks.length === 0
  /** Tasks exist, but the search and filters hide every one. */
  const noMatches = loaded && !noTasks && shown.length === 0
  const toolbar = (extra?: React.ReactNode) => (
    <PlanningToolbar
      layout={layout}
      onLayoutChange={setLayout}
      filter={filter}
      onFilterChange={setFilter}
      sort={sort}
      onSortChange={setSort}
      people={people}
      tags={tags}
      projects={projects}
      onNewTask={() => openNewTask()}
      extra={extra}
      columns={{
        statuses,
        shown: columns.map((status) => status.id),
        onToggle: toggleColumn,
      }}
    />
  )

  const notices = usePlanningNotices()

  const noTasksYet = (
    <RegionEmpty
      outlined
      icon={ListTodoIcon}
      title="No tasks yet"
      description="A task is a task.<name>.md file anywhere in the vault. Add the first one here."
      action={
        <Button variant="outline" size="sm" onClick={() => openNewTask()}>
          <PlusIcon data-icon="inline-start" aria-hidden="true" />
          New task
        </Button>
      }
    />
  )
  const nothingMatches = (
    <NoMatches search={filter.search} onClear={() => setFilter(EMPTY_PLANNING_FILTER)} />
  )

  const body =
    layout === 'stats' ? (
      <>
        {toolbar()}
        <PanelBody>
          <PlanningStats
            tasks={tasks}
            tasksLoading={!loaded}
            statuses={statuses}
            now={now}
            today={today}
            onOpenTask={onOpenTask}
            onShowStatus={() => setLayout('list')}
            onNewTask={() => openNewTask()}
            visible={visible}
          />
        </PanelBody>
      </>
    ) : layout === 'board' ? (
      <>
        {toolbar()}
        <PanelBody flush="bottom">
          {notices}
          {!loaded ? (
            <TasksSkeleton variant="board" />
          ) : noTasks ? (
            noTasksYet
          ) : noMatches ? (
            nothingMatches
          ) : !visible ? null : (
            <KanbanBoard
              statuses={columns}
              {...board}
              context={{ today, isOverdue: overdue, onOpenTask, actions: menu.actions }}
              onClear={menu.clear}
              onAddTask={addTask}
              inlineAddState={inlineAddState}
              onInlineAddStateChange={(status, state) =>
                setInlineAddState((current) => ({ ...current, [status]: state }))
              }
              focused={focused}
              scrollPosition={boardScrollPosition}
            />
          )}
        </PanelBody>
      </>
    ) : !loaded || noTasks ? (
      <>
        {toolbar()}
        <PanelBody>
          {loaded ? notices : null}
          {loaded ? noTasksYet : <TasksSkeleton variant="rows" />}
        </PanelBody>
      </>
    ) : (
      <TaskGridView
        key={layout}
        variant={layout}
        groups={resting}
        toolbar={toolbar}
        notices={notices ?? undefined}
        empty={noMatches ? nothingMatches : undefined}
        emptyMessage="No task matches the search or filters."
        statuses={statuses}
        today={today}
        isOverdue={overdue}
        onOpenTask={onOpenTask}
        onSetStatus={moveTo}
        onAddTask={addTask}
      />
    )

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-planning-view>
      {body}
      {menu.dialogs}

      <NewTaskDialog
        open={newTask !== null}
        defaultFolder={selectedFolder}
        visible={visible}
        focused={focused}
        onOpenChange={(open) => !open && setNewTask(null)}
        statuses={statuses}
        defaultStatus={newTask?.status ?? openingStatus(statuses).id}
        today={today}
        onCreate={createFromDialog}
      />
    </div>
  )
}

export function PlanningView(props: {
  onOpenTask: (path: string) => void
  visible?: boolean
  focused?: boolean
}) {
  const visible = props.visible ?? true
  return (
    <PlanningVisibilityContext.Provider value={visible}>
      <PlanningViewContent {...props} />
    </PlanningVisibilityContext.Provider>
  )
}
