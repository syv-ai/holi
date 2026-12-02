/**
 * A case at a glance (docs/features/radar.md, Cases): whose turn it is, who
 * passed the ball there, why, and how far it is. Its items keep their own
 * cards, each tagged with the case (`CaseTag`), so a task carries the
 * context of the larger work it serves. The title opens the case whole
 * (`case-sheet.tsx`). A case can be minimized to one line, and on the board
 * its items fold into it (`withoutFolded`), so a column holds what is
 * going on at a glance; which ones is kept per vault on this machine.
 */
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import { Briefcase, ChevronsDownUp, ChevronsUpDown } from 'lucide-react'
import { useMemo } from 'react'
import { activeRemoteAtom } from '@/plugin-api'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemHeader,
  ItemActions,
  ItemTitle,
} from '@/components/ui/item'
import { IconButton } from '@/composites/icon-button'
import type { CaseView } from '../shared/cases'
import type { Item as RadarItem } from '../shared/rank'
import { CasePass, shortDate } from './case-visual'
import { minimizedCasesAtom, radarAtom, shownCaseAtom } from './state'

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

const NONE: readonly string[] = []

/** The cases minimized in this vault, by path, and how to minimize or
 *  expand one. A case gone from Radar drops out of the list on the next
 *  change, so the list does not grow with closed work. */
export function useMinimizedCases(): {
  minimized: ReadonlySet<string>
  toggle: (path: string) => void
} {
  const remote = useAtomValue(activeRemoteAtom)
  const radar = useAtomValue(radarAtom)
  const [all, setAll] = useAtom(minimizedCasesAtom)
  const mine = remote === null ? NONE : (all[remote] ?? NONE)
  const minimized = useMemo(() => new Set(mine), [mine])
  const toggle = (path: string) => {
    if (remote === null) return
    const known = new Set((radar?.cases ?? []).map((c) => c.path))
    const next = mine.includes(path) ? mine.filter((p) => p !== path) : [...mine, path]
    setAll((prev) => ({ ...prev, [remote]: next.filter((p) => known.has(p)) }))
  }
  return { minimized, toggle }
}

/** The items without those folded into a minimized case: an item in a
 *  minimized case leaves the list unless an expanded case holds it too. */
export function withoutFolded(
  items: readonly RadarItem[],
  cases: readonly CaseView[],
  minimized: ReadonlySet<string>,
): readonly RadarItem[] {
  const folded = new Set<string>()
  const shown = new Set<string>()
  for (const c of cases) {
    for (const l of c.items) (minimized.has(c.path) ? folded : shown).add(l.id)
  }
  if (folded.size === 0) return items
  const has = (set: Set<string>, i: RadarItem) => set.has(i.id) || set.has(i.signalId)
  return items.filter((i) => !has(folded, i) || has(shown, i))
}

export function CaseCard({ c }: { c: CaseView }): React.JSX.Element {
  const show = useSetAtom(shownCaseAtom)
  const { minimized, toggle } = useMinimizedCases()
  const { done, total } = c.progress
  const meta = [total === 0 ? '' : `${done} of ${total} done`, `${c.open.length} open`].filter(
    (t) => t !== '',
  )
  const title = (
    <ItemTitle className="w-full">
      <Button
        type="button"
        variant="text"
        size="inline"
        onClick={() => show(c.path)}
        className="min-w-0 text-start font-medium hover:text-primary"
      >
        <span className={minimized.has(c.path) ? 'truncate' : 'line-clamp-2'}>{c.title}</span>
      </Button>
    </ItemTitle>
  )
  const fold = (
    <IconButton
      label={`${minimized.has(c.path) ? 'Expand' : 'Minimize'} ${c.title}`}
      tooltip={minimized.has(c.path) ? 'Expand' : 'Minimize'}
      aria-expanded={!minimized.has(c.path)}
      onClick={() => toggle(c.path)}
    >
      {minimized.has(c.path) ? <ChevronsUpDown aria-hidden /> : <ChevronsDownUp aria-hidden />}
    </IconButton>
  )

  if (minimized.has(c.path)) {
    // One line: what it is, whose turn, how much is in it. Its items wait
    // inside it until it is expanded.
    return (
      <Item variant="muted" size="sm" role="listitem" aria-label={`Case: ${c.title}`}>
        <ItemContent className="min-w-0">
          <div className="flex min-w-0 items-center gap-2">
            <Briefcase aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            {title}
          </div>
          <div className="flex min-w-0 items-center gap-2">
            <TurnBadge c={c} />
            <span className="truncate text-xs text-muted-foreground">{meta.join(' · ')}</span>
          </div>
        </ItemContent>
        <ItemActions>{fold}</ItemActions>
      </Item>
    )
  }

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
        {fold}
      </ItemHeader>
      <ItemContent className="min-w-0">
        {title}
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
