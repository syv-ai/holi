import { useEffect } from 'react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Frame, FramePanel } from '@/components/ui/frame'
import { Skeleton } from '@/components/ui/skeleton'
import { CodeBlock, CodeBlockContent } from '@/components/ui/code-block/code-block'
import { ViewHeader, ViewHeaderTitle } from '@/composites/view-header'
import { EmptyState, ErrorState } from '@/composites/empty-state'
import { TextDiff, fileDiffLabel } from '@/features/history/text-diff'
import { useCatchUp } from './use-catch-up'

export function CatchUpView({ visible, focused }: { visible: boolean; focused: boolean }) {
  const review = useCatchUp({ visible, focused })
  const result = review.result
  const displayed = review.displayed
  useEffect(() => {
    if (result?.kind === 'ready') displayed()
  }, [result, displayed])

  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col" aria-label="Catch up">
      <ViewHeader>
        <ViewHeaderTitle title="Catch up" />
      </ViewHeader>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto p-4">
        {review.unreadError !== null && (
          <ErrorState
            compact
            title="Some changes could not be loaded"
            message={review.unreadError}
            onRetry={review.reviewRemaining}
          />
        )}
        <div className="flex flex-wrap items-center gap-2">
          <p className="type-caption flex-1 tabular-nums">
            {review.index} of {review.total} files · {review.remaining} unread
          </p>
          <Button size="sm" variant="outline" onClick={review.reviewRemaining}>
            Review remaining changes
          </Button>
        </div>
        {review.loading ? (
          <div className="flex flex-col gap-3" role="status" aria-label="Loading changes">
            <Skeleton className="h-4 w-1/2" />
            <Skeleton className="h-24 w-full" />
          </div>
        ) : review.path === null ? (
          <EmptyState
            title={
              review.unreadError === null ? 'No changes to review' : 'Change history is incomplete'
            }
            description="Only unseen changes within your subscriptions appear here. Subscribe to files or folders in Files to follow them."
            action={{ label: 'Refresh changes', onClick: review.reviewRemaining }}
          />
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="type-heading min-w-0 flex-1 break-words">{review.path}</h2>
              <Badge variant="secondary">Source unknown</Badge>
            </div>
            <Frame spacing="sm">
              <FramePanel>
                {review.locked ? (
                  <EmptyState
                    title="This file is being edited by an agent"
                    description="Changes remain unread until the file is unlocked and displayed."
                    action={{ label: 'Retry', onClick: review.retry }}
                  />
                ) : result === null || result.kind === 'loading' ? (
                  <div className="flex flex-col gap-3" role="status" aria-label="Loading review">
                    <Skeleton className="h-4 w-1/2" />
                    <Skeleton className="h-24 w-full" />
                  </div>
                ) : result.kind === 'error' ? (
                  <ErrorState
                    title="Could not review this file"
                    message={result.message}
                    onRetry={review.retry}
                  />
                ) : result.kind === 'unavailable' ? (
                  <EmptyState
                    title="Comparison unavailable"
                    description={result.message}
                    action={{ label: 'Retry', onClick: review.retry }}
                  />
                ) : result.review.priorSeen === null ? (
                  <div className="flex flex-col gap-3">
                    <p className="type-caption">
                      No prior seen revision is available. This is the captured committed file, not
                      a comparison.
                    </p>
                    <CodeBlock code={result.review.after} language="text" label={review.path}>
                      <CodeBlockContent />
                    </CodeBlock>
                  </div>
                ) : (
                  <TextDiff
                    path={review.path}
                    before={result.review.before}
                    after={result.review.after}
                    label={fileDiffLabel(review.path)}
                    summary="lines since your retained seen revision"
                  />
                )}
              </FramePanel>
            </Frame>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={review.index <= 1}
                onClick={review.previous}
              >
                Previous file
              </Button>
              <Button size="sm" disabled={review.index >= review.total} onClick={review.next}>
                Next file
              </Button>
            </div>
          </>
        )}
      </div>
    </section>
  )
}
