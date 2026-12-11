// ReUI: @reui/data-grid (`npx shadcn@latest view @reui/data-grid` shows the published source)
"use no memo"

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react"
import type { ReactNode } from "react"
import {
  mergeDataGridI18n,
  type DataGridI18nConfig,
  type DataGridI18nOverrides,
} from "@/components/ui/data-grid/data-grid-i18n"
import {
  cellSelectionFeature,
  columnFacetingFeature,
  columnFilteringFeature,
  columnOrderingFeature,
  columnPinningFeature,
  columnResizingFeature,
  columnSizingFeature,
  columnVisibilityFeature,
  createExpandedRowModel,
  createFacetedRowModel,
  createFacetedUniqueValues,
  createFilteredRowModel,
  createPaginatedRowModel,
  createSortedRowModel,
  globalFilteringFeature,
  metaHelper,
  rowExpandingFeature,
  rowPaginationFeature,
  rowPinningFeature,
  rowSelectionFeature,
  rowSortingFeature,
  sortFn_alphanumeric,
  sortFn_alphanumericCaseSensitive,
  sortFn_basic,
  sortFn_datetime,
  sortFn_text,
  sortFn_textCaseSensitive,
  tableFeatures,
} from "@tanstack/react-table"
import type {
  Cell,
  Column,
  ColumnFiltersState,
  ReactTable,
  RowData,
  SortingState,
  Table,
  TableFeatures,
} from "@tanstack/react-table"

import { cn } from "@/lib/cn"

export interface DataGridColumnCellEdit<TData> {
  editable?: boolean | ((row: TData) => boolean)
  parse?: (raw: string, row: TData) => unknown
  format?: (value: unknown, row: TData) => string
  clearValue?: unknown
  control?: "text" | "textarea"
}

export interface DataGridColumnMeta<TData> {
  headerTitle?: string
  headerClassName?: string
  cellClassName?: string
  skeleton?: ReactNode
  expandedContent?: (row: TData) => ReactNode
  autoSize?: boolean
  headerColSpan?: number
  cellEdit?: DataGridColumnCellEdit<TData>
  fillWidth?: boolean
}

export const dataGridFeatures = tableFeatures({
  columnVisibilityFeature,
  columnOrderingFeature,
  columnPinningFeature,
  columnSizingFeature,
  columnResizingFeature,
  columnFilteringFeature,
  columnFacetingFeature,
  globalFilteringFeature,
  rowSortingFeature,
  rowPaginationFeature,
  rowSelectionFeature,
  rowExpandingFeature,
  rowPinningFeature,
  cellSelectionFeature,
  sortedRowModel: createSortedRowModel(),
  filteredRowModel: createFilteredRowModel(),
  paginatedRowModel: createPaginatedRowModel(),
  expandedRowModel: createExpandedRowModel(),
  facetedRowModel: createFacetedRowModel(),
  facetedUniqueValues: createFacetedUniqueValues(),
  sortFns: {
    alphanumeric: sortFn_alphanumeric,
    alphanumericCaseSensitive: sortFn_alphanumericCaseSensitive,
    basic: sortFn_basic,
    datetime: sortFn_datetime,
    text: sortFn_text,
    textCaseSensitive: sortFn_textCaseSensitive,
  },
  columnMeta: metaHelper<DataGridColumnMeta<any>>(),
})

export type DataGridFeatures = typeof dataGridFeatures

export type DataGridTableInstance<TData extends object> = ReactTable<
  DataGridFeatures,
  TData
>

export function getColumnHeaderLabel<TData extends RowData, TValue>(
  column: Column<DataGridFeatures, TData, TValue>
): string {
  const meta = column.columnDef.meta as { headerTitle?: string } | undefined
  if (typeof meta?.headerTitle === "string") return meta.headerTitle
  const defHeader = column.columnDef.header
  if (typeof defHeader === "string") return defHeader
  return String(column.id)
}

