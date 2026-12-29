import type { CalendarEvent, CalendarResource } from '@holi/shared'
import type { ProviderRegistration } from '../../../main/plugin-api'
import { googleOperation, type GoogleProvider } from './provider'

const BASE = 'https://www.googleapis.com/calendar/v3'

type RawDate = { date?: string; dateTime?: string; timeZone?: string }
type RawEvent = {
  id?: string
  summary?: string
  status?: CalendarEvent['status']
  start?: RawDate
  end?: RawDate
  recurrence?: string[]
  recurringEventId?: string
  originalStartTime?: RawDate
  attendees?: { email?: string; displayName?: string; responseStatus?: string }[]
}

function mapEvent(
  scope: GoogleProvider['scope'],
  calendarId: string,
  raw: RawEvent,
): CalendarEvent {
  const start = raw.start ?? {}
  const end = raw.end ?? {}
  const allDay = start.date !== undefined
  const time = allDay
    ? { kind: 'all-day' as const, startDate: start.date ?? '', endDate: end.date ?? '' }
    : {
        kind: 'timed' as const,
        start: start.dateTime ?? '',
        end: end.dateTime ?? '',
        timeZone: start.timeZone ?? end.timeZone ?? 'UTC',
      }
  const seriesId = raw.recurringEventId
  const original = raw.originalStartTime
  const base = {
    ...scope,
    id: raw.id ?? '',
    calendarId,
    title: raw.summary?.trim() || '(no title)',
    time,
    ...(raw.recurrence ? { recurrence: raw.recurrence } : {}),
    ...(raw.status ? { status: raw.status } : {}),
    attendees: (raw.attendees ?? []).flatMap((attendee) =>
      attendee.email
        ? [
            {
              address: attendee.email,
              ...(attendee.displayName ? { name: attendee.displayName } : {}),
            },
          ]
        : [],
    ),
  }
  if (!seriesId || !original) return base
  return {
    ...base,
    seriesId,
    recurrenceId: raw.id ?? seriesId,
    originalStart: original.date
      ? { kind: 'all-day', startDate: original.date }
      : {
          kind: 'timed',
          start: original.dateTime ?? '',
          timeZone: original.timeZone ?? start.timeZone ?? 'UTC',
        },
  }
}

function eventBody(event: Partial<CalendarEvent>): Record<string, unknown> {
  const body: Record<string, unknown> = {}
  if (event.title !== undefined) body.summary = event.title
  if (event.time?.kind === 'all-day') {
    body.start = { date: event.time.startDate }
    body.end = { date: event.time.endDate }
  } else if (event.time?.kind === 'timed') {
    body.start = { dateTime: event.time.start, timeZone: event.time.timeZone }
    body.end = { dateTime: event.time.end, timeZone: event.time.timeZone }
  }
  if (event.recurrence !== undefined) body.recurrence = event.recurrence
  if (event.status !== undefined) body.status = event.status
  if (event.attendees !== undefined)
    body.attendees = event.attendees.map(({ address, name }) => ({
      email: address,
      ...(name ? { displayName: name } : {}),
    }))
  return body
}

export function calendarOperations(
  provider: GoogleProvider,
): ProviderRegistration<'calendar'>['operations'] {
  return {
    calendars: googleOperation(provider, async (api) => {
      const rows = await api.getAll<{
        id?: string
        summary?: string
        timeZone?: string
        accessRole?: string
        deleted?: boolean
      }>(
        `${BASE}/users/me/calendarList`,
        { showDeleted: 'false' },
        (page) => page.items ?? [],
        100,
        true,
      )
      return rows.flatMap((calendar): CalendarResource[] =>
        calendar.id && calendar.deleted !== true
          ? [
              {
                ...provider.scope,
                id: calendar.id,
                name: calendar.summary ?? calendar.id,
                ...(calendar.timeZone ? { timeZone: calendar.timeZone } : {}),
                writable: calendar.accessRole === 'owner' || calendar.accessRole === 'writer',
              },
            ]
          : [],
      )
    }),
    events: googleOperation(provider, async (api, request) => {
      const page = await api.get<{ items?: RawEvent[]; nextPageToken?: string }>(
        `${BASE}/calendars/${encodeURIComponent(request.calendarId)}/events`,
        {
          timeMin: request.from,
          timeMax: request.to,
          singleEvents: 'false',
          maxResults: String(Math.max(1, Math.min(request.limit ?? 250, 2500))),
          pageToken: request.cursor,
        },
      )
      return {
        items: (page.items ?? []).map((item) => mapEvent(provider.scope, request.calendarId, item)),
        nextCursor: page.nextPageToken ?? null,
      }
    }),
    createEvent: googleOperation(provider, async (api, request) => {
      const created = await api.postJson<RawEvent>(
        `${BASE}/calendars/${encodeURIComponent(request.calendarId)}/events`,
        eventBody(request.event),
      )
      if (!created) throw new Error('Google did not return the created event.')
      return mapEvent(provider.scope, request.calendarId, created)
    }),
    updateEvent: googleOperation(provider, async (api, request) => {
      const base = `${BASE}/calendars/${encodeURIComponent(request.calendarId)}/events/${encodeURIComponent(request.eventId)}`
      const current = await api.get<RawEvent>(base)
      if ((current.attendees?.length ?? 0) > 0)
        throw new Error('Events with attendees cannot be changed.')
      await api.patch(base, eventBody(request.event))
      return mapEvent(provider.scope, request.calendarId, {
        ...current,
        summary: request.event.title ?? current.summary,
        start:
          request.event.time?.kind === 'timed'
            ? { dateTime: request.event.time.start, timeZone: request.event.time.timeZone }
            : request.event.time?.kind === 'all-day'
              ? { date: request.event.time.startDate }
              : current.start,
        end:
          request.event.time?.kind === 'timed'
            ? { dateTime: request.event.time.end, timeZone: request.event.time.timeZone }
            : request.event.time?.kind === 'all-day'
              ? { date: request.event.time.endDate }
              : current.end,
      })
    }),
    deleteEvent: googleOperation(provider, async (api, request) => {
      const base = `${BASE}/calendars/${encodeURIComponent(request.calendarId)}/events/${encodeURIComponent(request.eventId)}`
      const current = await api.get<RawEvent>(base)
      if ((current.attendees?.length ?? 0) > 0)
        throw new Error('Events with attendees cannot be deleted.')
      await api.del(base)
    }),
  }
}
