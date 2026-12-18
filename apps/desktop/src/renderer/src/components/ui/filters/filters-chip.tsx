"use client"
// ReUI: @reui/filters (`npx shadcn@latest view @reui/filters` shows the published source)

import * as React from "react"
import {
  filterControlSizes,
  filterReadOnlyProps,
  isFilterLocked,
  useFilterActions,
  useFilterChipAutoOpen,
  useFilterChipFocused,
  useFilterFocusEmpty,
  useFilterFocusStore,
  useFilterRender,
  useFilterReorderable,
} from "@/components/ui/filters/filters-context"
import {
  FilterMenu,
  useFilterOptions,
  useFilterValueResolution,
} from "@/components/ui/filters/filters-editors"
import {
  collapseFilterPath,
  FILTER_MENU_CLASS,
  FILTER_MENU_LABEL_CLASS,
  formatFilterPath,
  getFilterField,
  getFilterFieldChain,
} from "@/components/ui/filters/filters-lib"
import {
  coerceFilterValue,
  getFilterArity,
  getFilterOperator,
  operatorTakesValue,
  visibleFilterOperators,
} from "@/components/ui/filters/filters-operators"
import {
  findFilterNode,
  isFilterGroup,
} from "@/components/ui/filters/filters-query"
import type {
  FilterEditorProps,
  FilterField,
  FilterGroupNode,
  FilterOperator,
  FilterRule,
} from "@/components/ui/filters/filters-types"

import { cn } from "@/lib/cn"
import { Button } from "@/components/ui/button"
import {
  ButtonGroup,
  ButtonGroupText,
} from "@/components/ui/button-group"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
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
import { ChevronRightIcon, CornerDownRightIcon, CopyIcon, ArrowLeftRightIcon, LayersIcon, SlidersHorizontalIcon, Trash2Icon, XIcon, EllipsisVerticalIcon } from "lucide-react"

type ChipSegment = "operator" | "value" | "menu"

const noopAutoFocusRef: React.RefCallback<HTMLElement> = () => {}

function defaultValueDisplay<V>(
  value: V | undefined,
  operator: FilterOperator | undefined,
  resolveOption: (value: string) => { label: string } | undefined,
  labels: ReturnType<typeof useFilterActions>["labels"],
  fieldPlaceholder?: string,
  optionBacked?: boolean
): string {
  const emptyLabel = optionBacked
    ? labels.selectPlaceholder
    : (fieldPlaceholder ?? labels.valuePlaceholder)
  if (value === undefined || value === null || value === "") {
    return emptyLabel
  }

  if (getFilterArity(operator) === "range" && Array.isArray(value)) {
    const [from, to] = value as unknown[]
    return labels.valueRange(String(from ?? ""), String(to ?? ""))
  }

  if (Array.isArray(value)) {
    const values = value as string[]
    if (values.length === 0) return emptyLabel
    if (values.length === 1) {
      return resolveOption(values[0]!)?.label ?? String(values[0])
    }
    return labels.valueCount(values.length)
  }

  if (typeof value === "boolean") return value ? "True" : "False"

  return resolveOption(String(value))?.label ?? String(value)
}

function valueWithIcon<V>(
  value: V | undefined,
  text: string,
  resolveOption: (value: string) => { icon?: React.ReactNode } | undefined
): React.ReactNode {
  const single =
    value === undefined || value === null || Array.isArray(value)
      ? Array.isArray(value) && value.length === 1
        ? String(value[0])
        : null
      : String(value)
  const icon = single ? resolveOption(single)?.icon : null
  if (!icon) return text
  return (
    <span className="flex items-center gap-1.5">
      {icon}
      {text}
    </span>
  )
}

function FilterPathSeparator() {
  return (
    <ChevronRightIcon aria-hidden="true" data-slot="filter-path-separator" className="text-muted-foreground mx-[3px] inline-block size-3 shrink-0 self-center align-[calc(0.3635em_-_0.375rem)]" />
  )
}

function FilterPathEllipsis({ full }: { full: string }) {
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            aria-hidden="true"
            data-slot="filter-path-ellipsis"
            className="text-muted-foreground shrink-0 self-center"
          >
            ...
          </span>
        </TooltipTrigger>
        <TooltipContent>{full}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}

export interface FilterRuleDisplay {
  pathText: string
  pathLabel: React.ReactNode
  pathCollapsed: boolean
  operatorLabel: string
  valueLabel: React.ReactNode
  valueText: string
  valueFullText: string
  valueEmpty: boolean
}

