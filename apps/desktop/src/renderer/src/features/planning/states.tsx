import type { ReactNode } from 'react'

import { EmptyState, ErrorState } from '@/composites/empty-state'
import { Skeleton } from '@/components/ui/skeleton'
import type { IconGlyph } from '@/lib/icon-glyph'

export function RegionError({
  title,
  message,
  onRetry,
}: {
  title: string
  message: string
  onRetry: () => void
}) {
  return <ErrorState title={title} message={message} onRetry={onRetry} className="h-auto" />
}

export function RegionEmpty({
  icon,
  title,
  description,
  action,
  outlined = false,
}: {
  icon: IconGlyph
  title: string
  description: string
  action?: ReactNode
  outlined?: boolean
}) {
  const empty = (
    <EmptyState icon={icon} title={title} description={description} className="h-auto">
      {action}
    </EmptyState>
  )
  return outlined ? <div className="rounded-lg border">{empty}</div> : empty
}

export function NoMatches({ search, onClear }: { search: string; onClear: () => void }) {
  const query = search.trim()
  return (
    <EmptyState
      title="No matching tasks"
      description={
        query !== ''
          ? `Nothing matches “${query}” with the filters you picked.`
          : 'No task matches the filters you picked.'
      }
      action={{ label: 'Clear filters', onClick: onClear }}
      className="h-auto bg-muted"
    />
  )
}

export function TasksSkeleton({ variant }: { variant: 'board' | 'rows' }) {
  if (variant === 'rows') {
    return (
      <div className="flex flex-col gap-2" role="status" aria-label="Loading tasks">
        {Array.from({ length: 6 }, (_, i) => (
          <Skeleton key={i} className="h-9 w-full" />
        ))}
      </div>
    )
  }
  return (
    <div className="flex gap-3" role="status" aria-label="Loading tasks">
      {Array.from({ length: 4 }, (_, i) => (
        <div key={i} className="flex min-w-40 flex-1 basis-0 flex-col gap-2">
          <Skeleton className="h-8 w-1/2" />
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
      ))}
    </div>
  )
}
