import ICAL from 'ical.js'
import type { CalendarEvent } from '@holi/shared'
import type { ProviderRequest } from '@holi/shared'

type EventInput = ProviderRequest<'calendar', 'createEvent'>['event']
type Base = Pick<CalendarEvent, 'vault' | 'account' | 'provider' | 'calendarId' | 'id' | 'revision'>

const MAX_OCCURRENCES = 1000

function fail(): never {
  throw new Error('Invalid or unsupported calendar event')
}

function calendar(ics: string): ICAL.Component {
  try {
    const parsed = new ICAL.Component(ICAL.parse(ics))
    if (parsed.name !== 'vcalendar') fail()
    return parsed
  } catch {
    return fail()
  }
}

function timeValue(value: ICAL.Time, allDay: boolean): string {
  return allDay ? value.toString() : value.toJSDate().toISOString()
}

function eventFrom(component: ICAL.Component, base: Base, series?: string): CalendarEvent {
  const event = new ICAL.Event(component)
  const allDay = event.startDate.isDate
  const recurrence = component
    .getAllProperties('rrule')
    .map((property) => String(property.getFirstValue()))
  const attendees = component.getAllProperties('attendee').map((property) => {
    const address = String(property.getFirstValue()).replace(/^mailto:/i, '')
    const name = property.getParameter('cn')
    return name ? { address, name: String(name) } : { address }
  })
  const common = {
    ...base,
    title: event.summary ?? '',
    time: allDay
      ? {
          kind: 'all-day' as const,
          startDate: timeValue(event.startDate, true),
          endDate: timeValue(event.endDate, true),
        }
      : {
          kind: 'timed' as const,
          start: timeValue(event.startDate, false),
          end: timeValue(event.endDate, false),
          timeZone: event.startDate.zone?.tzid ?? 'UTC',
        },
    recurrence: recurrence.length ? recurrence : undefined,
    status:
      ((component.getFirstPropertyValue('status') as string | null)?.toLowerCase() as
        CalendarEvent['status'] | undefined) ?? 'confirmed',
    attendees,
  }
  const recurrenceId = component.getFirstPropertyValue('recurrence-id') as ICAL.Time | null
  if (!recurrenceId || !series) return common
  return {
    ...common,
    seriesId: series,
    recurrenceId: recurrenceId.toString(),
    originalStart: recurrenceId.isDate
      ? { kind: 'all-day', startDate: recurrenceId.toString() }
      : {
          kind: 'timed',
          start: recurrenceId.toJSDate().toISOString(),
          timeZone: recurrenceId.zone?.tzid ?? 'UTC',
        },
  }
}

function isoTime(value: string, zone?: string): ICAL.Time {
  const time = ICAL.Time.fromJSDate(new Date(value), false)
  if (zone) {
    try {
      time.zone = ICAL.TimezoneService.get(zone) ?? ICAL.Timezone.utcTimezone
    } catch {
      fail()
    }
  }
  return time
}

function applyInput(component: ICAL.Component, input: Partial<EventInput>): void {
  if (input.attendees?.length) fail()
  const event = new ICAL.Event(component)
  if (input.title !== undefined) event.summary = input.title
  if (input.time) {
    if (input.time.kind === 'all-day') {
      event.startDate = ICAL.Time.fromString(input.time.startDate, null)
      event.endDate = ICAL.Time.fromString(input.time.endDate, null)
    } else {
      event.startDate = isoTime(input.time.start, input.time.timeZone)
      event.endDate = isoTime(input.time.end, input.time.timeZone)
    }
  }
  if (input.recurrence !== undefined) {
    component.removeAllProperties('rrule')
    for (const rule of input.recurrence) {
      const property = ICAL.Property.fromString(`RRULE:${rule}`)
      component.addProperty(property)
    }
  }
  if (input.status !== undefined)
    component.updatePropertyWithValue('status', input.status.toUpperCase())
  if (input.attendees !== undefined) {
    component.removeAllProperties('attendee')
    for (const attendee of input.attendees) {
      const property = new ICAL.Property('attendee')
      property.setValue(`mailto:${attendee.address}`)
      if (attendee.name) property.setParameter('cn', attendee.name)
      component.addProperty(property)
    }
  }
}

function serialize(root: ICAL.Component): string {
  return root.toString()
}

export function createIcs(uid: string, event: EventInput): string {
  try {
    const root = new ICAL.Component(['vcalendar', [], []])
    root.addPropertyWithValue('version', '2.0')
    root.addPropertyWithValue('prodid', '-//Holi//CalDAV//EN')
    const component = new ICAL.Component(['vevent', [], []])
    root.addSubcomponent(component)
    component.addPropertyWithValue('uid', uid)
    component.addPropertyWithValue('dtstamp', ICAL.Time.now())
    applyInput(component, event)
    return serialize(root)
  } catch {
    return fail()
  }
}