export function getDataGridHeaderSpans<TData extends object>(
  table: DataGridTableInstance<TData>
) {
  const spans = new Map<string, Column<DataGridFeatures, TData, unknown>[]>()
  const families = [
    table.getStartVisibleLeafColumns(),
    table.getCenterVisibleLeafColumns(),
    table.getEndVisibleLeafColumns(),
  ] as Column<DataGridFeatures, TData, unknown>[][]

  for (const family of families) {
    for (let index = 0; index < family.length; index++) {
      const owner = family[index]!
      const span = Math.floor(owner.columnDef.meta?.headerColSpan ?? 1)
      if (span < 2) continue

      const siblings = owner.parent?.columns ?? table.getAllColumns()
      const at = siblings.findIndex((sibling) => sibling.id === owner.id)
      const intended =
        at < 0
          ? []
          : siblings
              .slice(at + 1, at + span)
              .filter((sibling) => sibling.getIsVisible())
      const covered: Column<DataGridFeatures, TData, unknown>[] = []
      for (const sibling of intended) {
        const next = family[index + 1 + covered.length]
        if (next?.id !== sibling.id) break
        covered.push(next)
      }
      if (!covered.length) continue

      spans.set(owner.id, covered)
      index += covered.length
    }
  }

  return spans
}

export function getDataGridCellSelectionCellAttrs<TData extends object>(
  cell: Cell<DataGridFeatures, TData, unknown>
): {
  "aria-selected": boolean
  "data-col-id": string
  "data-cell-selected": true | undefined
  "data-cell-focused": true | undefined
  "data-cell-edge-top": true | undefined
  "data-cell-edge-right": true | undefined
  "data-cell-edge-bottom": true | undefined
  "data-cell-edge-left": true | undefined
} {
  const selected = cell.getIsSelected()
  const edges = cell.getSelectionEdges()
  return {
    "aria-selected": selected,
    "data-col-id": cell.column.id,
    "data-cell-selected": selected || undefined,
    "data-cell-focused": cell.getIsFocused() || undefined,
    "data-cell-edge-top": edges.top || undefined,
    "data-cell-edge-right": edges.right || undefined,
    "data-cell-edge-bottom": edges.bottom || undefined,
    "data-cell-edge-left": edges.left || undefined,
  }
}

export const dataGridCellSelectionCellClasses = cn(
  "relative select-none",
  "data-[cell-selected]:bg-primary/4",
  "data-[cell-selected]:data-pinned:bg-[color-mix(in_oklab,var(--primary)_4%,var(--data-grid-surface,var(--data-grid-card-surface,var(--background))))]",
  "data-[cell-focused]:bg-transparent!",
  "data-[cell-focused]:data-pinned:bg-[color:var(--data-grid-surface,var(--data-grid-card-surface,var(--background)))]!",
  "data-[cell-selected]:before:pointer-events-none data-[cell-selected]:before:absolute data-[cell-selected]:before:top-[var(--data-grid-overlay-top,-1px)] data-[cell-selected]:before:start-[var(--data-grid-overlay-start,-1px)] data-[cell-selected]:before:end-[var(--data-grid-overlay-end,-1px)] data-[cell-selected]:before:bottom-[var(--data-grid-overlay-bottom,-1px)] data-[cell-selected]:before:border-primary data-[cell-selected]:before:content-['']",
  "data-[cell-focused]:before:pointer-events-none data-[cell-focused]:before:absolute data-[cell-focused]:before:top-[var(--data-grid-overlay-top,-1px)] data-[cell-focused]:before:start-[var(--data-grid-overlay-start,-1px)] data-[cell-focused]:before:end-[var(--data-grid-overlay-end,-1px)] data-[cell-focused]:before:bottom-[var(--data-grid-overlay-bottom,-1px)] data-[cell-focused]:before:border-primary data-[cell-focused]:before:content-['']",
  "data-[cell-selected]:before:border-e data-[cell-selected]:before:border-b",
  "data-[cell-selected]:not-data-[cell-edge-right]:before:border-e-border",
  "data-[cell-selected]:not-data-[cell-edge-bottom]:before:border-b-border",
  "data-[cell-focused]:not-data-[cell-selected]:before:border",
  "data-[cell-edge-top]:before:border-t data-[cell-edge-right]:before:border-e data-[cell-edge-bottom]:before:border-b data-[cell-edge-left]:before:border-s",
  "in-data-[cell-filling]:data-[cell-selected]:before:hidden",
  "in-data-[cell-filling]:data-[cell-focused]:before:hidden",
  "in-data-[cell-editing]:data-[cell-focused]:before:hidden",
  "in-[tr:last-child]:[--data-grid-overlay-bottom:0px]",
  "in-[tr:first-child]:[--data-grid-overlay-top:0px]",
  "first:[--data-grid-overlay-start:0px]",
  "last:[--data-grid-overlay-end:0px]",
  "[&:has(+td[data-pinned])]:[--data-grid-overlay-end:0px]",
  "[&:has(+[data-slot=data-grid-table-fill-body-cell]:last-child)]:[--data-grid-overlay-end:0px]",
  "[&:has(+[data-slot=data-grid-table-fill-body-cell]+td[data-pinned])]:[--data-grid-overlay-end:0px]",
  "[td[data-pinned]+&]:[--data-grid-overlay-start:0px]",
  "data-[cell-fill-target]:bg-primary/4",
  "data-[cell-fill-target]:data-pinned:bg-[color-mix(in_oklab,var(--primary)_4%,var(--data-grid-surface,var(--data-grid-card-surface,var(--background))))]"
)