export function useFilterRuleDisplay<V, O>(
  rule: FilterRule<V>,
  field: FilterField<V, O> | undefined,
  operator: FilterOperator | undefined
): FilterRuleDisplay {
  const actions = useFilterActions<V, O>()
  const render = useFilterRender<V, O>()
  const optionsState = useFilterOptions<V, O>(field, false)

  const values =
    rule.value === undefined || rule.value === null
      ? []
      : Array.isArray(rule.value)
        ? (rule.value as unknown[])
        : [rule.value]

  useFilterValueResolution(field, values)

  const pathText = formatFilterPath(
    actions.index,
    rule.path,
    actions.labels.pathSeparator
  )

  const chain = getFilterFieldChain(actions.index, rule.path)
  const segments = collapseFilterPath(chain, {
    maxSegments: actions.maxPathSegments,
    collapse: actions.pathCollapse,
  })
  const pathCollapsed = segments.some((segment) => segment.type === "ellipsis")
  const pathLabel = chain.length
    ? segments.map((segment, index) => (
        <React.Fragment
          key={
            segment.type === "field"
              ? `${index}:${segment.field.id}`
              : `${index}:ellipsis`
          }
        >
          {index > 0 ? <FilterPathSeparator /> : null}
          {segment.type === "field" ? (
            <span>{segment.field.label}</span>
          ) : (
            <FilterPathEllipsis full={pathText} />
          )}
        </React.Fragment>
      ))
    : pathText

  const operatorLabel = operator
    ? rule.negated
      ? actions.labels.negated(operator.label)
      : operator.label
    : rule.operator || actions.labels.selectCondition

  const valueEmpty =
    rule.value === undefined ||
    rule.value === null ||
    rule.value === ("" as unknown as V) ||
    values.length === 0

  if (!field) {
    return {
      pathText,
      pathLabel,
      pathCollapsed,
      operatorLabel,
      valueLabel: "",
      valueText: "",
      valueFullText: "",
      valueEmpty,
    }
  }

  const valueContext = {
    value: rule.value,
    values,
    field,
    operator: operator ?? { value: rule.operator, label: rule.operator },
    options: values
      .map((entry) => optionsState.resolve(String(entry)))
      .filter(Boolean) as NonNullable<
      ReturnType<typeof optionsState.resolve>
    >[],
    labels: actions.labels,
  }

  const valueText = field.valueText
    ? field.valueText(valueContext)
    : defaultValueDisplay(
        rule.value,
        operator,
        optionsState.resolve,
        actions.labels,
        field.placeholder,
        field.type === "select" ||
          field.type === "multiselect" ||
          Boolean(field.options?.length) ||
          Boolean(field.loadOptions)
      )

  const valueLabel = render.renderValue
    ? render.renderValue(valueContext)
    : field.renderValue
      ? field.renderValue(valueContext)
      : valueWithIcon(rule.value, valueText, optionsState.resolve)

  const valueFullText =
    field.valueText ||
    !Array.isArray(rule.value) ||
    getFilterArity(operator) === "range" ||
    values.length < 2
      ? valueText
      : actions.labels.valueDetail(
          valueText,
          values.map(
            (entry) =>
              optionsState.resolve(String(entry))?.label ?? String(entry)
          )
        )

  return {
    pathText,
    pathLabel,
    pathCollapsed,
    operatorLabel,
    valueLabel,
    valueText,
    valueFullText,
    valueEmpty,
  }
}

interface FilterValueEditorProps<V = unknown, O = unknown> {
  rule: FilterRule<V>
  field: FilterField<V, O>
  operator: FilterOperator
  open: boolean
  onClose: () => void
}

function FilterValueEditor<V, O>({
  rule,
  field,
  operator,
  open,
  onClose,
}: FilterValueEditorProps<V, O>) {
  const actions = useFilterActions<V, O>()
  const [draft, setDraft] = React.useState<V | undefined>(rule.value)

  React.useEffect(() => {
    if (open) setDraft(rule.value)
  }, [open, rule.value])

  const options = useFilterOptions<V, O>(field, open)
  const editor = React.useMemo(
    () => actions.resolveEditor(field, operator),
    [actions, field, operator]
  )

  if (!editor) return null

  const editorProps: FilterEditorProps<V, O> = {
    field,
    operator,
    value: draft,
    onValueChange: (next) => setDraft(next as V),
    host: "amend",
    autoFocusProps: {
      ref: noopAutoFocusRef,
      autoFocus: true,
    },
    commit: (next, commitOptions) => {
      actions.updateRule(rule.id, {
        value: (next === undefined ? draft : next) as V,
      })
      if (commitOptions?.close === false) return
      onClose()
    },
    cancel: onClose,
    back: onClose,
    options,
    labels: actions.labels,
  }

  return <>{React.createElement(editor, editorProps)}</>
}