export function changeIcs(
  ics: string,
  recurrenceId: string | undefined,
  patch: Partial<EventInput> | null,
): string {
  try {
    const root = calendar(ics)
    const components = root.getAllSubcomponents('vevent')
    const master = components.find((component) => !component.hasProperty('recurrence-id'))
    if (!master) fail()
    const uid = String(master.getFirstPropertyValue('uid'))
    if (!recurrenceId) {
      if (patch === null) fail()
      applyInput(master, patch)
      return serialize(root)
    }
    const exception = components.find((component) => {
      const value = component.getFirstPropertyValue('recurrence-id') as ICAL.Time | null
      return value?.toString() === recurrenceId
    })
    if (patch === null) {
      const rule = new ICAL.Property('exdate')
      rule.setValue(ICAL.Time.fromString(recurrenceId, null))
      master.addProperty(rule)
      if (exception) root.removeSubcomponent(exception)
      return serialize(root)
    }
    const target = exception ?? new ICAL.Component(['vevent', [], []])
    if (!exception) {
      target.addPropertyWithValue('uid', uid)
      target.addPropertyWithValue('recurrence-id', ICAL.Time.fromString(recurrenceId, null))
      target.addPropertyWithValue('dtstamp', ICAL.Time.now())
      root.addSubcomponent(target)
    }
    applyInput(target, patch)
    return serialize(root)
  } catch {
    return fail()
  }
}

export function readEvent(ics: string, base: Base, recurrenceId?: string): CalendarEvent {
  try {
    const root = calendar(ics)
    const components = root.getAllSubcomponents('vevent')
    const selected = recurrenceId
      ? components.find((component) => {
          const value = component.getFirstPropertyValue('recurrence-id') as ICAL.Time | null
          return value?.toString() === recurrenceId
        })
      : components.find((component) => !component.hasProperty('recurrence-id'))
    if (!selected) fail()
    const uid = String(selected.getFirstPropertyValue('uid') ?? base.id)
    const master = components.find((component) => !component.hasProperty('recurrence-id'))
    return eventFrom(
      selected,
      { ...base, id: uid },
      recurrenceId ? String(master?.getFirstPropertyValue('uid') ?? uid) : undefined,
    )
  } catch {
    return fail()
  }
}

export function occurrences(ics: string, base: Base, from: string, to: string): CalendarEvent[] {
  try {
    const root = calendar(ics)
    const components = root.getAllSubcomponents('vevent')
    const masterComponent = components.find((component) => !component.hasProperty('recurrence-id'))
    if (!masterComponent) fail()
    const master = new ICAL.Event(masterComponent)
    const start = isoTime(from)
    const finish = isoTime(to)
    const result: CalendarEvent[] = []
    if (!master.isRecurring()) {
      const one = eventFrom(masterComponent, base)
      if (
        one.time.kind === 'all-day'
          ? one.time.startDate < to.slice(0, 10) && one.time.endDate > from.slice(0, 10)
          : one.time.start < to && one.time.end > from
      )
        result.push(one)
      return result
    }
    const iterator = master.iterator()
    for (let count = 0; count < MAX_OCCURRENCES; count++) {
      const occurrence = iterator.next()
      if (!occurrence || occurrence.compare(finish) >= 0) break
      if (occurrence.compare(start) < 0) continue
      const details = master.getOccurrenceDetails(occurrence)
      const key = occurrence.toString()
      if (
        masterComponent
          .getAllProperties('exdate')
          .some((property) =>
            property.getValues().some((value) => (value as ICAL.Time).toString() === key),
          )
      )
        continue
      const exception = components.find((component) => {
        const value = component.getFirstPropertyValue('recurrence-id') as ICAL.Time | null
        return value?.toString() === key
      })
      const source = exception ?? details.item.component
      const generated = eventFrom(source, {
        ...base,
        id: String(masterComponent.getFirstPropertyValue('uid')),
      })
      generated.seriesId = String(masterComponent.getFirstPropertyValue('uid'))
      generated.recurrenceId = key
      generated.originalStart = occurrence.isDate
        ? { kind: 'all-day', startDate: key }
        : {
            kind: 'timed',
            start: occurrence.toJSDate().toISOString(),
            timeZone: occurrence.zone?.tzid ?? 'UTC',
          }
      if (generated.time.kind === 'all-day') {
        const duration = master.endDate.subtractDate(master.startDate).days
        const endDate = occurrence.clone()
        endDate.day += duration
        generated.time.startDate = occurrence.toString()
        generated.time.endDate = endDate.toString()
      } else {
        const duration = master.endDate.toUnixTime() - master.startDate.toUnixTime()
        const endDate = details.startDate.clone()
        endDate.second += duration
        generated.time.start = details.startDate.toJSDate().toISOString()
        generated.time.end = endDate.toJSDate().toISOString()
        generated.time.timeZone = details.startDate.zone?.tzid ?? 'UTC'
      }
      if (
        generated.time.kind === 'all-day'
          ? generated.time.startDate < to.slice(0, 10) && generated.time.endDate > from.slice(0, 10)
          : generated.time.start < to && generated.time.end > from
      )
        result.push(generated)
    }
    return result
  } catch {
    return fail()
  }
}