export type DataGridApiFetchParams = {
  pageIndex: number
  pageSize: number
  sorting?: SortingState
  filters?: ColumnFiltersState
  searchQuery?: string
}

export type DataGridApiResponse<T> = {
  data: T[]
  empty: boolean
  pagination: {
    total: number
    page: number
  }
}

export type DataGridLayoutProps<TData extends object> = Omit<
  DataGridProps<TableFeatures, TData>,
  "table" | "children"
>

export interface DataGridContextProps<TData extends object> {
  props: DataGridLayoutProps<TData>
  table: DataGridTableInstance<TData>
  recordCount: number
  isLoading: boolean
  gridId: string
  i18n: DataGridI18nConfig
  autoSize?: DataGridAutoSizeController
}

export function toDataGridDomId(value: string): string {
  return value.replace(/[^\w-]/g, "_")
}

export type DataGridAutoSizeController = {
  apply: (freeSpace: number) => boolean
  preview: (
    freeSpace: number
  ) => { columnId: string; current: number; size: number } | null
  adopt: (columnId: string, size: number) => void
}

type DataGridAutoSizeReflowState = {
  applied: { columnId: string; base: number; grown: number } | null
  settleTimer: ReturnType<typeof setTimeout> | null
  pendingFreeSpace: number
  lastCommitAt: number
}

const dataGridAutoSizeStates = new WeakMap<
  object,
  DataGridAutoSizeReflowState
>()

function getDataGridAutoSizeState(store: object): DataGridAutoSizeReflowState {
  let state = dataGridAutoSizeStates.get(store)
  if (!state) {
    state = {
      applied: null,
      settleTimer: null,
      pendingFreeSpace: 0,
      lastCommitAt: 0,
    }
    dataGridAutoSizeStates.set(store, state)
  }
  return state
}

