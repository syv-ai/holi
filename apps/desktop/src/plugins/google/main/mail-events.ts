/**
 * Events a mail carries in a calendar file that are not an invitation to the
 * person: an event someone shared, a booking confirmation. Each becomes a card
 * in the reader that adds it to the primary calendar. An invitation to the
 * person stays with the invitation reader (`mail-invitation*.ts`), which
 * answers it instead.
 *
 * Adding is `events.import`, not `events.insert`: import keeps the file's UID
 * as the event's `iCalUID`, so the card can find the person's copy again by
 * that UID, and adding twice updates one event rather than making two. Import
 * never mails anyone, and the copy carries no attendees or organizer: it is
 * the person's own event.
 */
import { CapabilityError } from '../../../main/plugin-api'
import type { GoogleApi } from './api'
import { PRIMARY_EVENTS, structuredConference, type RawEvent } from './calendar'
import {
  CalendarLeafError,
  createCalendarScan,
  fetchThreadCalendarPayloads,
} from './gmail-invitation-transport'
import { readCalendarEvents } from './mail-invitation'
import { CalendarPartError, malformed, type CalendarTimes } from './mail-invitation-zones'
import { googleEventUrl, providerConferenceUrl } from '../shared/meeting-links'
import { canonicalIanaZone } from '../shared/time-zones'

/** More than a thread sensibly shows as cards; the rest stay in the file. */
const MAX_EVENTS = 10

type CalendarEvents = ReturnType<typeof readCalendarEvents>
type ParsedEvent = CalendarEvents['events'][number]

/** One UID of one calendar part: the event, and any occurrences it changes. */
type SharedEvent = {
  uid: string
  method: string | null
  times: CalendarTimes
  master: ParsedEvent | null
  occurrences: ParsedEvent[]
}

type CalendarPart = { source: string; mimeMethod: string | undefined }

/** The person's own copy on their primary calendar. */
type InCalendar = { htmlLink: string | null; conferenceUrl: string | null }

export type MailEvent = {
  uid: string
  title: string
  start: string | null
  end: string | null
  allDay: boolean
  /** Start and end are wall clocks without a zone. */
  floating: boolean
  location: string | null
  organizer: { email: string; name?: string } | null
  recurring: boolean
  /** Why Holi can't add it, or null when it can. */
  refusal: string | null
  inCalendar: InCalendar | null
}

type EventTime = { date: string } | { dateTime: string; timeZone?: string }

type EventImport = {
  iCalUID: string
  summary: string
  start: EventTime
  end: EventTime
  recurrence?: string[]
  location?: string
  description?: string
  status?: 'tentative'
  transparency?: 'transparent'
}

/**
 * An invitation to the person is a REQUEST that lists their address as a guest
 * and that someone else organises: they answer it. Any other live event in a
 * REQUEST, a PUBLISH or a methodless calendar is one they can add. A
 * cancellation, a reply or a cancelled event is neither.
 */
function classifyCalendarEvent(
  method: string | null,
  event: { attendees: string[]; status: string | null; organizer: { email: string } | null },
  email: string,
): 'invitation' | 'event' | null {
  if (event.status === 'CANCELLED') return null
  if (method === 'REQUEST')
    return event.attendees.includes(email) && event.organizer?.email !== email
      ? 'invitation'
      : 'event'
  return method === null || method === 'PUBLISH' ? 'event' : null
}

function sharedEventsOf({ method, times, events }: CalendarEvents): SharedEvent[] {
  const byUid = new Map<string, SharedEvent>()
  for (const event of events) {
    const { uid, recurrenceId } = event.identity
    const shared = byUid.get(uid) ?? { uid, method, times, master: null, occurrences: [] }
    if (recurrenceId !== null) shared.occurrences.push(event)
    else if (shared.master) malformed()
    else shared.master = event
    byUid.set(uid, shared)
  }
  return [...byUid.values()]
}

function representative({ master, occurrences }: SharedEvent): ParsedEvent {
  return (master ?? occurrences[0])!
}

function titleOf({ entry }: ParsedEvent): string {
  return text(entry.getFirstPropertyValue('summary')) ?? 'Untitled event'
}

