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

function bound(value: unknown): { cli: string; instant: number; allDay: boolean } {
  const result = required(value)
  if (/^\d{4}-\d{2}-\d{2}$/u.test(result)) {
    const instant = Date.parse(`${result}T00:00:00Z`)
    if (!Number.isFinite(instant) || new Date(instant).toISOString().slice(0, 10) !== result)
      throw new Error('Invalid Proton calendar date.')
    return { cli: result, instant, allDay: true }
  }
  const instant = Date.parse(result)
  if (
    !Number.isFinite(instant) ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/u.test(result)
  )
    throw new Error('Invalid Proton calendar date.')
  return { cli: new Date(instant).toISOString(), instant, allDay: false }
}

function overlaps(
  item: CalendarEvent,
  from: ReturnType<typeof bound>,
  to: ReturnType<typeof bound>,
) {
  if (item.time.kind === 'all-day') {
    const start = Date.parse(`${item.time.startDate}T00:00:00Z`)
    const end = Date.parse(`${item.time.endDate}T00:00:00Z`)
    return start < to.instant && end > from.instant
  }
  return Date.parse(item.time.start) < to.instant && Date.parse(item.time.end) > from.instant
}

function error(error: unknown) {
  if (error instanceof ProviderSyncError) return { ok: false as const, error: error.error }
  return {
    ok: false as const,
    error: {
      code: 'unavailable' as const,
      message: error instanceof Error ? error.message : 'Proton calendar request failed.',
    },
  }
}

export function protonCalendarReads(scope: ResourceScope, run: Run, email?: string) {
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
                supportsReminders: true,
                guestChanges: 'none',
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
        const from = bound(request.from)
        const to = bound(request.to)
        const limit = request.limit ?? 100
        if (from.instant >= to.instant || !Number.isInteger(limit) || limit < 1 || limit > 1000)
          throw new Error('Invalid Proton calendar range or page size.')
        let page = 0
        let expectedTotal: number | undefined
        if (request.cursor !== undefined) {
          try {
            const cursor = JSON.parse(Buffer.from(request.cursor, 'base64url').toString('utf8'))
            if (
              !Array.isArray(cursor) ||
              cursor.length !== 6 ||
              cursor[0] !== request.calendarId ||
              cursor[1] !== from.cli ||
              cursor[2] !== to.cli ||
              cursor[3] !== limit ||
              !Number.isSafeInteger(cursor[4]) ||
              cursor[4] < 0 ||
              !Number.isSafeInteger(cursor[5]) ||
              cursor[5] < 0
            )
              throw new Error()
            page = cursor[4]
            expectedTotal = cursor[5]
          } catch {
            throw new Error('Invalid Proton calendar cursor.')
          }
        }
        const response = await run(
          [
            'events',
            'list',
            `--calendar=${request.calendarId}`,
            `--after=${from.allDay ? from.cli : from.cli.slice(0, 10)}`,
            `--before=${to.allDay ? to.cli : to.cli.slice(0, 10)}`,
            '--zone=UTC',
            `--page=${page}`,
            `--limit=${limit}`,
          ],
          signal,
        )
        const metadata = row(response)
        if (
          metadata.page !== page ||
          metadata.page_size !== limit ||
          !Number.isSafeInteger(metadata.total) ||
          (metadata.total as number) < 0 ||
          (expectedTotal !== undefined && metadata.total !== expectedTotal) ||
          (metadata.skipped !== undefined &&
            (!Number.isSafeInteger(metadata.skipped) || (metadata.skipped as number) < 0)) ||
          typeof metadata.has_more !== 'boolean'
        )
          throw new Error('Proton returned invalid calendar page metadata.')
        if (typeof metadata.skipped === 'number' && metadata.skipped > 0)
          throw new Error('Proton omitted unreadable calendar events from this range.')
        const eventRows = rows(response, 'events')
        if (
          metadata.count !== eventRows.length ||
          eventRows.length !==
            Math.max(0, Math.min(limit, (metadata.total as number) - page * limit)) ||
          new Set(eventRows.map((item) => item.id)).size !== eventRows.length
        )
          throw new Error('Proton returned duplicate or excessive calendar events.')
        const items = eventRows
          .map((item) => decodeEvent(scope, item, email))
          .filter((item) => overlaps(item, from, to))
        if (items.some((item) => item.calendarId !== request.calendarId))
          throw new Error('Proton returned an event from another calendar.')
        const hasMore = metadata.has_more === true
        if (hasMore !== (page + 1) * limit < (metadata.total as number))
          throw new Error('Proton returned inconsistent calendar page metadata.')
        return {
          ok: true as const,
          value: {
            items,
            nextCursor: hasMore
              ? Buffer.from(
                  JSON.stringify([
                    request.calendarId,
                    from.cli,
                    to.cli,
                    limit,
                    page + 1,
                    metadata.total,
                  ]),
                ).toString('base64url')
              : null,
          },
        }
      } catch (cause) {
        return error(cause)
      }
    },
  }
}

