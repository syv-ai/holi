import type { CalendarResponse, ResourceScope } from '@holi/shared'
import type { CalendarEvent as SharedCalendarEvent } from '@holi/shared'
type EventInput = Pick<
  SharedCalendarEvent,
  'title' | 'time' | 'recurrence' | 'status' | 'attendees' | 'reminders'
>
import { ProviderSyncError } from '../../../main/plugin-api'
import { decodeEvent, protonCalendarReads, protonEventReference } from './calendar-read'

type Run = (args: string[], signal: AbortSignal, options?: { write?: boolean }) => Promise<unknown>
type Row = Record<string, unknown>

function rejected(
  code: 'invalid-input' | 'unsupported' | 'conflict' | 'uncertain' | 'permission-denied',
  message: string,
): never {
  throw new ProviderSyncError({ code, message })
}

function row(value: unknown): Row {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    rejected('uncertain', 'Invalid Proton calendar data.')
  return value as Row
}

function receipt(value: unknown, action: string, id: string) {
  const item = value as Row
  if (
    item?.action !== action ||
    item.kind !== 'event' ||
    item.count !== 1 ||
    item.dry_run !== false ||
    !Array.isArray(item.ids) ||
    item.ids.length !== 1 ||
    item.ids[0] !== id ||
    item.refused ||
    item.skipped
  )
    rejected('uncertain', 'Proton did not confirm the change. Check Proton before trying again.')
}

function matches(event: SharedCalendarEvent, requested: Partial<EventInput>) {
  if (requested.title !== undefined && requested.title !== event.title) return false
  const time = requested.time
  if (
    time?.kind === 'all-day' &&
    (event.time.kind !== 'all-day' ||
      time.startDate !== event.time.startDate ||
      time.endDate !== event.time.endDate)
  )
    return false
  if (
    time?.kind === 'timed' &&
    (event.time.kind !== 'timed' ||
      Date.parse(time.start) !== Date.parse(event.time.start) ||
      Date.parse(time.end) !== Date.parse(event.time.end))
  )
    return false
  const addresses = (values: EventInput['attendees']) =>
    values
      .map(({ address }) => address.toLowerCase())
      .sort()
      .join(',')
  if (requested.attendees && addresses(requested.attendees) !== addresses(event.attendees))
    return false
  const alarms = (values: EventInput['reminders']) =>
    values
      ?.map(({ minutesBefore, method }) => minutesBefore + ':' + method)
      .sort()
      .join(',')
  return (
    requested.reminders === undefined || alarms(requested.reminders) === alarms(event.reminders)
  )
}

function timeArgs(time: EventInput['time']) {
  if (time.kind === 'all-day') {
    const start = Date.parse(`${time.startDate}T00:00:00Z`)
    const end = Date.parse(`${time.endDate}T00:00:00Z`)
    if (
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      end <= start ||
      new Date(start).toISOString().slice(0, 10) !== time.startDate ||
      new Date(end).toISOString().slice(0, 10) !== time.endDate
    )
      rejected('invalid-input', 'Enter a valid all-day event range.')
    return [`--start=${time.startDate}`, '--all-day', `--duration=${(end - start) / 86400000}d`]
  }
  const start = Date.parse(time.start)
  const end = Date.parse(time.end)
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    end <= start ||
    start % 1000 !== 0 ||
    end % 1000 !== 0 ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/u.test(time.start) ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/u.test(time.end)
  )
    rejected('unsupported', 'Proton calendar writes require exact second-precision times.')
  return [
    `--start=${new Date(start).toISOString().replace('.000Z', 'Z')}`,
    `--end=${new Date(end).toISOString().replace('.000Z', 'Z')}`,
    `--zone=${time.timeZone}`,
  ]
}

function reminderArgs(reminders: EventInput['reminders'], present: boolean, update = false) {
  if (!present) return []
  if (!reminders?.length) return update ? ['--no-remind'] : []
  return reminders.map(({ minutesBefore, method }) => {
    if (
      !Number.isSafeInteger(minutesBefore) ||
      minutesBefore < 1 ||
      !['device', 'email'].includes(method)
    )
      rejected('unsupported', 'This Proton reminder cannot be represented.')
    return `--remind=${minutesBefore}m${method === 'email' ? ':email' : ''}`
  })
}