function FilterStepHandoff({ onRelease }: { onRelease: () => void }) {
  React.useEffect(() => onRelease, [onRelease])
  return null
}

export interface FilterValuePopoverProps<V = unknown, O = unknown> {
  rule: FilterRule<V>
  field: FilterField<V, O>
  operator: FilterOperator | undefined
  trigger: React.ReactElement
  className?: string
}

export function FilterValuePopover<V, O>({
  rule,
  field,
  operator,
  trigger,
  className,
}: FilterValuePopoverProps<V, O>) {
  const actions = useFilterActions<V, O>()
  const focusStore = useFilterFocusStore()
  const autoOpen = useFilterChipAutoOpen(rule.id) === "value"
  const [open, setOpen] = React.useState(false)
  const locked = isFilterLocked(actions)

  React.useEffect(() => {
    if (!autoOpen || open) return
    if (!locked) setOpen(true)
    focusStore.set({ id: rule.id, segment: "value", autoOpen: false })
  }, [autoOpen, open, focusStore, rule.id, locked])

  if (!operator || !actions.resolveEditor(field, operator)) {
    return React.cloneElement(
      trigger as React.ReactElement<Record<string, unknown>>,
      { disabled: actions.disabled, ...filterReadOnlyProps(actions) }
    )
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next && locked) return
        setOpen(next)
      }}
    >
      {



}
      <PopoverTrigger
        asChild
        disabled={actions.disabled}
        {...filterReadOnlyProps(actions)}
      >
        {trigger}
      </PopoverTrigger>
      <PopoverContent align="start" className={cn("w-auto p-0", className)}>
        <FilterValueEditor<V, O>
          rule={rule}
          field={field}
          operator={operator}
          open={open}
          onClose={() => {
            setOpen(false)
            focusStore.set({ id: rule.id, segment: "value", autoOpen: false })
          }}
        />
      </PopoverContent>
    </Popover>
  )
}


export interface FilterOperatorPopoverProps<V = unknown, O = unknown> {
  rule: FilterRule<V>
  field: FilterField<V, O>
  trigger: React.ReactElement
  className?: string
}

export function FilterOperatorPopover<V, O>({
  rule,
  field,
  trigger,
  className,
}: FilterOperatorPopoverProps<V, O>) {
  const actions = useFilterActions<V, O>()
  const focusStore = useFilterFocusStore()
  const autoOpen = useFilterChipAutoOpen(rule.id) === "operator"
  const [open, setOpen] = React.useState(false)
  const locked = isFilterLocked(actions)
  const handoff = React.useRef(false)
  const operators = actions.resolveOperators(field)

  const items = React.useMemo(
    () =>
      visibleFilterOperators(operators).map((entry) => ({
        value: entry.value,
        label: entry.label,
      })),
    [operators]
  )

  React.useEffect(() => {
    if (!autoOpen || open) return
    handoff.current = false
    if (!locked) setOpen(true)
    focusStore.set({ id: rule.id, segment: "operator", autoOpen: false })
  }, [autoOpen, open, focusStore, rule.id, locked])

  const close = () => {
    handoff.current = false
    setOpen(false)
    focusStore.set({ id: rule.id, segment: "operator", autoOpen: false })
  }

  const release = React.useCallback(() => {
    if (!handoff.current) return
    focusStore.set({ id: rule.id, segment: "value", autoOpen: true })
  }, [focusStore, rule.id])

  React.useEffect(
    () => () => {
      handoff.current = false
    },
    []
  )

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next && locked) return
        if (next) handoff.current = false
        setOpen(next)
      }}
    >
      { }
      <PopoverTrigger
        asChild
        disabled={actions.disabled}
        {...filterReadOnlyProps(actions)}
      >
        {trigger}
      </PopoverTrigger>
      <PopoverContent
        align="start"
        onCloseAutoFocus={(event) => {
          if (!handoff.current) return
          handoff.current = false
          event.preventDefault()
        }}
        className={cn("w-auto min-w-40 p-0", className)}
      >
        {
}
        <FilterStepHandoff onRelease={release} />
        <FilterMenu
          items={items}
          selected={rule.operator ? [rule.operator] : []}
          onSelectionChange={(values) => {
            const value = values[0]
            if (value === undefined) {
              close()
              return
            }
            const chosen = getFilterOperator(operators, value)
            const building = !rule.operator
            actions.updateRule(rule.id, {
              operator: value,
              value: coerceFilterValue(
                rule.value,
                getFilterOperator(operators, rule.operator),
                chosen
              ) as V,
            })
            if (building && operatorTakesValue(chosen)) {
              handoff.current = true
              setOpen(false)
              return
            }
            close()
          }}
          labels={actions.labels}
          ariaLabel={field.label}
          searchPlaceholder={actions.labels.searchOperators}
          searchable={false}
          maxHeight={320}
        />
      </PopoverContent>
    </Popover>
  )
}