function createDataGridAutoSizeController<TData extends object>(
  getTable: () => DataGridTableInstance<TData>
): DataGridAutoSizeController {
  const SETTLE_MS = 150

  const resolveReflow = (freeSpace: number) => {
    const table = getTable()
    const state = getDataGridAutoSizeState(table.store)
    const columnSizing =
      table.atoms.columnSizing?.get() ?? table.state.columnSizing
    if (!state.applied) return null
    const autoSizeColumn = table
      .getVisibleLeafColumns()
      .find(
        (column) => column.columnDef.meta?.autoSize && column.getCanResize()
      )
    if (!autoSizeColumn || autoSizeColumn.id !== state.applied.columnId)
      return null
    const currentSize = columnSizing[state.applied.columnId]
    if (currentSize !== undefined && currentSize !== state.applied.grown) {
      return null
    }
    const freeAtBase = freeSpace + (state.applied.grown - state.applied.base)
    const resolvedMinSize = autoSizeColumn.columnDef.minSize
    const hasConsumerMinSize =
      table.options.defaultColumn?.minSize !== undefined ||
      resolvedMinSize !== table.getDefaultColumnDef().minSize
    const floor =
      hasConsumerMinSize && resolvedMinSize !== undefined
        ? resolvedMinSize
        : state.applied.base
    const target = Math.max(floor, state.applied.base + freeAtBase)
    return {
      table,
      state,
      applied: state.applied,
      target,
      maxSize: autoSizeColumn.columnDef.maxSize!,
    }
  }

  const reflow = (freeSpace: number): boolean => {
    const resolved = resolveReflow(freeSpace)
    if (!resolved) return false
    const { table, state, applied, target } = resolved
    if (Math.abs(target - applied.grown) < 1) return false
    state.applied = { ...applied, grown: target }
    table.setColumnSizing((old) => ({
      ...old,
      [applied.columnId]: target,
    }))
    return true
  }

  return {
    preview(freeSpace: number) {
      const resolved = resolveReflow(freeSpace)
      return resolved
        ? {
            columnId: resolved.applied.columnId,
            current: Math.min(resolved.applied.grown, resolved.maxSize),
            size: Math.min(resolved.target, resolved.maxSize),
          }
        : null
    },
    adopt(columnId: string, size: number) {
      const state = getDataGridAutoSizeState(getTable().store)
      if (state.applied?.columnId === columnId) {
        state.applied = { ...state.applied, grown: size }
      }
    },
    apply(freeSpace: number) {
      const table = getTable()
      const state = getDataGridAutoSizeState(table.store)
      const columnSizing =
        table.atoms.columnSizing?.get() ?? table.state.columnSizing

      if (state.applied && columnSizing[state.applied.columnId] === undefined) {
        state.applied = null
      }

      const autoSizeColumn = table
        .getVisibleLeafColumns()
        .find(
          (column) => column.columnDef.meta?.autoSize && column.getCanResize()
        )

      if (autoSizeColumn && state.applied?.columnId === autoSizeColumn.id) {
        state.pendingFreeSpace = freeSpace
        const now = Date.now()
        if (now - state.lastCommitAt > SETTLE_MS) {
          state.lastCommitAt = now
          return reflow(freeSpace)
        }
        if (state.settleTimer !== null) clearTimeout(state.settleTimer)
        state.settleTimer = setTimeout(() => {
          state.settleTimer = null
          state.lastCommitAt = Date.now()
          reflow(state.pendingFreeSpace)
        }, SETTLE_MS)
        return false
      }

      const fillWidth = Math.max(0, freeSpace)
      if (fillWidth <= 0) return false

      if (!autoSizeColumn) {
        return false
      }

      const currentSize = columnSizing[autoSizeColumn.id]
      if (currentSize !== undefined && currentSize !== state.applied?.grown) {
        return false
      }

      const revert =
        state.applied &&
        columnSizing[state.applied.columnId] === state.applied.grown
          ? state.applied
          : null
      const base = columnSizing[autoSizeColumn.id] ?? autoSizeColumn.getSize()
      const grown = base + fillWidth

      state.applied = { columnId: autoSizeColumn.id, base, grown }
      table.setColumnSizing((old) => {
        const next = { ...old, [autoSizeColumn.id]: grown }
        if (revert && next[revert.columnId] === revert.grown) {
          next[revert.columnId] = revert.base
        }
        return next
      })

      return true
    },
  }
}

export type DataGridRequestParams = {
  pageIndex: number
  pageSize: number
  sorting?: SortingState
  columnFilters?: ColumnFiltersState
}

