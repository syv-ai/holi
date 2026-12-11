import { ErrorState, LoadingRows } from '@/composites/empty-state'

export function MailAccountPending({
  readError,
  onRetry,
  className,
}: {
  readError: boolean
  onRetry: () => void
  className?: string
}) {
  return readError ? (
    <ErrorState
      title="Could not load your Google account"
      onRetry={onRetry}
      className={className}
    />
  ) : (
    <LoadingRows label="Loading Google account" className={className} />
  )
}
