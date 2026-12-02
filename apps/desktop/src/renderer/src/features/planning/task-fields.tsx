/**
 * A task's fields: status, assignees, priority, start and due date, labels,
 * project, estimate and sharing. Each opens the one picker that sets it, and
 * the fields only report changes: the caller decides what a change does, a
 * draft in New task or a write to the file on an open task.
 *
 * One list, three arrangements (`TaskFieldsLayout`): a row of chips in New
 * task, each saying its value or what it is while unset; labelled rows in two
 * columns above a task document's text; and the same fields stacked, label
 * over value, in its sidebar. An unset value there is left blank.
 *
 * Project is the task's folder: the vault root is no project, and a project
 * can be named here before the folder exists (the move or create makes it).
 * Sharing is whether the file is committed: a private task is
 * `task.<name>.local.md`, on this machine only (docs/features/tasks.md).
 */
import { Fragment, useState, type ComponentProps, type ReactNode } from 'react'
import { isEstimate, type Priority, type StatusDef } from '@holi/shared'
import { useAtomValue } from 'jotai'
import {
  CalendarDaysIcon,
  CalendarPlusIcon,
  CheckIcon,
  ContrastIcon,
  FlagIcon,
  FolderIcon,
  LockIcon,
  PlusIcon,
  TagIcon,
  TimerIcon,
  UserIcon,
  UsersIcon,
  type LucideIcon,
} from 'lucide-react'
import { useVimField } from '@/hooks/use-vim-field'
import { VimFieldMode } from '@/composites/vim-field-mode'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Calendar } from '@/components/ui/calendar'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
import {
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/cn'
import { parentOf } from '@/lib/tree-paths'
import { PRIORITIES, shortDate } from '@/lib/planning'
import { memberLoginsAtom } from '@/state/members'
import { taskTagsAtom, tasksAtom } from '@/state/tasks'
import { snapshotAtom } from '@/state/vaults'
import { PeopleStack } from '@/composites/person-avatar'
import { PropertyValue } from '@/composites/properties-section'
import { StatusIcon } from './task-bits'
import { PlanningDropdownMenu, PlanningPopover } from './planning-visibility'

/** What the row edits. `folder` is vault-relative, `""` the vault root. */
export interface TaskFieldValues {
  status: string
  assignees: string[]
  priority?: Priority
  due?: string
  start?: string
  tags: string[]
  folder: string
  estimate?: string
  /** Committed and synced with the vault; false is private, this machine's. */
  shared: boolean
}

/** One field's new value: `undefined` clears it. */
export type TaskFieldChange = {
  [K in keyof TaskFieldValues]-?: { field: K; value: TaskFieldValues[K] }
}[keyof TaskFieldValues]

/** The folders a task can go in: every real folder outside the dot-folders
 *  Holi and git keep, and every folder some task is already in. */
function useProjects(): string[] {
  const dirs = useAtomValue(snapshotAtom).dirs
  const tasks = useAtomValue(tasksAtom)
  const all = new Set<string>()
  for (const dir of dirs) {
    if (dir !== '' && !dir.split('/').some((part) => part.startsWith('.'))) {
      all.add(dir)
    }
  }
  for (const path of tasks.keys()) {
    const folder = parentOf(path)
    if (folder !== '') all.add(folder)
  }
  return [...all].sort((a, b) => a.localeCompare(b))
}

/** A stamp's day as a local Date, for the calendar. */
function stampDay(stamp: string | undefined): Date | undefined {
  const match = stamp?.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (!match) return undefined
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
}

/** A picked day as a stamp, keeping the time an existing stamp had. */
function dayStamp(day: Date, previous: string | undefined): string {
  const date = [
    day.getFullYear(),
    String(day.getMonth() + 1).padStart(2, '0'),
    String(day.getDate()).padStart(2, '0'),
  ].join('-')
  const time = previous?.match(/T\d{2}:\d{2}$/)?.[0] ?? ''
  return `${date}${time}`
}

type TaskFieldKey = keyof TaskFieldValues

/** Each field's name, and the mark its chip shows. */
const FIELD_NAMES: Record<TaskFieldKey, { label: string; icon: LucideIcon }> = {
  status: { label: 'Status', icon: ContrastIcon },
  assignees: { label: 'Assignees', icon: UserIcon },
  priority: { label: 'Priority', icon: FlagIcon },
  start: { label: 'Start date', icon: CalendarPlusIcon },
  due: { label: 'Due date', icon: CalendarDaysIcon },
  tags: { label: 'Labels', icon: TagIcon },
  folder: { label: 'Project', icon: FolderIcon },
  estimate: { label: 'Estimate', icon: TimerIcon },
  shared: { label: 'Sharing', icon: LockIcon },
}

/** How the fields are arranged: chips in a row (New task), labelled rows in
 *  two columns (a task document), or stacked label over value (its sidebar). */
export type TaskFieldsLayout = 'chips' | 'rows' | 'stacked'

/**
 * A field's control, which opens its picker. A chip is an outline button
 * showing its value, or its name muted while unset. A row is the whole line,
 * the name muted on the left and the value on the right, tinted under the
 * pointer; stacked, the name sits above the value, which is tinted. An unset
 * row or stacked value is blank: the name already says what goes there.
 *
 * The picker's trigger props land on the button, never on a wrapper, so a
 * menu opens from it and anchors to it.
 */
function FieldTrigger({
  layout,
  field,
  set,
  chipIcon,
  valueIcon,
  children,
  ...props
}: {
  layout: TaskFieldsLayout
  field: TaskFieldKey
  set: boolean
  /** Stands in for the field's mark on its chip (a status's own icon). */
  chipIcon?: ReactNode
  /** Leads the value in a row or stacked (a status's icon, the people). */
  valueIcon?: ReactNode
  children?: ReactNode
} & ComponentProps<typeof Button>) {
  const { label, icon: Icon } = FIELD_NAMES[field]
  if (layout === 'chips') {
    return (
      <Button
        type="button"
        variant="outline"
        size="sm"
        className={cn(!set && 'text-muted-foreground')}
        {...props}
      >
        {/* A field with a mark of its own (even none, a status not defined)
            shows it in place of the field's. */}
        {chipIcon !== undefined ? chipIcon : <Icon data-icon="inline-start" aria-hidden="true" />}
        {set ? children : label}
      </Button>
    )
  }
  // A long value ends in an ellipsis rather than leaving the row.
  const value = set ? (
    <span className="flex min-w-0 items-center gap-1.5">
      {valueIcon}
      <span className="truncate">{children}</span>
    </span>
  ) : (
    // Holds a line's height, so a blank value is still a target to click.
    <span className="min-h-5" />
  )
  if (layout === 'rows') {
    return (
      <Button type="button" variant="ghost" size="field" {...props}>
        <span className="type-label w-28 shrink-0">{label}</span>
        {value}
      </Button>
    )
  }
  return (
    <div className="flex flex-col gap-0.5">
      <span className="type-caption">{label}</span>
      {/* The tint reaches past the label's edge, and the value sits under it. */}
      <div className="-mx-2 flex min-w-0">
        <Button type="button" variant="ghost" size="field" {...props}>
          <PropertyValue set={set} icon={valueIcon}>
            {children}
          </PropertyValue>
        </Button>
      </div>
    </div>
  )
}

function StatusField({
  layout,
  statuses,
  value,
  onChange,
}: {
  layout: TaskFieldsLayout
  statuses: readonly StatusDef[]
  value: string
  onChange: (status: string) => void
}) {
  const current = statuses.find((s) => s.id === value)
  return (
    <PlanningDropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <FieldTrigger
          layout={layout}
          field="status"
          set
          chipIcon={current !== undefined ? <StatusIcon status={current} /> : null}
          valueIcon={current !== undefined ? <StatusIcon status={current} /> : null}
          aria-label={`Status: ${current?.name ?? value}`}
        >
          {current?.name ?? value}
        </FieldTrigger>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-44">
        <DropdownMenuRadioGroup value={value} onValueChange={onChange}>
          {statuses.map((status) => (
            <DropdownMenuRadioItem key={status.id} value={status.id}>
              <StatusIcon status={status} />
              {status.name}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </PlanningDropdownMenu>
  )
}

function AssigneesField({
  layout,
  value,
  onChange,
}: {
  layout: TaskFieldsLayout
  value: string[]
  onChange: (assignees: string[]) => void
}) {
  const people = useAtomValue(memberLoginsAtom)
  const everyone = [...new Set([...people, ...value])]
  const toggle = (login: string, on: boolean) =>
    onChange(on ? [...value, login] : value.filter((x) => x !== login))
  return (
    <PlanningDropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <FieldTrigger
          layout={layout}
          field="assignees"
          set={value.length > 0}
          chipIcon={value.length > 0 ? <PeopleStack logins={value} max={2} /> : undefined}
          valueIcon={<PeopleStack logins={value} max={2} />}
          aria-label={value.length > 0 ? `Assignees: ${value.join(', ')}` : 'Assignees'}
        >
          {value.length === 1 ? value[0] : `${value.length} people`}
        </FieldTrigger>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-80 min-w-48">
        <DropdownMenuLabel>Assign to</DropdownMenuLabel>
        {everyone.length === 0 ? (
          <p className="text-muted-foreground px-2 py-1.5 text-xs">
            No members found for this vault.
          </p>
        ) : (
          everyone.map((login) => (
            <DropdownMenuCheckboxItem
              key={login}
              checked={value.includes(login)}
              onSelect={(event) => event.preventDefault()}
              onCheckedChange={(checked) => toggle(login, checked === true)}
            >
              {login}
            </DropdownMenuCheckboxItem>
          ))
        )}
      </DropdownMenuContent>
    </PlanningDropdownMenu>
  )
}

const NO_PRIORITY = 'none'

function PriorityField({
  layout,
  value,
  onChange,
}: {
  layout: TaskFieldsLayout
  value: Priority | undefined
  onChange: (priority: Priority | undefined) => void
}) {
  const name = PRIORITIES.find((p) => p.id === value)?.name
  return (
    <PlanningDropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <FieldTrigger
          layout={layout}
          field="priority"
          set={value !== undefined}
          aria-label={name !== undefined ? `Priority: ${name}` : 'Priority'}
        >
          {name}
        </FieldTrigger>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-40">
        <DropdownMenuRadioGroup
          value={value ?? NO_PRIORITY}
          onValueChange={(next) => onChange(next === NO_PRIORITY ? undefined : (next as Priority))}
        >
          {PRIORITIES.map((priority) => (
            <DropdownMenuRadioItem key={priority.id} value={priority.id}>
              {priority.name}
            </DropdownMenuRadioItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuRadioItem value={NO_PRIORITY}>No priority</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </PlanningDropdownMenu>
  )
}

function DateField({
  layout,
  field,
  value,
  today,
  onChange,
}: {
  layout: TaskFieldsLayout
  field: 'start' | 'due'
  value: string | undefined
  today: string
  onChange: (stamp: string | undefined) => void
}) {
  const [open, setOpen] = useState(false)
  const day = stampDay(value)
  const { label } = FIELD_NAMES[field]
  return (
    <PlanningPopover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <FieldTrigger
          layout={layout}
          field={field}
          set={value !== undefined}
          aria-label={value !== undefined ? `${label}: ${shortDate(value, today)}` : label}
        >
          {value !== undefined ? shortDate(value, today) : null}
        </FieldTrigger>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto">
        <Calendar
          mode="single"
          selected={day}
          defaultMonth={day ?? stampDay(today)}
          onSelect={(picked) => {
            if (picked !== undefined) onChange(dayStamp(picked, value))
            setOpen(false)
          }}
        />
        {value !== undefined ? (
          <div className="border-t p-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="w-full"
              onClick={() => {
                onChange(undefined)
                setOpen(false)
              }}
            >
              Clear {label.toLowerCase()}
            </Button>
          </div>
        ) : null}
      </PopoverContent>
    </PlanningPopover>
  )
}

/** A searchable list that also takes a new name: labels, projects, and a
 *  note's list properties (`document-frontmatter.tsx`). */
export function PickList({
  placeholder,
  options,
  selected,
  multiple,
  onPick,
  render = (option) => option,
  emptyOption,
  query,
  setQuery,
}: {
  query: string
  setQuery: (query: string) => void
  placeholder: string
  options: string[]
  selected: string[]
  multiple: boolean
  onPick: (option: string) => void
  render?: (option: string) => ReactNode
  /** A first item meaning "none", like the vault root for a project. */
  emptyOption?: { label: string; value: string }
}) {
  const vim = useVimField(`task-field-${placeholder}`, query)
  const typed = query.trim()
  const isNew =
    typed !== '' && !options.some((option) => option.toLowerCase() === typed.toLowerCase())
  return (
    <>
      <Command>
        <CommandInput
          placeholder={placeholder}
          value={query}
          onValueChange={setQuery}
          {...vim.vimFieldProps}
        />
        <CommandList>
          <CommandEmpty>Type a name to add it.</CommandEmpty>
          <CommandGroup>
            {emptyOption !== undefined ? (
              <CommandItem value={emptyOption.label} onSelect={() => onPick(emptyOption.value)}>
                {emptyOption.label}
                <CheckIcon
                  className={cn('ml-auto', !selected.includes(emptyOption.value) && 'opacity-0')}
                  aria-hidden="true"
                />
              </CommandItem>
            ) : null}
            {options.map((option) => (
              <CommandItem
                key={option}
                value={option}
                onSelect={() => {
                  onPick(option)
                  if (!multiple) setQuery('')
                }}
              >
                {render(option)}
                <CheckIcon
                  className={cn('ml-auto', !selected.includes(option) && 'opacity-0')}
                  aria-hidden="true"
                />
              </CommandItem>
            ))}
            {isNew ? (
              <CommandItem
                value={`create ${typed}`}
                onSelect={() => {
                  onPick(typed)
                  setQuery('')
                }}
              >
                <PlusIcon aria-hidden="true" />
                Add “{typed}”
              </CommandItem>
            ) : null}
          </CommandGroup>
        </CommandList>
      </Command>
      <VimFieldMode mode={vim.vimFieldMode} />
    </>
  )
}

function LabelsField({
  layout,
  value,
  onChange,
}: {
  layout: TaskFieldsLayout
  value: string[]
  onChange: (tags: string[]) => void
}) {
  const [query, setQuery] = useState('')
  const known = useAtomValue(taskTagsAtom)
  const options = [...new Set([...known, ...value])]
  return (
    <PlanningPopover>
      <PopoverTrigger asChild>
        <FieldTrigger
          layout={layout}
          field="tags"
          set={value.length > 0}
          aria-label={value.length > 0 ? `Labels: ${value.join(', ')}` : 'Labels'}
        >
          {layout !== 'chips'
            ? value.map((tag) => (
                <Badge key={tag} variant="secondary" radius="full">
                  {tag}
                </Badge>
              ))
            : value.length <= 2
              ? value.join(', ')
              : `${value.length} labels`}
        </FieldTrigger>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64">
        <PickList
          query={query}
          setQuery={setQuery}
          placeholder="Find or add a label…"
          options={options}
          selected={value}
          multiple
          onPick={(tag) =>
            onChange(value.includes(tag) ? value.filter((t) => t !== tag) : [...value, tag])
          }
        />
      </PopoverContent>
    </PlanningPopover>
  )
}

function ProjectField({
  layout,
  value,
  onChange,
}: {
  layout: TaskFieldsLayout
  value: string
  onChange: (folder: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const projects = useProjects()
  const options = value !== '' && !projects.includes(value) ? [...projects, value] : projects
  return (
    <PlanningPopover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <FieldTrigger
          layout={layout}
          field="folder"
          set={value !== ''}
          aria-label={value !== '' ? `Project: ${value}` : 'Project'}
        >
          {value.split('/').at(-1)}
        </FieldTrigger>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72">
        <PickList
          query={query}
          setQuery={setQuery}
          placeholder="Find or name a project…"
          options={options}
          selected={[value]}
          multiple={false}
          emptyOption={{ label: 'No project', value: '' }}
          render={(folder) => (
            <span className="flex min-w-0 items-center gap-2">
              <FolderIcon aria-hidden="true" />
              <span className="truncate">{folder}</span>
            </span>
          )}
          onPick={(folder) => {
            onChange(folder.replace(/^\/+|\/+$/g, ''))
            setOpen(false)
          }}
        />
      </PopoverContent>
    </PlanningPopover>
  )
}

const ESTIMATE_PRESETS = ['30m', '1h', '2h', '4h', '1d', '1w']

function EstimateField({
  layout,
  value,
  onChange,
}: {
  layout: TaskFieldsLayout
  value: string | undefined
  onChange: (estimate: string | undefined) => void
}) {
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState(value ?? '')
  const vim = useVimField('estimate', draft)
  const [savedValue, setSavedValue] = useState(value)
  if (savedValue !== value) {
    setSavedValue(value)
    setDraft(value ?? '')
  }
  const bad = draft.trim() !== '' && !isEstimate(draft.trim())
  const commit = (next: string) => {
    const trimmed = next.trim()
    if (trimmed !== '' && !isEstimate(trimmed)) return
    onChange(trimmed === '' ? undefined : trimmed)
    setOpen(false)
  }
  return (
    <PlanningPopover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <FieldTrigger
          layout={layout}
          field="estimate"
          set={value !== undefined}
          aria-label={value !== undefined ? `Estimate: ${value}` : 'Estimate'}
        >
          <span className="tabular-nums">{value}</span>
        </FieldTrigger>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-60">
        <div
          className="flex flex-col gap-1.5"
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              commit(draft)
            }
          }}
        >
          <Input
            autoFocus
            aria-label="Estimate"
            aria-invalid={bad}
            placeholder="2h"
            value={draft}
            {...vim.vimFieldProps}
            onChange={(event) => setDraft(event.target.value)}
          />
          <VimFieldMode mode={vim.vimFieldMode} />
          <p className={cn('text-xs', bad ? 'text-destructive' : 'text-muted-foreground')}>
            A number and m, h, d or w, like 30m or 1.5d.
          </p>
        </div>
        <div className="flex flex-wrap gap-1">
          {ESTIMATE_PRESETS.map((preset) => (
            <Button
              key={preset}
              type="button"
              variant={preset === value ? 'secondary' : 'ghost'}
              size="xs"
              onClick={() => commit(preset)}
            >
              {preset}
            </Button>
          ))}
          {value !== undefined ? (
            <Button type="button" variant="ghost" size="xs" onClick={() => commit('')}>
              Clear
            </Button>
          ) : null}
        </div>
      </PopoverContent>
    </PlanningPopover>
  )
}

const SHARINGS = [
  {
    value: 'private',
    name: 'Private',
    detail: 'Only on this machine',
    icon: <LockIcon aria-hidden="true" />,
  },
  {
    value: 'shared',
    name: 'Shared with vault',
    detail: 'Synced to everyone',
    icon: <UsersIcon aria-hidden="true" />,
  },
] as const

function SharingField({
  layout,
  value,
  onChange,
}: {
  layout: TaskFieldsLayout
  value: boolean
  onChange: (shared: boolean) => void
}) {
  const current = SHARINGS[value ? 1 : 0]
  return (
    <PlanningDropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <FieldTrigger
          layout={layout}
          field="shared"
          set
          chipIcon={
            value ? (
              <UsersIcon data-icon="inline-start" aria-hidden="true" />
            ) : (
              <LockIcon data-icon="inline-start" aria-hidden="true" />
            )
          }
          aria-label={`Sharing: ${current.name}`}
        >
          {layout === 'chips' ? (value ? 'Shared' : 'Private') : current.name}
        </FieldTrigger>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-52">
        <DropdownMenuRadioGroup
          value={current.value}
          onValueChange={(next) => onChange(next === 'shared')}
        >
          {SHARINGS.map((sharing) => (
            <DropdownMenuRadioItem key={sharing.value} value={sharing.value}>
              {sharing.icon}
              <span className="flex flex-col">
                <span>{sharing.name}</span>
                <span className="text-muted-foreground text-xs">{sharing.detail}</span>
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </PlanningDropdownMenu>
  )
}

/**
 * The order each layout draws the fields in. Chips and the stacked sidebar
 * read as one line, start before due. Two columns fill row by row, so their
 * order makes the pairs read across: Status and Priority, Assignees and
 * Labels, Start and Due date, Project and Estimate, then Sharing.
 */
const LINE_ORDER: readonly TaskFieldKey[] = [
  'status',
  'assignees',
  'priority',
  'start',
  'due',
  'tags',
  'folder',
  'estimate',
  'shared',
]
const FIELD_ORDER: Record<TaskFieldsLayout, readonly TaskFieldKey[]> = {
  chips: LINE_ORDER,
  rows: ['status', 'priority', 'assignees', 'tags', 'start', 'due', 'folder', 'estimate', 'shared'],
  stacked: LINE_ORDER,
}

/** The groups' look per layout: a wrapping row, two columns that fold to
 *  one in a narrow pane, or a column. */
const LAYOUT_CLASS: Record<TaskFieldsLayout, string> = {
  chips: 'flex flex-wrap items-center gap-2',
  rows: 'grid grid-cols-1 gap-x-6 @xl/task-fields:grid-cols-2',
  stacked: 'flex flex-col gap-3',
}

export function TaskFields({
  values,
  statuses,
  today,
  onChange,
  layout = 'chips',
  className,
}: {
  values: TaskFieldValues
  statuses: readonly StatusDef[]
  today: string
  onChange: (change: TaskFieldChange) => void
  layout?: TaskFieldsLayout
  className?: string
}) {
  const fields: Record<TaskFieldKey, ReactNode> = {
    status: (
      <StatusField
        layout={layout}
        statuses={statuses}
        value={values.status}
        onChange={(value) => onChange({ field: 'status', value })}
      />
    ),
    assignees: (
      <AssigneesField
        layout={layout}
        value={values.assignees}
        onChange={(value) => onChange({ field: 'assignees', value })}
      />
    ),
    priority: (
      <PriorityField
        layout={layout}
        value={values.priority}
        onChange={(value) => onChange({ field: 'priority', value })}
      />
    ),
    start: (
      <DateField
        layout={layout}
        field="start"
        value={values.start}
        today={today}
        onChange={(value) => onChange({ field: 'start', value })}
      />
    ),
    due: (
      <DateField
        layout={layout}
        field="due"
        value={values.due}
        today={today}
        onChange={(value) => onChange({ field: 'due', value })}
      />
    ),
    tags: (
      <LabelsField
        layout={layout}
        value={values.tags}
        onChange={(value) => onChange({ field: 'tags', value })}
      />
    ),
    folder: (
      <ProjectField
        layout={layout}
        value={values.folder}
        onChange={(value) => onChange({ field: 'folder', value })}
      />
    ),
    estimate: (
      <EstimateField
        layout={layout}
        value={values.estimate}
        onChange={(value) => onChange({ field: 'estimate', value })}
      />
    ),
    shared: (
      <SharingField
        layout={layout}
        value={values.shared}
        onChange={(value) => onChange({ field: 'shared', value })}
      />
    ),
  }
  return (
    <div className={cn('@container/task-fields', className)}>
      <div role="group" aria-label="Task fields" className={LAYOUT_CLASS[layout]}>
        {FIELD_ORDER[layout].map((key) => (
          <Fragment key={key}>{fields[key]}</Fragment>
        ))}
      </div>
    </div>
  )
}
