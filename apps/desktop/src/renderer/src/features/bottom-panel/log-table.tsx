'use no memo'

import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ChevronRightIcon, SearchXIcon } from 'lucide-react'

import {
  DataGrid,
  dataGridFeatures,
  type DataGridFeatures,
} from '@/components/ui/data-grid/data-grid'
import {
  DataGridTableVirtual,
  type DataGridTableVirtualizerOptions,
} from '@/components/ui/data-grid/data-grid-table-virtual'
import {
  useTable,
  type ColumnDef,
  type ExpandedState,
  type Row,
  type SortingState,
} from '@tanstack/react-table'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/cn'
import { EmptyState, ErrorState } from '@/composites/empty-state'

export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

const LEVEL_LOOK: Record<
  LogLevel,
  {
    label: string
    variant: 'invert' | 'info' | 'warning' | 'destructive'
  }
> = {
  debug: { label: 'Debug', variant: 'invert' },
  info: { label: 'Info', variant: 'info' },
  warn: { label: 'Warning', variant: 'warning' },
  error: { label: 'Error', variant: 'destructive' },
}

export function LevelBadge({ level }: { level: LogLevel }) {
  const look = LEVEL_LOOK[level]
  return <Badge variant={look.variant}>{look.label}</Badge>
}

export const LEVEL_RANK: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
}

export function LogLoading({ label }: { label: string }) {
  return (
    <div role="status" aria-label={label} className="flex min-h-0 flex-1 flex-col gap-2 px-3 py-2">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="flex items-center gap-2">
          <Skeleton className="h-4 w-16" />
          <Skeleton className="h-4 w-20" />
          <Skeleton className="h-4 flex-1" />
        </div>
      ))}
    </div>
  )
}

export function LogLoadError({
  title,
  description,
  onRetry,
}: {
  title: string
  description: string
  onRetry: () => void
}) {
  return <ErrorState title={title} message={description} onRetry={onRetry} />
}

export function NoMatchingLines({ onClear }: { onClear: () => void }) {
  return (
    <EmptyState
      icon={SearchXIcon}
      title="No matching lines"
      description="Nothing in the log matches this search and these filters."
      action={{ label: 'Clear filters', onClick: onClear }}
      className="h-auto"
    />
  )
}

export type LogLine = { id: number; message: string }

const ROW_PX = 33

const DETAIL_GUESS_PX = 280

function DetailFrame({
  id,
  onHeight,
  children,
}: {
  id: number
  onHeight: (id: number, height: number) => void
  children: ReactNode
}) {
  const ref = useRef<HTMLDivElement | null>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const report = () => onHeight(id, el.offsetHeight)
    report()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(report)
    observer.observe(el)
    return () => observer.disconnect()
  }, [id, onHeight])
  return (
    <div ref={ref} data-log-detail={id}>
      {children}
    </div>
  )
}

export function LogTable<T extends LogLine>({
  entries,
  columns,
  renderDetail,
  emptyMessage,
}: {
  entries: readonly T[]
  columns: ColumnDef<DataGridFeatures, T>[]
  renderDetail: (entry: T) => ReactNode
  emptyMessage: ReactNode
}) {
  const [sorting, setSorting] = useState<SortingState>([{ id: 'time', desc: true }])
  const [expanded, setExpanded] = useState<ExpandedState>({})
  const [detailHeights, setDetailHeights] = useState<Readonly<Record<number, number>>>({})

  const onDetailHeight = useCallback((id: number, height: number) => {
    setDetailHeights((was) => (was[id] === height ? was : { ...was, [id]: height }))
  }, [])

  const allColumns = useMemo<ColumnDef<DataGridFeatures, T>[]>(
    () => [
      {
        id: 'expand',
        header: () => <span className="sr-only">Details</span>,
        cell: ({ row }) => (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-expanded={row.getIsExpanded()}
            aria-label={`${row.getIsExpanded() ? 'Hide' : 'Show'} details: ${row.original.message}`}
            className="text-muted-foreground"
            onClick={(e) => {
              e.stopPropagation()
              row.toggleExpanded()
            }}
          >
            <ChevronRightIcon
              aria-hidden
              className={cn(
                'motion-respond motion-reduce:transition-none',
                row.getIsExpanded() && 'rotate-90',
              )}
            />
          </Button>
        ),
        size: 36,
        enableSorting: false,
        enableHiding: false,
        enableResizing: false,
        meta: {
          expandedContent: (entry: T) => (
            <DetailFrame id={entry.id} onHeight={onDetailHeight}>
              {renderDetail(entry)}
            </DetailFrame>
          ),
          skeleton: <Skeleton className="size-4" />,
        },
      },
      ...columns,
    ],
    [columns, renderDetail, onDetailHeight],
  )

  const table = useTable({
    features: dataGridFeatures,
    data: entries as T[],
    columns: allColumns,
    getRowId: (row) => String(row.id),
    getRowCanExpand: () => true,
    state: { sorting, expanded },
    onSortingChange: setSorting,
    onExpandedChange: setExpanded,
    manualPagination: true,
  })

  const virtualizerOptions = useMemo(
    () =>
      ({
        estimateSize: (_index: number, row: Row<DataGridFeatures, T>) =>
          row.getIsExpanded()
            ? ROW_PX + (detailHeights[row.original.id] ?? DETAIL_GUESS_PX)
            : ROW_PX,
        getItemKey: (_index: number, row: Row<DataGridFeatures, T>) => row.id,
      }) as DataGridTableVirtualizerOptions<T>,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [detailHeights, expanded],
  )

  return (
    <DataGrid
      table={table}
      recordCount={entries.length}
      onRowClick={(entry) => table.getRow(String(entry.id)).toggleExpanded()}
      emptyMessage={emptyMessage}
      tableLayout={{ dense: true, headerSticky: true, headerBackground: false }}
      tableClassNames={{
        bodyRow: '[&:has([aria-expanded=true])]:bg-muted/30',
      }}
    >
      {}
      <div className="min-h-0 flex-1">
        <DataGridTableVirtual
          height="100%"
          estimateSize={ROW_PX}
          virtualizerOptions={virtualizerOptions}
        />
      </div>
    </DataGrid>
  )
}
