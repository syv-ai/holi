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

  it('uses the supplied event id and keeps zoned local time through a DST boundary', () => {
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

    expect(ics).toContain('UID:event')
    expect(rows.map((row) => (row.time.kind === 'timed' ? row.time.start : ''))).toEqual([
      '2025-03-08T15:00:00.000Z',
      '2025-03-09T14:00:00.000Z',
      '2025-03-10T14:00:00.000Z',
    ])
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

it('keeps moved all-day occurrences in their new range and excludes just that date on deletion', () => {
  const created = createIcs('daily', { ...request, recurrence: ['FREQ=DAILY;COUNT=3'] })
  const moved = changeIcs(created, '2025-03-09', {
    time: { kind: 'all-day', startDate: '2025-04-04', endDate: '2025-04-07' },
  })
  expect(occurrences(moved, base, '2025-04-05', '2025-04-06')).toMatchObject([
    { recurrenceId: '2025-03-09', time: { startDate: '2025-04-04', endDate: '2025-04-07' } },
  ])
  const remaining = occurrences(
    changeIcs(moved, '2025-03-09', null),
    base,
    '2025-03-01',
    '2025-05-01',
  )
  expect(remaining.map((e) => e.recurrenceId)).toEqual(['2025-03-08', '2025-03-10'])
})

it('preserves elapsed meeting length across the missing spring hour and includes the zone definition', () => {
  const ics = createIcs('spring', {
    ...request,
    time: {
      kind: 'timed',
      start: '2025-03-08T06:30:00Z',
      end: '2025-03-08T08:30:00Z',
      timeZone: 'America/New_York',
    },
    recurrence: ['FREQ=DAILY;COUNT=3'],
  })
  const events = occurrences(ics, base, '2025-03-09T05:00:00Z', '2025-03-10T04:00:00Z')
  expect(events).toMatchObject([
    { time: { start: '2025-03-09T06:30:00.000Z', end: '2025-03-09T08:30:00.000Z' } },
  ])
  expect(ics).toContain('BEGIN:VTIMEZONE')
  const changed = changeIcs(ics, events[0]!.recurrenceId, { title: 'Later' })
  expect(readEvent(changed, base, events[0]!.recurrenceId).time).toEqual(events[0]!.time)
})
it('does not edit this-and-future overrides as single occurrences', () => {
  const created = createIcs('daily', { ...request, recurrence: ['FREQ=DAILY;COUNT=3'] })
  const ranged = changeIcs(created, '2025-03-09', { title: 'Later' }).replace(
    'RECURRENCE-ID;',
    'RECURRENCE-ID;RANGE=THISANDFUTURE;',
  )
  expect(
    occurrences(ranged, base, '2025-03-10', '2025-03-13').find(
      (event) => event.recurrenceId === '2025-03-10',
    )?.title,
  ).toBe('Later')
  expect(() => changeIcs(ranged, '2025-03-09', null)).toThrow()
})
it('uses local midnight for date-only events and ignores tasks in mixed collections', () => {
  const created = createIcs('date', request)
  const local = (day: number) => new Date(2025, 2, day).toISOString()
  expect(occurrences(created, base, local(7), local(8))).toEqual([])
  expect(occurrences(created, base, local(10), local(11))).toEqual([])
  expect(occurrences(created.replaceAll('VEVENT', 'VTODO'), base, local(8), local(10))).toEqual([])
})
