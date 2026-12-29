import { describe, expect, it } from 'vitest'
import { changeIcs, createIcs, occurrences, readEvent } from '../main/caldav-ical'

const base = {
  vault: 'owner/repo',
  account: 'account',
  provider: 'open-standards',
  calendarId: 'calendar',
  id: 'event',
  revision: 'etag-1',
} as const

const request = {
  title: 'Review',
  time: { kind: 'all-day' as const, startDate: '2025-03-08', endDate: '2025-03-10' },
  attendees: [],
}

describe('CalDAV iCalendar mapping', () => {
  it('keeps all-day ends exclusive and retains unknown properties on patch', () => {
    const created = createIcs('event', request)
    const extended = created.replace('END:VEVENT', 'X-CLIENT-DATA:keep-me\r\nEND:VEVENT')
    const changed = changeIcs(extended, undefined, { title: 'Planning' })
    const event = readEvent(changed, base)

    expect(event.title).toBe('Planning')
    expect(event.time).toEqual({ kind: 'all-day', startDate: '2025-03-08', endDate: '2025-03-10' })
    expect(changed).toContain('X-CLIENT-DATA:keep-me')
  })

  it('refuses writes that would invite attendees', () => {
    expect(() =>
      createIcs('event', {
        ...request,
        attendees: [{ address: 'guest@example.com' }],
      }),
    ).toThrow('Invalid or unsupported calendar event')
  })

  it('expands recurrence and deletes one instance as an exclusion', () => {
    const ics = createIcs('event', {
      title: 'Review',
      time: {
        kind: 'timed',
        start: '2025-03-08T10:00:00-05:00',
        end: '2025-03-08T11:00:00-05:00',
        timeZone: 'America/New_York',
      },
      recurrence: ['FREQ=DAILY;COUNT=3'],
      attendees: [],
    })
    const rows = occurrences(ics, base, '2025-03-08T00:00:00Z', '2025-03-12T00:00:00Z')
    const changed = changeIcs(ics, rows[1]!.recurrenceId, null)
    const after = occurrences(changed, base, '2025-03-08T00:00:00Z', '2025-03-12T00:00:00Z')

    expect(rows).toHaveLength(3)
    expect(after).toHaveLength(2)
  })
})
