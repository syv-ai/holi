// ReUI: @reui/filters (`npx shadcn@latest view @reui/filters` shows the published source)
import type * as React from "react"


export type FilterCombinator = "and" | "or"

export interface FilterRule<V = unknown> {
  id: string
  type: "rule"
  path: string[]
  operator: string
  value: V | undefined
  negated?: boolean
}

export interface FilterGroupNode<V = unknown> {
  id: string
  type: "group"
  combinator: FilterCombinator
  rules: FilterNode<V>[]
}

export type FilterNode<V = unknown> = FilterRule<V> | FilterGroupNode<V>

export type FilterQuery<V = unknown> = FilterGroupNode<V>

export type FilterChangeReason =
  | "add"
  | "update"
  | "remove"
  | "duplicate"
  | "negate"
  | "reorder"
  | "combinator"
  | "clear"

export interface FilterChangeDetails<V = unknown, O = unknown> {
  reason: FilterChangeReason
  rule: FilterRule<V> | null
  field: FilterField<V, O> | null
}


export type FilterOperatorArity = "none" | "one" | "many" | "range"

export interface FilterOperator {
  value: string
  label: string
  arity?: FilterOperatorArity
  inverse?: string
  hidden?: boolean
}


export type FilterValueType =
  | "text"
  | "number"
  | "range"
  | "select"
  | "multiselect"
  | "boolean"

export interface FilterOption<O = unknown> {
  value: string
  label: string
  icon?: React.ReactNode
  description?: string
  keywords?: string[]
  disabled?: boolean
  exclusive?: boolean
  data?: O
}

export interface FilterLoadContext {
  signal: AbortSignal
  cursor?: string
}

export interface FilterLoadResult<O = unknown> {
  items: FilterOption<O>[]
  nextCursor?: string
  hasMore?: boolean
}

export interface FilterField<V = unknown, O = unknown> {
  id: string
  label: string
  icon?: React.ReactNode
  description?: string
  keywords?: string[]
  count?: number
  fields?: FilterField<V, O>[]
  selectable?: boolean
  disabled?: boolean

  type?: FilterValueType
  options?: FilterOption<O>[]
  loadOptions?: (
    query: string,
    context: FilterLoadContext
  ) => FilterOption<O>[] | Promise<FilterOption<O>[] | FilterLoadResult<O>>
  resolveValues?: (
    values: string[]
  ) => FilterOption<O>[] | Promise<FilterOption<O>[]>

  operators?:
    | FilterOperator[]
    | ((field: FilterField<V, O>) => FilterOperator[])
  defaultOperator?: string

  editor?: FilterEditorRef<V, O>
  renderValue?: (context: FilterValueDisplayContext<V, O>) => React.ReactNode
  valueText?: (context: FilterValueDisplayContext<V, O>) => string

  placeholder?: string
  searchable?: boolean
  pinSelected?: boolean
  sortSelected?: "none" | "label" | "snapshot"
  validate?: (
    context: FilterValidateContext<V, O>
  ) => string | null | undefined | false
  className?: string

  column?: string
  data?: unknown
}


export type FilterEditorHost = "create" | "amend"

export interface FilterOptionsState<O = unknown> {
  items: FilterOption<O>[]
  loading: boolean
  error: boolean
  hasMore: boolean
  query: string
  setQuery: (query: string) => void
  loadMore: () => void
  retry: () => void
  resolve: (value: string) => FilterOption<O> | undefined
}

export interface FilterCommitOptions {
  close?: boolean
}

export interface FilterEditorProps<V = unknown, O = unknown> {
  field: FilterField<V, O>
  operator: FilterOperator
  value: V | undefined
  onValueChange: (value: V | undefined) => void
  host: FilterEditorHost
  autoFocusProps: {
    ref: React.RefCallback<HTMLElement>
    autoFocus: boolean
  }
  commit: (value?: V, options?: FilterCommitOptions) => void
  cancel: () => void
  back: () => void
  options: FilterOptionsState<O>
  labels: FilterLabels
}

export type FilterEditor<V = unknown, O = unknown> = React.ComponentType<
  FilterEditorProps<V, O>
>

export type AnyFilterEditor = React.ComponentType<
  FilterEditorProps<unknown, unknown>
>

