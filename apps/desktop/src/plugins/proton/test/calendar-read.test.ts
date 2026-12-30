import { expect, test } from 'vitest'
import { protonCalendarReads, protonEventReference } from '../main/calendar-read'

const scope = { vault: 'test/vault', provider: 'proton', account: 'ada' }

test('maps Proton calendars and zero-based event pages with stable moved-occurrence identity', async () => {
  const calls: string[][] = []
  const reads = protonCalendarReads(scope, async (args) => {
    calls.push(args)
    if (args[0] === 'settings')
      return {
        calendars: [
          { id: 'cal-id', name: 'Personal', kind: 'personal' },
          { id: 'shared-id', name: 'Shared', kind: 'shared', access: 'viewer' },
        ],
      }
    return {
      events: [
        {
          id: 'cal-id/master-event-id@2026-07-13T15:00',
          stored_id: 'moved-instance-id',
          event_id: 'master-event-id',
          calendar_id: 'cal-id',
          title: 'Moved',
          start: '2026-07-14T16:00:00Z',
          end: '2026-07-14T17:00:00Z',
          all_day: false,
          zone: 'UTC',
          occurrence: '2026-07-13T15:00',
          rrule: 'FREQ=WEEKLY',
          attendees: [{ email: 'a@example.test', role: 'required' }],
        },
      ],
      count: 1,
      page: 0,
      page_size: 1,
      total: 2,
      skipped: 0,
      has_more: true,
    }
  })
  const signal = new AbortController().signal
  const calendars = await reads.calendars({}, signal)
  expect(calendars).toMatchObject({
    ok: true,
    value: [
      { id: 'cal-id', writable: true },
      { id: 'shared-id', writable: false },
    ],
  })
  const first = await reads.events(
    { calendarId: 'cal-id', from: '2026-07-01', to: '2026-08-01', limit: 1 },
    signal,
  )
  expect(first).toMatchObject({
    ok: true,
    value: {
      nextCursor: expect.any(String),
      items: [
        {
          id: 'master-event-id\u00002026-07-13T15:00',
          seriesId: 'master-event-id',
          recurrenceId: '2026-07-13T15:00',
        },
      ],
    },
  })
  if (!first.ok) throw new Error('Expected event page')
  expect(protonEventReference(first.value.items[0]!)).toBe(
    'cal-id/master-event-id@2026-07-13T15:00',
  )
  expect(calls[1]).toEqual([
    'events',
    'list',
    '--calendar=cal-id',
    '--after=2026-07-01',
    '--before=2026-08-01',
    '--zone=UTC',
    '--page=0',
    '--limit=1',
  ])
})

test('rejects a calendar total that changes during a continuation', async () => {
  const reads = protonCalendarReads(scope, async (args) => {
    const page = Number(args.find((arg) => arg.startsWith('--page='))?.slice(7))
    return {
      events: [
        {
          id: `cal-id/event-${page}`,
          event_id: `event-${page}`,
          calendar_id: 'cal-id',
          title: 'Event',
          start: '2026-07-01T10:00:00Z',
          end: '2026-07-01T11:00:00Z',
          all_day: false,
        },
      ],
      count: 1,
      page,
      page_size: 1,
      total: page === 0 ? 2 : 3,
      skipped: 0,
      has_more: true,
    }
  })
  const request = { calendarId: 'cal-id', from: '2026-07-01', to: '2026-08-01', limit: 1 }
  const first = await reads.events(request, new AbortController().signal)
  if (!first.ok || !first.value.nextCursor) throw new Error('Missing first page')
  const second = await reads.events(
    { ...request, cursor: first.value.nextCursor },
    new AbortController().signal,
  )
  expect(second).toMatchObject({ ok: false })
})

test('accepts RFC3339 windows and filters exact exclusive overlap', async () => {
  const reads = protonCalendarReads(scope, async () => ({
    events: [
      {
        id: 'cal-id/outside',
        event_id: 'outside',
        calendar_id: 'cal-id',
        title: 'Outside',
        start: '2026-07-01T10:00:00Z',
        end: '2026-07-01T11:00:00Z',
        all_day: false,
      },
      {
        id: 'cal-id/inside',
        event_id: 'inside',
        calendar_id: 'cal-id',
        title: 'Inside',
        start: '2026-07-01T11:00:00Z',
        end: '2026-07-01T12:00:00Z',
        all_day: false,
      },
    ],
    count: 2,
    page: 0,
    page_size: 100,
    total: 2,
    skipped: 0,
    has_more: false,
  }))
  const result = await reads.events(
    {
      calendarId: 'cal-id',
      from: '2026-07-01T11:00:00Z',
      to: '2026-07-01T12:00:00Z',
    },
    new AbortController().signal,
  )
  expect(result).toMatchObject({ ok: true, value: { items: [{ id: 'inside' }], nextCursor: null } })
})
