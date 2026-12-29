import { describe, expect, it } from 'vitest'
import {
  resourceKey,
  type CalendarEvent,
  type MailMessage,
  type ResourceContact,
  type MailDraft,
  type ResourceIdentity,
} from '../src'

const scope = { vault: 'vault-a', provider: 'google', account: 'account-a' }

function throughJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

describe('provider-neutral resource identity', () => {
  it('keeps provider fixture identities distinct across accounts, parents and kinds', () => {
    const fixtures: ResourceIdentity[] = [
      { scope, kind: 'mail-message', id: '42' },
      { scope: { ...scope, provider: 'proton' }, kind: 'mail-message', id: '42' },
      { scope: { ...scope, provider: 'jmap' }, kind: 'mail-message', id: '42' },
      {
        scope: { ...scope, provider: 'caldav' },
        kind: 'calendar-event',
        parentId: 'calendar-1',
        id: '42',
      },
      {
        scope: { ...scope, provider: 'carddav' },
        kind: 'contact',
        parentId: 'address-book-1',
        id: '42',
      },
      { scope: { ...scope, account: 'account-b' }, kind: 'mail-message', id: '42' },
      { scope, kind: 'mail-attachment', parentId: 'message-a', id: '42' },
      { scope, kind: 'mail-attachment', parentId: 'message-b', id: '42' },
      { scope, kind: 'contact', parentId: 'address-book-a', id: '42' },
    ]
    const keys = fixtures.map((fixture) => resourceKey(throughJson(fixture)))

    expect(new Set(keys).size).toBe(fixtures.length)
    expect(resourceKey(fixtures[0]!)).toBe(resourceKey(throughJson(fixtures[0]!)))
  })

  it('distinguishes a recurring series from its exception and survives a moved exception', () => {
    const scope = { vault: 'team/notes', provider: 'standards', account: 'caldav' }
    const series: CalendarEvent = {
      ...scope,
      id: 'series-1',
      calendarId: 'calendar-1',
      title: 'DST transition',
      time: {
        kind: 'timed',
        start: '2025-03-08T09:00:00-05:00',
        end: '2025-03-08T10:00:00-05:00',
        timeZone: 'America/New_York',
      },
      recurrence: ['FREQ=DAILY'],
      attendees: [],
    }
    const exception: CalendarEvent = {
      ...series,
      seriesId: series.id,
      recurrenceId: '2025-03-09T09:00:00-04:00',
      originalStart: {
        kind: 'timed',
        start: '2025-03-09T09:00:00-04:00',

        timeZone: 'America/New_York',
      },
      time: {
        kind: 'timed',
        start: '2025-03-09T11:00:00-04:00',
        end: '2025-03-09T12:00:00-04:00',
        timeZone: 'America/New_York',
      },
    }
    const seriesKey = resourceKey({
      scope,
      kind: 'calendar-event',
      parentId: series.calendarId,
      id: series.id,
    })
    const exceptionKey = resourceKey({
      scope,
      kind: 'calendar-event',
      parentId: exception.calendarId,
      id: exception.id,
      recurrenceId: exception.recurrenceId,
    })
    const moved = throughJson(exception)
    if (series.time.kind !== 'timed' || moved.originalStart.kind !== 'timed')
      throw new Error('Expected zoned times')
    expect(Date.parse(moved.originalStart.start) - Date.parse(series.time.start)).toBe(23 * 3600000)
    expect(moved.originalStart.timeZone).toBe(series.time.timeZone)
    moved.time = {
      kind: 'timed',
      start: '2025-03-09T13:00:00-04:00',
      end: '2025-03-09T14:00:00-04:00',
      timeZone: 'America/New_York',
    }

    expect(seriesKey).not.toBe(exceptionKey)
    expect(
      resourceKey({
        scope,
        kind: 'calendar-event',
        parentId: moved.calendarId,
        id: moved.id,
        recurrenceId: moved.recurrenceId,
      }),
    ).toBe(exceptionKey)
  })

  it('keeps date-only exclusive ends and message-level folder and label membership', () => {
    const message: MailMessage = {
      ...scope,
      id: 'message-1',
      threadId: 'thread-1',
      from: { address: 'sender@example.test' },
      to: [{ address: 'reader@example.test' }],
      subject: 'Mixed thread',
      attachments: [],
      folderIds: ['inbox'],
      labelIds: ['important'],
    }
    const allDay: CalendarEvent = {
      ...scope,
      id: 'all-day-1',
      calendarId: 'calendar-1',
      title: 'Trip',
      time: { kind: 'all-day', startDate: '2025-06-01', endDate: '2025-06-04' },
      attendees: [],
    }
    const proton: MailMessage = {
      ...message,
      provider: 'proton',
      folderIds: ['archive'],
      labelIds: ['project', 'important'],
    }
    const jmap: MailMessage = {
      ...message,
      provider: 'standards',
      folderIds: ['inbox', 'work'],
      labelIds: [],
    }
    const contact: ResourceContact = {
      ...scope,
      provider: 'standards',
      account: 'carddav',
      parentId: 'team',
      id: 'reader.vcf',
      name: 'Reader',
      addresses: message.to,
    }
    const draft: MailDraft = {
      ...scope,
      id: 'draft',
      to: contact.addresses,
      cc: [],
      bcc: [],
      subject: 'Reply',
      bodyText: 'Thanks',
      attachments: [
        { id: 'a', parentId: 'first' },
        { id: 'a', parentId: 'second' },
      ],
    }
    const roundTrip = throughJson({ message, allDay, proton, jmap, contact, draft })
    const keys = roundTrip.draft.attachments.map((ref) =>
      resourceKey({ scope: roundTrip.draft, kind: 'mail-attachment', ...ref }),
    )
    expect(new Set(keys).size).toBe(2)
    expect(roundTrip.proton.folderIds).toEqual(['archive'])
    expect(roundTrip.proton.labelIds).toEqual(['project', 'important'])
    expect(roundTrip.jmap.folderIds).toEqual(['inbox', 'work'])
    expect(roundTrip.jmap.labelIds).toEqual([])
    expect(roundTrip.contact.addresses).toEqual(roundTrip.draft.to)

    expect(roundTrip.message.folderIds).toEqual(['inbox'])
    expect(roundTrip.message.labelIds).toEqual(['important'])
    expect(roundTrip.allDay.time).toEqual({
      kind: 'all-day',
      startDate: '2025-06-01',
      endDate: '2025-06-04',
    })
  })
})
