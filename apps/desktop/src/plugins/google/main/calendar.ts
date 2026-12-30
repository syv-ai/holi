import { fenceUntrusted } from '@holi/shared'
import type { GoogleApi } from './api'
import { fetchEventColors } from './event-colors'
import { conferenceUrlIn } from '../shared/meeting-links'

export const BASE = 'https://www.googleapis.com/calendar/v3'

export type RsvpStatus = 'needsAction' | 'tentative' | 'accepted' | 'declined'

type EventKind = 'default' | 'outOfOffice' | 'focusTime' | 'birthday' | 'fromGmail'

export interface CalendarEvent {
  id: string
  title: string
  start: string
  end: string
  allDay: boolean
  location?: string
  htmlLink: string
  calendarId: string
  calendarName: string
  mine: boolean
  color: string | null
  meetLink?: string
  myResponse: RsvpStatus | null
  kind: EventKind
  busy: boolean
  description: string | null
  attendeeCount: number
  organizer: string | null
  organizerEmail: string | null
  canRespond?: boolean
  conferenceUrl: string | null
  recurring: boolean
  calendarTimeZone?: string
  startTimeZone?: string
  defaultReminders?: CalendarReminder[]
  reminders?: { useDefault?: boolean; overrides?: CalendarReminder[] }
}

export interface CalendarReminder {
  method: 'popup' | 'email'
  minutes: number
}

export interface RawEvent {
  kind?: string
  id?: string
  summary?: string
  status?: string
  htmlLink?: string
  location?: string
  hangoutLink?: string
  description?: string
  eventType?: string
  transparency?: string
  colorId?: string
  recurringEventId?: string
  organizer?: { displayName?: string; email?: string; self?: boolean }
  iCalUID?: string
  etag?: string
  sequence?: number
  recurrence?: string[]
  originalStartTime?: RawEvent['start']
  conferenceData?: { entryPoints?: { entryPointType?: string; uri?: string }[] }
  start?: { date?: string; dateTime?: string; timeZone?: string }
  reminders?: { useDefault?: boolean; overrides?: CalendarReminder[] }
  end?: RawEvent['start']
  endTimeUnspecified?: boolean
  attendeesOmitted?: boolean
  attendees?: {
    self?: boolean
    responseStatus?: string
    email?: string
    displayName?: string
    resource?: boolean
  }[]
}

export interface CalendarListEntry {
  kind?: string
  id: string
  summary: string
  summaryOverride?: string
  primary?: boolean
  selected?: boolean
  hidden?: boolean
  deleted?: boolean
  accessRole?: string
  backgroundColor?: string
  timeZone?: string
  defaultReminders?: CalendarReminder[]
}

export interface CalendarChoice {
  id: string
  name: string
  mine: boolean
  color: string | null
  enabled: boolean
  primary: boolean
  timeZone?: string
  defaultReminders?: CalendarReminder[]
}

export type CalendarOverrides = Record<string, boolean>

async function listCalendars(api: GoogleApi): Promise<CalendarListEntry[]> {
  const items = await api.getAll<CalendarListEntry>(
    `${BASE}/users/me/calendarList`,
    { minAccessRole: 'reader', showDeleted: 'false', showHidden: 'true' },
    (page) => page.items ?? [],
    100,
    true,
  )
  return items.filter((c) => c.deleted !== true)
}

function isMine(calendar: CalendarListEntry): boolean {
  return calendar.primary === true || calendar.accessRole === 'owner'
}

export function calendarIsEnabledForLegacyMail(
  calendar: CalendarListEntry,
  overrides: CalendarOverrides,
): boolean {
  return providerCalendarVisible(calendar) && agendaCalendarEnabled(calendar, overrides)
}

function providerCalendarVisible(calendar: CalendarListEntry): boolean {
  return calendar.hidden !== true && calendar.selected !== false
}

export function agendaCalendarEnabled(
  calendar: CalendarListEntry,
  overrides: CalendarOverrides,
): boolean {
  return (
    calendar.deleted !== true &&
    calendar.accessRole !== 'freeBusyReader' &&
    (overrides[calendar.id] ?? (providerCalendarVisible(calendar) && isMine(calendar)))
  )
}

export async function resolveCalendars(
  api: GoogleApi,
  overrides: CalendarOverrides,
): Promise<CalendarChoice[]> {
  const calendars = await listCalendars(api)
  return calendars.map((calendar) => ({
    id: calendar.id,
    name: calendar.summaryOverride ?? calendar.summary,
    mine: isMine(calendar),
    color: calendar.backgroundColor ?? null,
    enabled: agendaCalendarEnabled(calendar, overrides),
    primary: calendar.primary === true,
    ...(calendar.timeZone !== undefined ? { timeZone: calendar.timeZone } : {}),
    ...(calendar.defaultReminders !== undefined
      ? { defaultReminders: calendar.defaultReminders }
      : {}),
  }))
}

