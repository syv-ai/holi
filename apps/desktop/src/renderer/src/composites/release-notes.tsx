/**
 * A release's notes as they stand (docs/features/updates.md): loading, GitHub
 * not answering, no release, or the notes themselves, formatted but never as
 * HTML (`MarkdownText`). Settings → Updates and the ready update's dialog
 * show them alike.
 */
import { ExternalLinkIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { MarkdownText, openableUrl } from '@/composites/markdown-text'
import { openExternal } from '@/lib/open-external'
import type { ReleaseNotesAnswer } from '@/hooks/use-release-notes'

export function ReleaseNotes({
  answer,
  onRetry,
}: {
  answer: ReleaseNotesAnswer | undefined
  onRetry: () => void
}): React.JSX.Element {
  if (answer === undefined) {
    return (
      <div className="flex flex-col gap-2" role="status" aria-label="Loading notes">
        <Skeleton className="h-4 w-2/3" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-5/6" />
      </div>
    )
  }
  if (answer.kind === 'unreachable') {
    return (
      <div role="alert" className="flex items-center gap-2">
        <p className="type-label">GitHub did not answer.</p>
        <Button variant="outline" size="sm" onClick={onRetry}>
          Retry
        </Button>
      </div>
    )
  }
  if (answer.kind === 'none') {
    return <p className="type-label">GitHub has no notes for this version.</p>
  }
  if (answer.notes.body.trim() === '') {
    return <p className="type-label">No notes for this version.</p>
  }
  // Long notes scroll within the dialog rather than push its actions away.
  return (
    <div className="type-body max-h-80 min-h-0 overflow-y-auto">
      <MarkdownText body={answer.notes.body} />
    </div>
  )
}

/** The release's page on GitHub, once the notes found one with an openable link. */
export function ReleaseNotesLink({
  answer,
}: {
  answer: ReleaseNotesAnswer | undefined
}): React.JSX.Element | null {
  if (answer?.kind !== 'found') return null
  const url = openableUrl(answer.notes.url)
  if (url === null) return null
  return (
    <Button variant="link" size="sm" onClick={() => openExternal(url)}>
      <ExternalLinkIcon data-icon="inline-start" aria-hidden="true" />
      {answer.notes.name} on GitHub
    </Button>
  )
}
