"use client"
// ReUI: @reui/filters (`npx shadcn@latest view @reui/filters` shows the published source)

import * as React from "react"
import { FiltersAdvanced } from "@/components/ui/filters/filters-advanced"
import { FiltersBuilder } from "@/components/ui/filters/filters-builder"
import { FilterChip } from "@/components/ui/filters/filters-chip"
import {
  createFilterFocusStore,
  createFilterResolutionStore,
  createFilterRowStateStore,
  FilterActionsContext,
  filterControlSizes,
  FilterFocusContext,
  filterReadOnlyProps,
  FilterRenderContext,
  FilterRowStateProvider,
  FilterStateContext,
  isFilterLocked,
  useFilterActions,
  useFilterFocusStore,
  useFilterState,
  type FilterActionsContextValue,
} from "@/components/ui/filters/filters-context"
import {
  filterDraftReducer,
  isFilterDraftCommittable,
  type FilterDraftAction,
} from "@/components/ui/filters/filters-draft"
import {
  DEFAULT_FILTER_EDITORS,
  resolveFilterEditor,
  type FilterEditorRegistry,
} from "@/components/ui/filters/filters-editors"
import { resolveFilterLabels } from "@/components/ui/filters/filters-i18n"
import {
  buildFilterIndex,
  computeFilterSchemaSignature,
  createFilterIdFactory,
  findFilterSchemaIssues,
  formatFilterPath,
  getFilterField,
  warnFilterOnce,
  type FilterPathCollapse,
} from "@/components/ui/filters/filters-lib"
import {
  createFilterOperators,
  DEFAULT_FILTER_OPERATOR_LABELS,
  DEFAULT_FILTER_OPERATORS,
  getFilterOperator,
  negateFilterOperator,
  operatorTakesValue,
  resolveFilterOperators,
  type FilterOperatorLabels,
} from "@/components/ui/filters/filters-operators"
import {
  clearFilterQuery,
  copyFilterNodeTo,
  countFilterRules,
  createFilterGroup,
  createFilterQuery,
  createFilterRule,
  duplicateFilterNode,
  findFilterNode,
  findFilterRule,
  flattenFilterRules,
  insertFilterNode,
  isFilterRule,
  moveFilterNode,
  moveFilterNodeTo,
  removeFilterNode,
  setFilterCombinator,
  toggleFilterCombinator,
  unwrapFilterGroup,
  updateFilterRule,
  wrapFilterNodeInGroup,
} from "@/components/ui/filters/filters-query"
import type {
  FilterChangeDetails,
  FilterCombinator,
  FilterDraft,
  FilterDraftStep,
  FilterEditor,
  FilterEmptyStateContext,
  FilterField,
  FilterLabels,
  FilterQuery,
  FilterRule,
  FilterValueDisplayContext,
} from "@/components/ui/filters/filters-types"
import { cva } from "class-variance-authority"

import { cn } from "@/lib/cn"
import { Button } from "@/components/ui/button"


const filtersBarVariants = cva("flex flex-wrap items-center", {
  variants: {
    size: {
      sm: "gap-1.5",
      default: "gap-2",
    },
  },
  defaultVariants: { size: "default" },
})


function useControllableQuery<V, O>(
  controlled: FilterQuery<V> | undefined,
  uncontrolledDefault: FilterQuery<V> | undefined,
  onChange:
    | ((query: FilterQuery<V>, details: FilterChangeDetails<V, O>) => void)
    | undefined
) {
  const isControlled = controlled !== undefined
  const [internal, setInternal] = React.useState<FilterQuery<V>>(
    () => uncontrolledDefault ?? createFilterQuery<V>()
  )

  const query = isControlled ? controlled : internal
  const queryRef = React.useRef(query)
  React.useEffect(() => {
    queryRef.current = query
  })

  const setQuery = React.useCallback(
    (next: FilterQuery<V>, details: FilterChangeDetails<V, O>) => {
      if (next === queryRef.current) return
      queryRef.current = next
      if (!isControlled) setInternal(next)
      onChange?.(next, details)
    },
    [isControlled, onChange]
  )

  return { query, queryRef, setQuery }
}


export interface FiltersProps<V = unknown, O = unknown> {
  fields: FilterField<V, O>[]

