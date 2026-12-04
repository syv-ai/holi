/**
 * A case drawn rather than written (docs/features/radar.md, Cases): people
 * as faces, a pass of the ball as one face and an arrow to another, who
 * waits on whom as one row per person, and how the ball got where it is as a
 * timeline, each step with where it took place, one click away. The person
 * is always "you", a face of their own.
 */
import { ArrowRight, ArrowUpRight, User } from 'lucide-react'
import { relativeAge } from '@holi/shared'
import { useNow } from '@/plugin-api'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Timeline,
  TimelineContent,
  TimelineDate,
  TimelineHeader,
  TimelineIndicator,
  TimelineItem,
  TimelineSeparator,
  TimelineTitle,
} from '@/components/ui/timeline'
import { PersonAvatar } from '@/composites/person-avatar'
import { SectionLabel } from '@/composites/section-label'
import { logLine, type CaseView } from '../shared/cases'
import { placeSource, type LogPlace } from '../shared/log-place'
import { isBlocked, peopleOf } from '../shared/rank'
import { useOpenPlace } from './open-item'
import { SourceDot } from './source-mark'

/** A name in a pass of the ball: the person is "you". */
const nameOf = (who: string): string => (who.toLowerCase() === 'me' ? 'you' : who)

/** How long ago, in words: "just now", "2h ago", "on 26 Nov". */
export function ago(at: number, now: number): string {
  const age = relativeAge(at, now)
  if (age === '' || age === 'now') return age === '' ? '' : 'just now'
  return /^\d/.test(age) ? `${age} ago` : `on ${age}`
}

/** A `YYYY-MM-DD` as "1 Dec". */
export function shortDate(date: string): string {
  const d = new Date(`${date}T12:00:00`)
  return Number.isNaN(d.getTime())
    ? date
    : d.toLocaleDateString([], { day: 'numeric', month: 'short' })
}

const isMe = (who: string): boolean => ['me', 'you'].includes(who.trim().toLowerCase())

/** One person's face: initials, or for the person themself a face of its own. */
function Face({ who, size = 'sm' }: { who: string; size?: 'sm' | 'default' }): React.JSX.Element {
  if (isMe(who)) {
    return (
      <Avatar size={size}>
        <AvatarFallback>
          <User aria-hidden className="size-3.5" />
        </AvatarFallback>
      </Avatar>
    )
  }
  // Names here are spellings from mail and minutes, not logins: no picture
  // is looked up, so none is wrong. "Brian (Kombit)" is Brian's face.
  const name = who.replace(/\s*\(.*?\)\s*/g, ' ').trim() || who
  return <PersonAvatar login={name} alt="" image={false} size={size} />
}

/** A pass of the ball: from one face to another. */
function Pass({
  from,
  to,
  size = 'sm',
}: {
  from?: string
  to: string
  size?: 'sm' | 'default'
}): React.JSX.Element {
  const label = from === undefined ? `With ${nameOf(to)}` : `${nameOf(from)} to ${nameOf(to)}`
  return (
    <span role="img" aria-label={label} className="flex min-w-0 items-center gap-1.5">
      {from !== undefined && (
        <>
          <Face who={from} size={size} />
          <span className="truncate text-sm font-medium">{nameOf(from)}</span>
          <ArrowRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        </>
      )}
      <Face who={to} size={size} />
      <span className="truncate text-sm font-medium">{nameOf(to)}</span>
    </span>
  )
}

/** Where the ball is in a case, as a pass: from whom, to whom. */
export function CasePass({
  c,
  size,
}: {
  c: CaseView
  size?: 'sm' | 'default'
}): React.JSX.Element | null {
  const { turn } = c
  const to = turn.on === 'me' ? 'me' : turn.on === 'them' ? (turn.who ?? 'them') : null
  if (c.done || to === null) return null
  return <Pass {...(turn.from === undefined ? {} : { from: turn.from })} to={to} size={size} />
}