export type DataGridCellsChangeSource =
  "paste" | "cut" | "clear" | "fill" | "edit"

export interface DataGridCellChange<TData> {
  rowId: string
  columnId: string
  row: TData
  previousValue: unknown
  value: unknown
}

export interface DataGridCopyDetails {
  text: string
  grid: string[][]
  cut: boolean
}

export interface DataGridCellSelectionBound {
  minRowIndex: number
  maxRowIndex: number
  minColumnIndex: number
  maxColumnIndex: number
}

export interface DataGridCellSelectionSnapshot {
  focused: { rowId: string; columnId: string } | null
  bounds: DataGridCellSelectionBound[]
  activeBound: DataGridCellSelectionBound | null
  visibleCellCount: number
}

export interface DataGridCellRejection {
  rowId: string
  columnId: string
  raw: string
  reason: "readonly" | "invalid"
}

export type DataGridRowStatus = "new" | "dirty" | "deleted"

export type DataGridCellStatus = "dirty" | "invalid"

export interface DataGridCellEditRequest<TData> {
  rowId: string
  columnId: string
  row: TData
  previousValue: unknown
  initialText?: string
}

export interface DataGridCellsChangeDetails<TData> {
  source: DataGridCellsChangeSource
  changes: DataGridCellChange<TData>[]
  rejected: DataGridCellRejection[]
}

export interface DataGridProps<
  TFeatures extends TableFeatures,
  TData extends object,
> {
  className?: string
  table?: Table<TFeatures, TData>
  recordCount: number
  children?: ReactNode
  onRowClick?: (row: TData) => void
  onCellsChange?: (details: DataGridCellsChangeDetails<TData>) => void
  onCellEditRequest?: (request: DataGridCellEditRequest<TData>) => void
  onCellSelectionChange?: (snapshot: DataGridCellSelectionSnapshot) => void
  onCellsCopy?: (details: DataGridCopyDetails) => void
  onRowCreate?: () => void
  rowCreateLabel?: ReactNode
  appendRow?: ReactNode
  getRowStatus?: (row: TData) => DataGridRowStatus | undefined
  getCellStatus?: (
    row: TData,
    columnId: string
  ) => DataGridCellStatus | undefined
  isLoading?: boolean
  i18n?: DataGridI18nOverrides
  loadingMode?: "skeleton" | "spinner"
  loadingMessage?: ReactNode | string
  fetchingMoreMessage?: ReactNode | string
  allRowsLoadedMessage?: ReactNode | string
  emptyMessage?: ReactNode | string
  tableLayout?: {
    dense?: boolean
    cellBorder?: boolean
    rowBorder?: boolean
    rowRounded?: boolean
    edgeInset?: boolean
    stripped?: boolean
    headerBackground?: boolean
    footerBackground?: boolean
    headerBorder?: boolean
    headerSticky?: boolean
    width?: "auto" | "fixed"
    columnsVisibility?: boolean
    columnsResizable?: boolean
    columnsResizeMode?: "onChange" | "onEnd"
    columnsPinnable?: boolean
    columnsMovable?: boolean
    columnsDraggable?: boolean
    rowsDraggable?: boolean
    rowsPinnable?: boolean
    cellSelection?: boolean
    cellSelectionMode?: "single" | "range"
    cellFillHandle?: boolean
    cellEditMode?: "dblclick" | "click"
    cellEditEnterAdvance?: boolean
    cellFillHandleVariant?: "dot" | "ring" | "square"
  }
  tableClassNames?: {
    base?: string
    header?: string
    headerRow?: string
    headerSticky?: string
    body?: string
    bodyRow?: string
    footer?: string
    edgeCell?: string
    rowNew?: string
    rowDirty?: string
    rowDeleted?: string
    rowPinned?: string
    rowCreate?: string
    cellFillHandle?: string
  }
}

const DataGridContext = createContext<DataGridContextProps<any> | undefined>(
  undefined
)

function useDataGrid<
  TData extends object = any,
