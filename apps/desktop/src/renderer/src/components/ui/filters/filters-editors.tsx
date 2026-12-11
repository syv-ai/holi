// ReUI: @reui/filters (`npx shadcn@latest view @reui/filters` shows the published source)
import * as React from "react"
import {
  Cascader,
  CascaderEmpty,
  CascaderList,
  CascaderPanel,
  CascaderStatus,
} from "@/components/ui/cascader/cascader"
import type {
  CascaderItemState,
  CascaderProps,
} from "@/components/ui/cascader/cascader"
import {
  useCascaderActions,
  useCascaderHighlight,
} from "@/components/ui/cascader/cascader-context"
import { CascaderFooter } from "@/components/ui/cascader/cascader-footer"
import { CascaderItems } from "@/components/ui/cascader/cascader-item"
import {
  CascaderInput,
  CascaderNav,
} from "@/components/ui/cascader/cascader-nav"
import type {
  CascaderActionItem,
  CascaderNode,
} from "@/components/ui/cascader/cascader-types"
import {
  FilterActionsContext,
  filterControlSizes,
  type FilterResolutionStore,
} from "@/components/ui/filters/filters-context"
import {
  applyFilterExclusiveSelection,
  filterFilterOptions,
  joinFilterPath,
  normalizeFilterQuery,
  warnFilterOnce,
} from "@/components/ui/filters/filters-lib"
import type {
  AnyFilterEditor,
  FilterEditorProps,
  FilterEditorRegistry,
  FilterField,
  FilterIndex,
  FilterLabels,
  FilterLoadResult,
  FilterOperator,
  FilterOption,
  FilterOptionsState,
} from "@/components/ui/filters/filters-types"

import { cn } from "@/lib/cn"
import { Button } from "@/components/ui/button"
import { ButtonGroup } from "@/components/ui/button-group"
import { Input } from "@/components/ui/input"
import { CheckIcon, XIcon } from "lucide-react"


interface OptionsInternalState<O> {
  items: FilterOption<O>[]
  loading: boolean
  error: boolean
  hasMore: boolean
  cursor?: string
}

const IDLE: OptionsInternalState<never> = {
  items: [],
  loading: false,
  error: false,
  hasMore: false,
}

const emptySubscribe = () => () => {}
const zeroVersion = () => 0

function filterFieldKey<V, O>(
  field: FilterField<V, O> | undefined,
  index: FilterIndex | undefined
): string | null {
  if (!field) return null
  if (index) {
    for (const entry of index.all) {
      if ((entry.field as unknown) === (field as unknown)) {
        return joinFilterPath(entry.path)
      }
    }
  }
  return `#${field.id}`
}

