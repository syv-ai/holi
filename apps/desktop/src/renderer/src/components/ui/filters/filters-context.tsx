// ReUI: @reui/filters (`npx shadcn@latest view @reui/filters` shows the published source)
import * as React from "react"
import type { FilterDraftAction } from "@/components/ui/filters/filters-draft"
import type { FilterPathCollapse } from "@/components/ui/filters/filters-lib"
import type {
  FilterCombinator,
  FilterDraft,
  FilterDraftStep,
  FilterEditor,
  FilterEditorRegistry,
  FilterEmptyStateContext,
  FilterField,
  FilterIndex,
  FilterLabels,
  FilterOperator,
  FilterOption,
  FilterQuery,
  FilterRule,
  FilterValueDisplayContext,
  FilterValueType,
} from "@/components/ui/filters/filters-types"



export interface FilterActionsContextValue<V = unknown, O = unknown> {
  index: FilterIndex<V, O>
  labels: FilterLabels
  operatorCatalog: Record<FilterValueType, FilterOperator[]>
  editors: FilterEditorRegistry
  size: "sm" | "default"
  disabled: boolean
  readOnly: boolean

  variant: "basic" | "advanced"

  menuClassName: string | undefined
  fieldPickerClassName: string | undefined

  convertToAdvanced: (() => void) | undefined

  pathCollapse: FilterPathCollapse
  maxPathSegments: number

  resolveOperators: (field: FilterField<V, O>) => FilterOperator[]
  resolveEditor: (
    field: FilterField<V, O>,
    operator: FilterOperator | undefined
  ) => FilterEditor<V, O> | undefined
  resolution: FilterResolutionStore

  addRule: (rule: FilterRule<V>, parentId?: string) => void
  addGroup: (parentId?: string, combinator?: FilterCombinator) => string
  updateRule: (
    id: string,
    updates: Partial<Omit<FilterRule<V>, "id" | "type">>
  ) => void
  removeNode: (id: string) => void
  duplicateNode: (id: string) => void
  negateRule: (id: string) => void
  moveNode: (id: string, delta: number) => void
  moveNodeTo: (id: string, parentId: string, index: number) => void
  copyNodeTo: (id: string, parentId: string, index: number) => void
  wrapNodeInGroup: (id: string, combinator?: FilterCombinator) => void
  unwrapGroup: (groupId: string) => void
  setCombinator: (groupId: string, combinator: FilterCombinator) => void
  toggleCombinator: (groupId: string) => void
  clearQuery: () => void

  openCreate: () => void
  openAmend: (id: string, step: FilterDraftStep) => void
  closeDraft: () => void
  dispatchDraft: (action: FilterDraftAction<V>) => void

  announce: (message: string) => void

  getQuery: () => FilterQuery<V>
  getDraft: () => FilterDraft<V> | null
  nextId: () => string
}


export function isFilterLocked(state: {
  disabled: boolean
  readOnly: boolean
}): boolean {
  return state.disabled || state.readOnly
}

export function filterReadOnlyProps(state: {
  disabled: boolean
  readOnly: boolean
}) {
  if (state.disabled || !state.readOnly) return null
  return { "aria-disabled": true, "data-readonly": "" } as const
}


export interface FilterControlSizes {
  button: "sm" | "default"
  icon: "icon-sm" | "icon"
}

const FILTER_CONTROL_SIZES: Record<"sm" | "default", FilterControlSizes> = {
  sm: { button: "sm", icon: "icon-sm" },
  default: { button: "default", icon: "icon" },
}

export function filterControlSizes(state: {
  size: "sm" | "default"
}): FilterControlSizes {
  return FILTER_CONTROL_SIZES[state.size] ?? FILTER_CONTROL_SIZES.default
}

const FilterActionsContext =
  React.createContext<FilterActionsContextValue | null>(null)

export function useFilterActions<
  V = unknown,
  O = unknown,
>(): FilterActionsContextValue<V, O> {
  const context = React.useContext(FilterActionsContext)
  if (!context) {
    throw new Error("useFilterActions must be used inside <Filters>")
  }
  return context as unknown as FilterActionsContextValue<V, O>
}