/** Everyone the case's open items are between you and, and which way. */
export function People({ c }: { c: CaseView }): React.JSX.Element | null {
  const now = useNow(60_000)
  // What cannot move yet is between nobody for now.
  const rows = peopleOf(c.open.filter((i) => !isBlocked(i)))
  if (rows.length === 0) return null
  // How long the oldest has waited: "8d" however long ago, not a date.
  const longest = (items: readonly { at: string }[]) => {
    const since = Math.min(...items.map((i) => Date.parse(i.at)))
    const days = Math.floor((now - since) / 86_400_000)
    return days >= 1 ? `${days}d` : relativeAge(since, now)
  }
  return (
    <section className="flex flex-col gap-2" aria-label="Who waits on whom">
      <SectionLabel>Who waits on whom</SectionLabel>
      <ul className="flex flex-col gap-2">
        {rows.map((p) => (
          <li key={p.name} className="flex min-w-0 items-center gap-2">
            <Face who={p.name} />
            <span className="min-w-0 flex-1 truncate text-sm">{p.name}</span>
            {p.owe.length > 0 && <Badge variant="warning">Waits on you · {longest(p.owe)}</Badge>}
            {p.owed.length > 0 && <Badge variant="info">You wait · {longest(p.owed)}</Badge>}
          </li>
        ))}
      </ul>
    </section>
  )
}

/** Where something took place, in its source's colour: a link that opens
 *  it there, or its name alone when it has no place that opens. */
export function PlaceLink({ place, date }: { place: LogPlace; date?: string }): React.JSX.Element {
  const open = useOpenPlace()(place, date)
  const source = placeSource(place)
  const what = (
    <>
      {source !== null && <SourceDot source={source} />}
      {place.label}
    </>
  )
  if (open === null) {
    return <span className="flex items-center gap-1 text-xs text-muted-foreground">{what}</span>
  }
  return (
    <Button type="button" variant="section" size="inline" onClick={open}>
      {what}
      <ArrowUpRight aria-hidden className="size-3.5" />
    </Button>
  )
}

/** The log as a timeline, newest first, so reading down goes back in time:
 *  each pass of the ball as faces, and where it took place. */
export function Story({ c }: { c: CaseView }): React.JSX.Element | null {
  if (c.log.length === 0) return null
  // In date order: the keeper writes the story so far after the lines
  // already there, and a sort keeps lines of one day as written; turned
  // round whole, the last written of a day comes first.
  const lines = c.log
    .map(logLine)
    .sort((x, y) => (x.date ?? '').localeCompare(y.date ?? ''))
    .reverse()
  return (
    <section className="flex flex-col gap-2" aria-label="How it got here">
      <SectionLabel>How it got here</SectionLabel>
      <Timeline value={lines.length}>
        {lines.map((l, n) => (
          <TimelineItem key={`${n}:${l.text}`} step={n + 1}>
            <TimelineHeader>
              <TimelineSeparator />
              <TimelineIndicator />
              <TimelineTitle className="min-w-0">
                {l.from !== undefined && l.to !== undefined ? (
                  <Pass from={l.from} to={l.to} />
                ) : (
                  <span className="text-sm text-muted-foreground">{l.text}</span>
                )}
              </TimelineTitle>
            </TimelineHeader>
            <TimelineContent>
              <div className="flex flex-col gap-0.5">
                {l.from !== undefined && <span className="text-sm text-foreground">{l.text}</span>}
                {(l.date !== undefined || l.place !== undefined) && (
                  <div className="flex flex-wrap items-center gap-2">
                    {l.date !== undefined && (
                      <TimelineDate dateTime={l.date} className="mb-0">
                        {shortDate(l.date)}
                      </TimelineDate>
                    )}
                    {l.place !== undefined && (
                      <PlaceLink
                        place={l.place}
                        {...(l.date === undefined ? {} : { date: l.date })}
                      />
                    )}
                  </div>
                )}
              </div>
            </TimelineContent>
          </TimelineItem>
        ))}
      </Timeline>
    </section>
  )
}
