/**
 * A note an agent is writing into a task (docs/features/radar.md, Adding
 * work): it stands where the task will appear until the task is made, so a
 * note never seems to vanish.
 */
import {
  Item as ItemRow,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from '@/components/ui/item'
import { Spinner } from '@/components/ui/spinner'
import type { Writing } from '../main/task-writer'

export function WritingCard({ writing }: { writing: Writing }): React.JSX.Element {
  return (
    <ItemRow variant="muted" size="sm" role="status">
      <ItemMedia>
        <Spinner />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle className="w-full">
          <span className="line-clamp-2">{writing.note}</span>
        </ItemTitle>
        <ItemDescription>An agent is writing it up</ItemDescription>
      </ItemContent>
    </ItemRow>
  )
}