  query?: FilterQuery<V>
  defaultQuery?: FilterQuery<V>
  onQueryChange?: (
    query: FilterQuery<V>,
    details: FilterChangeDetails<V, O>
  ) => void

  labels?: Partial<FilterLabels>
  operatorLabels?: FilterOperatorLabels
  editors?: FilterEditorRegistry

  variant?: "basic" | "advanced"
  advancedMode?: "popover" | "inline"
  advancedAlign?: "start" | "center" | "end"
  reorderable?: boolean

  size?: "sm" | "default"
  disabled?: boolean
  readOnly?: boolean

  onBeforeQueryChange?: (
    query: FilterQuery<V>,
    details: FilterChangeDetails<V, O>
  ) => boolean | void

  onConvertToAdvanced?: () => void

  menuClassName?: string
  fieldPickerClassName?: string

  pathCollapse?: FilterPathCollapse
  maxPathSegments?: number

  trigger?: React.ReactNode
  showClear?: boolean

  renderValue?: (context: FilterValueDisplayContext<V, O>) => React.ReactNode
  renderChip?: (rule: FilterRule<V>) => React.ReactNode
  renderEmpty?: (context: FilterEmptyStateContext) => React.ReactNode

  className?: string
  children?: React.ReactNode
}

export function Filters<V = unknown, O = unknown>({
  fields,
  query: controlledQuery,
  defaultQuery,
  onQueryChange,
  labels: labelsProp,
  operatorLabels: operatorLabelsProp,
  editors: editorsProp,
  variant = "basic",
  advancedMode = "popover",
  advancedAlign = "start",
  reorderable = false,
  size = "default",
  disabled = false,
  readOnly = false,
  onBeforeQueryChange,
  onConvertToAdvanced,
  menuClassName,
  fieldPickerClassName,
  pathCollapse = "none",
  maxPathSegments = 3,
  trigger,
  showClear = false,
  renderValue,
  renderChip,
  renderEmpty,
  className,
  children,
}: FiltersProps<V, O>) {
  const { query, queryRef, setQuery } = useControllableQuery<V, O>(
    controlledQuery,
    defaultQuery,
    onQueryChange
  )

  const [draft, dispatchDraftRaw] = React.useReducer(
    filterDraftReducer<V>,
    null as FilterDraft<V> | null
  )
  const [announced, setAnnounced] = React.useState({ seq: 0, text: "" })
  const announcement = announced.text
  const setAnnouncement = React.useCallback((text: string) => {
    setAnnounced((prev) => ({ seq: prev.seq + 1, text }))
  }, [])

  const idSeed = React.useId()
  const nextId = React.useMemo(
    () => createFilterIdFactory(`${idSeed}f`),
    [idSeed]
  )

  const focusStore = React.useMemo(() => createFilterFocusStore(), [])
  const rowStateStore = React.useMemo(() => createFilterRowStateStore(), [])
  const resolutionStore = React.useMemo(() => createFilterResolutionStore(), [])


  const signature = computeFilterSchemaSignature(fields)
  const index = React.useMemo(
    () => buildFilterIndex<V, O>(fields, null, signature),
    [signature]
  )

  const labels = React.useMemo(
    () => resolveFilterLabels(labelsProp),
    [labelsProp]
  )

  const operatorCatalog = React.useMemo(() => {
    if (!operatorLabelsProp) return DEFAULT_FILTER_OPERATORS
    return createFilterOperators({
      ...DEFAULT_FILTER_OPERATOR_LABELS,
      ...operatorLabelsProp,
    })
  }, [operatorLabelsProp])

  const editors = React.useMemo(
    () => ({ ...DEFAULT_FILTER_EDITORS, ...editorsProp }),
    [editorsProp]
  )

  const resolveOperators = React.useCallback(
    (field: FilterField<V, O>) =>
      resolveFilterOperators(field, operatorCatalog),
    [operatorCatalog]
  )

  const ruleCount = React.useMemo(() => countFilterRules(query), [query])


  const latest = React.useRef({
    index,
    labels,
    operatorCatalog,
    resolveOperators,
    draft,
    nextId,
    setQuery,
    queryRef,
    disabled,
    readOnly,
    onBeforeQueryChange,
  })
  React.useEffect(() => {
    latest.current = {
      index,
      labels,
      operatorCatalog,
      resolveOperators,
      draft,
      nextId,
      setQuery,
      queryRef,
      disabled,
      readOnly,
      onBeforeQueryChange,
    }
  })



  const locked = React.useCallback(
    () => disabled || readOnly || isFilterLocked(latest.current),
    [disabled, readOnly]
  )

  const emit = React.useCallback(
    (
      next: FilterQuery<V>,
      reason: FilterChangeDetails<V, O>["reason"],
      rule: FilterRule<V> | null
    ): boolean => {
      if (locked()) return false
      const field = rule
        ? (getFilterField(latest.current.index, rule.path) ?? null)
        : null
      const details: FilterChangeDetails<V, O> = { reason, rule, field }
      if (latest.current.onBeforeQueryChange?.(next, details) === false) {
        return false
      }
      latest.current.setQuery(next, details)
      return true
    },
    [locked]
  )

  React.useEffect(() => {
    const { id } = focusStore.getSnapshot()
    if (!id || findFilterNode(query, id)) return
    focusStore.set({ id: null, segment: null, autoOpen: false })
  }, [query, focusStore])

  const addRule = React.useCallback(
    (rule: FilterRule<V>, parentId?: string) => {
      if (locked()) return
      const next = insertFilterNode(
        latest.current.queryRef.current,
        rule,
        parentId
      )
      if (!emit(next, "add", rule)) return
      setAnnouncement(
        latest.current.labels.countAnnouncement(countFilterRules(next))
      )
    },
    [emit, locked, setAnnouncement]
  )

  const addGroup = React.useCallback(
    (parentId?: string, combinator: FilterCombinator = "or") => {
      if (locked()) return ""
      const id = latest.current.nextId()
      const next = insertFilterNode(
        latest.current.queryRef.current,
        createFilterGroup<V>({ id, combinator }),
        parentId
      )
      if (!emit(next, "add", null)) return ""
      setAnnouncement(latest.current.labels.groupAnnouncement(true))
      return id
    },
    [emit, locked, setAnnouncement]
  )

  const updateRule = React.useCallback(
    (id: string, updates: Partial<Omit<FilterRule<V>, "id" | "type">>) => {
      if (locked()) return
      const current = latest.current.queryRef.current
      const next = updateFilterRule(current, id, updates)
      if (next === current) return
      if ("path" in updates) rowStateStore.unmark(id)
      else if ("value" in updates) rowStateStore.mark(id)
      emit(next, "update", findFilterRule(next, id))
    },
    [emit, locked, rowStateStore]
  )

  const removeNode = React.useCallback(
    (id: string) => {
      if (locked()) return
      const current = latest.current.queryRef.current
      const removed = findFilterRule(current, id)
      const next = removeFilterNode(current, id)
      if (next === current) return
      if (!emit(next, "remove", removed)) return
      setAnnouncement(
        removed
          ? latest.current.labels.countAnnouncement(countFilterRules(next))
          : latest.current.labels.groupAnnouncement(false)
      )
    },
    [emit, locked, setAnnouncement]
  )

  const duplicateNode = React.useCallback(
    (id: string) => {
      if (locked()) return
      const current = latest.current.queryRef.current
      const next = duplicateFilterNode(current, id, latest.current.nextId)
      if (next === current) return
      if (!emit(next, "duplicate", findFilterRule(current, id))) return
      setAnnouncement(
        latest.current.labels.countAnnouncement(countFilterRules(next))
      )
    },
    [emit, locked, setAnnouncement]
  )

  const negateRule = React.useCallback(
    (id: string) => {
      if (locked()) return
      const current = latest.current.queryRef.current
      const rule = findFilterRule(current, id)
      if (!rule) return
      const field = getFilterField(latest.current.index, rule.path)
      if (!field) return
      const operators = latest.current.resolveOperators(field)
      const flipped = negateFilterOperator(
        getFilterOperator(operators, rule.operator),
        operators,
        rule.negated
      )
      const next = updateFilterRule(current, id, {
        operator: flipped.operator ?? rule.operator,
        negated: flipped.negated || undefined,
      })
      emit(next, "negate", findFilterRule(next, id))
    },
    [emit, locked]
  )

  const announceReorder = React.useCallback(
    (next: FilterQuery<V>, id: string, fromParentId: string | null) => {
      const found = findFilterNode(next, id)
      if (!found || !found.parent) return
      const label = isFilterRule(found.node)
        ? formatFilterPath(
            latest.current.index,
            found.node.path,
            latest.current.labels.pathSeparator
          )
        : found.node.combinator === "and"
          ? latest.current.labels.groupAll
          : latest.current.labels.groupAny
      const position = found.index + 1
      const total = found.parent.rules.length

      if (fromParentId && fromParentId !== found.parent.id) {
        const destination =
          found.parent.id === next.id
            ? latest.current.labels.filtersLabel
            : found.parent.combinator === "and"
              ? latest.current.labels.groupAll
              : latest.current.labels.groupAny
        setAnnouncement(
          latest.current.labels.moveAnnouncement(
            label,
            destination,
            position,
            total
          )
        )
        return
      }

      setAnnouncement(
        latest.current.labels.reorderAnnouncement(label, position, total)
      )
    },
    [setAnnouncement]
  )

  const moveNode = React.useCallback(
    (id: string, delta: number) => {
      if (locked()) return
      const current = latest.current.queryRef.current
      const next = moveFilterNode(current, id, delta)
      if (next === current) return
      if (!emit(next, "reorder", findFilterRule(next, id))) return
      announceReorder(next, id, null)
    },
    [emit, announceReorder, locked]
  )

  const moveNodeTo = React.useCallback(
    (id: string, parentId: string, index: number) => {
      if (locked()) return
      const current = latest.current.queryRef.current
      const fromParentId = findFilterNode(current, id)?.parent?.id ?? null
      const next = moveFilterNodeTo(current, id, parentId, index)
      if (next === current) return
      if (!emit(next, "reorder", findFilterRule(next, id))) return
      announceReorder(next, id, fromParentId)
    },
    [emit, announceReorder, locked]
  )

  const copyNodeTo = React.useCallback(
    (id: string, parentId: string, index: number) => {
      if (locked()) return
      const current = latest.current.queryRef.current
      const next = copyFilterNodeTo(
        current,
        id,
        parentId,
        index,
        latest.current.nextId
      )
      if (next === current) return
      if (!emit(next, "duplicate", findFilterRule(current, id))) return
      setAnnouncement(
        latest.current.labels.countAnnouncement(countFilterRules(next))
      )
    },
    [emit, locked, setAnnouncement]
  )

  const wrapNodeInGroup = React.useCallback(
    (id: string, combinator: FilterCombinator = "or") => {
      if (locked()) return
      const current = latest.current.queryRef.current
      const next = wrapFilterNodeInGroup(
        current,
        id,
        latest.current.nextId(),
        combinator
      )
      if (next === current) return
      if (!emit(next, "add", findFilterRule(next, id))) return
      setAnnouncement(latest.current.labels.groupAnnouncement(true))
    },
    [emit, locked, setAnnouncement]
  )

  const unwrapGroup = React.useCallback(
    (groupId: string) => {
      if (locked()) return
      const current = latest.current.queryRef.current
      const next = unwrapFilterGroup(current, groupId)
      if (next === current) return
      if (!emit(next, "remove", null)) return
      setAnnouncement(latest.current.labels.groupAnnouncement(false))
    },
    [emit, locked, setAnnouncement]
  )

  const announceCombinator = React.useCallback(
    (combinator: FilterCombinator) => {
      setAnnouncement(
        combinator === "and"
          ? latest.current.labels.groupAll
          : latest.current.labels.groupAny
      )
    },
    [setAnnouncement]
  )

  const setCombinatorAction = React.useCallback(
    (groupId: string, combinator: FilterCombinator) => {
      if (locked()) return
      const current = latest.current.queryRef.current
      const next = setFilterCombinator(current, groupId, combinator)
      if (next === current) return
      if (!emit(next, "combinator", null)) return
      announceCombinator(combinator)
    },
    [emit, locked, announceCombinator]
  )

  const toggleCombinatorAction = React.useCallback(
    (groupId: string) => {
      if (locked()) return
      const current = latest.current.queryRef.current
      const next = toggleFilterCombinator(current, groupId)
      if (next === current) return
      if (!emit(next, "combinator", null)) return
      const group = findFilterNode(next, groupId)?.node
      if (group && !isFilterRule(group)) announceCombinator(group.combinator)
    },
    [emit, locked, announceCombinator]
  )

  const clearQueryAction = React.useCallback(() => {
    if (locked()) return
    const current = latest.current.queryRef.current
    const next = clearFilterQuery(current)
    if (next === current) return
    if (!emit(next, "clear", null)) return
    setAnnouncement(latest.current.labels.countAnnouncement(0))
  }, [emit, locked, setAnnouncement])

  const announce = React.useCallback(
    (message: string) => {
      if (!message) return
      setAnnouncement(message)
    },
    [setAnnouncement]
  )

  const dispatchDraft = React.useCallback(
    (action: FilterDraftAction<V>) => {
      if (action.type !== "close" && locked()) return
      dispatchDraftRaw(action)
    },
    [locked]
  )

  const openCreate = React.useCallback(() => {
    if (locked()) return
    dispatchDraftRaw({ type: "openCreate" })
  }, [locked])

  const openAmend = React.useCallback(
    (id: string, step: FilterDraftStep) => {
      if (locked()) return
      const rule = findFilterRule(latest.current.queryRef.current, id)
      if (!rule) return
      dispatchDraftRaw({
        type: "openAmend",
        ruleId: id,
        step,
        path: rule.path,
        operator: rule.operator,
        value: rule.value,
      })
    },
    [locked]
  )

  const closeDraft = React.useCallback(
    () => dispatchDraftRaw({ type: "close" }),
    []
  )

  const getQuery = React.useCallback(() => latest.current.queryRef.current, [])
  const getDraft = React.useCallback(() => latest.current.draft, [])


  React.useEffect(() => {
    if (!draft || draft.status !== "ready") return
    if (!isFilterDraftCommittable(draft)) return

    if (draft.ruleId) {
      updateRule(draft.ruleId, {
        path: draft.path,
        operator: draft.operator ?? "",
        value: draft.value,
      })
    } else if (!locked()) {
      const id = nextId()
      addRule(
        createFilterRule<V>({
          id,
          path: draft.path,
          operator: "",
          value: undefined,
        })
      )
      focusStore.set({ id, segment: "operator", autoOpen: true })
    }
    dispatchDraftRaw({ type: "close" })
  }, [draft, addRule, updateRule, nextId, focusStore, locked])


  React.useEffect(() => {
    if (process.env.NODE_ENV === "production") return
    const issues = findFilterSchemaIssues(fields, (field) =>
      resolveFilterOperators(field, operatorCatalog)
    )
    if (issues.duplicatePaths.length) {
      warnFilterOnce(
        `dup:${issues.duplicatePaths.join(",")}`,
        `duplicate sibling field ids are ignored after the first: ${issues.duplicatePaths.join(", ")}`
      )
    }
    if (issues.emptyIds.length) {
      warnFilterOnce("empty-id", "every field needs a non-empty id")
    }
    if (issues.unknownDefaultOperators.length) {
      warnFilterOnce(
        `op:${issues.unknownDefaultOperators.join(",")}`,
        `defaultOperator names an operator the field does not offer: ${issues.unknownDefaultOperators.join(", ")}`
      )
    }
  }, [fields, operatorCatalog])


  const actions = React.useMemo<FilterActionsContextValue<V, O>>(
    () => ({
      index,
      labels,
      operatorCatalog,
      editors,
      size,
      disabled,
      readOnly,
      variant,
      menuClassName,
      fieldPickerClassName,
      convertToAdvanced: onConvertToAdvanced,
      pathCollapse,
      maxPathSegments,
      resolveOperators,
      resolveEditor: (field, operator) =>
        resolveFilterEditor(field, operator, editors) as
          | FilterEditor<V, O>
          | undefined,
      resolution: resolutionStore,
      addRule,
      addGroup,
      updateRule,
      removeNode,
      duplicateNode,
      negateRule,
      moveNode,
      moveNodeTo,
      copyNodeTo,
      wrapNodeInGroup,
      unwrapGroup,
      setCombinator: setCombinatorAction,
      toggleCombinator: toggleCombinatorAction,
      clearQuery: clearQueryAction,
      openCreate,
      openAmend,
      closeDraft,
      dispatchDraft,
      announce,
      getQuery,
      getDraft,
      nextId,
    }),
    [
      index,
      labels,
      operatorCatalog,
      editors,
      size,
      disabled,
      readOnly,
      variant,
      menuClassName,
      fieldPickerClassName,
      onConvertToAdvanced,
      pathCollapse,
      maxPathSegments,
      resolveOperators,
      resolutionStore,
      addRule,
      addGroup,
      updateRule,
      removeNode,
      duplicateNode,
      negateRule,
      moveNode,
      moveNodeTo,
      copyNodeTo,
      wrapNodeInGroup,
      unwrapGroup,
      setCombinatorAction,
      toggleCombinatorAction,
      clearQueryAction,
      openCreate,
      openAmend,
      closeDraft,
      dispatchDraft,
      announce,
      getQuery,
      getDraft,
      nextId,
    ]
  )

  const state = React.useMemo(
    () => ({
      query,
      draft,
      ruleCount,
      announcement,
      announcementSeq: announced.seq,
    }),
    [query, draft, ruleCount, announcement, announced.seq]
  )

  const renderContext = React.useMemo(
    () => ({ renderValue, renderChip, renderEmpty }),
    [renderValue, renderChip, renderEmpty]
  )

  return (
    <FilterActionsContext.Provider
      value={actions as unknown as FilterActionsContextValue}
    >
      <FilterStateContext.Provider value={state as never}>
        <FilterRenderContext.Provider value={renderContext as never}>
          <FilterRowStateProvider value={rowStateStore}>
            <FilterFocusContext.Provider value={focusStore}>
              {children ??
                (variant === "advanced" ? (
                  <FiltersAdvanced<V, O>
                    mode={advancedMode}
                    align={advancedAlign}
                    trigger={trigger}
                    reorderable={reorderable}
                    className={className}
                  />
                ) : (
                  <FiltersRow
                    trigger={trigger}
                    showClear={showClear}
                    className={className}
                  />
                ))}
            </FilterFocusContext.Provider>
          </FilterRowStateProvider>
        </FilterRenderContext.Provider>
      </FilterStateContext.Provider>
    </FilterActionsContext.Provider>
  )
}


