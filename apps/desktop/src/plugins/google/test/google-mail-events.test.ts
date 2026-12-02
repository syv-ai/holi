import { describe, expect, it } from 'vitest'
import { importPlan, sharedEventsIn } from '../main/mail-events'

const me = 'ada@example.org'

function ics(events: string[][], method: string | null = 'PUBLISH', zones: string[] = []) {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Test//EN',
    ...(method ? [`METHOD:${method}`] : []),
    ...zones,
    ...events.flatMap((fields) => [
      'BEGIN:VEVENT',
      'DTSTAMP:20261201T090000Z',
      ...fields,
      'END:VEVENT',
    ]),
    'END:VCALENDAR',
    '',
  ].join('\r\n')
}

const timed = (uid: string, extra: string[] = []) => [
  `UID:${uid}`,
  'SUMMARY:Dinner',
  'DTSTART:20261210T180000Z',
  'DTEND:20261210T200000Z',
  ...extra,
]

function shared(source: string, mimeMethod?: string) {
  return sharedEventsIn([{ source, mimeMethod }], me)
}

describe('which calendar events a mail offers to add', () => {
  it('leaves an invitation to the person to the invitation card', () => {
    const invite = timed('invite', ['ORGANIZER:mailto:host@example.net', `ATTENDEE:mailto:${me}`])
    expect(shared(ics([invite], 'REQUEST'))).toEqual([])
  })

  it('offers a request that does not list the person, and one they organise', () => {
    const forwarded = timed('forwarded', [
      'ORGANIZER:mailto:host@example.net',
      'ATTENDEE:mailto:someone@example.net',
    ])
    const own = timed('own', [`ORGANIZER:mailto:${me}`, `ATTENDEE:mailto:${me}`])
    expect(shared(ics([forwarded, own], 'REQUEST')).map((event) => event.uid)).toEqual([
      'forwarded',
      'own',
    ])
  })

  it('offers each event of a published or methodless calendar, up to a cap', () => {
    expect(shared(ics([timed('a'), timed('b')], 'PUBLISH')).map((e) => e.uid)).toEqual(['a', 'b'])
    expect(shared(ics([timed('c')], null))).toHaveLength(1)
    const many = Array.from({ length: 14 }, (_, index) => timed(`e${index}`))
    expect(shared(ics(many)).length).toBeLessThan(many.length)
  })

  it('offers nothing for a cancellation or a cancelled event', () => {
    const cancelled = timed('gone', ['ORGANIZER:mailto:host@example.net', 'SEQUENCE:1'])
    expect(shared(ics([cancelled], 'CANCEL'))).toEqual([])
    expect(shared(ics([timed('off', ['STATUS:CANCELLED'])]))).toEqual([])
  })

  it('keeps one card for an inline part and its .ics twin, the later revision', () => {
    const first = ics([timed('same', ['SEQUENCE:0', 'LOCATION:Old'])])
    const second = ics([timed('same', ['SEQUENCE:1', 'LOCATION:New'])])
    const events = sharedEventsIn(
      [
        { source: second, mimeMethod: undefined },
        { source: first, mimeMethod: undefined },
      ],
      me,
    )
    expect(events).toHaveLength(1)
    expect(events[0]!.master!.material.details.location).toBe('New')
  })

  it('skips a part it cannot read', () => {
    expect(sharedEventsIn([{ source: 'not a calendar', mimeMethod: undefined }], me)).toEqual([])
  })
})

describe('what adding an event sends to events.import', () => {
  const plan = (source: string) => importPlan(shared(source)[0]!, 'Europe/Copenhagen')

  it('keeps the UID and maps a timed event to its instant', () => {
    expect(plan(ics([timed('uid-1', ['LOCATION:Home', 'DESCRIPTION:Bring wine'])]))).toEqual({
      body: {
        iCalUID: 'uid-1',
        summary: 'Dinner',
        start: { dateTime: '2026-12-10T18:00:00.000Z', timeZone: 'UTC' },
        end: { dateTime: '2026-12-10T20:00:00.000Z', timeZone: 'UTC' },
        location: 'Home',
        description: 'Bring wine',
      },
    })
  })

  it('maps an all-day event to dates with an exclusive end', () => {
    const allDay = ['UID:day', 'SUMMARY:Holiday', 'DTSTART;VALUE=DATE:20261224']
    expect(plan(ics([allDay]))).toMatchObject({
      body: { start: { date: '2026-12-24' }, end: { date: '2026-12-25' } },
    })
  })

  it('keeps a named zone, and gives a floating time the local one', () => {
    const zoned = [
      'UID:zoned',
      'DTSTART;TZID=America/New_York:20261210T090000',
      'DTEND;TZID=America/New_York:20261210T100000',
    ]
    expect(plan(ics([zoned]))).toMatchObject({
      body: { start: { dateTime: '2026-12-10T14:00:00.000Z', timeZone: 'America/New_York' } },
    })
    const floating = ['UID:floating', 'DTSTART:20261210T090000', 'DTEND:20261210T100000']
    expect(plan(ics([floating]))).toMatchObject({
      body: {
        start: { dateTime: '2026-12-10T09:00:00', timeZone: 'Europe/Copenhagen' },
        end: { dateTime: '2026-12-10T10:00:00', timeZone: 'Europe/Copenhagen' },
      },
    })
  })

  it('keeps a series’ recurrence lines', () => {
    const series = timed('weekly', ['RRULE:FREQ=WEEKLY;COUNT=4', 'EXDATE:20261217T180000Z'])
    const result = plan(ics([series]))
    expect(result).toMatchObject({ body: { recurrence: expect.any(Array) } })
    const lines = 'body' in result ? result.body.recurrence! : []
    expect(lines.some((line) => line.startsWith('RRULE:') && line.includes('FREQ=WEEKLY'))).toBe(
      true,
    )
    expect(lines.some((line) => line.startsWith('EXDATE'))).toBe(true)
  })

  it('refuses a series in a zone Google cannot repeat in', () => {
    const zone = [
      'BEGIN:VTIMEZONE',
      'TZID:Custom Clock',
      'BEGIN:STANDARD',
      'DTSTART:16010101T000000',
      'TZOFFSETFROM:+0530',
      'TZOFFSETTO:+0530',
      'END:STANDARD',
      'END:VTIMEZONE',
    ]
    const series = [
      'UID:custom',
      'DTSTART;TZID=Custom Clock:20261210T090000',
      'DTEND;TZID=Custom Clock:20261210T100000',
      'RRULE:FREQ=DAILY;COUNT=3',
    ]
    expect(plan(ics([series], 'PUBLISH', zone))).toHaveProperty('refusal')
    // The same zone is fine for a single event: its instant is enough.
    const single = series.slice(0, 3)
    expect(plan(ics([single], 'PUBLISH', zone))).toMatchObject({
      body: { start: { dateTime: '2026-12-10T03:30:00.000Z' } },
    })
  })

  it('refuses a series that changes some of its occurrences', () => {
    const series = timed('moved', ['RRULE:FREQ=WEEKLY;COUNT=4'])
    const moved = [
      'UID:moved',
      'RECURRENCE-ID:20261217T180000Z',
      'DTSTART:20261218T180000Z',
      'DTEND:20261218T200000Z',
    ]
    expect(plan(ics([series, moved]))).toHaveProperty('refusal')
  })
})