export function useFilterOptions<V, O>(
  field: FilterField<V, O> | undefined,
  enabled: boolean,
  debounceMs = 250
): FilterOptionsState<O> {
  const [query, setQueryState] = React.useState("")
  const [state, setState] = React.useState<OptionsInternalState<O>>(
    IDLE as OptionsInternalState<O>
  )

  const cache = React.useRef(new Map<string, FilterOption<O>>())
  const requestId = React.useRef(0)
  const abortRef = React.useRef<AbortController | null>(null)

  const actionsContext = React.useContext(FilterActionsContext)
  const shared: FilterResolutionStore | null =
    actionsContext?.resolution ?? null
  const sharedKey = filterFieldKey(field, actionsContext?.index)

  React.useSyncExternalStore(
    shared ? shared.subscribe : emptySubscribe,
    shared ? shared.getVersion : zeroVersion,
    shared ? shared.getVersion : zeroVersion
  )

  const staticOptions = field?.options
  const loadOptions = field?.loadOptions
  const isAsync = Boolean(loadOptions)

  React.useEffect(() => {
    if (!staticOptions) return
    for (const option of staticOptions) cache.current.set(option.value, option)
    if (shared && sharedKey) shared.set(sharedKey, staticOptions)
  }, [staticOptions, shared, sharedKey])

  React.useEffect(() => {
    for (const option of state.items) cache.current.set(option.value, option)
    if (shared && sharedKey && state.items.length) {
      shared.set(sharedKey, state.items)
    }
  }, [state.items, shared, sharedKey])

  const run = React.useCallback(
    async (nextQuery: string, cursor: string | undefined, append: boolean) => {
      if (!loadOptions) return

      abortRef.current?.abort()
      const controller = new AbortController()
      abortRef.current = controller
      const id = ++requestId.current

      setState((previous) => ({
        ...previous,
        loading: true,
        error: false,
        items: append ? previous.items : [],
      }))

      try {
        const result = await loadOptions(nextQuery, {
          signal: controller.signal,
          cursor,
        })
        if (id !== requestId.current) return

        const normalized: FilterLoadResult<O> = Array.isArray(result)
          ? { items: result }
          : result

        setState((previous) => ({
          items: append
            ? [...previous.items, ...normalized.items]
            : normalized.items,
          loading: false,
          error: false,
          hasMore: normalized.hasMore ?? Boolean(normalized.nextCursor),
          cursor: normalized.nextCursor,
        }))
      } catch (error) {
        if (id !== requestId.current) return
        if ((error as Error)?.name === "AbortError") return
        setState((previous) => ({
          ...previous,
          loading: false,
          error: true,
          hasMore: false,
        }))
      }
    },
    [loadOptions]
  )

  React.useEffect(() => {
    if (!enabled || !isAsync) return
    const timer = setTimeout(
      () => void run(query, undefined, false),
      debounceMs
    )
    return () => clearTimeout(timer)
  }, [enabled, isAsync, query, debounceMs, run])

  React.useEffect(() => {
    return () => abortRef.current?.abort()
  }, [])

  const normalizedQuery = normalizeFilterQuery(query)

  const items = React.useMemo(() => {
    if (isAsync) return state.items
    return filterFilterOptions(staticOptions ?? [], normalizedQuery)
  }, [isAsync, state.items, staticOptions, normalizedQuery])

  const setQuery = React.useCallback((next: string) => setQueryState(next), [])

  const loadMore = React.useCallback(() => {
    if (!state.hasMore || state.loading) return
    void run(query, state.cursor, true)
  }, [state.hasMore, state.loading, state.cursor, query, run])

  const retry = React.useCallback(() => {
    void run(query, undefined, false)
  }, [query, run])

  const resolve = React.useCallback(
    (value: string) => {
      const declared = staticOptions?.find((option) => option.value === value)
      if (declared) return declared
      const fromShared =
        shared && sharedKey ? shared.get(sharedKey, value) : undefined
      if (fromShared) return fromShared as FilterOption<O>
      return cache.current.get(value)
    },
    [staticOptions, shared, sharedKey]
  )

  return {
    items,
    loading: state.loading,
    error: state.error,
    hasMore: state.hasMore,
    query,
    setQuery,
    loadMore,
    retry,
    resolve,
  }
}

export function useFilterValueResolution<V, O>(
  field: FilterField<V, O> | undefined,
  values: readonly unknown[]
): void {
  const actionsContext = React.useContext(FilterActionsContext)
  const shared: FilterResolutionStore | null =
    actionsContext?.resolution ?? null
  const sharedKey = filterFieldKey(field, actionsContext?.index)
  const resolveValues = field?.resolveValues
  const staticOptions = field?.options
  const valuesKey = values.map((entry) => String(entry)).join("\u0000")

  React.useEffect(() => {
    if (!resolveValues || !shared || !sharedKey || valuesKey === "") return
    const missing = valuesKey.split("\u0000").filter((value) => {
      if (staticOptions?.some((option) => option.value === value)) return false
      return shared.get(sharedKey, value) === undefined
    })
    const wanted = shared.claim(sharedKey, missing)
    if (wanted.length === 0) return

    void Promise.resolve(resolveValues(wanted)).then(
      (options) => shared.set(sharedKey, options),
      () => shared.release(sharedKey, wanted)
    )
  }, [resolveValues, shared, sharedKey, valuesKey, staticOptions])
}


function EditorPanel({
  children,
  className,
}: {
  children: React.ReactNode
  className?: string
}) {
  return (
    <div
      data-slot="filter-editor"
      className={cn(
        "flex w-full flex-col gap-2 p-2",
        "[--cascader-max-height:16rem]",
        className
      )}
    >
      {children}
    </div>
  )
}