>(): DataGridContextProps<TData> {
  const context = useContext(DataGridContext) as
    DataGridContextProps<TData> | undefined
  if (!context) {
    throw new Error("useDataGrid must be used within a DataGridProvider")
  }
  return context
}

type DataGridStateAtom<TValue> = {
  get: () => TValue
  subscribe: (listener: () => void) => { unsubscribe: () => void }
}

const noopUnsubscribe = () => {}

function useDataGridAtom<TValue, TSelected = TValue | undefined>(
  atom: DataGridStateAtom<TValue> | undefined,
  select: (value: TValue | undefined) => TSelected = (value) =>
    value as TSelected
): TSelected {
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (!atom) return noopUnsubscribe
      const subscription = atom.subscribe(onChange)
      return () => subscription.unsubscribe()
    },
    [atom]
  )
  const getSnapshot = () => select(atom?.get())
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

const DATA_GRID_UNPUBLISHED_STATE = new Set(["cellSelection", "columnResizing"])

const isDataGridPropNode = (value: unknown) =>
  value !== null &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  ("$$typeof" in value || Object.getPrototypeOf(value) !== Object.prototype)

function dataGridPropsSignatureReplacer(_key: string, value: unknown) {
  if (typeof value === "function") return "fn"
  if (isDataGridPropNode(value)) return "node"
  return value
}

function getDataGridStateInputs<TData extends object>(
  table: DataGridTableInstance<TData>,
  props: DataGridLayoutProps<TData>,
  autoSize: DataGridAutoSizeController
): unknown[] {
  const inputs: unknown[] = [
    autoSize,
    table.options.data,
    table.options.columns,
    JSON.stringify(props, dataGridPropsSignatureReplacer),
  ]
  for (const [key, slice] of Object.entries(table.state)) {
    if (!DATA_GRID_UNPUBLISHED_STATE.has(key)) inputs.push(key, slice)
  }
  return inputs
}

function getDataGridCallbackInputs<TData extends object>(
  props: DataGridLayoutProps<TData>
): unknown[] {
  return Object.values(props).filter(
    (value) => typeof value === "function" || isDataGridPropNode(value)
  )
}

const isSameDataGridInputs = (previous: unknown[], next: unknown[]) =>
  previous.length === next.length &&
  next.every((input, index) => Object.is(input, previous[index]))

