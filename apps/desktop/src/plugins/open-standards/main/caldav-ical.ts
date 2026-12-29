import { TZDate } from '@date-fns/tz'
import { getVtimezoneComponent } from '@touch4it/ical-timezones'
import ICAL from 'ical.js'
import type { CalendarEvent } from '@holi/shared'
import type { ProviderRequest } from '@holi/shared'

type EventInput = ProviderRequest<'calendar', 'createEvent'>['event']
type Base = Pick<CalendarEvent, 'vault' | 'account' | 'provider' | 'calendarId' | 'id' | 'revision'>

const MAX_OCCURRENCES = 100000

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

function zoneOf(component: ICAL.Component, name = 'dtstart') {
  return String(component.getFirstProperty(name)?.getParameter('tzid') ?? '')
}

function instant(value: ICAL.Time, zone: string) {
  if (!zone || value.zone !== ICAL.Timezone.localTimezone) return value.toJSDate().toISOString()
  return new Date(
    +new TZDate(
      value.year,
      value.month - 1,
      value.day,
      value.hour,
      value.minute,
      value.second,
      zone,
    ),
  ).toISOString()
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
          startDate: event.startDate.toString(),
          endDate: event.endDate.toString(),
        }
      : {
          kind: 'timed' as const,
          start: instant(event.startDate, zoneOf(component)),
          end: instant(event.endDate, zoneOf(component, 'dtend') || zoneOf(component)),
          timeZone:
            zoneOf(component) ||
            (event.startDate.zone === ICAL.Timezone.utcTimezone ? 'UTC' : 'floating'),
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
          start: instant(recurrenceId, zoneOf(component, 'recurrence-id')),
          timeZone: zoneOf(component, 'recurrence-id') || recurrenceId.zone.tzid,
        },
  }
}

function isoTime(value: string, zone: string) {
  const date = new Date(value)
  if (!Number.isFinite(+date)) fail()
  if (zone === 'UTC' || zone === 'floating') return ICAL.Time.fromJSDate(date, zone === 'UTC')
  const local = new TZDate(+date, zone)
  if (!Number.isFinite(+local)) fail()
  return ICAL.Time.fromString(local.toISOString().slice(0, 19), null)
}

function setZone(component: ICAL.Component, name: string, zone: string) {
  if (zone && zone !== 'floating' && zone !== 'UTC')
    component.getFirstProperty(name)?.setParameter('tzid', zone)
}

function instanceEnd(event: ICAL.Event, start: ICAL.Time) {
  const end = start.clone()
  if (start.isDate || !event.component.hasProperty('dtend')) {
    end.addDuration(event.duration)
    return end
  }
  const zone = zoneOf(event.component)
  const elapsed =
    Date.parse(instant(event.endDate, zoneOf(event.component, 'dtend') || zone)) -
    Date.parse(instant(event.startDate, zone))
  const date = new Date(Date.parse(instant(start, zone)) + elapsed)
  if (start.zone !== ICAL.Timezone.localTimezone)
    return ICAL.Time.fromJSDate(date, true).convertToZone(start.zone)
  return isoTime(date.toISOString(), zone || 'floating')
}

function boundary(date: string) {
  return Date.parse(date.length === 10 ? date + 'T00:00:00' : date)
}

function applyInput(component: ICAL.Component, input: Partial<EventInput>): void {
  if (input.attendees?.length) fail()
  const event = new ICAL.Event(component)
  if (input.title !== undefined) event.summary = input.title
  if (input.time) {
    component.removeAllProperties('duration')
    if (input.time.kind === 'all-day') {
      if (input.time.endDate <= input.time.startDate) fail()
      event.startDate = ICAL.Time.fromString(input.time.startDate, null)
      event.endDate = ICAL.Time.fromString(input.time.endDate, null)
    } else {
      if (!(Date.parse(input.time.start) < Date.parse(input.time.end))) fail()
      event.startDate = isoTime(input.time.start, input.time.timeZone)
      event.endDate = isoTime(input.time.end, input.time.timeZone)
      setZone(component, 'dtstart', input.time.timeZone)
      setZone(component, 'dtend', input.time.timeZone)
    }
  }
  if (input.recurrence !== undefined) {
    component.removeAllProperties('rrule')
    for (const rule of input.recurrence) {
      if (/[\r\n]/.test(rule)) fail()
      const property = ICAL.Property.fromString('RRULE:' + rule.replace(/^RRULE:/i, ''))
      component.addProperty(property)
    }
  }
  if (input.status !== undefined)
    component.updatePropertyWithValue('status', input.status.toUpperCase())
}

