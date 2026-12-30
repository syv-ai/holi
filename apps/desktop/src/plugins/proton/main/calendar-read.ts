import { createHash } from 'node:crypto'
import type { CalendarEvent, CalendarResource, ResourceScope } from '@holi/shared'
import { ProviderSyncError } from '../../../main/plugin-api'

type Run = (args: string[], signal: AbortSignal) => Promise<unknown>
type Row = Record<string, unknown>

function row(value: unknown): Row {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid Proton calendar data.')
  return value as Row
}

function rows(value: unknown, key: string): Row[] {
  const list = Array.isArray(value) ? value : row(value)[key]
  if (!Array.isArray(list)) throw new Error('Invalid Proton calendar data.')
  return list.map(row)
}

function required(value: unknown): string {
  if (typeof value !== 'string' || !value) throw new Error('Invalid Proton calendar data.')
  return value
}

function date(value: unknown): string {
  const result = required(value)
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(result) || Number.isNaN(Date.parse(`${result}T00:00:00Z`)))
    throw new Error('Invalid Proton calendar date.')
  return result
}

function error(error: unknown) {
  return {
    ok: false as const,
    error: {
      code: 'unavailable' as const,
      message: error instanceof Error ? error.message : 'Proton calendar request failed.',
    },
  }
}

export function protonCalendarReads(scope: ResourceScope, run: Run) {
  return {
    calendars: async (_request: Record<string, never>, signal: AbortSignal) => {
      try {
        return {
          ok: true as const,
          value: rows(
            await run(['settings', 'calendars', 'list', '--limit=0'], signal),
            'calendars',
          ).map(
            (item) =>
              ({
                ...scope,
                id: required(item.id),
                name: required(item.name),
                writable:
                  item.kind === 'personal' || (item.kind === 'shared' && item.access === 'editor'),
              }) satisfies CalendarResource,
          ),
        }
      } catch (cause) {
        return error(cause)
      }
    },
    events: async (
      request: { calendarId: string; from: string; to: string; cursor?: string; limit?: number },
      signal: AbortSignal,
    ) => {
      try {
        const from = date(request.from)
        const to = date(request.to)
        const limit = request.limit ?? 100
        if (from >= to || !Number.isInteger(limit) || limit < 1 || limit > 1000)
          throw new Error('Invalid Proton calendar range or page size.')
        const page = request.cursor === undefined ? 0 : Number(request.cursor)
        if (!Number.isSafeInteger(page) || page < 0)
          throw new Error('Invalid Proton calendar cursor.')
        const response = await run(
          [
            'events',
            'list',
            `--calendar=${request.calendarId}`,
            `--after=${from}`,
            `--before=${to}`,
            '--zone=UTC',
            `--page=${page}`,
            `--limit=${limit}`,
          ],
          signal,
        )
        const metadata = row(response)
        if (typeof metadata.skipped === 'number' && metadata.skipped > 0)
          throw new Error('Proton omitted unreadable calendar events from this range.')
        const items = rows(response, 'events').map((item) => decodeEvent(scope, item))
        const hasMore = metadata.has_more === true
        return {
          ok: true as const,
          value: { items, nextCursor: hasMore ? String(page + 1) : null },
        }
      } catch (cause) {
        return error(cause)
      }
    },
  }
}

export function decodeEvent(scope: ResourceScope, input: unknown): CalendarEvent {
  const item = row(input)
  const calendarId = required(item.calendar_id)
  const eventId = required(item.event_id)
  const occurrence =
    typeof item.occurrence === 'string' && item.occurrence ? item.occurrence : undefined
  const allDay = item.all_day === true
  const start = required(item.start)
  const end = required(item.end)
  const time = allDay
    ? { kind: 'all-day' as const, startDate: start.slice(0, 10), endDate: end.slice(0, 10) }
    : {
        kind: 'timed' as const,
        start,
        end,
        timeZone: typeof item.zone === 'string' && item.zone ? item.zone : 'UTC',
      }
  const identity = occurrence ? `${eventId}\0${occurrence}` : eventId
  const status: CalendarEvent['status'] =
    item.status === 'cancelled' || item.status === 'tentative' ? item.status : 'confirmed'
  const attendees = Array.isArray(item.attendees)
    ? item.attendees.flatMap((entry) => {
        const attendee = row(entry)
        if (typeof attendee.email !== 'string' || !attendee.email) return []
        return [{ address: attendee.email }]
      })
    : []
  const common = {
    ...scope,
    calendarId,
    title: typeof item.title === 'string' ? item.title : '',
    time,
    status,
    attendees,
    ...(typeof item.rrule === 'string' && item.rrule ? { recurrence: [item.rrule] } : {}),
  }
  const revision = createHash('sha256')
    .update(JSON.stringify({ id: identity, ...common }))
    .digest('hex')
  if (occurrence)
    return {
      ...common,
      id: identity,
      revision,
      seriesId: eventId,
      recurrenceId: occurrence,
      originalStart: allDay
        ? { kind: 'all-day', startDate: occurrence.slice(0, 10) }
        : {
            kind: 'timed',
            start: new Date(occurrence).toISOString(),
            timeZone: typeof item.zone === 'string' && item.zone ? item.zone : 'UTC',
          },
    }
  return { ...common, id: identity, revision }
}

export function protonEventReference(
  event: Pick<CalendarEvent, 'calendarId' | 'seriesId' | 'id' | 'recurrenceId'>,
): string {
  const eventId = event.seriesId ?? event.id
  if (
    !/^[A-Za-z0-9_-]+={0,2}$/u.test(event.calendarId) ||
    !/^[A-Za-z0-9_-]+={0,2}$/u.test(eventId) ||
    (event.recurrenceId !== undefined &&
      !/^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2})?(Z|[+-]\d{2}:\d{2})?)?$/u.test(
        event.recurrenceId,
      ))
  )
    throw new ProviderSyncError({
      code: 'invalid-input',
      message: 'Invalid Proton event identity.',
    })
  return `${event.calendarId}/${eventId}${event.recurrenceId ? `@${event.recurrenceId}` : ''}`
}
