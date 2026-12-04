/**
 * A case opened whole (docs/features/radar.md, Cases), for its context in a
 * minute: where the ball is now and who passed it there, what in it waits on
 * the person (each strand with what comes after it), who waits on whom, how it got there (the log as a timeline of
 * passes, newest first, `case-visual.tsx`), what they wait on others for,
 * and what done means, folded until asked for. Everything here is the case's
 * note in the vault, which opens for editing.
 */
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import { ChevronRight, CornerDownRight } from 'lucide-react'
import { useId, useState } from 'react'
import { toast } from 'sonner'
import { activeRemoteAtom, openPathAtom, useNow } from '@/plugin-api'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Progress } from '@/components/ui/progress'
import { ScrollArea } from '@/components/ui/scroll-area'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { SectionLabel } from '@/composites/section-label'
import { threadsOf, waitsOnMe, type CaseView, type Thread } from '../shared/cases'
import { itemPlace } from '../shared/log-place'
import { TurnBadge } from './case-card'
import { ago, CasePass, People, PlaceLink, shortDate, Story } from './case-visual'
import { radarCap } from './radar-cap'
import { iconOf } from './radar-row'
import { SourceMark } from './source-mark'
import { message, radarAtom, shownCaseAtom, shownItemAtom } from './state'

function useCaseCall(): (
  call: (remote: string) => ReturnType<typeof radarCap.state>,
  failed: string,
) => Promise<void> {
  const remote = useAtomValue(activeRemoteAtom)
  const setRadar = useSetAtom(radarAtom)
  return async (call, failed) => {
    if (remote === null) return
    try {
      setRadar(await call(remote))
    } catch (e) {
      toast(`${failed}: ${message(e)}`)
    }
  }
}

/** Where the ball is: with whom, from whom, since when, why. */
function Ball({ c }: { c: CaseView }): React.JSX.Element {
  const now = useNow(60_000)
  const { turn } = c
  const how =
    turn.by === 'keeper' && c.ball !== undefined
      ? `Read from the mails and minutes ${ago(Date.parse(c.ball.at), now)}.`
      : turn.by === 'rule' && !c.done
        ? 'From an open item; the keeper reads the case again soon.'
        : ''
  const title = c.done
    ? 'Done'
    : turn.on === 'me'
      ? 'Your turn'
      : turn.on === 'them'
        ? `Waiting on ${turn.who ?? 'them'}`
        : 'Nobody’s turn that Radar can see'
  return (
    <Alert
      variant={
        c.done ? 'success' : turn.on === 'me' ? 'warning' : turn.on === 'them' ? 'info' : 'default'
      }
      role="status"
      aria-label="Where the ball is"
    >
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>
        <div className="flex min-w-0 items-center gap-2 py-1">
          <CasePass c={c} size="default" />
          {turn.since !== undefined && (
            <span className="shrink-0 text-xs">since {shortDate(turn.since)}</span>
          )}
        </div>
        <p>{turn.why}</p>
        {how !== '' && <p className="text-xs">{how}</p>}
      </AlertDescription>
    </Alert>
  )
}

/** What comes after an item in its strand, nearest first: each opens in
 *  Radar. */
function Then({ items }: { items: Thread['then'] }): React.JSX.Element | null {
  const show = useSetAtom(shownItemAtom)
  if (items.length === 0) return null
  return (
    <ol className="flex flex-col gap-1 pt-1" aria-label="Then">
      {items.map((i) => (
        <li key={i.id} className="flex min-w-0 items-start gap-1 text-muted-foreground">
          <CornerDownRight aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          <Button
            type="button"
            variant="text"
            size="inline"
            onClick={() => show(i.id)}
            className="min-w-0 text-start text-muted-foreground hover:text-primary"
          >
            <span className="line-clamp-2">
              {i.title}
              {i.who === undefined ? '' : ` (${i.who})`}
            </span>
          </Button>
        </li>
      ))}
    </ol>
  )
}

/** Strands of the case, one line each for the item that can move now: the
 *  title opens it in Radar, its place where it lives, how long ago it last
 *  moved, and under it what waits for it. */
