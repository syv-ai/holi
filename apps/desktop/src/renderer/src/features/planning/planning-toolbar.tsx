/**
 * The planning view's one bar: Search, Filter and Sort on the left; the
 * people, the layout and New task on the right.
 * One toolbar and one filter for Board, List and Table, so switching layout
 * keeps what the person narrowed to. Stats counts every task, so it drops
 * the three. A layout's own controls (List and Table's group toggle, Table's
 * Display) ride in `extra`. It spans the view as a bar of its own, and
 * `PanelBody` (`panel-body.tsx`) holds what it narrows.
 *
 * Search, Filter and Sort are icons while they do nothing. Search opens a
 * field that takes focus; Filter and Sort open their menus, and once either
 * narrows or orders the tasks its icon is followed by what it is set to.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { Priority, StatusDef } from '@holi/shared'
import {
  ArrowUpDownIcon,
  ChartColumnIcon,
  FilterIcon,
  ListIcon,
  PlusIcon,
  SearchIcon,
  SquareKanbanIcon,
  TableIcon,
  XIcon,
  type LucideIcon,
} from 'lucide-react'

import { VimFieldMode } from '@/composites/vim-field-mode'
import { IconButton } from '@/composites/icon-button'
import { useVimField } from '@/hooks/use-vim-field'
import { Button } from '@/components/ui/button'
import {
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from '@/components/ui/input-group'
import {
  EMPTY_PLANNING_FILTER,
  isFiltered,
  PLANNING_SORTS,
  PRIORITIES,
  priorityName,
  type PlanningFilter,
  type PlanningSort,
} from '@/lib/planning'
import type { PlanningLayout } from '@/state/planning'
import { PlanningDropdownMenu, PlanningPeopleStack } from './planning-visibility'

/** The Board's column picker (`PlanningToolbar`'s `columns`). */
interface BoardColumnsChoice {
  statuses: readonly StatusDef[]
  /** The ids of the columns shown. */
  shown: readonly string[]
  onToggle: (id: string, shown: boolean) => void
}

const LAYOUTS: { id: PlanningLayout; name: string; icon: LucideIcon }[] = [
  { id: 'board', name: 'Board', icon: SquareKanbanIcon },
  { id: 'list', name: 'List', icon: ListIcon },
  { id: 'table', name: 'Table', icon: TableIcon },
  { id: 'stats', name: 'Stats', icon: ChartColumnIcon },
]

function toggled<T>(list: readonly T[], item: T, on: boolean): T[] {
  return on ? (list.includes(item) ? [...list] : [...list, item]) : list.filter((x) => x !== item)
}

/** What the filters pick, in one short phrase: the first and how many more. */
function filterSummary(filter: PlanningFilter): string | null {
  const picked = [
    ...filter.priorities.map((p) => (p === 'none' ? 'No priority' : priorityName(p))),
    ...filter.people,
    ...filter.projects.map((project) => project || 'No project'),
    ...filter.tags,
  ]
  if (picked.length === 0) return null
  return picked.length === 1 ? picked[0]! : `${picked[0]} +${picked.length - 1}`
}

