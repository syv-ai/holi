// ReUI: @reui/cascader (`npx shadcn@latest view @reui/cascader` shows the published source)
import * as React from "react"
import type {
  CascaderActionItem,
  CascaderChangeReason,
  CascaderFlatNode,
  CascaderIndex,
  CascaderLabels,
  CascaderLoadState,
  CascaderMode,
  CascaderNode,
  CascaderSearchScope,
} from "@/components/ui/cascader/cascader-types"



export interface CascaderColumn<T = unknown> {
  parent: CascaderNode<T> | null
  items: CascaderNode<T>[]
  depth: number
  activeValue: string | null
  active: boolean
}

export interface CascaderItemState<T = unknown> {
  branch: boolean
  selected: boolean
  disabled: boolean
  depth: number
  count: number
  path: CascaderNode<T>[]
}


export interface CascaderStateContextValue<T = unknown> {
  index: CascaderIndex<T>
  path: string[]
  expanded: ReadonlySet<string>
  query: string
  currentParent: CascaderNode<T> | null
  levelItems: CascaderNode<T>[]
  deepResults: CascaderNode<T>[] | null
  renderedItems: CascaderNode<T>[]
  columns: CascaderColumn<T>[]
  treeRows: CascaderFlatNode<T>[]
  selectedValues: string[]
  selectedDescendants: ReadonlyMap<string, number>
  loadStates: ReadonlyMap<string, CascaderLoadState>
  searchState: CascaderLoadState | null
  announcement: string
}

const CascaderStateContext = React.createContext<
  CascaderStateContextValue | undefined
>(undefined)

export function useCascaderState<T = unknown>(): CascaderStateContextValue<T> {
  const context = React.useContext(CascaderStateContext)
  if (!context) {
    throw new Error("useCascaderState must be used within a Cascader")
  }
  return context as unknown as CascaderStateContextValue<T>
}


export interface CascaderActionsContextValue<T = unknown> {
  index: CascaderIndex<T>
  mode: CascaderMode
  multiple: boolean
  cascade: boolean
  branchesSelectable: boolean
  indicator: boolean
  expandTrigger?: "click" | "hover"
  actions: CascaderActionItem[]
  searchScope: CascaderSearchScope
  maxHeight?: number | string
  inline: boolean
  invalid: boolean
  baseId: string
  labels: CascaderLabels

  virtualized: boolean
  registerVirtualRenderer: () => () => void
  virtualize?: boolean
  virtualizeThreshold: number
  estimateRowSize: number
  overscan: number

  hasLoader: boolean
  loadMore: (parentKey: string) => void
  retryLevel: (parentKey: string) => void
  retrySearch: () => void
  invalidateLevel: (value: string | null) => void

  getIndex: () => CascaderIndex<T>
  getState: () => CascaderStateContextValue<T>
  getHighlighted: () => CascaderNode<T> | null

  setPath: (next: string[] | ((prev: string[]) => string[])) => void
  pushLevel: (value: string) => void
  popLevel: () => void
  goToDepth: (depth: number) => void
  toggleExpanded: (value: string) => void
  setFlyoutOpen: (key: string, open: boolean) => void
  hasOpenFlyout: () => boolean
  setQuery: (next: string) => void
  setSelection: (values: string[], reason?: CascaderChangeReason) => void
  commit: (node: CascaderNode<T>) => void
  navigate: (node: CascaderNode<T>) => void
  navigateAt: (node: CascaderNode<T>, depth: number) => void
  resolveNode: (value: string) => CascaderNode<T>
  isBranch: (node: CascaderNode<T>) => boolean
  isSelectable: (node: CascaderNode<T>) => boolean
  isDisabled: (node: CascaderNode<T>) => boolean
  isSelected: (node: CascaderNode<T>) => boolean
  isIndeterminate: (node: CascaderNode<T>) => boolean
  selectedDescendantCount: (node: CascaderNode<T>) => number
}

const CascaderActionsContext = React.createContext<
  CascaderActionsContextValue | undefined
>(undefined)

export function useCascaderActions<
  T = unknown,
>(): CascaderActionsContextValue<T> {
  const context = React.useContext(CascaderActionsContext)
  if (!context) {
    throw new Error("useCascaderActions must be used within a Cascader")
  }
  return context as unknown as CascaderActionsContextValue<T>
}


export interface CascaderRenderContextValue<T = unknown> {
  renderItem?: (
    node: CascaderNode<T>,
    state: CascaderItemState<T>
  ) => React.ReactNode
  renderLabel?: (
    node: CascaderNode<T>,
    state: CascaderItemState<T>
  ) => React.ReactNode
}

const CascaderRenderContext = React.createContext<CascaderRenderContextValue>(
  {}
)

export function useCascaderRender<
  T = unknown,
>(): CascaderRenderContextValue<T> {
  return React.useContext(
    CascaderRenderContext
  ) as CascaderRenderContextValue<T>
}


export interface CascaderHighlight {
  index: number
  value: string | null
}

export interface CascaderHighlightStore {
  subscribe: (onStoreChange: () => void) => () => void
  getSnapshot: () => CascaderHighlight
  set: (next: CascaderHighlight) => void
}

const NO_HIGHLIGHT: CascaderHighlight = { index: -1, value: null }

export function createCascaderHighlightStore(): CascaderHighlightStore {
  let snapshot: CascaderHighlight = NO_HIGHLIGHT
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
      if (next.index === snapshot.index && next.value === snapshot.value) return
      snapshot = next
      for (const listener of listeners) listener()
    },
  }
}

const FALLBACK_HIGHLIGHT_STORE = createCascaderHighlightStore()

const CascaderHighlightContext = React.createContext<CascaderHighlightStore>(
  FALLBACK_HIGHLIGHT_STORE
)

export function useCascaderHighlight(): CascaderHighlight {
  const store = React.useContext(CascaderHighlightContext)
  return React.useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot
  )
}

export {
  CascaderActionsContext,
  CascaderHighlightContext,
  CascaderRenderContext,
  CascaderStateContext,
}