export interface AgendaWindow {
  timeMin: string
  timeMax: string
}

export async function listAgenda(
  api: GoogleApi,
  window: AgendaWindow,
  options: { overrides?: CalendarOverrides; includeDeclined?: boolean } = {},
): Promise<CalendarEvent[]> {
  const calendars = (await resolveCalendars(api, options.overrides ?? {})).filter((c) => c.enabled)

  const [palette, perCalendar] = await Promise.all([
    fetchEventColors(api),
    Promise.all(
      calendars.map(async (calendar) => {
        const raw = await api.getAll<RawEvent>(
          `${BASE}/calendars/${encodeURIComponent(calendar.id)}/events`,
          {
            timeMin: window.timeMin,
            timeMax: window.timeMax,
            singleEvents: 'true',
            orderBy: 'startTime',
            maxResults: '250',
          },
          (page) => page.items ?? [],
          100,
          true,
        )
        return {
          calendar,
          raw: raw.filter((event) => isAgendaEventVisible(event, options.includeDeclined ?? true)),
        }
      }),
    ),
  ])

  return perCalendar
    .flatMap(({ calendar, raw }) => raw.map((event) => toCalendarEvent(event, calendar, palette)))
    .sort(byStart)
}

export function isAgendaEventVisible(event: RawEvent, includeDeclined = false): boolean {
  if (event.status === 'cancelled') return false
  if (event.eventType === 'workingLocation') return false
  return (
    includeDeclined ||
    event.attendees?.some((a) => a.self === true && a.responseStatus === 'declined') !== true
  )
}

const RSVP_STATUSES: readonly RsvpStatus[] = ['needsAction', 'tentative', 'accepted', 'declined']
const EVENT_KINDS: readonly EventKind[] = [
  'default',
  'outOfOffice',
  'focusTime',
  'birthday',
  'fromGmail',
]

function asKind(eventType: string | undefined): EventKind {
  return EVENT_KINDS.find((k) => k === eventType) ?? 'default'
}

export function asRsvp(status: string | undefined): RsvpStatus | null {
  return RSVP_STATUSES.find((s) => s === status) ?? null
}

export function structuredConference(event: RawEvent): string | undefined {
  return (
    event.conferenceData?.entryPoints?.find((e) => e.entryPointType === 'video')?.uri ??
    event.hangoutLink
  )
}

function conferenceUrlOf(event: RawEvent): string | null {
  return (
    structuredConference(event) ??
    conferenceUrlIn(event.description) ??
    conferenceUrlIn(event.location)
  )
}

function toCalendarEvent(
  event: RawEvent,
  calendar: CalendarChoice,
  palette: Record<string, string>,
): CalendarEvent {
  const allDay = event.start?.date !== undefined
  const attendees = event.attendees ?? []
  const organizer = event.organizer?.displayName ?? event.organizer?.email ?? null
  return {
    id: event.id ?? '',
    title: event.summary?.trim() || '(no title)',
    start: event.start?.dateTime ?? event.start?.date ?? '',
    end: event.end?.dateTime ?? event.end?.date ?? '',
    allDay,
    location: event.location,
    htmlLink: event.htmlLink ?? '',
    calendarId: calendar.id,
    calendarName: calendar.name,
    mine: calendar.mine,
    color: (event.colorId !== undefined ? palette[event.colorId] : undefined) ?? calendar.color,
    meetLink: event.hangoutLink,
    myResponse: asRsvp(attendees.find((a) => a.self === true)?.responseStatus),
    kind: asKind(event.eventType),
    busy: event.transparency !== 'transparent',
    description: event.description ?? null,
    attendeeCount: attendees.filter((a) => a.resource !== true).length,
    organizer,
    organizerEmail: event.organizer?.email ?? null,
    ...(calendar.mine && event.organizer?.self !== true && attendees.some((a) => a.self === true)
      ? { canRespond: true }
      : {}),
    conferenceUrl: conferenceUrlOf(event),
    recurring: event.recurringEventId !== undefined,
    ...(calendar.timeZone !== undefined ? { calendarTimeZone: calendar.timeZone } : {}),
    ...(event.start?.timeZone !== undefined ? { startTimeZone: event.start.timeZone } : {}),
    ...(calendar.defaultReminders !== undefined
      ? { defaultReminders: calendar.defaultReminders }
      : {}),
    ...(event.reminders !== undefined ? { reminders: event.reminders } : {}),
  }
}