export function FilterMoveToMenuItems({ nodeId }: { nodeId: string }) {
  const actions = useFilterActions()
  const reorderable = useFilterReorderable()
  const locked = isFilterLocked(actions)
  const query = actions.getQuery()
  const found = findFilterNode(query, nodeId)
  if (!found || !found.parent) return null

  const destinations: { id: string; label: string; size: number }[] = []
  if (found.parent.id !== query.id) {
    destinations.push({
      id: query.id,
      label: actions.labels.moveToTopLevel,
      size: query.rules.length,
    })
  }

  let position = 0
  const visit = (group: FilterGroupNode<unknown>, inside: boolean) => {
    for (const child of group.rules) {
      if (!isFilterGroup(child)) continue
      position += 1
      const within = inside || child.id === nodeId
      if (!within && child.id !== found.parent!.id) {
        destinations.push({
          id: child.id,
          label: actions.labels.moveToGroup(position),
          size: child.rules.length,
        })
      }
      visit(child, within)
    }
  }
  visit(query, false)

  if (destinations.length === 0) return null

  if (!reorderable) return null

  return (
    <>
      {destinations.map((destination) => (
        <DropdownMenuItem
          key={destination.id}
          disabled={locked}
          onClick={() =>
            actions.moveNodeTo(nodeId, destination.id, destination.size)
          }
        >
          { }
          <CornerDownRightIcon aria-hidden="true" />
          <span className={FILTER_MENU_LABEL_CLASS}>{destination.label}</span>
        </DropdownMenuItem>
      ))}
    </>
  )
}

export function FilterRuleMenuItems({
  ruleId,
  allowGrouping = false,
}: {
  ruleId: string
  allowGrouping?: boolean
}) {
  const actions = useFilterActions()
  const locked = isFilterLocked(actions)
  return (
    <>
      <DropdownMenuItem
        disabled={locked}
        onClick={() => actions.duplicateNode(ruleId)}
      >
        <CopyIcon aria-hidden="true" />
        <span className={FILTER_MENU_LABEL_CLASS}>
          {actions.labels.duplicate}
        </span>
      </DropdownMenuItem>
      <DropdownMenuItem
        disabled={locked}
        onClick={() => actions.negateRule(ruleId)}
      >
        { }
        <ArrowLeftRightIcon aria-hidden="true" />
        <span className={FILTER_MENU_LABEL_CLASS}>{actions.labels.negate}</span>
      </DropdownMenuItem>
      {allowGrouping ? (
        <DropdownMenuItem
          disabled={locked}
          onClick={() => actions.wrapNodeInGroup(ruleId)}
        >
          { }
          <LayersIcon aria-hidden="true" />
          <span className={FILTER_MENU_LABEL_CLASS}>
            {actions.labels.wrapInGroup}
          </span>
        </DropdownMenuItem>
      ) : null}
      {allowGrouping ? <FilterMoveToMenuItems nodeId={ruleId} /> : null}
      {


}
      {actions.convertToAdvanced && actions.variant !== "advanced" ? (
        <DropdownMenuItem onClick={() => actions.convertToAdvanced?.()}>
          { }
          <SlidersHorizontalIcon aria-hidden="true" />
          <span className={FILTER_MENU_LABEL_CLASS}>
            {actions.labels.convertToAdvanced}
          </span>
        </DropdownMenuItem>
      ) : null}
      <DropdownMenuItem
        variant="destructive"
        disabled={locked}
        onClick={() => actions.removeNode(ruleId)}
      >
        { }
        <Trash2Icon aria-hidden="true" />
        <span className={FILTER_MENU_LABEL_CLASS}>{actions.labels.remove}</span>
      </DropdownMenuItem>
    </>
  )
}

export interface FilterChipProps<V = unknown> {
  rule: FilterRule<V>
  index: number
}