function EditorFooter({
  onCancel,
  onCommit,
  labels,
  host,
}: Pick<FilterEditorProps, "labels" | "host"> & {
  onCancel: () => void
  onCommit: () => void
}) {
  const actions = React.useContext(FilterActionsContext)
  const sizes = filterControlSizes({ size: actions?.size ?? "default" })

  if (host === "create") return null
  return (
    <div className="flex items-center justify-end gap-1.5 pt-1">
      <Button variant="ghost" size={sizes.button} onClick={onCancel}>
        {labels.discard}
      </Button>
      <Button size={sizes.button} onClick={onCommit}>
        {labels.apply}
      </Button>
    </div>
  )
}

const EDITOR_FIELD_GROUP =
  "w-full"

function EditorCommitButtons({
  onCancel,
  onCommit,
  labels,
}: Pick<FilterEditorProps, "labels"> & {
  onCancel: () => void
  onCommit: () => void
}) {
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="icon"
        aria-label={labels.apply}
        onClick={onCommit}
      >
        <CheckIcon aria-hidden="true" />
      </Button>
      <Button
        type="button"
        variant="outline"
        size="icon"
        aria-label={labels.discard}
        onClick={onCancel}
      >
        <XIcon aria-hidden="true" />
      </Button>
    </>
  )
}

function useCommitKeys(commit: () => void, cancel: () => void) {
  return React.useCallback(
    (event: React.KeyboardEvent) => {
      if (event.key === "Enter" && !event.nativeEvent.isComposing) {
        event.preventDefault()
        commit()
        return
      }
      if (event.key === "Escape") {
        event.preventDefault()
        event.stopPropagation()
        cancel()
      }
    },
    [commit, cancel]
  )
}


export function FilterTextEditor<V, O>({
  value,
  onValueChange,
  commit,
  cancel,
  autoFocusProps,
  labels,
  host,
  field,
}: FilterEditorProps<V, O>) {
  const onKeyDown = useCommitKeys(() => commit(), cancel)
  return (
    <EditorPanel
      className={cn("w-72 max-w-[calc(100vw-2rem)] min-w-0", field.className)}
    >
      <ButtonGroup className={EDITOR_FIELD_GROUP}>
        <Input
          {...autoFocusProps}
          value={(value as string) ?? ""}
          placeholder={field.placeholder ?? labels.valuePlaceholder}
          aria-label={field.label}
          onChange={(event) => onValueChange(event.target.value as V)}
          onKeyDown={onKeyDown}
        />
        {


}
        {host === "create" ? null : (
          <EditorCommitButtons
            labels={labels}
            onCancel={cancel}
            onCommit={() => commit()}
          />
        )}
      </ButtonGroup>
    </EditorPanel>
  )
}

export function FilterNumberEditor<V, O>({
  value,
  onValueChange,
  commit,
  cancel,
  autoFocusProps,
  labels,
  host,
  field,
}: FilterEditorProps<V, O>) {
  const onKeyDown = useCommitKeys(() => commit(), cancel)
  return (
    <EditorPanel className={cn("w-56 min-w-0", field.className)}>
      <ButtonGroup className={EDITOR_FIELD_GROUP}>
        <Input
          {...autoFocusProps}
          type="number"
          value={value === undefined || value === null ? "" : String(value)}
          placeholder={field.placeholder}
          aria-label={field.label}
          onChange={(event) => {
            const raw = event.target.value
            onValueChange((raw === "" ? undefined : Number(raw)) as V)
          }}
          onKeyDown={onKeyDown}
        />
        {host === "create" ? null : (
          <EditorCommitButtons
            labels={labels}
            onCancel={cancel}
            onCommit={() => commit()}
          />
        )}
      </ButtonGroup>
    </EditorPanel>
  )
}