function serialize(root: ICAL.Component): string {
  const defined = new Set(
    root.getAllSubcomponents('vtimezone').map((c) => String(c.getFirstPropertyValue('tzid'))),
  )
  for (const event of root.getAllSubcomponents('vevent')) {
    for (const property of event.getAllProperties()) {
      const zone = String(property.getParameter('tzid') ?? '')
      if (!zone || defined.has(zone)) continue
      const text = getVtimezoneComponent(zone)
      if (!text) fail()
      const definition = new ICAL.Component(ICAL.parse(text))
      definition.updatePropertyWithValue('tzid', zone)
      root.addSubcomponent(definition)
      defined.add(zone)
    }
  }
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
    component.addPropertyWithValue('dtstamp', ICAL.Time.fromJSDate(new Date(), true))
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
    if (components.some((e) => e.getFirstProperty('recurrence-id')?.getParameter('range'))) fail()
    if (components.some((e) => e.hasProperty('organizer') || e.hasProperty('attendee'))) fail()
    if (!recurrenceId) {
      if (patch === null) fail()
      applyInput(master, patch)
      return serialize(root)
    }
    const exception = components.find((component) => {
      const value = component.getFirstPropertyValue('recurrence-id') as ICAL.Time | null
      return value?.toString() === recurrenceId
    })
    const zone = zoneOf(master)
    const event = new ICAL.Event(master)
    const iterator = event.iterator()
    let original: ICAL.Time | undefined
    for (let i = 0; i < MAX_OCCURRENCES; i++) {
      const next = iterator.next()
      if (!next || next.toString() > recurrenceId) break
      if (next.toString() === recurrenceId) {
        original = next
        break
      }
    }
    if (!original) fail()
    if (patch === null) {
      const rule = new ICAL.Property('exdate')
      rule.setValue(original)
      if (zone) rule.setParameter('tzid', zone)
      master.addProperty(rule)
      if (exception) root.removeSubcomponent(exception)
      return serialize(root)
    }
    const target = exception ?? new ICAL.Component(structuredClone(master.toJSON()))
    if (!exception) {
      for (const field of ['rrule', 'rdate', 'exdate', 'exrule']) target.removeAllProperties(field)
      const instance = new ICAL.Event(target)
      instance.recurrenceId = original.clone()
      instance.startDate = original.clone()
      const end = instanceEnd(event, original)
      instance.endDate = end
      for (const field of ['dtstart', 'dtend', 'recurrence-id']) setZone(target, field, zone)
      root.addSubcomponent(target)
    }
    if (patch.recurrence) fail()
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
    return eventFrom(selected, base, recurrenceId ? base.id : undefined)
  } catch {
    return fail()
  }
}

export function occurrences(ics: string, base: Base, from: string, to: string): CalendarEvent[] {
  try {
    const root = calendar(ics)
    const components = root.getAllSubcomponents('vevent')
    const masterComponent = components.find((component) => !component.hasProperty('recurrence-id'))
    if (!components.length) return []
    if (!masterComponent) fail()
    const master = new ICAL.Event(masterComponent)
    const start = boundary(from),
      finish = boundary(to)
    if (!(start < finish)) fail()
    const result: CalendarEvent[] = []
    const add = (event: CalendarEvent) => {
      const t = event.time
      const a = boundary(t.kind === 'all-day' ? t.startDate : t.start)
      const b = boundary(t.kind === 'all-day' ? t.endDate : t.end)
      if (event.status !== 'cancelled' && a < finish && (b > start || (b === a && a >= start)))
        result.push(event)
    }
    if (!master.isRecurring()) {
      add(eventFrom(masterComponent, base))
      return result
    }
    const exceptions = new Set<string>()
    let advance = 0
    for (const component of components) {
      const key = component.getFirstPropertyValue('recurrence-id')
      if (!key) continue
      exceptions.add(String(key))
      if (component.getFirstProperty('recurrence-id')?.getParameter('range')) {
        const range = new ICAL.Event(component)
        advance = Math.max(
          advance,
          range.recurrenceId.subtractDate(range.startDate).toSeconds() * 1000 + 86400000,
        )
      }
      if (component.getFirstPropertyValue('status') !== 'CANCELLED')
        add(eventFrom(component, base, base.id))
    }
    const iterator = master.iterator()
    const zone = zoneOf(masterComponent)
    const template = eventFrom(masterComponent, base)

    for (let count = 0; count < MAX_OCCURRENCES; count++) {
      const occurrence = iterator.next()
      if (!occurrence) return result
      const key = occurrence.toString()
      const a = occurrence.isDate ? key : instant(occurrence, zone)
      if (boundary(a) >= finish + advance) return result
      if (exceptions.has(key)) continue
      const details = advance ? master.getOccurrenceDetails(occurrence) : undefined
      const item = details?.item ?? master
      const effective = details?.startDate ?? occurrence
      const current = item === master ? template : eventFrom(item.component, base)
      const currentZone = zoneOf(item.component)
      const end = instanceEnd(item, effective)
      const timeZone = template.time.kind === 'timed' ? template.time.timeZone : 'UTC'
      add({
        ...current,
        seriesId: base.id,
        recurrenceId: key,
        originalStart: occurrence.isDate
          ? { kind: 'all-day', startDate: key }
          : { kind: 'timed', start: a, timeZone },
        time: occurrence.isDate
          ? { kind: 'all-day', startDate: effective.toString(), endDate: end.toString() }
          : {
              kind: 'timed',
              start: instant(effective, currentZone),
              end: instant(end, currentZone),
              timeZone: current.time.kind === 'timed' ? current.time.timeZone : timeZone,
            },
      })
    }
    fail()
  } catch {
    return fail()
  }
}