export function PlanningToolbar({
  layout,
  onLayoutChange,
  filter,
  onFilterChange,
  sort,
  onSortChange,
  people,
  tags,
  projects,
  onNewTask,
  extra,
  columns,
}: {
  layout: PlanningLayout
  onLayoutChange: (layout: PlanningLayout) => void
  filter: PlanningFilter
  onFilterChange: (filter: PlanningFilter) => void
  sort: PlanningSort
  onSortChange: (sort: PlanningSort) => void
  /** Everyone a task can be filtered by. */
  people: readonly string[]
  tags: readonly string[]
  projects: readonly string[]
  onNewTask: () => void
  extra?: ReactNode
  /** The Board's columns to pick from: every status, and the ones shown. */
  columns?: BoardColumnsChoice
}) {
  const narrows = layout !== 'stats'
  const current = LAYOUTS.find((l) => l.id === layout) ?? LAYOUTS[0]!

  return (
    <div className="border-border flex shrink-0 flex-wrap items-center gap-2 border-b px-4 py-2 lg:px-6">
      {narrows ? (
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
          <SearchControl filter={filter} onFilterChange={onFilterChange} />
          <FilterControl
            filter={filter}
            onFilterChange={onFilterChange}
            people={people}
            tags={tags}
            projects={projects}
          />
          <SortControl sort={sort} onSortChange={onSortChange} />
          {extra}
          {isFiltered(filter) ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => onFilterChange(EMPTY_PLANNING_FILTER)}
            >
              Clear
            </Button>
          ) : null}
        </div>
      ) : (
        <div className="flex-1" />
      )}

      <div className="flex items-center gap-2">
        <PlanningPeopleStack logins={people} max={4} />
        <PlanningDropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <IconButton type="button" label={`Layout: ${current.name}`}>
              <current.icon aria-hidden="true" />
            </IconButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-40">
            <DropdownMenuLabel>Layout</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={layout}
              onValueChange={(value) => onLayoutChange(value as PlanningLayout)}
            >
              {LAYOUTS.map((option) => (
                <DropdownMenuRadioItem key={option.id} value={option.id}>
                  {option.name}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
            {layout === 'board' && columns !== undefined ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuGroup>
                  <DropdownMenuLabel>Columns</DropdownMenuLabel>
                  {columns.statuses.map((status) => {
                    const shown = columns.shown.includes(status.id)
                    return (
                      <DropdownMenuCheckboxItem
                        key={status.id}
                        checked={shown}
                        disabled={shown && columns.shown.length === 1}
                        onSelect={(event) => event.preventDefault()}
                        onCheckedChange={(checked) => columns.onToggle(status.id, checked === true)}
                      >
                        {status.name}
                      </DropdownMenuCheckboxItem>
                    )
                  })}
                </DropdownMenuGroup>
              </>
            ) : null}
          </DropdownMenuContent>
        </PlanningDropdownMenu>
        <Button type="button" size="sm" onClick={onNewTask}>
          <PlusIcon data-icon="inline-start" aria-hidden="true" />
          New task
        </Button>
      </div>
    </div>
  )
}

/** The Search icon, or the field it opens: open while it holds a query, and
 *  closed again by its clear button or by leaving it empty. */
function SearchControl({
  filter,
  onFilterChange,
}: {
  filter: PlanningFilter
  onFilterChange: (filter: PlanningFilter) => void
}) {
  const [opened, setOpened] = useState(false)
  const searchVim = useVimField('planning-search', filter.search)
  const field = useRef<HTMLInputElement>(null)
  const open = opened || filter.search !== ''
  // It opens because the person asked for it, so it takes the focus.
  useEffect(() => {
    if (opened) field.current?.focus()
  }, [opened])

  if (!open) {
    return (
      <IconButton type="button" label="Search tasks" onClick={() => setOpened(true)}>
        <SearchIcon aria-hidden="true" />
      </IconButton>
    )
  }
  return (
    <>
      <VimFieldMode mode={searchVim.vimFieldMode} />
      <InputGroup
        className="w-64 min-w-0"
        onBlur={(event) => {
          const leaving = !event.currentTarget.contains(event.relatedTarget)
          if (leaving && filter.search === '') setOpened(false)
        }}
      >
        <InputGroupAddon align="inline-start">
          <SearchIcon className="text-muted-foreground size-4" aria-hidden="true" />
        </InputGroupAddon>
        <InputGroupInput
          {...searchVim.vimFieldProps}
          ref={field}
          value={filter.search}
          onChange={(event) => onFilterChange({ ...filter, search: event.target.value })}
          placeholder="Search tasks…"
          aria-label="Search tasks"
        />
        <InputGroupAddon align="inline-end">
          <InputGroupButton
            size="icon-xs"
            aria-label="Close search"
            onClick={() => {
              onFilterChange({ ...filter, search: '' })
              setOpened(false)
            }}
          >
            <XIcon className="size-4" aria-hidden="true" />
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
    </>
  )
}