export interface FilterStateContextValue<V = unknown> {
  query: FilterQuery<V>
  draft: FilterDraft<V> | null
  ruleCount: number
  announcement: string
  announcementSeq: number
}

const FilterStateContext = React.createContext<FilterStateContextValue | null>(
  null
)

export function useFilterState<V = unknown>(): FilterStateContextValue<V> {
  const context = React.useContext(FilterStateContext)
  if (!context) {
    throw new Error("useFilterState must be used inside <Filters>")
  }
  return context as unknown as FilterStateContextValue<V>
}


export interface FilterRenderContextValue<V = unknown, O = unknown> {
  renderValue?: (context: FilterValueDisplayContext<V, O>) => React.ReactNode
  renderChip?: (rule: FilterRule<V>) => React.ReactNode
  renderEmpty?: (context: FilterEmptyStateContext) => React.ReactNode
}

const FilterRenderContext = React.createContext<FilterRenderContextValue>({})

export function useFilterRender<
  V = unknown,
  O = unknown,
>(): FilterRenderContextValue<V, O> {
  return React.useContext(FilterRenderContext) as FilterRenderContextValue<V, O>
}


export interface FilterFocus {
  id: string | null
  segment:
    | "combinator"
    | "field"
    | "operator"
    | "value"
    | "add"
    | "menu"
    | "ungroup"
    | "remove"
    | "drag"
    | null
  autoOpen: boolean
}

export interface FilterFocusStore {
  subscribe: (onStoreChange: () => void) => () => void
  getSnapshot: () => FilterFocus
  set: (next: FilterFocus) => void
}

const NO_FOCUS: FilterFocus = { id: null, segment: null, autoOpen: false }

export function createFilterFocusStore(): FilterFocusStore {
  let snapshot: FilterFocus = NO_FOCUS
  const listeners = new Set<() => void>()

  return {
    subscribe(onStoreChange) {
      listeners.add(onStoreChange)
      return () => {
        listeners.delete(onStoreChange)
      }
    },
    getSnapshot() {
      return snapshot
    },
    set(next) {
      if (
        next.id === snapshot.id &&
        next.segment === snapshot.segment &&
        next.autoOpen === snapshot.autoOpen
      ) {
        return
      }
      snapshot = next
      for (const listener of listeners) listener()
    },
  }
}

const FALLBACK_FOCUS_STORE = createFilterFocusStore()

const FilterFocusContext =
  React.createContext<FilterFocusStore>(FALLBACK_FOCUS_STORE)


const FilterReorderContext = React.createContext(false)

export const FilterReorderProvider = FilterReorderContext.Provider

export function useFilterReorderable(): boolean {
  return React.useContext(FilterReorderContext)
}


export interface FilterRowStateStore {
  subscribe: (listener: () => void) => () => void
  version: () => number
  has: (id: string) => boolean
  mark: (id: string) => void
  unmark: (id: string) => void
  isPending: (id: string) => boolean
  markPending: (id: string) => void
  resolvePending: (id: string) => void
  reset: () => void
}

export function createFilterRowStateStore(): FilterRowStateStore {
  const touched = new Set<string>()
  const pending = new Set<string>()
  const listeners = new Set<() => void>()
  let version = 0
  const notify = () => {
    version += 1
    for (const listener of listeners) listener()
  }
  return {
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    version: () => version,
    has: (id) => touched.has(id),
    mark: (id) => {
      if (touched.has(id)) return
      touched.add(id)
      notify()
    },
    unmark: (id) => {
      if (!touched.delete(id)) return
      notify()
    },
    isPending: (id) => pending.has(id),
    markPending: (id) => {
      if (pending.has(id)) return
      pending.add(id)
      notify()
    },
    resolvePending: (id) => {
      if (!pending.delete(id)) return
      notify()
    },
    reset: () => {
      if (touched.size === 0 && pending.size === 0) return
      touched.clear()
      pending.clear()
      notify()
    },
  }
}

const FALLBACK_ROW_STATE_STORE = createFilterRowStateStore()

const FilterRowStateContext = React.createContext<FilterRowStateStore>(
  FALLBACK_ROW_STATE_STORE
)