export type FilterEditorRegistry = Record<string, AnyFilterEditor>

export type FilterEditorRef<V = unknown, O = unknown> =
  | string
  | FilterEditor<V, O>
  | FilterEditor<any, any>

export interface FilterEmptyStateContext {
  labels: FilterLabels
  readOnly: boolean
  mode: "popover" | "inline"
  addFilter: () => void
  addGroup: () => void
}

export interface FilterValueDisplayContext<V = unknown, O = unknown> {
  value: V | undefined
  values: unknown[]
  field: FilterField<V, O>
  operator: FilterOperator
  options: FilterOption<O>[]
  labels: FilterLabels
}


export interface FilterIndex<V = unknown, O = unknown> {
  byPath: Map<string, FilterField<V, O>>
  childrenOf: Map<string, FilterField<V, O>[]>
  parentOf: Map<string, string>
  all: { field: FilterField<V, O>; path: string[] }[]
  roots: FilterField<V, O>[]
  signature: string
}


export type FilterDraftStep = "field" | "operator" | "value"

export interface FilterDraft<V = unknown> {
  step: FilterDraftStep
  status: "editing" | "ready"
  ruleId: string | null
  path: string[]
  cascaderPath: string[]
  operator: string | null
  value: V | undefined
  query: string
}


export interface FilterLabels {
  addFilter: string
  advancedFilter: string
  showRecords: string
  builderEmpty: string
  builderEmptyHint: string
  addCondition: string
  addConditionGroup: string
  addToGroup: string
  removeGroup: string
  wrapInGroup: string
  ungroup: string
  moveToTopLevel: string
  moveToGroup: (position: number) => string
  reorder: string
  reorderHint: string
  groupAll: string
  groupAny: string
  groupPlaceholder: string
  rowLabel: (condition: string, depth: number) => string
  groupLabel: (description: string, depth: number) => string
  groupAnnouncement: (added: boolean) => string
  reorderAnnouncement: (
    label: string,
    position: number,
    total: number
  ) => string
  moveAnnouncement: (
    label: string,
    destination: string,
    position: number,
    total: number
  ) => string
  clearAll: string
  groupMenu: string
  searchFields: string
  searchOperators: string
  searchOptions: string
  back: string
  clear: string
  apply: string
  discard: string
  empty: string
  loading: string
  loadingMore: string
  loadMore: string
  error: string
  retry: string
  where: string
  and: string
  or: string
  combinator: string
  combinatorLabel: (word: string) => string
  duplicate: string
  negate: string
  convertToAdvanced: string
  remove: string
  chipMenu: (fieldLabel: string) => string
  filtersLabel: string
  filterLabel: (condition: string) => string
  readOnly: string
  pathSeparator: string
  valuePlaceholder: string
  selectPlaceholder: string
  noValue: string
  selectCondition: string
  incomplete: string
  branchAffordance: string
  exclusiveHint: string
  exclusiveAnnouncement: (label: string, cleared: number) => string
  itemCount: (count: number) => string
  fieldsLabel: string
  resultsAnnouncement: (count: number) => string
  actionsLabel: string
  stepAnnouncement: (step: FilterDraftStep, label: string) => string
  countAnnouncement: (count: number) => string
  valueCount: (count: number) => string
  valueDetail: (summary: string, values: string[]) => string
  valueRange: (from: string, to: string) => string
  rangeFrom: (fieldLabel: string) => string
  rangeTo: (fieldLabel: string) => string
  rangeSeparator: string
  negated: (operatorLabel: string) => string
  issueOperator: string
  issueValue: string
  issueRange: string
  issueRangeOrder: string
  issueEmptyGroup: string
  issueSummary: (count: number) => string
}


export type FilterIssueReason =
  | "missing-operator"
  | "missing-value"
  | "incomplete-range"
  | "reversed-range"
  | "empty-group"
  | "custom"

export interface FilterIssue {
  nodeId: string
  column: "operator" | "value" | "group"
  reason: FilterIssueReason
  message?: string
}

export interface FilterValidateContext<V = unknown, O = unknown> {
  value: V | undefined
  values: unknown[]
  field: FilterField<V, O>
  operator: FilterOperator
  arity: FilterOperatorArity
  rule: FilterRule<V>
  labels: FilterLabels
}