export interface FiltersRowProps {
  trigger?: React.ReactNode
  showClear?: boolean
  className?: string
}

export function FiltersRow({ trigger, showClear, className }: FiltersRowProps) {
  const actions = useFilterActions()
  const sizes = filterControlSizes(actions)
  const { query, ruleCount, announcement, announcementSeq } = useFilterState()
  const focusStore = useFilterFocusStore()
  const rootRef = React.useRef<HTMLDivElement>(null)
  const locked = isFilterLocked(actions)

  const rules = React.useMemo(() => flattenFilterRules(query), [query])

  const chips = () =>
    Array.from(
      rootRef.current?.querySelectorAll<HTMLElement>(
        '[data-slot="filter-chip"]'
      ) ?? []
    )

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const target = (event.target as HTMLElement).closest<HTMLElement>(
      '[data-slot="filter-chip"]'
    )
    if (!target) return
    if (event.target !== target) return

    const all = chips()
    const current = all.indexOf(target)
    if (current === -1) return

    const rtl = getComputedStyle(target).direction === "rtl"
    const forward = rtl ? "ArrowLeft" : "ArrowRight"
    const backward = rtl ? "ArrowRight" : "ArrowLeft"

    const focusAt = (index: number) => {
      const next = all[Math.max(0, Math.min(index, all.length - 1))]
      if (!next) return
      event.preventDefault()
      next.focus()
    }

    const ruleId = target.dataset.ruleId
    if (!ruleId) return

    if (event.altKey && (event.key === forward || event.key === backward)) {
      if (locked) return
      event.preventDefault()
      actions.moveNode(ruleId, event.key === forward ? 1 : -1)
      return
    }
    if (event.key === forward) return focusAt(current + 1)
    if (event.key === backward) return focusAt(current - 1)
    if (event.key === "Home") return focusAt(0)
    if (event.key === "End") return focusAt(all.length - 1)

    if (event.key === "Backspace" || event.key === "Delete") {
      if (locked) return
      event.preventDefault()
      actions.removeNode(ruleId)
      requestAnimationFrame(() => {
        const remaining = chips()
        remaining[Math.min(current, remaining.length - 1)]?.focus()
      })
      return
    }

    if (event.key === "Enter" || event.key === " ") {
      if (locked) return
      event.preventDefault()
      const rule = findFilterRule(actions.getQuery(), ruleId)
      if (!rule) return
      const field = getFilterField(actions.index, rule.path)
      if (!field) return
      const operator = getFilterOperator(
        actions.resolveOperators(field),
        rule.operator
      )
      const segment =
        rule.operator && operatorTakesValue(operator) ? "value" : "operator"
      focusStore.set({ id: ruleId, segment, autoOpen: true })
    }
  }

  return (
    <div
      ref={rootRef}
      data-slot="filters"
      data-empty={rules.length === 0 || undefined}
      data-readonly={actions.readOnly || undefined}
      className={cn(
        filtersBarVariants({ size: sizes.button }),
        rules.length === 0 && "gap-0",
        className
      )}
    >
      <div
        role="toolbar"
        aria-label={actions.labels.filtersLabel}
        aria-orientation="horizontal"
        {...(actions.readOnly
          ? { "aria-description": actions.labels.readOnly }
          : null)}
        className={cn(filtersBarVariants({ size: sizes.button }))}
        onKeyDown={onKeyDown}
      >
        {rules.map((rule, index) => (
          <FilterChip key={rule.id} rule={rule} index={index} />
        ))}
      </div>

      <FiltersBuilder trigger={trigger} />

      {showClear && ruleCount > 0 ? (
        <Button
          variant="outline"
          size={sizes.button}
          className="ms-auto"
          disabled={actions.disabled}
          {...filterReadOnlyProps(actions)}
          onClick={() => actions.clearQuery()}
        >
          {actions.labels.clear}
        </Button>
      ) : null}

      {

}
      <div aria-live="polite" role="status" className="sr-only">
        <span key={announcementSeq}>{announcement}</span>
      </div>
    </div>
  )
}