function byStart(a: CalendarEvent, b: CalendarEvent): number {
  if (a.allDay !== b.allDay) {
    const sameDay = a.start.slice(0, 10) === b.start.slice(0, 10)
    if (sameDay) return a.allDay ? -1 : 1
  }
  const ta = a.allDay ? Date.parse(`${a.start}T00:00:00`) : Date.parse(a.start)
  const tb = b.allDay ? Date.parse(`${b.start}T00:00:00`) : Date.parse(b.start)
  return ta - tb || a.title.localeCompare(b.title)
}

export const PRIMARY_EVENTS = `${BASE}/calendars/primary/events`

const NO_MAIL = 'sendUpdates=none'

export interface NewEvent {
  title: string
  start: string
  end: string
  allDay?: boolean
  location?: string
  description?: string
}

export interface EventPatch {
  title?: string
  start?: string
  end?: string
  allDay?: boolean
  description?: string
}

function endpoint(value: string, allDay: boolean): Record<string, string> {
  if (allDay) return { date: value }
  return {
    dateTime: value,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  }
}

interface RawAttendees {
  attendees?: unknown[]
  summary?: string
}

const eventName = (id: string, summary: string | undefined): string =>
  summary === undefined || summary === ''
    ? `Event ${id}`
    : `Event ${id} (${fenceUntrusted(summary, 'calendar')})`

async function assertNobodyIsInvited(api: GoogleApi, eventId: string): Promise<void> {
  const event = await api.get<RawAttendees>(`${PRIMARY_EVENTS}/${encodeURIComponent(eventId)}`)
  if (Array.isArray(event.attendees) && event.attendees.length > 0) {
    throw new Error(
      `${eventName(eventId, event.summary)} has attendees, so changing it would email them. ` +
        'Holi does not support changing or deleting events with attendees because it could notify them.',
    )
  }
}

export async function createEvent(api: GoogleApi, event: NewEvent): Promise<{ id: string | null }> {
  const created = await api.postJson<{ id?: string }>(`${PRIMARY_EVENTS}?${NO_MAIL}`, {
    summary: event.title,
    start: endpoint(event.start, event.allDay === true),
    end: endpoint(event.end, event.allDay === true),
    ...(event.location === undefined ? {} : { location: event.location }),
    ...(event.description === undefined ? {} : { description: event.description }),
  })
  return { id: created?.id ?? null }
}

export async function updateEvent(api: GoogleApi, id: string, patch: EventPatch): Promise<void> {
  await assertNobodyIsInvited(api, id)
  await api.patch(`${PRIMARY_EVENTS}/${encodeURIComponent(id)}?${NO_MAIL}`, {
    ...(patch.title === undefined ? {} : { summary: patch.title }),
    ...(patch.start === undefined ? {} : { start: endpoint(patch.start, patch.allDay === true) }),
    ...(patch.end === undefined ? {} : { end: endpoint(patch.end, patch.allDay === true) }),
    ...(patch.description === undefined ? {} : { description: patch.description }),
  })
}

export async function deleteEvent(api: GoogleApi, id: string): Promise<void> {
  await assertNobodyIsInvited(api, id)
  await api.del(`${PRIMARY_EVENTS}/${encodeURIComponent(id)}?${NO_MAIL}`)
}

export type InviteAnswer = 'accepted' | 'declined' | 'tentative'

interface RawInvite {
  etag?: string
  summary?: string
  organizer?: { self?: boolean }
  attendees?: Record<string, unknown>[]
}

export async function readInvite(
  api: GoogleApi,
  id: string,
  calendarId = 'primary',
): Promise<RawInvite> {
  const url = `${BASE}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(id)}`
  return api.get<RawInvite>(url)
}

export async function respondToEvent(
  api: GoogleApi,
  id: string,
  answer: InviteAnswer,
  comment?: string,
  calendarId = 'primary',
  checkEvent?: (event: RawInvite) => void,
): Promise<void> {
  const url = `${BASE}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(id)}`
  const event = await readInvite(api, id, calendarId)
  checkEvent?.(event)
  if (event.organizer?.self === true) {
    throw new Error(
      `${eventName(id, event.summary)} is one the user organises, so there is no invitation ` +
        'to answer; Holi cannot change an event the user organizes through this invitation action.',
    )
  }
  const self = (event.attendees ?? []).find((a) => a.self === true)
  if (self === undefined) {
    throw new Error(
      `${eventName(id, event.summary)} does not list the user as a guest, so there is ` +
        'no invitation to answer.',
    )
  }
  if (!event.etag) throw new Error('The invitation has no revision to protect its response.')
  await api.patch(
    `${url}?sendUpdates=all`,
    {
      attendeesOmitted: true,
      attendees: [
        { ...self, responseStatus: answer, ...(comment === undefined ? {} : { comment }) },
      ],
    },
    { ifMatch: event.etag },
  )
}