export function FilterRangeEditor<V, O>({
  value,
  onValueChange,
  commit,
  cancel,
  autoFocusProps,
  labels,
  host,
  field,
}: FilterEditorProps<V, O>) {
  const tuple = (Array.isArray(value) ? value : []) as unknown[]
  const onKeyDown = useCommitKeys(() => commit(), cancel)

  const update = (index: 0 | 1, raw: string) => {
    const next = [tuple[0], tuple[1]]
    next[index] = raw === "" ? undefined : Number(raw)
    onValueChange(next as V)
  }

  return (
    <EditorPanel>
      <div className="flex items-center gap-1.5">
        <Input
          {...autoFocusProps}
          type="number"
          value={tuple[0] === undefined ? "" : String(tuple[0])}
          aria-label={labels.rangeFrom(field.label)}
          onChange={(event) => update(0, event.target.value)}
          onKeyDown={onKeyDown}
        />
        <span className="text-muted-foreground text-xs">
          {labels.rangeSeparator}
        </span>
        <Input
          type="number"
          value={tuple[1] === undefined ? "" : String(tuple[1])}
          aria-label={labels.rangeTo(field.label)}
          onChange={(event) => update(1, event.target.value)}
          onKeyDown={onKeyDown}
        />
      </div>
      <EditorFooter
        host={host}
        labels={labels}
        onCancel={cancel}
        onCommit={() => commit()}
      />
    </EditorPanel>
  )
}


export interface FilterListItem {
  value: string
  label: string
  icon?: React.ReactNode
  description?: string
  keywords?: string[]
  disabled?: boolean
  exclusive?: boolean
}

interface FilterMenuMeta {
  divider?: boolean
  exclusive?: boolean
}

const PIN_SEPARATOR = "\u0000"

const MAX_PIN_RESTORE_ATTEMPTS = 4

interface PendingPinRestore {
  value: string
  index: number
  order: string[]
  attempts: number
}

function FilterMenuPinKeeper({
  order,
  items,
}: {
  order: string[]
  items: FilterListItem[]
}) {
  const { baseId } = useCascaderActions()
  const highlight = useCascaderHighlight()
  const previousRef = React.useRef<{
    order: string[]
    items: FilterListItem[]
  } | null>(null)
  const pendingRef = React.useRef<PendingPinRestore | null>(null)
  const timerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)

  const highlightedValue = highlight.value
  const highlightedIndex = highlight.index

  const stop = React.useCallback(() => {
    pendingRef.current = null
    if (timerRef.current === null) return
    clearTimeout(timerRef.current)
    timerRef.current = null
  }, [])

  const startRestore = React.useCallback(() => {
    const attempt = () => {
      timerRef.current = null
      const pending = pendingRef.current
      if (!pending) return

      const target = pending.order.indexOf(pending.value)
      const rows = document
        .getElementById(`${baseId}-column-0`)
        ?.querySelectorAll<HTMLElement>('[data-slot="cascader-item"]')
      if (target < 0 || !rows || rows.length !== pending.order.length) {
        stop()
        return
      }

      rows[target]?.dispatchEvent(
        new MouseEvent("mousemove", { bubbles: true })
      )

      pending.attempts += 1
      if (pending.attempts >= MAX_PIN_RESTORE_ATTEMPTS) {
        stop()
        return
      }
      timerRef.current = setTimeout(attempt, 0)
    }

    timerRef.current = setTimeout(attempt, 0)
  }, [baseId, stop])

  React.useLayoutEffect(() => {
    const previous = previousRef.current
    previousRef.current = { order, items }

    if (!previous || previous.order === order) return
    if (previous.items !== items) return
    if (!highlightedValue) return
    if (isSameOrder(previous.order, order)) return

    pendingRef.current = {
      value: highlightedValue,
      index: highlightedIndex,
      order,
      attempts: 0,
    }
  })

  React.useEffect(() => {
    const pending = pendingRef.current
    if (!pending) return

    if (
      highlightedValue === pending.value ||
      highlightedIndex !== pending.index
    ) {
      stop()
      return
    }
    if (pending.attempts > 0 || timerRef.current !== null) return
    startRestore()
  }, [highlightedValue, highlightedIndex, startRestore, stop])

  React.useEffect(() => stop, [stop])

  return null
}

function isSameOrder(a: string[], b: string[]) {
  if (a.length !== b.length) return false
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] !== b[index]) return false
  }
  return true
}