function OpenItems({
  label,
  threads,
  empty,
}: {
  label: string
  threads: readonly Thread[]
  empty?: string
}): React.JSX.Element | null {
  const show = useSetAtom(shownItemAtom)
  const now = useNow(60_000)
  const items = threads.map((t) => ({ ...t.front, then: t.then }))
  if (items.length === 0 && empty === undefined) return null
  return (
    <section className="flex flex-col gap-2" aria-label={label}>
      <SectionLabel>
        {label} <span className="tabular-nums">{items.length}</span>
      </SectionLabel>
      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">{empty}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {items.map((i) => (
            <li key={i.id} className="flex min-w-0 items-start gap-2">
              <SourceMark source={i.source} icon={iconOf(i)} />
              <div className="flex min-w-0 flex-col">
                <Button
                  type="button"
                  variant="text"
                  size="inline"
                  onClick={() => show(i.id)}
                  className="min-w-0 text-start hover:text-primary"
                >
                  <span className="line-clamp-2">{i.title}</span>
                </Button>
                <span className="truncate text-xs text-muted-foreground">{i.reason}</span>
                <div className="flex items-center gap-2">
                  <PlaceLink
                    place={itemPlace(i)}
                    {...(i.due === undefined ? {} : { date: i.due.slice(0, 10) })}
                  />
                  <span className="text-xs text-muted-foreground">
                    {ago(Date.parse(i.at), now)}
                  </span>
                </div>
                <Then items={i.then} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

function Step({ c, step }: { c: CaseView; step: CaseView['steps'][number] }): React.JSX.Element {
  const id = useId()
  const call = useCaseCall()
  return (
    <li className="flex min-w-0 items-start gap-2">
      <Checkbox
        id={id}
        checked={step.done}
        onCheckedChange={(v) =>
          void call(
            (remote) =>
              radarCap.caseStep(remote, { path: c.path, step: step.text, done: v === true }),
            'Could not tick it',
          )
        }
      />
      <label
        htmlFor={id}
        className={`min-w-0 text-sm ${step.done ? 'text-muted-foreground line-through' : ''}`}
      >
        {step.text}
      </label>
    </li>
  )
}

/** What done means, folded to how far it is. */
function DoneWhen({ c }: { c: CaseView }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const openPath = useSetAtom(openPathAtom)
  const { done, total } = c.progress
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <div className="flex items-center gap-3">
        <CollapsibleTrigger asChild>
          <Button variant="text" size="row">
            <ChevronRight aria-hidden className={open ? 'rotate-90' : undefined} />
            Done when
            <span className="tabular-nums text-muted-foreground">
              {done}/{total}
            </span>
          </Button>
        </CollapsibleTrigger>
        {total > 0 && (
          <Progress value={(done / total) * 100} aria-label={`${done} of ${total} steps done`} />
        )}
      </div>
      <CollapsibleContent>
        {total === 0 ? (
          <div className="flex flex-col items-start gap-2 pt-2">
            <p className="text-sm text-muted-foreground">
              No steps yet. Write them under “Done when” in the case’s note.
            </p>
            <Button size="sm" variant="outline" onClick={() => openPath(c.path)}>
              Open the note
            </Button>
          </div>
        ) : (
          <ul className="flex flex-col gap-2 pt-2">
            {c.steps.map((s) => (
              <Step key={s.text} c={c} step={s} />
            ))}
          </ul>
        )}
      </CollapsibleContent>
    </Collapsible>
  )
}

function Body({ c }: { c: CaseView }): React.JSX.Element {
  const call = useCaseCall()
  const openPath = useSetAtom(openPathAtom)
  const now = useNow(60_000)
  const reading = useAtomValue(radarAtom)?.keeper.state === 'running'
  // What waits on the person comes first; what they wait on others for (a
  // reply, an agent at work) is what to chase, below the story. Only what
  // can move now is either: the rest stands under what it waits for.
  const { threads, held } = threadsOf(c.open)
  const yours = threads.filter((t) => waitsOnMe(t.front))
  const chase = threads.filter((t) => !waitsOnMe(t.front))
  return (
    <>
      <SheetHeader>
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <TurnBadge c={c} />
          Case{c.project === undefined ? '' : ` · ${c.project}`}
          {c.updated !== undefined && ` · updated ${ago(Date.parse(c.updated), now)}`}
        </div>
        <SheetTitle>{c.title}</SheetTitle>
        {c.summary !== '' && <SheetDescription>{c.summary}</SheetDescription>}
      </SheetHeader>
      <ScrollArea className="min-h-0 w-full min-w-0 flex-1 contain-inline-size">
        {/* Its own width held to the sheet's, so a long title wraps or cuts
            instead of widening the scroll area past the sheet. */}
        <div className="flex flex-col gap-6 px-4 pb-4 wrap-anywhere contain-inline-size">
          <Ball c={c} />
          <OpenItems
            label="Yours"
            threads={yours}
            empty={
              c.open.length === 0
                ? 'Nothing in it is open. Add an item from its menu, Add to case.'
                : 'Nothing in it waits on you now.'
            }
          />
          <People c={c} />
          <Story c={c} />
          <OpenItems label="To chase" threads={chase} />
          <OpenItems
            label="Waiting for something outside the case"
            threads={held.map((front) => ({ front, then: [] }))}
          />
          <DoneWhen c={c} />
        </div>
      </ScrollArea>
      <SheetFooter>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={() => openPath(c.path)}>
            Open the note
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              void call(
                (remote) => radarCap.caseDone(remote, { path: c.path, done: !c.done }),
                'Could not change it',
              )
            }
          >
            {c.done ? 'Open again' : 'Mark done'}
          </Button>
          {!c.done && (
            <Button
              size="sm"
              disabled={reading}
              onClick={() =>
                void call(
                  (remote) => radarCap.caseKeep(remote, { path: c.path }),
                  'Could not start reading it',
                )
              }
            >
              {reading ? 'Reading…' : 'Read it again now'}
            </Button>
          )}
        </div>
      </SheetFooter>
    </>
  )
}

export function CaseSheet(): React.JSX.Element {
  const [path, setPath] = useAtom(shownCaseAtom)
  const radar = useAtomValue(radarAtom)
  const c = path === null || radar === null ? undefined : radar.cases.find((x) => x.path === path)
  return (
    <Sheet open={c !== undefined} onOpenChange={(open) => !open && setPath(null)}>
      <SheetContent
        side="right"
        onOpenAutoFocus={(e) => {
          e.preventDefault()
          ;(e.currentTarget as HTMLElement | null)?.focus({ focusVisible: false })
        }}
      >
        {c !== undefined && <Body key={c.path} c={c} />}
      </SheetContent>
    </Sheet>
  )
}