function DataGridProvider<TData extends object>({
  children,
  table,
  ...props
}: DataGridLayoutProps<TData> & {
  table: DataGridTableInstance<TData>
  children?: ReactNode
}) {
  const gridId = useId()
  const propsRef = useRef(props)
  propsRef.current = props
  const i18n = mergeDataGridI18n(props.i18n)
  const i18nRef = useRef(i18n)
  i18nRef.current = i18n
  const tableRef = useRef(table)
  tableRef.current = table

  const resizeMode =
    props.tableLayout?.columnsResizable && props.tableLayout.columnsResizeMode
      ? props.tableLayout.columnsResizeMode
      : undefined

  useEffect(() => {
    if (!resizeMode) return
    if (table.options.columnResizeMode === resizeMode) return
    table.setOptions((old) => ({ ...old, columnResizeMode: resizeMode }))
  }, [table, resizeMode])

  const cellSelectionOn = !!props.tableLayout?.cellSelection
  useEffect(() => {
    if (!cellSelectionOn || table.atoms.cellSelection == null) return
    if (table.options.autoResetCellSelection === false) return
    table.setOptions((old) => ({ ...old, autoResetCellSelection: false }))
  }, [table, cellSelectionOn])

  const pageKey = `${table.state.pagination?.pageIndex}:${table.state.pagination?.pageSize}`
  const previousPageKeyRef = useRef(pageKey)
  useEffect(() => {
    if (previousPageKeyRef.current === pageKey) return
    previousPageKeyRef.current = pageKey
    if (!cellSelectionOn || table.atoms.cellSelection == null) return
    tableRef.current.resetCellSelection(true)
  }, [pageKey, cellSelectionOn])

  const autoSize = useMemo(
    () => createDataGridAutoSizeController(() => tableRef.current),
    [table.store]
  )

  const committedOptionsRef = useRef(table.options)
  const hasMemoizedOptions = committedOptionsRef.current === table.options
  useLayoutEffect(() => {
    committedOptionsRef.current = table.options
  })
  const isResizing = !!table.state.columnResizing?.isResizingColumn
  const publishedRef = useRef<{
    stateInputs: unknown[]
    callbackInputs: unknown[]
    value: DataGridContextProps<TData>
  } | null>(null)
  let published = publishedRef.current
  if (!published || !isResizing) {
    const stateInputs = getDataGridStateInputs(table, props, autoSize)
    const callbackInputs = getDataGridCallbackInputs(props)
    const stateChanged =
      !published || !isSameDataGridInputs(published.stateInputs, stateInputs)
    const callbacksChanged =
      !published ||
      !isSameDataGridInputs(published.callbackInputs, callbackInputs)
    if (published && !stateChanged && callbacksChanged && !hasMemoizedOptions) {
      published.callbackInputs = callbackInputs
    } else if (stateChanged || callbacksChanged) {
      published = {
        stateInputs,
        callbackInputs,
        value: {
          get props() {
            return propsRef.current
          },
          get table() {
            return tableRef.current
          },
          get i18n() {
            return i18nRef.current
          },
          recordCount: props.recordCount,
          isLoading: props.isLoading || false,
          gridId,
          autoSize,
        },
      }
      publishedRef.current = published
    }
  }
  const value = published!.value

  return (
    <DataGridContext.Provider
      value={value as unknown as DataGridContextProps<TData>}
    >
      {children}
    </DataGridContext.Provider>
  )
}

function DataGrid<TFeatures extends TableFeatures, TData extends object>({
  children,
  table,
  ...props
}: DataGridProps<TFeatures, TData>) {
  const defaultProps: Partial<DataGridProps<TFeatures, TData>> = {
    loadingMode: "skeleton",
    tableLayout: {
      dense: false,
      cellBorder: false,
      rowBorder: true,
      rowRounded: false,
      stripped: false,
      headerSticky: false,
      headerBackground: false,
      footerBackground: false,
      headerBorder: true,
      width: "fixed",
      columnsVisibility: false,
      columnsResizable: false,
      columnsPinnable: false,
      columnsMovable: false,
      columnsDraggable: false,
      rowsDraggable: false,
      rowsPinnable: false,
      cellSelection: false,
      cellFillHandle: false,
    },
    tableClassNames: {
      base: "",
      header: "",
      headerRow: "",
      headerSticky: "sticky top-0 z-40 bg-background/90 backdrop-blur-xs",
      body: "",
      bodyRow: "",
      footer: "",
      edgeCell: "",
    },
  }

  const mergedProps: DataGridProps<TFeatures, TData> = {
    ...defaultProps,
    ...props,
    tableLayout: {
      ...defaultProps.tableLayout,
      ...(props.tableLayout || {}),
    },
    tableClassNames: {
      ...defaultProps.tableClassNames,
      ...(props.tableClassNames || {}),
    },
  }

  if (!table) {
    throw new Error('DataGrid requires a "table" prop')
  }

  const internalTable = table as unknown as DataGridTableInstance<TData>
  const internalProps = mergedProps as unknown as DataGridLayoutProps<TData>

  return (
    <DataGridProvider table={internalTable} {...internalProps}>
      {children}
    </DataGridProvider>
  )
}

function DataGridContainer({
  children,
  className,
}: {
  children: ReactNode
  className?: string
  border?: boolean
}) {
  return (
    <div
      data-slot="data-grid"
      className={cn("relative w-full overflow-hidden", className)}
    >
      {children}
    </div>
  )
}

export {
  useDataGrid,
  useDataGridAtom,
  DataGridProvider,
  DataGrid,
  DataGridContainer,
}
