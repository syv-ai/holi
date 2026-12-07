import type { GoogleApi } from './api'
import {
  agendaCalendarEnabled,
  BASE,
  type CalendarOverrides,
  type CalendarListEntry,
  type RawEvent,
} from './calendar'
import type { MailAddress } from './gmail-headers'
import { parseAddresses } from './gmail-headers'
import { GMAIL_BASE, isGmailMessageId, type RawMessage } from './gmail-thread'
import { headerOf } from './gmail-mime'
import { mapPooled } from './map-pooled'

export interface GuestSuggestionsResult {
  people: MailAddress[]
  limited: boolean
  failed: boolean
}

const LIMIT = 5000
const ADDRESS = /^[^\s@<>(),;:\[\]\\"\u0000-\u001f\u007f]+@[^\s@<>(),;:\[\]\\"\u0000-\u001f]+$/

function normalized(address: MailAddress): MailAddress | null {
  const email = address.email.trim().toLowerCase()
  if (!ADDRESS.test(email) || /[\u0000-\u001f\u007f]/.test(email)) return null
  const name = address.name.trim().replace(/[\u0000-\u001f\u007f]/g, '')
  return { email, name: name && name.toLowerCase() !== email ? name : '' }
}

export function mergeGuestPeople(groups: readonly (readonly MailAddress[])[]): MailAddress[] {
  const people = new Map<string, MailAddress>()
  for (const group of groups)
    for (const candidate of group) {
      const person = normalized(candidate)
      if (!person) continue
      const previous = people.get(person.email)
      if (!previous || (!previous.name && person.name)) people.set(person.email, person)
    }
  return [...people.values()].sort((a, b) => a.email.localeCompare(b.email))
}

export async function readGuestSuggestions(
  api: GoogleApi,
  contactsGetter: () => Promise<
    MailAddress[] | { people: MailAddress[]; failed: boolean; limited: boolean }
  >,
  overrides: CalendarOverrides,
  assertCurrent: () => void,
): Promise<GuestSuggestionsResult> {
  let limited = false
  let failed = false
  const groups: MailAddress[][] = []
  const checked = async <T>(work: () => Promise<T>): Promise<T> => {
    assertCurrent()
    try {
      const value = await work()
      assertCurrent()
      return value
    } catch (error) {
      assertCurrent()
      throw error
    }
  }
  try {
    const contacts = await checked(contactsGetter)
    if (Array.isArray(contacts)) groups.push(contacts)
    else {
      groups.push(contacts.people)
      failed ||= contacts.failed
      limited ||= contacts.limited
    }
  } catch {
    assertCurrent()
    failed = true
  }
  try {
    const page = await checked(() =>
      api.get<{ items?: CalendarListEntry[]; nextPageToken?: string }>(
        `${BASE}/users/me/calendarList`,
        {
          maxResults: '100',
          showHidden: 'true',
          fields: 'items(id,primary,accessRole,selected,hidden,deleted),nextPageToken',
        },
        async () => assertCurrent(),
      ),
    )
    if (page.nextPageToken) limited = true
    const calendars = (page.items ?? [])
      .filter((c) => agendaCalendarEnabled(c, overrides))
      .sort(
        (a, b) =>
          Number(b.primary === true) - Number(a.primary === true) || a.id.localeCompare(b.id),
      )
    if (calendars.length > 10) limited = true
    const chosen = calendars.slice(0, 10)
    const events = await Promise.all(
      chosen.map(async (calendar) => {
        try {
          const result = await checked(() =>
            api.get<{ items?: RawEvent[]; nextPageToken?: string }>(
              `${BASE}/calendars/${encodeURIComponent(calendar.id)}/events`,
              {
                maxResults: '100',
                singleEvents: 'false',
                timeMin: new Date(Date.now() - 180 * 86400_000).toISOString(),
                timeMax: new Date(Date.now() + 180 * 86400_000).toISOString(),
                orderBy: 'updated',
                showDeleted: 'false',
                fields:
                  'items(status,eventType,organizer(email,displayName),attendees(email,displayName,resource,responseStatus)),nextPageToken',
              },
              async () => assertCurrent(),
            ),
          )
          if (result.nextPageToken || (result.items?.length ?? 0) > 100) limited = true
          return (result.items ?? [])
            .slice(0, 100)
            .filter(
              (event) => event.status !== 'cancelled' && event.eventType !== 'workingLocation',
            )
            .flatMap((event) =>
              [event.organizer, ...(event.attendees ?? [])]
                .filter((person) => person && !('resource' in person && person.resource === true))
                .map((person) => ({ email: person!.email ?? '', name: person!.displayName ?? '' })),
            )
        } catch {
          assertCurrent()
          failed = true
          return []
        }
      }),
    )
    groups.push(events.flat())
  } catch {
    assertCurrent()
    failed = true
  }
  try {
    const page = await checked(() =>
      api.get<{ messages?: Array<{ id?: string }>; nextPageToken?: string }>(
        `${GMAIL_BASE}/messages`,
        {
          maxResults: '100',
          q: '-in:spam -in:trash -in:drafts',
          fields: 'messages(id),nextPageToken',
        },
        async () => assertCurrent(),
      ),
    )
    if (page.nextPageToken) limited = true
    const ids = (page.messages ?? [])
      .map((row) => row.id)
      .filter(isGmailMessageId)
      .slice(0, 100)
    if ((page.messages ?? []).length > 100) limited = true
    const completedMail: MailAddress[][] = []
    const mailGroups = await mapPooled(ids, 5, async (id) => {
      try {
        const message = await checked(() =>
          api.get<RawMessage>(
            `${GMAIL_BASE}/messages/${encodeURIComponent(id)}`,
            {
              format: 'metadata',
              metadataHeaders: ['From', 'To', 'Cc', 'Bcc', 'Reply-To'],
              fields: 'payload(headers(name,value))',
            },
            async () => assertCurrent(),
          ),
        )
        const group = ['From', 'To', 'Cc', 'Bcc', 'Reply-To'].flatMap((name) =>
          parseAddresses(headerOf(message.payload, name)),
        )
        completedMail.push(group)
        return group
      } catch (error) {
        assertCurrent()
        if (
          typeof error === 'object' &&
          error !== null &&
          'status' in error &&
          error.status === 404
        )
          return []
        failed = true
        throw error
      }
    }).catch(() => completedMail)
    groups.push(...mailGroups)
  } catch {
    assertCurrent()
    failed = true
  }
  let people = mergeGuestPeople(groups)
  if (people.length > LIMIT) {
    people = people.slice(0, LIMIT)
    limited = true
  }
  assertCurrent()
  return { people, limited, failed }
}
