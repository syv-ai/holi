// ReUI: @reui/filters (`npx shadcn@latest view @reui/filters` shows the published source)
import * as React from "react"
import { FilterFieldPicker } from "@/components/ui/filters/filters-builder"
import {
  FilterMoveToMenuItems,
  FilterOperatorPopover,
  FilterRuleMenuItems,
  FilterValuePopover,
  useFilterRuleDisplay,
} from "@/components/ui/filters/filters-chip"
import {
  filterControlSizes,
  filterReadOnlyProps,
  FilterReorderProvider,
  isFilterLocked,
  useFilterActions,
  useFilterChipAutoOpen,
  useFilterChipFocused,
  useFilterFocusEmpty,
  useFilterFocusStore,
  useFilterRender,
  useFilterReorderable,
  useFilterRowPending,
  useFilterRowStateStore,
  useFilterSegmentFocus,
  useFilterState,
  type FilterActionsContextValue,
} from "@/components/ui/filters/filters-context"
import {
  FILTER_ROW_SELECTOR,
  useFilterRowDrag,
} from "@/components/ui/filters/filters-dnd"
import { filterIssueLabel } from "@/components/ui/filters/filters-i18n"
import {
  FILTER_FIELD_PICKER_CLASS,
  FILTER_MENU_CLASS,
  FILTER_MENU_LABEL_CLASS,
  filterCombinatorSlot,
  getFilterField,
  isFilterFieldPickable,
  joinFilterPath,
} from "@/components/ui/filters/filters-lib"
import {
  getFilterArity,
  getFilterOperator,
  operatorTakesValue,
} from "@/components/ui/filters/filters-operators"
import {
  collectFilterIssues,
  createFilterRule,
  isFilterRule,
} from "@/components/ui/filters/filters-query"
import type {
  FilterCombinator,
  FilterEmptyStateContext,
  FilterField,
  FilterGroupNode,
  FilterIssue,
  FilterNode,
  FilterOperator,
  FilterQuery,
  FilterRule,
} from "@/components/ui/filters/filters-types"

import { cn } from "@/lib/cn"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { RefreshCwIcon, CircleAlertIcon, GripVerticalIcon, ChevronDownIcon, EllipsisVerticalIcon, XIcon, PlusIcon, CopyIcon, UngroupIcon, Trash2Icon, ListFilterIcon, FolderPlusIcon } from "lucide-react"


const CONTENT_COLUMNS = ["combinator", "field", "operator", "value"] as const

const ACTION_COLUMNS = ["drag", "menu", "add", "remove"] as const

type FilterColumn =
  | (typeof CONTENT_COLUMNS)[number]
  | (typeof ACTION_COLUMNS)[number]

function nearestColumn(
  band: readonly FilterColumn[],
  from: FilterColumn,
  available: Map<string | null, HTMLElement>
): HTMLElement | undefined {
  const at = band.indexOf(from)
  if (at === -1) return undefined
  for (let step = 0; step < band.length; step++) {
    const before = step === 0 ? undefined : available.get(band[at - step] ?? "")
    if (before) return before
    const after = available.get(band[at + step] ?? "")
    if (after) return after
  }
  return undefined
}

const CELL_ATTRIBUTE = "data-filter-cell"

const CELL_INPUT_ATTRIBUTE = "data-filter-cell-input"

const ROW_SELECTOR = FILTER_ROW_SELECTOR


const FilterDragContext = React.createContext<ReturnType<
  typeof useFilterRowDrag
> | null>(null)

const FilterIssueContext = React.createContext<
  ReadonlyMap<string, FilterIssue>
>(new Map())

function cellProps(column: FilterColumn, active: FilterColumn | null) {
  return {
    "data-filter-cell": column,
    tabIndex: active === column ? 0 : -1,
  }
}

function issueProps(
  issue: FilterIssue | undefined,
  column: FilterIssue["column"],
  message: string
) {
  if (!issue || issue.column !== column) return null
  return {
    "aria-invalid": true,
    "data-invalid": "",
    "aria-description": message,
  } as const
}

const SERA_TEXT_CLASS = ""

const CELL_CLASS = cn(
  "w-full min-w-0 justify-between gap-1.5 font-normal",
  "[&>svg]:text-muted-foreground",
  "@max-[7rem]/cell:gap-0 @max-[7rem]/cell:[&>svg]:hidden",
  "@max-[5rem]/cell:[&_span>svg]:hidden",
  SERA_TEXT_CLASS
)

const CELL_INVALID_CLASS =
  "data-invalid:ring-destructive/40 data-invalid:ring-1"

const COMBINATOR_CLASS = cn(
  "w-16 shrink-0 items-center justify-center",
  "me-1.5"
)

const COMBINATOR_TEXT_CLASS = cn(
  "text-muted-foreground w-full truncate px-1 text-center text-sm",
  SERA_TEXT_CLASS
)

const ROW_BAND_CLASS = "flex min-w-0 items-center gap-1.5"

const CONTENT_BAND_CLASS = "flex min-w-0 flex-1 items-center gap-1.5"

const CELL_BOX_CLASS = "@container/cell flex min-w-0 shrink grow-0"

const FIELD_CELL_CLASS = "basis-[var(--filter-field-width,11rem)]"
const OPERATOR_CELL_CLASS = "basis-[var(--filter-operator-width,9rem)]"
const VALUE_CELL_CLASS = "basis-[var(--filter-value-width,12rem)]"

const ACTION_BAND_CLASS = cn(
  "text-muted-foreground flex shrink-0 items-center gap-0.5 pe-1"
)

const ACTION_CONTROL_CLASS = cn(
  "hover:inset-ring hover:inset-ring-border",
  "data-popup-open:inset-ring data-popup-open:inset-ring-border",
  "data-[state=open]:inset-ring data-[state=open]:inset-ring-border"
)

const FILTER_ROW_GAP_CLASS = "gap-3"
const FILTER_ROW_GAP_CANCEL_CLASS = "-mt-3"
const FILTER_ROW_HALF_GAP_CLASS = {
  before: "data-[drop-edge=before]:after:mb-[5px]",
  after: "data-[drop-edge=after]:after:mt-[5px]",
} as const