export interface FilterMenuProps {
  items: FilterListItem[]
  selected: string[]
  multiple?: boolean
  onSelectionChange: (values: string[]) => void
  labels: FilterLabels
  ariaLabel: string
  searchPlaceholder?: string
  searchable?: boolean
  maxHeight?: number
  pinSelected?: boolean
  sortSelected?: "none" | "label" | "snapshot"
  preFiltered?: boolean
  autoFocusProps?: FilterEditorProps["autoFocusProps"]
  query?: string
  onQueryChange?: (query: string) => void
  state?: Pick<
    FilterOptionsState<unknown>,
    "loading" | "error" | "hasMore" | "loadMore" | "retry"
  >
}

export function FilterMenu({
  items,
  selected,
  multiple = false,
  onSelectionChange,
  labels,
  ariaLabel,
  searchPlaceholder,
  searchable = true,
  maxHeight,
  pinSelected = false,
  sortSelected = "none",
  preFiltered = false,
  autoFocusProps,
  query,
  onQueryChange,
  state,
}: FilterMenuProps) {
  const liveKey = pinSelected ? selected.join(PIN_SEPARATOR) : ""

  const [snapshotKey] = React.useState(() => liveKey)
  const pinnedKey = !pinSelected
    ? ""
    : sortSelected === "snapshot"
      ? snapshotKey
      : liveKey

  const [ownQuery, setOwnQuery] = React.useState("")
  const currentQuery = query ?? ownQuery
  const setQuery = onQueryChange ?? setOwnQuery

  const partitioned = React.useMemo(() => {
    const pinned = new Set(pinnedKey ? pinnedKey.split(PIN_SEPARATOR) : [])

    const exclusive = items.filter((item) => item.exclusive)
    const values = exclusive.length
      ? items.filter((item) => !item.exclusive)
      : items

    const chosen = pinned.size
      ? values.filter((item) => pinned.has(item.value))
      : []
    const rest = pinned.size
      ? values.filter((item) => !pinned.has(item.value))
      : values

    const ordered =
      sortSelected === "label"
        ? [
            [...chosen].sort((a, b) => a.label.localeCompare(b.label)),
            [...rest].sort((a, b) => a.label.localeCompare(b.label)),
            [...exclusive].sort((a, b) => a.label.localeCompare(b.label)),
          ]
        : [chosen, rest, exclusive]

    const rows = [...ordered[0]!, ...ordered[1]!, ...ordered[2]!]

    return {
      chosenCount: chosen.length,
      exclusiveAt: exclusive.length ? rows.length - exclusive.length : -1,
      order: rows.map((item) => item.value),
      nodes: rows.map<CascaderNode<FilterMenuMeta>>((item) => ({
        value: item.value,
        label: item.label,
        icon: item.icon,
        description: item.description,
        keywords: item.keywords,
        disabled: item.disabled,
        data: item.exclusive ? { exclusive: true } : undefined,
      })),
    }
  }, [items, pinnedKey, sortSelected])

  const dividerAt =
    partitioned.chosenCount && !currentQuery.trim()
      ? partitioned.chosenCount
      : -1

  const exclusiveDividerAt = partitioned.exclusiveAt

  const nodes = React.useMemo<CascaderNode<FilterMenuMeta>[]>(() => {
    const total = partitioned.nodes.length
    const marks = [dividerAt, exclusiveDividerAt].filter(
      (index) => index > 0 && index < total
    )
    if (marks.length === 0) return partitioned.nodes
    const next = partitioned.nodes.slice()
    for (const index of marks) {
      next[index] = {
        ...next[index]!,
        data: { ...next[index]!.data, divider: true },
      }
    }
    return next
  }, [partitioned, dividerAt, exclusiveDividerAt])

  const renderItem = React.useCallback(
    (
      node: CascaderNode<FilterMenuMeta>,
      itemState: CascaderItemState<FilterMenuMeta>
    ) => (
      <>
        {node.data?.divider ? (
          <span
            data-slot="filter-menu-divider"
            aria-hidden="true"
            className="bg-border absolute inset-x-[calc(var(--cascader-list-pad,4px)*-1)] -top-1 h-px"
          />
        ) : null}

        {node.icon ? (
          <span
            data-slot="filter-menu-icon"
            className="text-muted-foreground flex shrink-0 items-center justify-center"
          >
            {node.icon}
          </span>
        ) : null}

        <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
          <span className="w-full truncate text-start">{node.label}</span>
          {node.description ? (
            <span className="text-muted-foreground w-full truncate text-start text-xs">
              {node.description}
            </span>
          ) : null}
        </span>

        {






}
        {node.data?.exclusive && labels.exclusiveHint ? (
          <span data-slot="filter-menu-exclusive-hint" className="sr-only">
            {`, ${labels.exclusiveHint}`}
          </span>
        ) : null}

        { }
        {itemState.selected ? (
          <span
            data-slot="filter-menu-check"
            className="size-4 pointer-events-none absolute end-[var(--cascader-row-inset,8px)]! flex items-center justify-center rtl:right-auto!"
          >
            <CheckIcon className="text-foreground! **:text-foreground!" />
          </span>
        ) : null}
      </>
    ),
    [labels.exclusiveHint]
  )

  const cascaderLabels = React.useMemo(
    () => ({
      search: searchPlaceholder ?? labels.searchOptions,
      empty: labels.empty,
      loading: labels.loading,
      loadingMore: labels.loadingMore,
      loadMore: labels.loadMore,
      error: labels.error,
      retry: labels.retry,
      rootLevel: ariaLabel,
      panelLabel: ariaLabel,
      keyboardHint: () => "",
      resultsAnnouncement: labels.resultsAnnouncement,
      actionsLabel: labels.actionsLabel,
    }),
    [labels, ariaLabel, searchPlaceholder]
  )

  const actions = React.useMemo<CascaderActionItem[]>(() => {
    if (state?.error) {
      return [{ value: "retry", label: labels.retry, onSelect: state.retry }]
    }
    if (state?.hasMore) {
      return [
        {
          value: "load-more",
          label: state.loading ? labels.loadingMore : labels.loadMore,
          disabled: state.loading,
          onSelect: state.loadMore,
        },
      ]
    }
    return []
  }, [state, labels])

  const shared = {
    inline: true,
    open: true,
    onOpenChange: () => {},
    items: nodes,
    inputValue: currentQuery,
    onInputValueChange: setQuery,
    maxHeight,
    renderItem,
    labels: cascaderLabels,
    actions,
    ...(preFiltered ? { filter: () => true } : null),
  }

  const cascaderProps: CascaderProps<FilterMenuMeta> = multiple
    ? {
        ...shared,
        multiple: true,
        value: selected,
        onValueChange: (values: string[]) => onSelectionChange(values),
      }
    : {
        ...shared,
        value: selected[0] ?? "",
        onValueChange: (value: string) =>
          onSelectionChange(value ? [value] : []),
      }

  return (
    <Cascader {...cascaderProps}>
      <CascaderPanel>
        {



}
        <CascaderNav
          className={cn(
            "border-border",
            !searchable && "sr-only"
          )}
        >
          <CascaderInput
            {...(autoFocusProps ?? {})}
            placeholder={searchPlaceholder ?? labels.searchOptions}
            aria-label={ariaLabel}
          />
        </CascaderNav>
        <CascaderEmpty>
          {state?.error
            ? labels.error
            : state?.loading
              ? labels.loading
              : labels.empty}
        </CascaderEmpty>
        {


}
        <CascaderList
          className="[&>[data-slot=cascader-item]:has([data-slot=filter-menu-divider])]:mt-2"
        >
          <CascaderItems />
        </CascaderList>
        <CascaderFooter />
        <CascaderStatus />
        {


}
        {pinSelected && sortSelected !== "snapshot" ? (
          <FilterMenuPinKeeper order={partitioned.order} items={items} />
        ) : null}
      </CascaderPanel>
    </Cascader>
  )
}


