/**
 * A case at a glance (docs/features/radar.md, Cases): whose turn it is, who
 * passed the ball there, why, and how far it is. Its items keep their own
 * cards, each tagged with the case (`CaseTag`), so a task carries the
 * context of the larger work it serves. The title opens the case whole
 * (`case-sheet.tsx`).
 */
import { useAtomValue, useSetAtom } from 'jotai'
import { Briefcase } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemHeader,
  ItemTitle,
} from '@/components/ui/item'
import type { CaseView } from '../shared/cases'
import type { Item as RadarItem } from '../shared/rank'
import { CasePass, shortDate } from './case-visual'
import { radarAtom, shownCaseAtom } from './state'

export function TurnBadge({ c }: { c: CaseView }): React.JSX.Element {
  const variant = c.done
    ? 'success'
    : c.turn.on === 'me'
      ? 'warning'
      : c.turn.on === 'them'
        ? 'info'
        : 'secondary'
  const label = c.done
    ? 'Done'
    : c.turn.on === 'me'
      ? 'On you'
      : c.turn.on === 'them'
        ? `On ${c.turn.who ?? 'them'}`
        : 'Unclear'
  return <Badge variant={variant}>{label}</Badge>
}

export function CaseCard({ c }: { c: CaseView }): React.JSX.Element {
  const show = useSetAtom(shownCaseAtom)
  const { done, total } = c.progress
  const meta = [total === 0 ? '' : `${done} of ${total} done`, `${c.open.length} open`].filter(
    (t) => t !== '',
  )
  return (
    // Filled, not outlined, and marked Case: it reads as a different kind of
    // card from the tasks below it.
    <Item variant="muted" size="sm" role="listitem" aria-label={`Case: ${c.title}`}>
      <ItemHeader>
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          <Badge variant="focus">
            <Briefcase aria-hidden />
            Case
          </Badge>
          <TurnBadge c={c} />
        </div>
      </ItemHeader>
      <ItemContent className="min-w-0">
        <ItemTitle className="w-full">
          <Button
            type="button"
            variant="text"
            size="inline"
            onClick={() => show(c.path)}
            className="min-w-0 text-start font-medium hover:text-primary"
          >
            <span className="line-clamp-2">{c.title}</span>
          </Button>
        </ItemTitle>
        <div className="flex min-w-0 items-center gap-2">
          <CasePass c={c} />
          {c.turn.since !== undefined && (
            <span className="shrink-0 text-xs text-muted-foreground">
              {shortDate(c.turn.since)}
            </span>
          )}
        </div>
        <ItemDescription>{c.turn.why}</ItemDescription>
      </ItemContent>
      <ItemFooter>
        <span className="truncate text-xs text-muted-foreground">{meta.join(' · ')}</span>
      </ItemFooter>
    </Item>
  )
}

/** The open cases an item serves. */
export function useCasesOf(item: RadarItem): CaseView[] {
  const radar = useAtomValue(radarAtom)
  return (radar?.cases ?? []).filter(
    (c) => !c.done && c.items.some((l) => l.id === item.id || l.id === item.signalId),
  )
}

/** The cases an item serves, each a badge in the case colour that opens
 *  the case, so a task in a case is spotted at a glance. */
export function CaseTags({ cases }: { cases: readonly CaseView[] }): React.JSX.Element {
  const show = useSetAtom(shownCaseAtom)
  return (
    <>
      {cases.map((c) => (
        <Button
          key={c.path}
          type="button"
          variant="text"
          size="inline"
          onClick={() => show(c.path)}
          aria-label={`Case: ${c.title}`}
          className="min-w-0"
        >
          <Badge variant="focus">
            <Briefcase aria-hidden />
            <span className="truncate">{c.title}</span>
          </Badge>
        </Button>
      ))}
    </>
  )
}