const PANEL_PAD_VAR = "--filter-panel-pad"
const PANEL_PAD_POPOVER = "0.75rem"
const PANEL_PAD_INLINE = "0px"

const PANEL_GUTTER_CLASS = "px-(--filter-panel-pad)"

const PANEL_CLASS = "flex w-full min-w-0 flex-col gap-2 py-(--filter-panel-pad)"

const GROUP_CARD_CLASS = cn(
  "bg-muted/40 min-w-0 flex-1 rounded-md",
  "inset-ring inset-ring-border",
  "ps-2 pe-0",
  "data-invalid:inset-ring-destructive/50",
  "data-drop-into:bg-muted/60",
  "data-drop-into:outline-1 data-drop-into:outline-solid",
  "data-drop-into:outline-border data-drop-into:-outline-offset-2"
)

const TRACK_CONTAINER_CLASS = "@container/track"

const GROUP_COMBINATOR_WRAP_CLASS = "@max-[26rem]/track:w-full"

const GROUP_COMBINATOR_WRAPPED_CLASS = "@max-[26rem]/track:w-16"

const DROP_SLOT_INDICATOR = cn(
  "relative rounded-md",
  "data-dragging:opacity-60",
  "data-drop-edge:after:absolute",
  "data-drop-edge:after:start-0 data-drop-edge:after:end-1",
  "data-drop-edge:after:h-0.5 data-drop-edge:after:rounded-full",
  "data-drop-edge:after:bg-primary",
  "data-drop-edge:after:z-10",
  "data-[drop-edge=before]:after:bottom-full",
  FILTER_ROW_HALF_GAP_CLASS.before,
  "data-[drop-edge=after]:after:top-full",
  FILTER_ROW_HALF_GAP_CLASS.after
)

const DROP_INDICATOR = DROP_SLOT_INDICATOR

const FOOTER_DROP_CLASS = cn(
  "data-drop-into:after:absolute",
  "data-drop-into:after:start-(--filter-panel-pad)",
  "data-drop-into:after:end-[calc(var(--filter-panel-pad)+4px)]",
  "data-drop-into:after:top-0 data-drop-into:after:h-0.5",
  "data-drop-into:after:rounded-full data-drop-into:after:bg-primary"
)

function ownCells(row: HTMLElement): HTMLElement[] {
  return Array.from(
    row.querySelectorAll<HTMLElement>(`[${CELL_ATTRIBUTE}]`)
  ).filter((cell) => cell.closest<HTMLElement>(ROW_SELECTOR) === row)
}


interface RowPosition {
  index: number
  parentId: string
  combinator: FilterCombinator
  depth: number
}

function CombinatorCell({
  index,
  parentId,
  combinator,
  active,
  onFocus,
  className,
}: {
  index: number
  parentId: string
  combinator: FilterCombinator
  active: FilterColumn | null
  onFocus: (column: FilterColumn) => () => void
  className?: string
}) {
  const actions = useFilterActions()
  const sizes = filterControlSizes(actions)
  const slot = filterCombinatorSlot(index)
  const word = combinator === "and" ? actions.labels.and : actions.labels.or

  if (slot === "where") {
    return (
      <span className={cn(COMBINATOR_TEXT_CLASS, className)}>
        {actions.labels.where}
      </span>
    )
  }

  if (slot === "echo") {
    return <span className={cn(COMBINATOR_TEXT_CLASS, className)}>{word}</span>
  }

  const name = actions.labels.combinatorLabel(word)

  return (
    <Button
      variant="outline"
      size={sizes.button}
      aria-label={name}
      title={name}
      disabled={actions.disabled}
      {...filterReadOnlyProps(actions)}
      className={cn(
        "group/combinator relative w-full min-w-0 justify-center px-1.5 font-normal",
        SERA_TEXT_CLASS,
        className
      )}
      {...cellProps("combinator", active)}
      onFocus={onFocus("combinator")}
      onClick={() => actions.toggleCombinator(parentId)}
    >
      <span className="truncate">{word}</span>
      { }
      <span
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute end-1 opacity-0 transition-opacity",
          "group-hover/combinator:opacity-60",
          "group-focus-visible/combinator:opacity-60",
          "[&_svg]:size-3"
        )}
      >
        <RefreshCwIcon
        />
      </span>
    </Button>
  )
}

function canFilterNodeMove(
  query: FilterQuery<unknown>,
  position: { parentId: string }
) {
  if (position.parentId !== query.id) return true
  return query.rules.length > 1
}

function RowIssueHint({
  message,
  className,
}: {
  message: string
  className?: string
}) {
  if (!message) return null
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            data-slot="filter-row-issue"
            tabIndex={-1}
            aria-hidden="true"
            className={cn(
              "text-destructive flex shrink-0 items-center justify-center [&_svg]:size-3.5",
              className
            )}
          >
            <CircleAlertIcon
            />
          </span>
        </TooltipTrigger>
        <TooltipContent side="top">{message}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}

function RowHandle({
  nodeId,
  active,
  onFocus,
}: {
  nodeId: string
  active: FilterColumn | null
  onFocus: (column: FilterColumn) => () => void
}) {
  const actions = useFilterActions()
  const sizes = filterControlSizes(actions)
  const dragProps = React.useContext(FilterDragContext)
  const locked = isFilterLocked(actions)

  return (
    <Button
      variant="ghost"
      size={sizes.icon}
      aria-label={actions.labels.reorder}
      aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
      aria-description={actions.labels.reorderHint}
      disabled={actions.disabled}
      {...filterReadOnlyProps(actions)}
      className={cn(
        "focus-visible:text-foreground cursor-grab touch-none",
        "active:cursor-grabbing",
        ACTION_CONTROL_CLASS
      )}
      {...cellProps("drag", active)}
      onFocus={onFocus("drag")}
      {...(locked ? null : dragProps?.(nodeId))}
    >
      <GripVerticalIcon
      />
    </Button>
  )
}