function OptionEditor<V, O>(
  props: FilterEditorProps<V, O> & { multiple: boolean }
) {
  const {
    multiple,
    options,
    labels,
    autoFocusProps,
    commit,
    cancel,
    onValueChange,
    value,
    field,
  } = props

  const selected = React.useMemo(() => {
    if (value === undefined || value === null) return []
    return (Array.isArray(value) ? value : [value]) as string[]
  }, [value])

  const announce = React.useContext(FilterActionsContext)?.announce

  return (
    <EditorPanel className={cn("w-48 min-w-0 gap-0 p-0", field.className)}>
      <FilterMenu
        items={options.items}
        selected={selected}
        multiple={multiple}
        onSelectionChange={(raw) => {
          const values = applyFilterExclusiveSelection(raw, selected, (value) =>
            Boolean(options.resolve(value)?.exclusive)
          )

          if (values !== raw && announce) {
            const arrived = values.find((entry) => !selected.includes(entry))
            const cleared = raw.length - values.length
            if (arrived !== undefined && cleared > 0) {
              announce(
                labels.exclusiveAnnouncement(
                  options.resolve(arrived)?.label ?? arrived,
                  cleared
                )
              )
            }
          } else if (values === raw && raw.length > 1) {
            const hasNoneRow =
              options.items.some((item) => item.exclusive) ||
              Boolean(field.options?.some((option) => option.exclusive))
            const unresolved = hasNoneRow
              ? raw.find((entry) => options.resolve(entry) === undefined)
              : undefined
            if (unresolved !== undefined) {
              warnFilterOnce(
                `exclusive-unresolved:${field.id}`,
                `field "${field.id}" has an exclusive option, but the value ` +
                  `"${unresolved}" resolves to no option, so the None rule ` +
                  `cannot tell whether it is the exclusive one and has left ` +
                  `it in place. Declare the exclusive option in the field's ` +
                  `\`options\` even when the rest of the list is async, or ` +
                  `cover stored values with \`resolveValues\`.`
              )
            }
          }

          if (!multiple) {
            const next = values[0]
            if (next === undefined) {
              cancel()
              return
            }
            onValueChange(next as V)
            commit(next as V)
            return
          }
          onValueChange(values as V)
          commit(values as V, { close: false })
        }}
        labels={labels}
        ariaLabel={field.label}
        searchable={field.searchable ?? true}
        searchPlaceholder={field.placeholder}
        pinSelected={field.pinSelected ?? false}
        sortSelected={field.sortSelected}
        preFiltered
        query={options.query}
        onQueryChange={options.setQuery}
        state={options}
        autoFocusProps={autoFocusProps}
      />
    </EditorPanel>
  )
}