function FilterChipImpl<V, O>({ rule, index }: FilterChipProps<V>) {
  const actions = useFilterActions<V, O>()
  const render = useFilterRender<V, O>()
  const focusStore = useFilterFocusStore()
  const focused = useFilterChipFocused(rule.id)
  const noFocus = useFilterFocusEmpty()
  const locked = isFilterLocked(actions)
  const sizes = filterControlSizes(actions)
  const [menuOpen, setMenuOpen] = React.useState(false)
  const isTabStop = focused || (noFocus && index === 0)

  const field = getFilterField(actions.index, rule.path)
  const operators = field ? actions.resolveOperators(field) : []
  const operator = getFilterOperator(operators, rule.operator)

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

  if (!field) {
    return (
      <ButtonGroup
        data-slot="filter-chip"
        data-unknown=""
        role="group"
        aria-label={actions.labels.filterLabel(
          rule.path.join(actions.labels.pathSeparator)
        )}
        data-focused={focused || undefined}
        data-rule-id={rule.id}
        data-index={index}
        tabIndex={isTabStop ? 0 : -1}
        onFocusCapture={() => {
          if (!focused)
            focusStore.set({ id: rule.id, segment: null, autoOpen: false })
        }}
      >
        <ButtonGroupText className="bg-background dark:bg-input/30 text-muted-foreground">
          {rule.path.join(actions.labels.pathSeparator)}
        </ButtonGroupText>
        <Button
          variant="outline"
          size={sizes.icon}
          className="bg-background dark:bg-input/30"
          aria-label={actions.labels.remove}
          disabled={actions.disabled}
          {...filterReadOnlyProps(actions)}
          onClick={() => actions.removeNode(rule.id)}
        >
          <XIcon
          />
        </Button>
      </ButtonGroup>
    )
  }

  if (render.renderChip) return <>{render.renderChip(rule)}</>

  const focusSegment = (segment: ChipSegment) =>
    focusStore.set({ id: rule.id, segment, autoOpen: false })

  const incomplete = !rule.operator

  const hasValue = Boolean(rule.operator) && operatorTakesValue(operator)

  const valueName =
    valueEmpty && !field.valueText ? actions.labels.noValue : valueText

  return (
    <ButtonGroup
      data-slot="filter-chip"
      role="group"
      aria-label={actions.labels.filterLabel(
        `${pathText} ${operatorLabel}${hasValue ? ` ${valueName}` : ""}`.trim() +
          (incomplete ? `, ${actions.labels.incomplete}` : "")
      )}
      data-focused={focused || undefined}
      data-incomplete={incomplete || undefined}
      data-rule-id={rule.id}
      tabIndex={isTabStop ? 0 : -1}
      className={cn(
        ""
      )}
      onFocusCapture={() => {
        if (!focused)
          focusStore.set({ id: rule.id, segment: null, autoOpen: false })
      }}
      data-index={index}
    >
      {
}
      <ButtonGroupText
        title={pathCollapsed ? undefined : pathText}
        className="bg-background dark:bg-input/30 cursor-default gap-1.5"
      >
        {field.icon}
        {
}
        <span className="flex items-center">{pathLabel}</span>
      </ButtonGroupText>

      <FilterOperatorPopover
        rule={rule}
        field={field}
        trigger={
          <ButtonGroupText
            asChild
            className={cn(
              "hover:bg-accent bg-background dark:bg-input/30 cursor-default",
              incomplete ? "text-foreground" : "text-muted-foreground"
            )}
            onPointerDown={() => focusSegment("operator")}
          >
            {
}
            <button type="button">{operatorLabel}</button>
          </ButtonGroupText>
        }
      />

      {
}
      {hasValue ? (
        <FilterValuePopover
          rule={rule}
          field={field}
          operator={operator}
          trigger={
            <ButtonGroupText
              asChild
              aria-label={locked ? valueFullText : valueText}
              title={valueFullText === valueText ? undefined : valueFullText}
              className={cn(
                "hover:bg-accent bg-background dark:bg-input/30 cursor-default",
                valueEmpty && "text-muted-foreground"
              )}
              onPointerDown={() => focusSegment("value")}
            >
              { }
              <button type="button">{valueLabel}</button>
            </ButtonGroupText>
          }
        />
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
            variant="outline"
            size={sizes.icon}
            className="bg-background dark:bg-input/30"
            aria-label={actions.labels.chipMenu(field.label)}
            onPointerDown={() => focusSegment("menu")}
          >
            <EllipsisVerticalIcon
            />
          </Button>
        </DropdownMenuTrigger>
        {
}
        <DropdownMenuContent
          align="end"
          className={cn(FILTER_MENU_CLASS, actions.menuClassName)}
        >
          <FilterRuleMenuItems ruleId={rule.id} />
        </DropdownMenuContent>
      </DropdownMenu>
    </ButtonGroup>
  )
}

export const FilterChip = React.memo(FilterChipImpl) as typeof FilterChipImpl