function useActiveColumn(
  nodeId: string,
  columns: FilterColumn[],
  isFirstRow: boolean
): FilterColumn | null {
  const focused = useFilterChipFocused(nodeId)
  const segment = useFilterSegmentFocus(nodeId)
  const noFocus = useFilterFocusEmpty()

  if (focused) {
    return segment && columns.includes(segment as FilterColumn)
      ? (segment as FilterColumn)
      : (columns[0] ?? null)
  }
  return noFocus && isFirstRow ? (columns[0] ?? null) : null
}

function useFilterIssue(nodeId: string): FilterIssue | undefined {
  return React.useContext(FilterIssueContext).get(nodeId)
}


function usesInlineTextEditor<V, O>(
  field: FilterField<V, O>,
  operator: FilterOperator | undefined,
  hasCustomDisplay: boolean
): boolean {
  if (field.editor) return false
  if (field.options || field.loadOptions) return false
  if (field.renderValue || field.valueText || hasCustomDisplay) return false
  const type = field.type ?? "text"
  if (type !== "text" && type !== "number") return false
  return getFilterArity(operator) === "one"
}

function FilterInlineValueCell<V, O>({
  rule,
  field,
  issue,
  issueText,
  active,
  onFocus,
}: {
  rule: FilterRule<V>
  field: FilterField<V, O>
  issue: FilterIssue | undefined
  issueText: string
  active: FilterColumn | null
  onFocus: (column: FilterColumn) => () => void
}) {
  const actions = useFilterActions<V, O>()
  const focusStore = useFilterFocusStore()
  const locked = isFilterLocked(actions)
  const numeric = (field.type ?? "text") === "number"
  const autoOpen = useFilterChipAutoOpen(rule.id) === "value"
  const inputRef = React.useRef<HTMLInputElement>(null)

  const committed =
    rule.value === undefined || rule.value === null ? "" : String(rule.value)
  const [draft, setDraft] = React.useState(committed)
  const [seed, setSeed] = React.useState(committed)

  if (seed !== committed) {
    setSeed(committed)
    setDraft(committed)
  }

  React.useEffect(() => {
    if (!autoOpen) return
    if (!locked) {
      const input = inputRef.current
      input?.focus()
      input?.select()
    }
    focusStore.set({ id: rule.id, segment: "value", autoOpen: false })
  }, [autoOpen, locked, focusStore, rule.id])

  const commit = () => {
    if (draft === seed) return

    if (numeric) {
      const text = draft.trim()
      if (text === "") {
        actions.updateRule(rule.id, { value: undefined as V })
        return
      }
      const parsed = Number(text)
      if (!Number.isFinite(parsed)) {
        setDraft(seed)
        return
      }
      actions.updateRule(rule.id, { value: parsed as V })
      return
    }

    actions.updateRule(rule.id, { value: draft as V })
  }

  return (
    <>
      <Input
        ref={inputRef}
        aria-label={field.label}
        placeholder={field.placeholder ?? actions.labels.valuePlaceholder}
        inputMode={numeric ? "decimal" : undefined}
        value={draft}
        className={cn("h-full", issueText && "pe-7", CELL_INVALID_CLASS)}
        readOnly={locked}
        disabled={actions.disabled}
        {...filterReadOnlyProps(actions)}
        {...cellProps("value", active)}
        {...{ [CELL_INPUT_ATTRIBUTE]: "" }}
        {...issueProps(issue, "value", issueText)}
        onFocus={onFocus("value")}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            event.preventDefault()
            commit()
            return
          }
          if (event.key === "Escape") {
            if (draft === seed) return
            event.preventDefault()
            event.stopPropagation()
            setDraft(seed)
          }
        }}
      />
      <RowIssueHint
        message={issueText}
        className="pointer-events-none absolute end-2 top-1/2 -translate-y-1/2 [&>*]:pointer-events-auto"
      />
    </>
  )
}


export interface FilterAdvancedRowProps<V = unknown> {
  rule: FilterRule<V>
  position: RowPosition
}