export function FilterSelectEditor<V, O>(props: FilterEditorProps<V, O>) {
  return <OptionEditor {...props} multiple={false} />
}

export function FilterMultiSelectEditor<V, O>(props: FilterEditorProps<V, O>) {
  return <OptionEditor {...props} multiple />
}


const BOOLEAN_ITEMS: FilterListItem[] = [
  { value: "true", label: "True" },
  { value: "false", label: "False" },
]

export function FilterBooleanEditor<V, O>({
  value,
  onValueChange,
  commit,
  labels,
  autoFocusProps,
  field,
}: FilterEditorProps<V, O>) {
  return (
    <EditorPanel className={cn("w-40 min-w-0 gap-0 p-0", field.className)}>
      <FilterMenu
        items={BOOLEAN_ITEMS}
        selected={value === true ? ["true"] : value === false ? ["false"] : []}
        onSelectionChange={(values) => {
          if (values.length === 0) return
          const next = (values[0] === "true") as V
          onValueChange(next)
          commit(next)
        }}
        labels={labels}
        ariaLabel={field.label}
        searchable={false}
        autoFocusProps={autoFocusProps}
      />
    </EditorPanel>
  )
}


export type {
  AnyFilterEditor,
  FilterEditorRegistry,
} from "@/components/ui/filters/filters-types"

export const DEFAULT_FILTER_EDITORS: FilterEditorRegistry = {
  text: FilterTextEditor,
  number: FilterNumberEditor,
  range: FilterRangeEditor,
  select: FilterSelectEditor,
  multiselect: FilterMultiSelectEditor,
  boolean: FilterBooleanEditor,
}

export function resolveFilterEditor<V, O>(
  field: FilterField<V, O>,
  operator: FilterOperator | undefined,
  editors: FilterEditorRegistry
): AnyFilterEditor | undefined {
  if (typeof field.editor === "function") {
    return field.editor as unknown as AnyFilterEditor
  }
  if (typeof field.editor === "string") {
    const named = editors[field.editor]
    if (named) return named
  }

  const arity = operator?.arity ?? "one"
  if (arity === "none") return undefined
  if (arity === "range") return editors.range
  if (arity === "many") {
    if (field.options || field.loadOptions) return editors.multiselect
  }

  return editors[field.type ?? "text"] ?? editors.text
}