export function protonCalendarWrites(scope: ResourceScope, run: Run, email?: string) {
  const writable = async (calendarId: string, signal: AbortSignal) => {
    const result = await run(['settings', 'calendars', 'list', '--limit=0'], signal)
    const calendars = Array.isArray(result) ? result : row(result).calendars
    const calendar = Array.isArray(calendars)
      ? calendars.map(row).find((item) => item.id === calendarId)
      : undefined
    if (
      !calendar ||
      !(
        calendar.kind === 'personal' ||
        (calendar.kind === 'shared' && calendar.access === 'editor')
      )
    )
      rejected('permission-denied', 'This Proton calendar is not writable.')
  }
  const get = async (ref: string, signal: AbortSignal) =>
    row(await run(['events', 'get', '--zone=UTC', '--', ref], signal))
  const target = async (
    request: {
      calendarId: string
      eventId: string
      recurrenceId?: string
      expectedRevision?: string
    },
    signal: AbortSignal,
  ) => {
    await writable(request.calendarId, signal)
    const suffix = request.recurrenceId ? '\0' + request.recurrenceId : ''
    if (!request.expectedRevision || (suffix && !request.eventId.endsWith(suffix)))
      rejected('conflict', 'Reload the Proton event before changing it.')
    const id = suffix ? request.eventId.slice(0, -suffix.length) : request.eventId
    const ref = protonEventReference({
      calendarId: request.calendarId,
      id,
      recurrenceId: request.recurrenceId,
    })
    const event = decodeEvent(scope, await get(ref, signal), email)
    if (
      event.calendarId !== request.calendarId ||
      event.id !== request.eventId ||
      event.recurrenceId !== request.recurrenceId ||
      event.revision !== request.expectedRevision
    )
      rejected('conflict', 'This Proton event changed since it was opened.')
    if (event.recurrenceId) {
      const day =
        event.time.kind === 'all-day'
          ? event.time.startDate
          : new Date(event.time.start).toISOString().slice(0, 10)
      const to = new Date(Date.parse(day + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10)
      const reads = protonCalendarReads(scope, run, email)
      let cursor: string | undefined
      let found = false
      for (let page = 0; page < 10 && !found; page++) {
        const result = await reads.events(
          { calendarId: request.calendarId, from: day, to, cursor },
          signal,
        )
        if (!result.ok) throw new ProviderSyncError(result.error)
        found = result.value.items.some(
          (item) => item.id === event.id && item.revision === event.revision,
        )
        if (!result.value.nextCursor) break
        cursor = result.value.nextCursor
      }
      if (!found) rejected('conflict', 'This Proton occurrence no longer exists or has changed.')
    }
    return { event, ref }
  }
  const verifyReadback = async (
    ref: string,
    signal: AbortSignal,
    requested: Partial<EventInput>,
  ) => {
    try {
      const event = decodeEvent(scope, await get(ref, signal), email)
      if (protonEventReference(event) !== ref || !matches(event, requested))
        throw new Error('Mismatched event')
      return event
    } catch {
      return rejected(
        'uncertain',
        'Proton may have changed the event. Check Proton before trying again.',
      )
    }
  }
  const updateArgs = (event: Partial<EventInput>) => {
    const args: string[] = []
    if (event.title !== undefined) args.push(`--title=${event.title}`)
    if (event.time) {
      if (event.time.kind === 'timed') args.push('--all-day=false')
      args.push(...timeArgs(event.time))
    }
    if (event.recurrence !== undefined || event.status !== undefined)
      rejected('unsupported', 'This Proton event change is not supported.')
    if (event.reminders !== undefined) args.push(...reminderArgs(event.reminders, true, true))
    return args
  }
  return {
    createEvent: async (
      { calendarId, event }: { calendarId: string; event: EventInput },
      signal: AbortSignal,
    ) => {
      try {
        await writable(calendarId, signal)
        if (event.recurrence?.length)
          rejected('unsupported', 'Recurring Proton event creation is not supported.')
        const args = [
          'events',
          'create',
          `--calendar=${calendarId}`,
          `--title=${event.title}`,
          ...timeArgs(event.time),
          ...reminderArgs(event.reminders, event.reminders !== undefined),
        ]
        if (
          event.attendees.some(
            (person) => person.address.includes('\n') || person.address.includes('\0'),
          )
        )
          rejected('invalid-input', 'Invalid Proton invitee address.')
        args.push(...event.attendees.map((person) => `--attendee=${person.address}`))
        try {
          const answer = row(await run(args, signal, { write: true }))
          const id = Array.isArray(answer.ids) ? answer.ids[0] : undefined
          if (
            answer.action !== 'created' ||
            answer.kind !== 'event' ||
            answer.count !== 1 ||
            answer.dry_run !== false ||
            answer.skipped ||
            answer.refused ||
            !Array.isArray(answer.ids) ||
            answer.ids.length !== 1 ||
            typeof id !== 'string' ||
            !new RegExp(`^${calendarId}/[A-Za-z0-9_-]+={0,2}$`, 'u').test(id)
          )
            rejected(
              'uncertain',
              'Proton did not confirm the change. Check Proton before trying again.',
            )
          return await verifyReadback(id, signal, event)
        } catch {
          return rejected(
            'uncertain',
            'Proton may have created the event. Check Proton before trying again.',
          )
        }
      } catch (error) {
        throw error
      }
    },
    updateEvent: async (
      request: {
        calendarId: string
        eventId: string
        recurrenceId?: string
        expectedRevision?: string
        event: Partial<EventInput>
      },
      signal: AbortSignal,
    ) => {
      try {
        const current = await target(request, signal)
        const { event, ref } = current
        if (event.writable === false) rejected('unsupported', 'Edit this event in Proton Calendar.')
        const patch = { ...request.event }
        if (patch.status === event.status) delete patch.status
        if (JSON.stringify(patch.attendees) === JSON.stringify(event.attendees))
          delete patch.attendees
        if (patch.attendees) rejected('unsupported', 'Edit guests in Proton Calendar.')
        if (patch.title === event.title) delete patch.title
        if (JSON.stringify(patch.reminders) === JSON.stringify(event.reminders))
          delete patch.reminders
        if (
          patch.time?.kind === 'timed' &&
          event.time.kind === 'timed' &&
          Date.parse(patch.time.start) === Date.parse(event.time.start) &&
          Date.parse(patch.time.end) === Date.parse(event.time.end) &&
          patch.time.timeZone === event.time.timeZone
        )
          delete patch.time
        if (JSON.stringify(patch.time) === JSON.stringify(event.time)) delete patch.time
        if (patch.time && event.recurrenceId && patch.time.kind !== event.time.kind)
          rejected('unsupported', 'Change the time type of a recurring event in Proton Calendar.')
        const args = updateArgs(patch)
        if (!args.length) return event
        let targetRef = ref
        if (patch.time?.kind === 'timed' && event.originalStart?.kind === 'timed')
          targetRef = ref.split('@')[0] + '@' + event.originalStart.start.replace('.000Z', 'Z')
        if (patch.time?.kind !== 'timed') args.push('--zone=UTC')
        try {
          receipt(
            await run(['events', 'update', ...args, '--', targetRef], signal, { write: true }),
            'updated',
            targetRef,
          )
        } catch {
          return rejected(
            'uncertain',
            'Proton may have changed the event. Check Proton before trying again.',
          )
        }
        return await verifyReadback(ref, signal, patch)
      } catch (error) {
        throw error
      }
    },
    deleteEvent: async (
      request: {
        calendarId: string
        eventId: string
        recurrenceId?: string
        expectedRevision?: string
      },
      signal: AbortSignal,
    ) => {
      const current = await target(request, signal)
      if (current.event.writable === false)
        rejected('unsupported', 'Delete this event in Proton Calendar.')
      try {
        receipt(
          await run(['events', 'delete', '--zone=UTC', '--', current.ref], signal, { write: true }),
          'deleted',
          current.ref,
        )
      } catch {
        return rejected(
          'uncertain',
          'Proton may have deleted the event. Check Proton before trying again.',
        )
      }
    },
    respondEvent: async (
      request: {
        calendarId: string
        eventId: string
        recurrenceId?: string
        expectedRevision?: string
        response: CalendarResponse
      },
      signal: AbortSignal,
    ) => {
      const { event, ref } = await target(request, signal)
      if (
        !event.invitation ||
        request.recurrenceId ||
        !['accept', 'tentative', 'decline'].includes(request.response)
      )
        rejected('unsupported', 'This Proton invitation cannot be answered here.')
      try {
        receipt(
          await run(
            ['events', 'respond', '--zone=UTC', `--answer=${request.response}`, '--', ref],
            signal,
            {
              write: true,
            },
          ),
          'responded',
          ref,
        )
      } catch {
        return rejected(
          'uncertain',
          'Proton may have recorded the response. Check Proton before trying again.',
        )
      }
    },
  }
}