function FilterAdvancedRowImpl<V, O>({
  rule,
  position,
}: FilterAdvancedRowProps<V>) {
  const actions = useFilterActions<V, O>()
  const render = useFilterRender<V, O>()
  const sizes = filterControlSizes(actions)
  const focusStore = useFilterFocusStore()
  const locked = isFilterLocked(actions)
  const { query } = useFilterState<V>()

  const field = getFilterField(actions.index, rule.path)
  const operators = field ? actions.resolveOperators(field) : []
  const operator = getFilterOperator(operators, rule.operator)
  const takesValue = Boolean(rule.operator) && operatorTakesValue(operator)
  const inlineValue =
    takesValue && field
      ? usesInlineTextEditor(field, operator, Boolean(render.renderValue))
      : false

  const issue = useFilterIssue(rule.id)
  const issueText = issue ? filterIssueLabel(issue, actions.labels) : ""

  const {
    pathText,
    pathLabel,
    pathCollapsed,
    operatorLabel,
    valueLabel,
    valueText,
    valueFullText,
    valueEmpty,
  } = useFilterRuleDisplay<V, O>(rule, field, operator)


  const fieldAutoOpen = useFilterChipAutoOpen(rule.id) === "field"
  const [pickerOpen, setPickerOpen] = React.useState(false)
  const [menuOpen, setMenuOpen] = React.useState(false)
  const [pickerPath, setPickerPath] = React.useState<string[]>(() =>
    rule.path.slice(0, -1)
  )
  const [pickerQuery, setPickerQuery] = React.useState("")

  React.useEffect(() => {
    if (!fieldAutoOpen || pickerOpen) return
    if (!locked) setPickerOpen(true)
    focusStore.set({ id: rule.id, segment: "field", autoOpen: false })
  }, [fieldAutoOpen, pickerOpen, locked, focusStore, rule.id])

  React.useEffect(() => {
    if (!pickerOpen) return
    setPickerPath(rule.path.slice(0, -1))
    setPickerQuery("")
  }, [pickerOpen, rule.path])

  const handoffRef = React.useRef(false)
  React.useEffect(() => {
    if (!pickerOpen) return
    handoffRef.current = false
    return focusStore.subscribe(() => {
      if (focusStore.getSnapshot().autoOpen) handoffRef.current = true
    })
  }, [focusStore, pickerOpen])

  const onCloseAutoFocus = (event: Event) => {
    if (!handoffRef.current) return
    handoffRef.current = false
    event.preventDefault()
  }


  const slot = filterCombinatorSlot(position.index)
  const reorderable = useFilterReorderable()
  const canMove = reorderable && canFilterNodeMove(query, position)
  const rowStateStore = useFilterRowStateStore()
  const pending = useFilterRowPending(rule.id)

  const columns = React.useMemo(() => {
    const list: FilterColumn[] = []
    if (slot === "toggle") list.push("combinator")
    list.push("field")
    if (!pending) {
      list.push("operator")
      if (takesValue) list.push("value")
    }
    if (canMove) list.push("drag")
    list.push("menu")
    return list
  }, [slot, takesValue, canMove, pending])

  const active = useActiveColumn(
    rule.id,
    columns,
    position.depth === 1 && position.index === 0
  )

  const onCellFocus = React.useCallback(
    (column: FilterColumn) => () =>
      focusStore.set({ id: rule.id, segment: column, autoOpen: false }),
    [focusStore, rule.id]
  )


  if (!field) return null

  return (
    <div
      role="group"
      aria-label={actions.labels.rowLabel(
        `${pathText} ${operatorLabel}`,
        position.depth
      )}
      data-slot="filter-row"
      data-node-id={rule.id}
      data-parent-id={position.parentId}
      data-index={position.index}
      data-depth={position.depth}
      className={cn("group/row", ROW_BAND_CLASS, DROP_INDICATOR)}
    >
      <div className={cn(COMBINATOR_CLASS, CELL_BOX_CLASS)}>
        <CombinatorCell
          index={position.index}
          parentId={position.parentId}
          combinator={position.combinator}
          active={active}
          onFocus={onCellFocus}
        />
      </div>

      { }
      <div className={CONTENT_BAND_CLASS}>
        <div className={cn(CELL_BOX_CLASS, FIELD_CELL_CLASS)}>
          <Popover
            open={pickerOpen}
            onOpenChange={(next) => {
              if (next && locked) return
              setPickerOpen(next)
            }}
          >
            <PopoverTrigger
              asChild
              disabled={actions.disabled}
              {...filterReadOnlyProps(actions)}
            >
              <Button
                variant="outline"
                size={sizes.button}
                aria-label={pathText}
                title={pathCollapsed ? undefined : pathText}
                className={CELL_CLASS}
                {...cellProps("field", active)}
                onFocus={onCellFocus("field")}
              >
                <span className="flex min-w-0 items-center gap-1.5 truncate">
                  {field.icon}
                  <span className="truncate">{pathLabel}</span>
                </span>
                <ChevronDownIcon
                />
              </Button>
            </PopoverTrigger>
            <PopoverContent
              align="start"
              onCloseAutoFocus={onCloseAutoFocus}
              className={cn(
                FILTER_FIELD_PICKER_CLASS,
                actions.fieldPickerClassName
              )}
            >
              <FilterFieldPicker<V, O>
                path={pickerPath}
                onPathChange={setPickerPath}
                query={pickerQuery}
                onQueryChange={setPickerQuery}
                onSelect={(path, defaultOperator) => {
                  setPickerOpen(false)
                  focusStore.set({
                    id: rule.id,
                    segment: pending ? "operator" : "field",
                    autoOpen: pending,
                  })
                  rowStateStore.resolvePending(rule.id)
                  if (joinFilterPath(path) === joinFilterPath(rule.path)) return
                  actions.updateRule(rule.id, {
                    path,
                    operator: pending ? "" : (defaultOperator ?? ""),
                    value: undefined,
                  })
                }}
              />
            </PopoverContent>
          </Popover>
        </div>

        {pending ? null : (
          <div className={cn(CELL_BOX_CLASS, OPERATOR_CELL_CLASS)}>
            <FilterOperatorPopover
              rule={rule}
              field={field}
              trigger={
                <Button
                  variant="outline"
                  size={sizes.button}
                  title={operatorLabel}
                  className={cn(
                    CELL_CLASS,
                    CELL_INVALID_CLASS,
                    "text-muted-foreground"
                  )}
                  {...cellProps("operator", active)}
                  {...issueProps(issue, "operator", issueText)}
                  onFocus={onCellFocus("operator")}
                >
                  <span className="truncate">{operatorLabel}</span>
                  <ChevronDownIcon
                  />
                </Button>
              }
            />
          </div>
        )}

        {


}
        {pending ? null : (
          <div
            className={cn(
              CELL_BOX_CLASS,
              VALUE_CELL_CLASS,
              "relative",
              "self-stretch"
            )}
          >
            {takesValue ? (
              inlineValue ? (
                <FilterInlineValueCell<V, O>
                  rule={rule}
                  field={field}
                  issue={issue}
                  issueText={issueText}
                  active={active}
                  onFocus={onCellFocus}
                />
              ) : (
                <FilterValuePopover
                  rule={rule}
                  field={field}
                  operator={operator}
                  trigger={
                    <Button
                      variant="outline"
                      size={sizes.button}
                      aria-label={locked ? valueFullText : valueText}
                      title={valueFullText}
                      className={cn(
                        CELL_CLASS,
                        CELL_INVALID_CLASS,
                        "h-full",
                        valueEmpty && "text-muted-foreground"
                      )}
                      {...cellProps("value", active)}
                      {...issueProps(issue, "value", issueText)}
                      onFocus={onCellFocus("value")}
                    >
                      { }
                      <span className="min-w-0 flex-1 truncate text-start">
                        {valueLabel}
                      </span>
                      { }
                      <RowIssueHint message={issueText} />
                    </Button>
                  }
                />
              )
            ) : null}
          </div>
        )}
      </div>

      {
}
      <div className={ACTION_BAND_CLASS}>
        {canMove ? (
          <RowHandle nodeId={rule.id} active={active} onFocus={onCellFocus} />
        ) : null}
        <DropdownMenu
          open={menuOpen}
          onOpenChange={(next) => {
            if (next && locked) return
            setMenuOpen(next)
          }}
        >
          <DropdownMenuTrigger
            asChild
            disabled={actions.disabled}
            {...filterReadOnlyProps(actions)}
          >
            <Button
              variant="ghost"
              size={sizes.icon}
              aria-label={actions.labels.chipMenu(field.label)}
              className={ACTION_CONTROL_CLASS}
              {...cellProps("menu", active)}
              onFocus={onCellFocus("menu")}
            >
              <EllipsisVerticalIcon
              />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            className={cn(FILTER_MENU_CLASS, actions.menuClassName)}
          >
            {
}
            <FilterRuleMenuItems ruleId={rule.id} allowGrouping />
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  )
}

