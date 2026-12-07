import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState } from '@/composites/empty-state'
import type { MdxPreviewState } from './use-mdx-execution'

export function MdxPreview({
  state,
  onEdit,
  onRetry,
}: {
  state: MdxPreviewState
  onEdit: () => void
  onRetry: () => void
}) {
  if (state.kind === 'ready') return null
  if (state.kind === 'loading')
    return (
      <div
        className="flex min-h-0 flex-1 flex-col gap-3 p-4"
        role="status"
        aria-label="Loading preview"
      >
        <Skeleton className="h-5 w-1/3" />
        <Skeleton className="h-4 w-2/3" />
        <Skeleton className="h-4 w-1/2" />
        <Button type="button" size="sm" variant="outline" onClick={onEdit}>
          Edit source
        </Button>
      </div>
    )
  if (state.kind === 'empty')
    return (
      <EmptyState
        title="Nothing to preview"
        description="Add MDX source to see a preview."
        action={{ label: 'Edit source', onClick: onEdit }}
      />
    )
  if (state.kind === 'blocked')
    return (
      <EmptyState
        title="Preview is unavailable"
        description="Approve this vault and wait for MDX checks to finish."
        action={{ label: 'Edit source', onClick: onEdit }}
      />
    )
  if (state.kind === 'suspended')
    return (
      <EmptyState
        title="Preview is not visible"
        description="Bring this preview into view to continue offline execution."
        action={{ label: 'Edit source', onClick: onEdit }}
      />
    )
  return (
    <EmptyState
      role="alert"
      title="Preview could not be shown"
      description={state.kind === 'error' ? state.message : 'Offline MDX execution failed.'}
      action={{ label: 'Edit source', onClick: onEdit }}
      className="h-full min-h-0"
    >
      <Button type="button" size="sm" variant="outline" onClick={onRetry}>
        Retry
      </Button>
    </EmptyState>
  )
}