function FilterControl({
  filter,
  onFilterChange,
  people,
  tags,
  projects,
}: {
  filter: PlanningFilter
  onFilterChange: (filter: PlanningFilter) => void
  people: readonly string[]
  tags: readonly string[]
  projects: readonly string[]
}) {
  const summary = filterSummary(filter)
  const priorities: { id: Priority | 'none'; name: string }[] = [
    ...PRIORITIES,
    { id: 'none', name: 'No priority' },
  ]
  return (
    <PlanningDropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <IconButton
          type="button"
          label={summary === null ? 'Filter' : `Filter: ${summary}`}
          size={summary === null ? 'icon-sm' : 'sm'}
        >
          <FilterIcon
            data-icon={summary === null ? undefined : 'inline-start'}
            aria-hidden="true"
          />
          {summary}
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-96 min-w-52">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Priority</DropdownMenuLabel>
          {priorities.map((priority) => (
            <DropdownMenuCheckboxItem
              key={priority.id}
              checked={filter.priorities.includes(priority.id)}
              onSelect={(event) => event.preventDefault()}
              onCheckedChange={(checked) =>
                onFilterChange({
                  ...filter,
                  priorities: toggled(filter.priorities, priority.id, checked === true),
                })
              }
            >
              {priority.name}
            </DropdownMenuCheckboxItem>
          ))}
        </DropdownMenuGroup>
        {people.length > 0 ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuLabel>Assignee</DropdownMenuLabel>
              {people.map((login) => (
                <DropdownMenuCheckboxItem
                  key={login}
                  checked={filter.people.includes(login)}
                  onSelect={(event) => event.preventDefault()}
                  onCheckedChange={(checked) =>
                    onFilterChange({
                      ...filter,
                      people: toggled(filter.people, login, checked === true),
                    })
                  }
                >
                  {login}
                </DropdownMenuCheckboxItem>
              ))}
            </DropdownMenuGroup>
          </>
        ) : null}
        {projects.length > 0 || filter.projects.includes('') ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuLabel>Project</DropdownMenuLabel>
              {[...new Set(['', ...projects, ...filter.projects])].map((project) => (
                <DropdownMenuCheckboxItem
                  key={project}
                  checked={filter.projects.includes(project)}
                  onSelect={(event) => event.preventDefault()}
                  onCheckedChange={(checked) =>
                    onFilterChange({
                      ...filter,
                      projects: toggled(filter.projects, project, checked === true),
                    })
                  }
                >
                  {project || 'No project'}
                </DropdownMenuCheckboxItem>
              ))}
            </DropdownMenuGroup>
          </>
        ) : null}
        {tags.length > 0 ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuLabel>Labels</DropdownMenuLabel>
              {tags.map((tag) => (
                <DropdownMenuCheckboxItem
                  key={tag}
                  checked={filter.tags.includes(tag)}
                  onSelect={(event) => event.preventDefault()}
                  onCheckedChange={(checked) =>
                    onFilterChange({
                      ...filter,
                      tags: toggled(filter.tags, tag, checked === true),
                    })
                  }
                >
                  {tag}
                </DropdownMenuCheckboxItem>
              ))}
            </DropdownMenuGroup>
          </>
        ) : null}
        {summary !== null ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onClick={() =>
                onFilterChange({ ...filter, people: [], projects: [], tags: [], priorities: [] })
              }
            >
              Reset filters
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </PlanningDropdownMenu>
  )
}

function SortControl({
  sort,
  onSortChange,
}: {
  sort: PlanningSort
  onSortChange: (sort: PlanningSort) => void
}) {
  const name = sort === 'manual' ? null : (PLANNING_SORTS.find((s) => s.id === sort)?.name ?? sort)
  return (
    <PlanningDropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <IconButton
          type="button"
          label={name === null ? 'Sort' : `Sort: ${name}`}
          size={name === null ? 'icon-sm' : 'sm'}
        >
          <ArrowUpDownIcon
            data-icon={name === null ? undefined : 'inline-start'}
            aria-hidden="true"
          />
          {name}
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-44">
        <DropdownMenuLabel>Sort by</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={sort}
          onValueChange={(value) => onSortChange(value as PlanningSort)}
        >
          {PLANNING_SORTS.map((option) => (
            <DropdownMenuRadioItem key={option.id} value={option.id}>
              {option.name}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </PlanningDropdownMenu>
  )
}