export {
  collectFilterIssues,
  copyFilterNodeTo,
  createFilterGroup,
  createFilterQuery,
  createFilterRule,
  countFilterRules,
  flattenFilterConditions,
  flattenFilterRules,
  isFilterQueryEmpty,
  isFilterRuleComplete,
  moveFilterNodeTo,
  pruneFilterQuery,
  unwrapFilterGroup,
  wrapFilterNodeInGroup,
} from "@/components/ui/filters/filters-query"

export type {
  FilterArityResolver,
  FilterValidateResolver,
} from "@/components/ui/filters/filters-query"

export {
  filterReadOnlyProps,
  isFilterLocked,
  useFilterActions,
  useFilterState,
  useFilterFocus,
  useFilterChipAutoOpen,
  useFilterChipFocused,
  useFilterFocusEmpty,
  useFilterFocusStore,
  useFilterRender,
  useFilterSegmentFocus,
} from "@/components/ui/filters/filters-context"

export {
  FilterChip,
  FilterOperatorPopover,
  FilterRuleMenuItems,
  FilterValuePopover,
  useFilterRuleDisplay,
} from "@/components/ui/filters/filters-chip"
export {
  FiltersAdvanced,
  FiltersAdvancedPanel,
  FilterAdvancedRow,
} from "@/components/ui/filters/filters-advanced"
export {
  FiltersBuilder,
  FilterFieldPicker,
} from "@/components/ui/filters/filters-builder"
export { DEFAULT_FILTER_LABELS } from "@/components/ui/filters/filters-i18n"
export {
  DEFAULT_FILTER_OPERATORS,
  DEFAULT_FILTER_OPERATOR_LABELS,
} from "@/components/ui/filters/filters-operators"
export {
  DEFAULT_FILTER_EDITORS,
  useFilterOptions,
  useFilterValueResolution,
} from "@/components/ui/filters/filters-editors"

export type * from "@/components/ui/filters/filters-types"