export const FilterRowStateProvider = FilterRowStateContext.Provider

export function useFilterRowStateStore(): FilterRowStateStore {
  return React.useContext(FilterRowStateContext)
}

export function useFilterRowPending(id: string): boolean {
  const store = React.useContext(FilterRowStateContext)
  return React.useSyncExternalStore(
    store.subscribe,
    () => store.isPending(id),
    () => false
  )
}

export function useFilterTouched(id: string): boolean {
  const store = React.useContext(FilterRowStateContext)
  return React.useSyncExternalStore(
    store.subscribe,
    () => store.has(id),
    () => false
  )
}

export function useFilterFocus(): FilterFocus {
  const store = React.useContext(FilterFocusContext)
  return React.useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot
  )
}

export function useFilterFocusStore(): FilterFocusStore {
  return React.useContext(FilterFocusContext)
}

export function useFilterChipAutoOpen(
  id: string
): FilterFocus["segment"] | null {
  const store = React.useContext(FilterFocusContext)
  return React.useSyncExternalStore(
    store.subscribe,
    () => {
      const snapshot = store.getSnapshot()
      return snapshot.autoOpen && snapshot.id === id ? snapshot.segment : null
    },
    () => null
  )
}

export function useFilterFocusEmpty(): boolean {
  const store = React.useContext(FilterFocusContext)
  return React.useSyncExternalStore(
    store.subscribe,
    () => store.getSnapshot().id === null,
    () => true
  )
}

export function useFilterChipFocused(id: string): boolean {
  const store = React.useContext(FilterFocusContext)
  return React.useSyncExternalStore(
    store.subscribe,
    () => store.getSnapshot().id === id,
    () => false
  )
}

export function useFilterSegmentFocus(id: string): FilterFocus["segment"] {
  const store = React.useContext(FilterFocusContext)
  return React.useSyncExternalStore(
    store.subscribe,
    () => {
      const snapshot = store.getSnapshot()
      return snapshot.id === id ? snapshot.segment : null
    },
    () => null
  )
}


export interface FilterResolutionStore {
  subscribe: (onStoreChange: () => void) => () => void
  getVersion: () => number
  get: (fieldKey: string, value: string) => FilterOption | undefined
  set: (fieldKey: string, options: readonly FilterOption[]) => void
  claim: (fieldKey: string, values: readonly string[]) => string[]
  release: (fieldKey: string, values: readonly string[]) => void
}

export function createFilterResolutionStore(): FilterResolutionStore {
  const resolved = new Map<string, Map<string, FilterOption>>()
  const claimed = new Map<string, Set<string>>()
  const listeners = new Set<() => void>()
  let version = 0

  const bucket = (fieldKey: string) => {
    let map = resolved.get(fieldKey)
    if (!map) {
      map = new Map()
      resolved.set(fieldKey, map)
    }
    return map
  }

  return {
    subscribe(onStoreChange) {
      listeners.add(onStoreChange)
      return () => {
        listeners.delete(onStoreChange)
      }
    },
    getVersion() {
      return version
    },
    get(fieldKey, value) {
      return resolved.get(fieldKey)?.get(value)
    },
    set(fieldKey, options) {
      const map = bucket(fieldKey)
      let landed = false
      for (const option of options) {
        if (!map.has(option.value)) landed = true
        map.set(option.value, option)
      }
      if (!landed) return
      version += 1
      for (const listener of listeners) listener()
    },
    claim(fieldKey, values) {
      let set = claimed.get(fieldKey)
      if (!set) {
        set = new Set()
        claimed.set(fieldKey, set)
      }
      const map = resolved.get(fieldKey)
      const fresh: string[] = []
      for (const value of values) {
        if (set.has(value) || map?.has(value)) continue
        set.add(value)
        fresh.push(value)
      }
      return fresh
    },
    release(fieldKey, values) {
      const set = claimed.get(fieldKey)
      if (!set) return
      for (const value of values) set.delete(value)
    },
  }
}

export {
  FilterActionsContext,
  FilterFocusContext,
  FilterRenderContext,
  FilterStateContext,
}