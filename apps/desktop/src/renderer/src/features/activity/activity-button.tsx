/**
 * The sidebar's activity popover (docs/features/activity.md): one row per
 * commit, newest first, with everyone on it, what it touched, its size and
 * its age. A row opens to its files; a file opens in a tab.
 */
import { useAtomValue, useSetAtom } from 'jotai'
import { ActivityIcon } from 'lucide-react'
import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Churn } from '@/composites/churn'
import { EmptyState, LoadingRows } from '@/composites/empty-state'
import { IconButton } from '@/composites/icon-button'
import { FaceStack } from '@/composites/person-avatar'
import { avatarUrl } from '@/lib/planning'
import { openDocumentAtom } from '@/state/open-document'

import { commitAge } from '../history/commit-format'
import { activityFeedAtom, activityFeedRetryAtom, type FeedEntry } from './activity-feed'

const baseName = (path: string) => path.split('/').at(-1) ?? path

export function ActivityButton(): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const feed = useAtomValue(activityFeedAtom)
  const retry = useSetAtom(activityFeedRetryAtom)
  const openDocument = useSetAtom(openDocumentAtom)

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <IconButton label="Activity">
          <ActivityIcon
            aria-hidden="true"
            className={feed.failed ? 'text-destructive' : undefined}
          />
        </IconButton>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80">
        <h2 className="type-eyebrow px-1">Activity</h2>
        {feed.entries === null ? (
          feed.failed ? (
            <EmptyState
              title="Activity could not be read"
              action={{ label: 'Retry', onClick: () => retry((n) => n + 1) }}
            />
          ) : (
            <LoadingRows label="Loading activity" rows={3} lines={2} />
          )
        ) : feed.entries.length === 0 ? (
          <EmptyState
            icon={ActivityIcon}
            title="No changes yet"
            description="Edits appear here as they are saved and synced."
          />
        ) : (
          <ul className="flex max-h-96 flex-col overflow-y-auto">
            {feed.entries.map((entry) => (
              <li key={entry.sha}>
                <FeedRow
                  entry={entry}
                  onOpen={(path) => {
                    setOpen(false)
                    openDocument(path)
                  }}
                />
              </li>
            ))}
          </ul>
        )}
      </PopoverContent>
    </Popover>
  )
}

function FeedRow({
  entry,
  onOpen,
}: {
  entry: FeedEntry
  onOpen: (path: string) => void
}): React.JSX.Element {
  const [author] = entry.people
  const handle = author?.login ?? author?.name ?? ''
  const [first, ...rest] = entry.files
  return (
    <Collapsible>
      <CollapsibleTrigger asChild>
        <Button variant="ghost" size="row" className="w-full">
          <FaceStack
            people={entry.people.map((person) => ({
              key: person.email || person.name,
              name: person.login ?? person.name,
              avatarUrl: person.avatarUrl ?? (person.login ? avatarUrl(person.login) : null),
            }))}
            max={3}
            aria-label={entry.people.map((person) => person.login ?? person.name).join(', ')}
          />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="type-label truncate">
              <span className="type-body">{handle}</span>{' '}
              {first === undefined ? (
                <>
                  committed <span className="type-body">{entry.subject}</span>
                </>
              ) : (
                <>
                  edited <span className="type-body">{baseName(first.path)}</span>
                  {rest.length > 0 ? ` and ${rest.length} more` : null}
                </>
              )}
            </span>
            <span className="type-caption flex items-center gap-1">
              <time dateTime={entry.date}>{commitAge(entry.date)}</time>
              <Churn added={entry.added} removed={entry.removed} />
            </span>
          </span>
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <ul className="flex flex-col">
          {entry.files.map((file) => (
            <li key={file.path}>
              <Button
                variant="ghost"
                size="row"
                className="w-full"
                disabled={!file.exists}
                onClick={() => onOpen(file.path)}
              >
                <span className="type-body min-w-0 flex-1 truncate">{file.path}</span>
                <span className="type-caption">
                  {file.exists ? <Churn added={file.added} removed={file.removed} /> : 'Deleted'}
                </span>
              </Button>
            </li>
          ))}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  )
}