export const FilterAdvancedRow = React.memo(
  FilterAdvancedRowImpl
) as typeof FilterAdvancedRowImpl

function FilterUnknownRow<V>({
  rule,
  position,
}: {
  rule: FilterRule<V>
  position: RowPosition
}) {
  const actions = useFilterActions()
  const sizes = filterControlSizes(actions)
  return (
    <div
      role="group"
      aria-label={actions.labels.rowLabel(
        rule.path.join(actions.labels.pathSeparator),
        position.depth
      )}
      data-slot="filter-row"
      data-node-id={rule.id}
      data-parent-id={position.parentId}
      data-index={position.index}
      data-depth={position.depth}
      data-unknown=""
      className={cn(ROW_BAND_CLASS, DROP_INDICATOR)}
    >
      <span className="text-muted-foreground min-w-0 flex-1 truncate text-sm">
        {rule.path.join(actions.labels.pathSeparator)}
      </span>
      { }
      <div className={ACTION_BAND_CLASS}>
        <Button
          variant="ghost"
          size={sizes.icon}
          aria-label={actions.labels.remove}
          className={ACTION_CONTROL_CLASS}
          data-filter-cell="remove"
          disabled={actions.disabled}
          {...filterReadOnlyProps(actions)}
          onClick={() => actions.removeNode(rule.id)}
        >
          <XIcon
          />
        </Button>
      </div>
    </div>
  )
}


function FilterAdvancedGroup<V, O>({
  group,
  position,
}: {
  group: FilterGroupNode<V>
  position: RowPosition
}) {
  const actions = useFilterActions<V, O>()
  const sizes = filterControlSizes(actions)
  const focusStore = useFilterFocusStore()

  const { query } = useFilterState<V>()

  const issue = useFilterIssue(group.id)
  const issueText = issue ? filterIssueLabel(issue, actions.labels) : ""

  const reorderable = useFilterReorderable()
  const canMove = reorderable && canFilterNodeMove(query, position)
  const rowStateStore = useFilterRowStateStore()

  const slot = filterCombinatorSlot(position.index)
  const columns = React.useMemo(() => {
    const list: FilterColumn[] = []
    if (slot === "toggle") list.push("combinator")
    list.push("add")
    if (canMove) list.push("drag")
    list.push("menu")
    return list
  }, [slot, canMove])

  const active = useActiveColumn(
    group.id,
    columns,
    position.depth === 1 && position.index === 0
  )

  const onCellFocus = React.useCallback(
    (column: FilterColumn) => () =>
      focusStore.set({ id: group.id, segment: column, autoOpen: false }),
    [focusStore, group.id]
  )

  const description =
    group.combinator === "and"
      ? actions.labels.groupAll
      : actions.labels.groupAny

  const addInto = () => {
    const id = addFilterRow(actions, group.id)
    if (!id) return
    rowStateStore.markPending(id)
    focusStore.set({ id, segment: "field", autoOpen: true })
  }

  return (
    <div
      role="group"
      aria-label={actions.labels.groupLabel(description, position.depth)}
      data-slot="filter-row"
      data-node-id={group.id}
      data-parent-id={position.parentId}
      data-index={position.index}
      data-depth={position.depth}
      className={cn("flex flex-wrap items-center gap-1.5", DROP_SLOT_INDICATOR)}
    >
      <div
        className={cn(
          COMBINATOR_CLASS,
          CELL_BOX_CLASS,
          GROUP_COMBINATOR_WRAP_CLASS
        )}
      >
        <CombinatorCell
          index={position.index}
          parentId={position.parentId}
          combinator={position.combinator}
          active={active}
          onFocus={onCellFocus}
          className={GROUP_COMBINATOR_WRAPPED_CLASS}
        />
      </div>

      {

}
      <div
        data-slot="filter-group"
        data-invalid={issue ? "" : undefined}
        className={GROUP_CARD_CLASS}
      >
        { }
        <div
          data-slot="filter-group-header"
          className="flex h-2 items-center"
          data-drop-parent={group.id}
          data-drop-index={0}
        />

        { }
        <div
          className={cn(
            TRACK_CONTAINER_CLASS,
            "flex flex-col",
            FILTER_ROW_GAP_CLASS
          )}
        >
          {group.rules.length === 0 ? (
            <p
              className={cn(
                "text-foreground/70 rounded-md border border-dashed px-2 py-3",
                "text-center text-xs",
                "data-drop-into:border-primary/60 data-drop-into:bg-primary/5",
                "data-drop-into:text-primary"
              )}
              data-slot="filter-group-empty"
              data-drop-parent={group.id}
              data-drop-index={0}
            >
              {actions.labels.groupPlaceholder}
            </p>
          ) : (
            group.rules.map((node, index) => (
              <FilterAdvancedNode<V, O>
                key={node.id}
                node={node}
                position={{
                  index,
                  parentId: group.id,
                  combinator: group.combinator,
                  depth: position.depth + 1,
                }}
              />
            ))
          )}
        </div>

        { }
        <div
          data-slot="filter-group-footer"
          className="text-muted-foreground flex flex-nowrap items-center gap-2 pt-2 pb-2"
          data-drop-parent={group.id}
          data-drop-index={group.rules.length}
        >
          <Button
            variant="outline"
            size={sizes.button}
            aria-label={actions.labels.addToGroup}
            className={cn(
              "min-w-0 shrink font-normal",
              "overflow-hidden",
              CELL_INVALID_CLASS
            )}
            disabled={actions.disabled}
            {...filterReadOnlyProps(actions)}
            {...cellProps("add", active)}
            {...issueProps(issue, "group", issueText)}
            onFocus={onCellFocus("add")}
            onClick={addInto}
          >
            <PlusIcon
            />
            {actions.labels.addCondition}
          </Button>

          <div className={cn("ms-auto", ACTION_BAND_CLASS)}>
            {canMove ? (
              <RowHandle
                nodeId={group.id}
                active={active}
                onFocus={onCellFocus}
              />
            ) : null}
            <FilterGroupMenu
              group={group}
              active={active}
              onFocus={onCellFocus}
            />
          </div>
        </div>
      </div>
    </div>
  )
}

