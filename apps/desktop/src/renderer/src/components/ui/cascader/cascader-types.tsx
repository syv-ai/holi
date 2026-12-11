// ReUI: @reui/cascader (`npx shadcn@latest view @reui/cascader` shows the published source)
import type * as React from "react"

export interface CascaderNode<T = unknown> {
  value: string
  label: string
  icon?: React.ReactNode
  description?: string
  children?: CascaderNode<T>[]
  hasChildren?: boolean
  count?: number
  disabled?: boolean
  keywords?: string[]
  hasMore?: boolean
  data?: T
}

export interface CascaderActionItem {
  value?: string
  label: React.ReactNode
  icon?: React.ReactNode
  disabled?: boolean
  onSelect?: () => void
  items?: CascaderActionItem[]
  group?: string
}

export type CascaderMode = "drill" | "columns" | "tree"

export type CascaderSearchScope = "level" | "deep" | "global"

export type CascaderSelectable<T = unknown> =
  | "leaf"
  | "any"
  | ((node: CascaderNode<T>) => boolean)

export type CascaderCollapse = "middle" | "start" | "none"

export type CascaderValueDisplay = "path" | "leaf" | "count"

export type CascaderChangeReason = "select" | "deselect" | "clear"

export interface CascaderChangeDetails<T = unknown> {
  node: CascaderNode<T> | null
  path: CascaderNode<T>[]
  nodes: CascaderNode<T>[]
  reason: CascaderChangeReason
}

export interface CascaderIndex<T = unknown> {
  byValue: Map<string, CascaderNode<T>>
  childrenOf: Map<string, CascaderNode<T>[]>
  parentOf: Map<string, string | null>
  depthOf: Map<string, number>
  roots: CascaderNode<T>[]
  all: CascaderNode<T>[]
  pinned?: ReadonlySet<string>
  hidden?: ReadonlySet<string>
}

export interface CascaderFlatNode<T = unknown> {
  node: CascaderNode<T>
  depth: number
  branch: boolean
  expanded: boolean
  setSize: number
  posInSet: number
}

export type CascaderPathSegment<T = unknown> =
  | { type: "node"; node: CascaderNode<T> }
  | { type: "ellipsis"; hidden: CascaderNode<T>[] }

export interface CascaderLoadState {
  loading: boolean
  error: boolean
  hasMore: boolean
  cursor?: string
}

export type CascaderLoadReason =
  | "level"
  | "more"
  | "prefetch"
  | "retry"
  | "resolve"

export interface CascaderLoadContext {
  signal: AbortSignal
  cursor?: string
  reason?: CascaderLoadReason
}

export interface CascaderLoadResult<T = unknown> {
  items: CascaderNode<T>[]
  nextCursor?: string
  hasMore?: boolean
}

export interface CascaderSearchContext {
  signal: AbortSignal
  path: string[]
}

export interface CascaderLabels {
  search: string | ((parentLabel?: string) => string)
  back: string
  loading: string
  loadingMore: string
  loadMore: string
  error: string
  retry: string
  empty: string
  selectedCount: (count: number) => string
  breadcrumbLabel: string
  chipsLabel: string
  removeChip: (label: string) => string
  pathSeparator: string
  rootLevel: string
  itemCount: (count: number) => string
  branchAffordance: string
  selectedState: string
  partiallySelectedState: string
  columnsLabel: string
  actionsLabel: string
  submenuAffordance: string
  panelLabel: string
  keyboardHint: (mode: CascaderMode, dir: "ltr" | "rtl") => string
  rootAnnouncement: (count: number) => string
  expandedAnnouncement: (label: string, count: number) => string
  collapsedAnnouncement: (label: string) => string
  levelAnnouncement: (
    parentLabel: string,
    depth: number,
    count: number
  ) => string
  resultsAnnouncement: (count: number) => string
  maxReachedAnnouncement: (max: number) => string
  cascadeAnnouncement: (
    label: string,
    count: number,
    selecting: boolean
  ) => string
  searchingAnnouncement: string
}