export function decodeEvent(scope: ResourceScope, input: unknown, email?: string): CalendarEvent {
  const item = row(input)
  const calendarId = required(item.calendar_id)
  const eventId = required(item.event_id)
  const occurrence =
    typeof item.occurrence === 'string' && item.occurrence ? item.occurrence : undefined
  const expectedRef = protonEventReference({ calendarId, id: eventId, recurrenceId: occurrence })
  if ((item.id !== undefined && item.id !== expectedRef) || item.skipped)
    throw new Error('Proton returned incomplete or mismatched calendar data.')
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
  const reminderRows = Array.isArray(item.reminders) ? item.reminders : []
  const reminders = reminderRows.flatMap((value) => {
    if (typeof value !== 'string') return []
    const [duration, method] = value.split(':')
    const parts = /^(?:(\d+)d|(?:(\d+)h)?(?:(\d+)m)?)$/u.exec(duration ?? '')
    const minutesBefore =
      parts && Number(parts[1] ?? 0) * 1440 + Number(parts[2] ?? 0) * 60 + Number(parts[3] ?? 0)
    if (!minutesBefore || !Number.isSafeInteger(minutesBefore)) return []
    return [
      { minutesBefore, method: method === 'email' ? ('email' as const) : ('device' as const) },
    ]
  })
  const organizer = typeof item.organizer === 'string' ? item.organizer : undefined
  const ownAddress = email?.toLowerCase()
  const ownAttendee =
    ownAddress &&
    Array.isArray(item.attendees) &&
    item.attendees
      .map(row)
      .find(({ email }) => typeof email === 'string' && email.toLowerCase() === ownAddress)
  const answer = ownAttendee ? ownAttendee.answer : undefined
  const response =
    answer === 'accepted'
      ? ('accept' as const)
      : answer === 'declined'
        ? ('decline' as const)
        : answer === 'tentative'
          ? ('tentative' as const)
          : undefined
  const invitation =
    organizer && organizer.toLowerCase() !== ownAddress && ownAttendee && !item.rrule && !occurrence
      ? { organizer, response }
      : undefined
  const common = {
    ...scope,
    calendarId,
    title: typeof item.title === 'string' ? item.title : '',
    time,
    status,
    attendees,
    ...(reminders.length === reminderRows.length ? { reminders } : {}),
    ...(invitation ? { invitation } : {}),
    ...(attendees.length ||
    (organizer && organizer.toLowerCase() !== ownAddress) ||
    (item.rrule && !occurrence) ||
    reminders.length !== reminderRows.length
      ? { writable: false }
      : {}),
    ...(typeof item.rrule === 'string' && item.rrule ? { recurrence: [item.rrule] } : {}),
  }
  const revision = createHash('sha256')
    .update(
      JSON.stringify({
        id: identity,
        ...common,
        organizer,
        reminders: reminderRows,
        attendees: item.attendees,
        storedId: item.stored_id,
        uid: item.uid,
        signature: item.signature,
        location: item.location,
        description: item.description,
      }),
    )
    .digest('hex')
  if (occurrence)
    return {
      ...common,
      id: identity,
      revision,
      seriesId: eventId,
      recurrenceId: occurrence,
      originalStart:
        occurrence.length === 10
          ? { kind: 'all-day', startDate: occurrence.slice(0, 10) }
          : {
              kind: 'timed',
              start: new Date(
                /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/u.test(occurrence) ? `${occurrence}Z` : occurrence,
              ).toISOString(),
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