/**
 * The events a thread's calendar parts offer to add, in mail order. A UID
 * delivered more than once (an inline part and its `.ics` twin, or a later
 * update) is its highest sequence, the later mail on a tie. An unreadable part
 * makes no card.
 */
/** @public */
export function sharedEventsIn(parts: CalendarPart[], email: string): SharedEvent[] {
  const byUid = new Map<string, SharedEvent>()
  for (const { source, mimeMethod } of parts) {
    let found: SharedEvent[]
    try {
      found = sharedEventsOf(readCalendarEvents(source, mimeMethod))
    } catch (error) {
      if (error instanceof CalendarPartError) continue
      throw error
    }
    for (const incoming of found) {
      const earlier = byUid.get(incoming.uid)
      if (!earlier) {
        byUid.set(incoming.uid, incoming)
        continue
      }
      // Revisions belong to a recurrence scope. A newer master must not erase
      // a separately delivered exception (or vice versa).
      const master =
        incoming.master &&
        (!earlier.master || incoming.master.identity.sequence >= earlier.master.identity.sequence)
          ? incoming.master
          : earlier.master
      const byRecurrence = new Map(
        [...earlier.occurrences, ...incoming.occurrences].map((event) => [
          event.identity.recurrenceId!,
          event,
        ]),
      )
      for (const event of incoming.occurrences) {
        const previous = earlier.occurrences.find(
          (candidate) => candidate.identity.recurrenceId === event.identity.recurrenceId,
        )
        if (!previous || event.identity.sequence >= previous.identity.sequence)
          byRecurrence.set(event.identity.recurrenceId!, event)
      }
      byUid.set(incoming.uid, {
        uid: incoming.uid,
        method: incoming.method,
        times: incoming.times,
        master,
        occurrences: [...byRecurrence.values()],
      })
    }
  }
  return [...byUid.values()]
    .filter((shared) => {
      const { attendees, status, details } = representative(shared).material
      return (
        classifyCalendarEvent(
          shared.method,
          { attendees, status, organizer: details.organizer },
          email,
        ) === 'event'
      )
    })
    .slice(0, MAX_EVENTS)
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

/**
 * What `events.import` is sent, or why Holi can't add the event.
 *
 * A timed event keeps its instant and the zone it was written in, which
 * Google needs to repeat a series across a daylight-saving change. A zone the
 * file defines itself counts only when it matches the IANA zone of that name.
 * A floating time takes `localZone`, the zone this machine is in, as the
 * calendar view's writes do. Recurrence is kept, its RRULE, RDATE and EXDATE
 * lines as the file wrote them; a series that changes some of its
 * occurrences, or an occurrence without its series, is refused, since one
 * import can't carry them.
 */
/** @public */
export function importPlan(
  { uid, times, master, occurrences }: SharedEvent,
  localZone: string,
): { body: EventImport } | { refusal: string } {
  if (!master) return { refusal: 'This is one occurrence of a series, which Holi can’t add alone.' }
  if (occurrences.length)
    return { refusal: 'This series changes some of its occurrences, which Holi can’t add.' }
  const { entry, material, recurrenceTimeBasis: basis, invalidInterval } = master
  const { start, end, location } = material.details
  if (invalidInterval || !start || !end || !basis)
    return { refusal: 'This event has no usable start or end time.' }
  const recurrence = material.rules
  const repeats = recurrence.length > 0
  const unrepeatable = { refusal: 'This series repeats in a time zone Google Calendar can’t use.' }
  let timing: Pick<EventImport, 'start' | 'end'>
  if (basis.kind === 'date') {
    timing = { start: { date: start }, end: { date: end } }
  } else if (basis.kind === 'floating') {
    if (repeats && recurrence.some((line) => /;TZID=/i.test(line.split(':', 1)[0]!)))
      return unrepeatable
    timing = {
      start: { dateTime: start, timeZone: localZone },
      end: { dateTime: end, timeZone: localZone },
    }
  } else {
    const zone = canonicalIanaZone(basis.zone)
    const known = zone !== null && times.checkRecurrenceZones(basis, [entry])(zone)
    if (repeats && !known) return unrepeatable
    const at = (dateTime: string): EventTime =>
      known ? { dateTime, timeZone: zone } : { dateTime }
    timing = { start: at(start), end: at(end) }
  }
  const description = material.description
  return {
    body: {
      iCalUID: uid,
      summary: titleOf(master),
      ...timing,
      ...(repeats ? { recurrence } : {}),
      ...(location ? { location } : {}),
      ...(description ? { description } : {}),
      ...(material.status === 'TENTATIVE' ? { status: 'tentative' as const } : {}),
      ...(text(entry.getFirstPropertyValue('transp'))?.toUpperCase() === 'TRANSPARENT'
        ? { transparency: 'transparent' as const }
        : {}),
    },
  }
}

function localZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone
}