function FilterGroupMenu<V>({
  group,
  active,
  onFocus,
}: {
  group: FilterGroupNode<V>
  active: FilterColumn | null
  onFocus: (column: FilterColumn) => () => void
}) {
  const actions = useFilterActions()
  const sizes = filterControlSizes(actions)
  const locked = isFilterLocked(actions)
  const [open, setOpen] = React.useState(false)

  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next) => {
        if (next && locked) return
        setOpen(next)
      }}
    >
      <DropdownMenuTrigger
        asChild
        disabled={actions.disabled}
        {...filterReadOnlyProps(actions)}
      >
        <Button
          variant="ghost"
          size={sizes.icon}
          aria-label={actions.labels.groupMenu}
          className={ACTION_CONTROL_CLASS}
          {...cellProps("menu", active)}
          onFocus={onFocus("menu")}
        >
          <EllipsisVerticalIcon
          />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className={cn(FILTER_MENU_CLASS, actions.menuClassName)}
      >
        <DropdownMenuItem
          disabled={locked}
          onClick={() => actions.duplicateNode(group.id)}
        >
          <CopyIcon aria-hidden="true" />
          <span className={FILTER_MENU_LABEL_CLASS}>
            {actions.labels.duplicate}
          </span>
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={locked}
          onClick={() => actions.unwrapGroup(group.id)}
        >
          { }
          <UngroupIcon aria-hidden="true" />
          <span className={FILTER_MENU_LABEL_CLASS}>
            {actions.labels.ungroup}
          </span>
        </DropdownMenuItem>
        <FilterMoveToMenuItems nodeId={group.id} />
        <DropdownMenuSeparator />
        <DropdownMenuItem
          variant="destructive"
          disabled={locked}
          onClick={() => actions.removeNode(group.id)}
        >
          { }
          <Trash2Icon aria-hidden="true" />
          <span className={FILTER_MENU_LABEL_CLASS}>
            {actions.labels.removeGroup}
          </span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function FilterAdvancedNode<V, O>({
  node,
  position,
}: {
  node: FilterNode<V>
  position: RowPosition
}) {
  const actions = useFilterActions<V, O>()

  if (!isFilterRule(node)) {
    return <FilterAdvancedGroup<V, O> group={node} position={position} />
  }
  if (!getFilterField(actions.index, node.path)) {
    return <FilterUnknownRow<V> rule={node} position={position} />
  }
  return <FilterAdvancedRow<V, O> rule={node} position={position} />
}


function addFilterRow<V, O>(
  actions: FilterActionsContextValue<V, O>,
  parentId?: string
): string | null {
  if (isFilterLocked(actions)) return null

  const entry = actions.index.all.find((candidate) =>
    isFilterFieldPickable(candidate.field)
  )
  if (!entry) return null

  const id = actions.nextId()
  actions.addRule(
    createFilterRule<V>({
      id,
      path: entry.path,
      operator: "",
    }),
    parentId
  )
  return id
}


export interface FiltersAdvancedPanelProps {
  mode?: "popover" | "inline"
  renderEmpty?: (context: FilterEmptyStateContext) => React.ReactNode
  reorderable?: boolean
  className?: string
}

