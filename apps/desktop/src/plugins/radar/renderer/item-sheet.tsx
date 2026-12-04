/**
 * An item opened whole (docs/features/radar.md, What the person touches):
 * its title uncut, how urgent it is and who it is between, why it stands
 * where it does, what Radar knows of it, and its full text read from the
 * source (`radar.details`): a task's description, the part of the note a
 * checkbox stands in, a meeting's minutes, the mail thread, a pull request's
 * or issue's description, a conversation's reading and last turns with the
 * command that resumes it, formatted when it is markdown (a mail is plain
 * text). At its top, a button opens where it came from. Its actions are
 * the card's. It closes by itself
 * when the item leaves the list, Done included.
 */
import { useAtom, useAtomValue } from 'jotai'
import { Copy, ExternalLink } from 'lucide-react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { activeRemoteAtom, useNow } from '@/plugin-api'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { MarkdownText } from '@/composites/markdown-text'
import { SectionLabel } from '@/composites/section-label'
import type { ItemDetails } from '../main/details'
import { viewItems, type Item } from '../shared/rank'
import { SOURCE_LABELS, type Closed } from '../shared/signal'
import { ago, shortDate } from './case-visual'
import { badgesOf } from './item-badges'
import { radarCap } from './radar-cap'
import { DashStatus } from './dash-status'
import { useOpenSource } from './open-item'
import { CloseWithNote, iconOf, ItemActionBar, OpenButton } from './radar-row'
import { SourceMark } from './source-mark'
import { useStartDash } from './work-on'
import { message, radarAtom, shownItemAtom } from './state'
import type { ItemRef } from '../shared/rank'

type Loaded =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; details: ItemDetails | null }

/** The item's full text, asked for once per opening and on Retry. */
function useDetails(id: string): [Loaded, () => void] {
  const remote = useAtomValue(activeRemoteAtom)
  const [loaded, setLoaded] = useState<Loaded>({ kind: 'loading' })
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (remote === null) return
    let live = true
    setLoaded({ kind: 'loading' })
    radarCap.details(remote, { id }).then(
      (details) => live && setLoaded({ kind: 'ready', details }),
      (e: unknown) => live && setLoaded({ kind: 'error', message: message(e) }),
    )
    return () => {
      live = false
    }
  }, [remote, id, attempt])
  return [loaded, () => setAttempt((n) => n + 1)]
}

function when(due: string): string {
  const d = new Date(due)
  if (Number.isNaN(d.getTime())) return due
  return due.length <= 10
    ? d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })
    : d.toLocaleString([], {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      })
}

/** What Radar knows of it, each fact once. */
function facts(item: Item): [string, string][] {
  const out: [string, string][] = []
  if (item.who !== undefined) out.push(['Who', item.who])
  if (item.due !== undefined) out.push(['Due', when(item.due)])
  if (item.project !== undefined) out.push(['Project', item.project])
  if (item.repo !== undefined) {
    out.push(['Where', item.branch === undefined ? item.repo : `${item.repo} · ${item.branch}`])
  }
  if (item.detail !== undefined && item.detail !== item.reason) out.push(['State', item.detail])
  if (item.minutes !== undefined) out.push(['Takes', `about ${item.minutes} min`])
  return out
}

function Text({ item }: { item: Item }): React.JSX.Element {
  const [loaded, retry] = useDetails(item.id)
  if (loaded.kind === 'loading') {
    return (
      <div className="flex flex-col gap-2" aria-label="Reading it">
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-5/6" />
        <Skeleton className="h-4 w-2/3" />
      </div>
    )
  }
  if (loaded.kind === 'error') {
    return (
      <div className="flex flex-col items-start gap-2">
        <p role="alert" className="text-sm text-destructive">
          Could not read it: {loaded.message}
        </p>
        <Button size="sm" variant="outline" onClick={retry}>
          Retry
        </Button>
      </div>
    )
  }
  if (loaded.details === null) {
    return (
      <p className="text-sm text-muted-foreground">
        {SOURCE_LABELS[item.source]} has nothing more to read here. Open it where it lives for the
        rest.
      </p>
    )
  }
  const { resume } = loaded.details
  return (
    <section className="flex flex-col gap-1" aria-label={loaded.details.from}>
      <SectionLabel>{loaded.details.from}</SectionLabel>
      {loaded.details.markdown ? (
        <MarkdownText body={loaded.details.text} className="text-sm wrap-anywhere" />
      ) : (
        <p className="text-sm wrap-anywhere whitespace-pre-wrap">{loaded.details.text}</p>
      )}
      {resume !== undefined && (
        <div className="flex">
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              void navigator.clipboard.writeText(resume).then(
                () => toast('Copied', { description: 'Paste it in a terminal to go on with it.' }),
                () => toast('Could not copy the command'),
              )
            }
          >
            <Copy aria-hidden />
            Copy the command that resumes it
          </Button>
        </div>
      )}
    </section>
  )
}

/** The items later work settled into this one, and those settled into
 *  them, newest first: how the work got here. */
function earlierOf(id: string, closed: readonly Closed[]): Closed[] {
  const out: Closed[] = []
  const ids = new Set([id])
  for (let grew = true; grew;) {
    grew = false
    for (const c of closed) {
      if (c.into !== undefined && ids.has(c.into) && !ids.has(c.id)) {
        ids.add(c.id)
        out.push(c)
        grew = true
      }
    }
  }
  return out.sort((a, b) => b.at.localeCompare(a.at))
}