async function threadCalendarParts(
  api: Pick<GoogleApi, 'get'>,
  threadId: string,
): Promise<CalendarPart[]> {
  const { messages } = await fetchThreadCalendarPayloads(api, threadId, createCalendarScan())
  const parts: CalendarPart[] = []
  for (const mail of messages) {
    for (const part of mail.parts) {
      // Null is a part whose MIME declarations contradict each other.
      if (part.method === null) continue
      try {
        parts.push({ source: await part.read(), mimeMethod: part.method })
      } catch (error) {
        if (!(error instanceof CalendarLeafError)) throw error
      }
    }
  }
  return parts
}

function ownCopy(event: RawEvent): InCalendar {
  return {
    htmlLink: googleEventUrl(event.htmlLink),
    conferenceUrl: providerConferenceUrl(structuredConference(event)),
  }
}

/** The person's copy is the primary calendar's live event with this UID. */
async function findOwnCopy(api: Pick<GoogleApi, 'get'>, uid: string): Promise<InCalendar | null> {
  let pageToken: string | undefined
  const seenTokens = new Set<string>()
  do {
    const page = await api.get<{ items?: RawEvent[]; nextPageToken?: string }>(PRIMARY_EVENTS, {
      iCalUID: uid,
      ...(pageToken ? { pageToken } : {}),
    })
    const copy = page.items?.find((item) => item.status !== 'cancelled')
    if (copy) return ownCopy(copy)
    pageToken = page.nextPageToken
    if (pageToken && seenTokens.has(pageToken))
      throw new Error('Calendar returned a repeated page token')
    if (pageToken) seenTokens.add(pageToken)
  } while (pageToken)
  return null
}

/** The thread's addable events, each with the person's copy when there is one. */
export async function readMailEvents(
  api: Pick<GoogleApi, 'get'>,
  threadId: string,
  email: string,
): Promise<MailEvent[]> {
  const shared = sharedEventsIn(await threadCalendarParts(api, threadId), email)
  return Promise.all(
    shared.map(async (event): Promise<MailEvent> => {
      const shown = representative(event)
      const { details } = shown.material
      const plan = importPlan(event, localZone())
      return {
        uid: event.uid,
        title: titleOf(shown),
        start: details.start,
        end: details.end,
        allDay: details.allDay,
        floating: details.floating,
        location: details.location,
        organizer: details.organizer,
        recurring: details.recurring,
        refusal: 'refusal' in plan ? plan.refusal : null,
        inCalendar: await findOwnCopy(api, event.uid),
      }
    }),
  )
}

/**
 * Add one of the thread's events, named by its UID, to the primary calendar.
 * Main reads the thread again rather than taking the event from the renderer.
 * A copy already there is returned without a write.
 */
export async function addMailEvent(
  api: Pick<GoogleApi, 'get' | 'postJson'>,
  threadId: string,
  email: string,
  uid: string,
): Promise<InCalendar> {
  const event = sharedEventsIn(await threadCalendarParts(api, threadId), email).find(
    (shared) => shared.uid === uid,
  )
  if (!event) throw new CapabilityError('NOT_FOUND', 'This event is no longer in the mail.')
  const plan = importPlan(event, localZone())
  if ('refusal' in plan) throw new CapabilityError('BAD_REQUEST', plan.refusal)
  const existing = await findOwnCopy(api, uid)
  if (existing) return existing
  const created = await api.postJson<RawEvent>(`${PRIMARY_EVENTS}/import`, plan.body)
  // An unreadable success still added it; the next read finds the copy.
  return created ? ownCopy(created) : { htmlLink: null, conferenceUrl: null }
}