export function FiltersAdvancedPanel<V, O>({
  mode = "popover",
  renderEmpty,
  reorderable = false,
  className,
}: FiltersAdvancedPanelProps) {
  const actions = useFilterActions<V, O>()
  const panelRender = useFilterRender<V, O>()
  const sizes = filterControlSizes(actions)
  const { query, ruleCount, announcement, announcementSeq } =
    useFilterState<V>()
  const focusStore = useFilterFocusStore()
  const rowStateStore = useFilterRowStateStore()
  const rowStateVersion = React.useSyncExternalStore(
    rowStateStore.subscribe,
    () => rowStateStore.version(),
    () => 0
  )
  const bodyRef = React.useRef<HTMLDivElement>(null)
  const locked = isFilterLocked(actions)


  const issues = React.useMemo(
    () =>
      collectFilterIssues(
        query,
        (rule) => {
          const field = getFilterField(actions.index, rule.path)
          if (!field) return null
          return getFilterArity(
            getFilterOperator(actions.resolveOperators(field), rule.operator)
          )
        },
        (rule) => {
          const field = getFilterField(actions.index, rule.path)
          if (!field?.validate) return null
          const operator = getFilterOperator(
            actions.resolveOperators(field),
            rule.operator
          )
          if (!operator) return null
          return field.validate({
            value: rule.value,
            values:
              rule.value === undefined || rule.value === null
                ? []
                : Array.isArray(rule.value)
                  ? (rule.value as unknown[])
                  : [rule.value],
            field,
            operator,
            arity: getFilterArity(operator) ?? "one",
            rule,
            labels: actions.labels,
          })
        }
      ),
    [query, actions]
  )

  const visibleIssueMap = React.useMemo(() => {
    const visible = new Map<string, FilterIssue>()
    for (const issue of issues) {
      if (issue.reason !== "custom") continue
      if (rowStateStore.has(issue.nodeId)) visible.set(issue.nodeId, issue)
    }
    return visible
  }, [issues, rowStateStore, rowStateVersion])

  const announcedIssues = React.useRef({
    count: visibleIssueMap.size,
    seq: announcementSeq,
  })
  React.useEffect(() => {
    const before = announcedIssues.current
    announcedIssues.current = {
      count: visibleIssueMap.size,
      seq: announcementSeq,
    }
    if (announcementSeq !== before.seq) return
    if (visibleIssueMap.size <= before.count) return
    actions.announce(actions.labels.issueSummary(visibleIssueMap.size))
  }, [visibleIssueMap, announcementSeq, actions])


  const heldFocus = React.useRef(false)
  const addRowRef = React.useRef<HTMLButtonElement>(null)

  const restoreFocus = React.useCallback(() => {
    if (focusStore.getSnapshot().autoOpen) return
    if (!heldFocus.current) return
    const active = document.activeElement
    if (active && active !== document.body) return
    const rows = Array.from(
      bodyRef.current?.querySelectorAll<HTMLElement>(ROW_SELECTOR) ?? []
    )
    const { id, segment } = focusStore.getSnapshot()
    const row = id
      ? rows.find((candidate) => candidate.dataset.nodeId === id)
      : undefined
    const cells = row ? ownCells(row) : []
    const target =
      cells.find((entry) => entry.getAttribute(CELL_ATTRIBUTE) === segment) ??
      cells[0] ??
      (rows[0] ? ownCells(rows[0])[0] : undefined) ??
      addRowRef.current ??
      undefined
    target?.focus()
  }, [focusStore])

  React.useEffect(() => {
    restoreFocus()
  }, [query, announcementSeq, restoreFocus])


  const addRow = React.useCallback(() => {
    const id = addFilterRow(actions)
    if (!id) return
    rowStateStore.markPending(id)
    focusStore.set({ id, segment: "field", autoOpen: true })
  }, [actions, focusStore, rowStateStore])

  const addGroup = React.useCallback(() => {
    const id = actions.addGroup()
    if (!id) return
    focusStore.set({ id, segment: "add", autoOpen: false })
  }, [actions, focusStore])


  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const cell = (event.target as HTMLElement).closest<HTMLElement>(
      `[${CELL_ATTRIBUTE}]`
    )
    if (event.defaultPrevented) return
    if (!cell || event.target !== cell) return

    const body = bodyRef.current
    const row = cell.closest<HTMLElement>(ROW_SELECTOR)
    if (!body || !row) return

    const editing = cell.hasAttribute(CELL_INPUT_ATTRIBUTE)

    const rows = Array.from(body.querySelectorAll<HTMLElement>(ROW_SELECTOR))
    const cells = ownCells(row)
    const rowIndex = rows.indexOf(row)
    const cellIndex = cells.indexOf(cell)

    const rtl = getComputedStyle(cell).direction === "rtl"
    const forward = rtl ? "ArrowLeft" : "ArrowRight"
    const backward = rtl ? "ArrowRight" : "ArrowLeft"

    const focus = (target: HTMLElement | undefined) => {
      if (!target) return
      event.preventDefault()
      target.focus()
    }

    const from = cell.getAttribute(CELL_ATTRIBUTE) as FilterColumn
    const band = (CONTENT_COLUMNS as readonly FilterColumn[]).includes(from)
      ? CONTENT_COLUMNS
      : ACTION_COLUMNS

    const bandRows: HTMLElement[] = []
    const seen = new Set<HTMLElement>()
    for (const entry of body.querySelectorAll<HTMLElement>(
      `[${CELL_ATTRIBUTE}]`
    )) {
      const column = entry.getAttribute(CELL_ATTRIBUTE) as FilterColumn
      if (!(band as readonly FilterColumn[]).includes(column)) continue
      const owner = entry.closest<HTMLElement>(ROW_SELECTOR)
      if (!owner || seen.has(owner)) continue
      seen.add(owner)
      bandRows.push(owner)
    }
    const bandIndex = bandRows.indexOf(row)

    const focusRow = (step: number) => {
      const nextRow = bandRows[bandIndex + step]
      if (!nextRow) return
      const cellsThere = ownCells(nextRow)
      const byColumn = new Map(
        cellsThere.map((entry) => [entry.getAttribute(CELL_ATTRIBUTE), entry])
      )
      focus(nearestColumn(band, from, byColumn) ?? cellsThere[0])
    }

    const nodeId = row.dataset.nodeId
    if (!nodeId) return

    if (
      event.altKey &&
      (event.key === "ArrowUp" || event.key === "ArrowDown")
    ) {
      if (locked || !reorderable) return
      event.preventDefault()
      actions.moveNode(nodeId, event.key === "ArrowDown" ? 1 : -1)
      return
    }

    if (event.key === "ArrowDown") return focusRow(1)
    if (event.key === "ArrowUp") return focusRow(-1)
    if (editing) return

    if (event.key === forward) return focus(cells[cellIndex + 1])
    if (event.key === backward) return focus(cells[cellIndex - 1])
    if (event.key === "Home") {
      return focus(event.ctrlKey ? ownCells(rows[0]!)[0] : cells[0])
    }
    if (event.key === "End") {
      const scope = event.ctrlKey ? ownCells(rows[rows.length - 1]!) : cells
      return focus(scope[scope.length - 1])
    }

    if (event.key === "Backspace" || event.key === "Delete") {
      if (locked) return
      event.preventDefault()
      actions.removeNode(nodeId)
      requestAnimationFrame(() => {
        const remaining = Array.from(
          bodyRef.current?.querySelectorAll<HTMLElement>(ROW_SELECTOR) ?? []
        )
        const target = remaining[Math.min(rowIndex, remaining.length - 1)]
        if (target) ownCells(target)[0]?.focus()
      })
    }
  }


  const dragProps = useFilterRowDrag({
    root: () => bodyRef.current?.parentElement ?? null,
    disabled: locked,
    onDrop: (nodeId, drop) => {
      if (drop.copy) actions.copyNodeTo(nodeId, drop.parentId, drop.index)
      else actions.moveNodeTo(nodeId, drop.parentId, drop.index)
    },
  })


  const panelProps = {
    role: "group",
    "aria-label": actions.labels.advancedFilter,
    "aria-description": actions.readOnly
      ? `${actions.labels.countAnnouncement(ruleCount)} ${actions.labels.readOnly}`
      : actions.labels.countAnnouncement(ruleCount),
    "data-slot": "filters-advanced",
    "data-readonly": actions.readOnly || undefined,
    onFocusCapture: () => {
      heldFocus.current = true
    },
    onBlurCapture: (event: React.FocusEvent) => {
      if (event.relatedTarget) heldFocus.current = false
    },
  } as const

  const renderEmptyState = renderEmpty ?? panelRender.renderEmpty
  const emptyState = renderEmptyState
    ? renderEmptyState({
        labels: actions.labels,
        readOnly: Boolean(actions.readOnly),
        mode,
        addFilter: addRow,
        addGroup,
      })
    : null

  const body = (
    <>
      {
}
      {actions.readOnly ? (
        <p
          data-slot="filters-readonly"
          className={cn("text-muted-foreground text-xs", PANEL_GUTTER_CLASS)}
        >
          {actions.labels.readOnly}
        </p>
      ) : null}

      {query.rules.length > 0 ? (
        <div
          ref={bodyRef}
          data-slot="filters-advanced-body"
          className={cn(
            TRACK_CONTAINER_CLASS,
            "flex min-w-0 flex-col",
            FILTER_ROW_GAP_CLASS,
            PANEL_GUTTER_CLASS
          )}
          onKeyDown={onKeyDown}
        >
          <FilterReorderProvider value={reorderable}>
            <FilterDragContext.Provider value={reorderable ? dragProps : null}>
              <FilterIssueContext.Provider value={visibleIssueMap}>
                {query.rules.map((node, index) => (
                  <FilterAdvancedNode<V, O>
                    key={node.id}
                    node={node}
                    position={{
                      index,
                      parentId: query.id,
                      combinator: query.combinator,
                      depth: 1,
                    }}
                  />
                ))}
              </FilterIssueContext.Provider>
            </FilterDragContext.Provider>
          </FilterReorderProvider>
        </div>
      ) :





      renderEmptyState ? (
        emptyState
      ) : (
        <div
          data-slot="filters-advanced-empty"
          className={cn(
            "flex flex-col items-center justify-center gap-1 py-8 text-center",
            PANEL_GUTTER_CLASS
          )}
        >
          <span
            aria-hidden="true"
            className="bg-muted text-muted-foreground mb-1 flex size-9 items-center justify-center rounded-full [&_svg]:size-4"
          >
            <ListFilterIcon
            />
          </span>
          <p className="text-sm font-medium">{actions.labels.builderEmpty}</p>
          {actions.readOnly ? null : (
            <p className="text-muted-foreground text-xs">
              {actions.labels.builderEmptyHint}
            </p>
          )}
        </div>
      )}

      {
}
      <div
        data-slot="filters-advanced-footer"
        data-drop-parent={query.id}
        data-drop-index={query.rules.length}
        className={cn(
          "relative flex flex-wrap items-center gap-2",
          PANEL_GUTTER_CLASS,
          "pe-[calc(var(--filter-panel-pad)+4px)]",
          FOOTER_DROP_CLASS,
          query.rules.length > 0 && cn(FILTER_ROW_GAP_CANCEL_CLASS, "pt-5")
        )}
      >
        <Button
          ref={addRowRef}
          variant="outline"
          size={sizes.button}
          className="shrink-0 font-normal"
          disabled={actions.disabled}
          {...filterReadOnlyProps(actions)}
          onClick={addRow}
        >
          <PlusIcon
          />
          {actions.labels.addCondition}
        </Button>

        <Button
          variant="outline"
          size={sizes.button}
          className="shrink-0 font-normal"
          disabled={actions.disabled}
          {...filterReadOnlyProps(actions)}
          onClick={addGroup}
        >
          <FolderPlusIcon
          />
          {actions.labels.addConditionGroup}
        </Button>

        { }
        {ruleCount > 0 ? (
          <Button
            variant="ghost"
            size={sizes.button}
            className="text-muted-foreground hover:text-foreground ms-auto shrink-0"
            disabled={actions.disabled}
            {...filterReadOnlyProps(actions)}
            onClick={() => actions.clearQuery()}
          >
            {actions.labels.clearAll}
          </Button>
        ) : null}
      </div>

      {

}
      <div aria-live="polite" role="status" className="sr-only">
        <span key={announcementSeq}>{announcement}</span>
      </div>
    </>
  )

  return (
    <div
      {...panelProps}
      style={
        {
          [PANEL_PAD_VAR]:
            mode === "inline" ? PANEL_PAD_INLINE : PANEL_PAD_POPOVER,
        } as React.CSSProperties
      }
      className={cn(PANEL_CLASS, className)}
    >
      {body}
    </div>
  )
}