function Earlier({ item }: { item: Item }): React.JSX.Element | null {
  const radar = useAtomValue(radarAtom)
  const earlier = earlierOf(item.id, radar?.closed ?? [])
  if (earlier.length === 0) return null
  return (
    <section className="flex flex-col gap-1" aria-label="Earlier in this work">
      <SectionLabel>Earlier in this work</SectionLabel>
      <ol className="flex flex-col gap-2">
        {earlier.map((c) => (
          <li key={`${c.id}@${c.at}`} className="flex flex-col text-sm">
            <span>{c.title}</span>
            <span className="text-xs text-muted-foreground">
              {[shortDate(c.at.slice(0, 10)), c.reason].filter((p) => p !== undefined).join(' · ')}
            </span>
          </li>
        ))}
      </ol>
    </section>
  )
}

function Refs({ label, refs }: { label: string; refs: readonly ItemRef[] }): React.JSX.Element {
  const [, show] = useAtom(shownItemAtom)
  return (
    <section className="flex flex-col gap-1" aria-label={label}>
      <SectionLabel>
        {label} <span className="tabular-nums">{refs.length}</span>
      </SectionLabel>
      <ul className="flex flex-col gap-1">
        {refs.map((r) => (
          <li key={r.id} className="flex min-w-0">
            <Button
              type="button"
              variant="text"
              size="inline"
              onClick={() => show(r.id)}
              className="min-w-0 text-start hover:text-primary"
            >
              <span className="line-clamp-2">{r.title}</span>
            </Button>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** What the item cannot move before, what waits for it, and what unlocked
 *  it (docs/features/radar.md, After). Null when it stands alone. */
function Links({ item }: { item: Item }): React.JSX.Element | null {
  const now = useNow(60_000)
  const { after = [], unlocks = [], released } = item
  if (after.length === 0 && unlocks.length === 0 && released === undefined) return null
  return (
    <>
      {released !== undefined && (
        <p className="text-sm text-muted-foreground">
          Unlocked {ago(Date.parse(released.at), now)}: “{released.by}” closed.
        </p>
      )}
      {after.length > 0 && <Refs label="Waits for" refs={after} />}
      {unlocks.length > 0 && <Refs label="Unlocks" refs={unlocks} />}
    </>
  )
}

/** Where the item came from, opened there: the mail in Mail, the page, the
 *  note, the conversation resumed in a terminal, the task in Dash. At the
 *  top, so it is the first thing to reach for. */
function SourceButton({ item }: { item: Item }): React.JSX.Element | null {
  const where = useOpenSource()(item)
  const startDash = useStartDash()
  const open =
    where ??
    (item.kind === 'dash-task' ? { label: 'Open in Dash', open: () => void startDash(item) } : null)
  if (open === null) return null
  return (
    <div className="flex">
      <Button size="sm" variant="outline" onClick={open.open}>
        <ExternalLink aria-hidden />
        {open.label}
      </Button>
    </div>
  )
}

function Body({ item }: { item: Item }): React.JSX.Element {
  const now = useNow(60_000)
  const badges = badgesOf(item, now)
  const known = facts(item)
  const startDash = useStartDash()
  return (
    <>
      <SheetHeader>
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <SourceMark source={item.source} icon={iconOf(item)} />
          {SOURCE_LABELS[item.source]}
        </div>
        <SheetTitle>{item.title}</SheetTitle>
        <SheetDescription>{item.reason}</SheetDescription>
        <SourceButton item={item} />
        {badges.length > 0 && (
          <div className="flex flex-wrap items-center gap-1">
            {badges.map((b) => (
              <Badge key={b.text} variant={b.variant}>
                {b.text}
              </Badge>
            ))}
          </div>
        )}
      </SheetHeader>
      {/* A scroll area grows to fit its widest line; held to the sheet's
          width, a long address in a mail wraps instead. */}
      <ScrollArea className="min-h-0 w-full min-w-0 flex-1 contain-inline-size">
        <div className="flex flex-col gap-6 px-4 pb-4">
          {known.length > 0 && (
            <dl className="flex flex-col gap-1 text-sm">
              {known.map(([label, value]) => (
                <div key={label} className="flex gap-4">
                  <dt className="w-16 shrink-0 text-muted-foreground">{label}</dt>
                  <dd className="min-w-0 break-words">{value}</dd>
                </div>
              ))}
            </dl>
          )}
          {item.dash !== undefined && (
            <DashStatus dash={item.dash} onOpen={() => void startDash(item)} />
          )}
          <Links item={item} />
          <Earlier item={item} />
          <Text item={item} />
        </div>
      </ScrollArea>
      <SheetFooter>
        {/* As on its card: closing with a note on the left, the rest on the
            right, Done last. */}
        <div className="flex items-center justify-between gap-1">
          <CloseWithNote item={item} />
          <div className="flex items-center gap-1">
            <OpenButton item={item} />
            <ItemActionBar item={item} />
          </div>
        </div>
      </SheetFooter>
    </>
  )
}

export function ItemSheet(): React.JSX.Element {
  const [id, setId] = useAtom(shownItemAtom)
  const radar = useAtomValue(radarAtom)
  const item =
    id === null || radar === null ? undefined : viewItems(radar.view).find((i) => i.id === id)
  return (
    <Sheet open={item !== undefined} onOpenChange={(open) => !open && setId(null)}>
      <SheetContent
        side="right"
        // Focus the sheet itself rather than its first action, whose tooltip
        // would open on arrival.
        onOpenAutoFocus={(e) => {
          e.preventDefault()
          ;(e.currentTarget as HTMLElement | null)?.focus({ focusVisible: false })
        }}
      >
        {item !== undefined && <Body key={item.id} item={item} />}
      </SheetContent>
    </Sheet>
  )
}