export interface FiltersAdvancedProps {
  mode?: "popover" | "inline"
  trigger?: React.ReactNode
  reorderable?: boolean
  align?: "start" | "center" | "end"
  className?: string
}

export function FiltersAdvanced<V, O>({
  mode = "popover",
  trigger,
  reorderable = false,
  align = "start",
  className,
}: FiltersAdvancedProps) {
  const actions = useFilterActions<V, O>()
  const sizes = filterControlSizes(actions)
  const { ruleCount } = useFilterState<V>()
  const [open, setOpen] = React.useState(false)

  if (mode === "inline") {
    return (
      <FiltersAdvancedPanel<V, O>
        mode="inline"
        reorderable={reorderable}
        className={className}
      />
    )
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      {
}
      <PopoverTrigger
        asChild
        disabled={actions.disabled}
      >
        {trigger ? (
          (trigger as React.ReactElement)
        ) : (
          <Button
            variant="outline"
            size={sizes.button}
            aria-label={
              ruleCount > 0
                ? `${actions.labels.advancedFilter}, ${actions.labels.countAnnouncement(ruleCount)}`
                : undefined
            }
          >
            <ListFilterIcon
            />
            {actions.labels.advancedFilter}
            {ruleCount > 0 ? (
              <span
                aria-hidden="true"
                className="bg-muted text-muted-foreground rounded-sm px-1.5 text-xs tabular-nums"
              >
                {ruleCount}
              </span>
            ) : null}
          </Button>
        )}
      </PopoverTrigger>
      {
}
      <PopoverContent
        align={align}
        aria-label={actions.labels.advancedFilter}
        className={cn("w-[42rem] max-w-[95vw] p-0", className)}
      >
        { }
        <FiltersAdvancedPanel<V, O> reorderable={reorderable} />
      </PopoverContent>
    </Popover>
  )
}