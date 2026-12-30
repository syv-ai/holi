import { expect, test } from 'vitest'
import { decodeEvent } from '../main/calendar-read'
import { protonCalendarWrites } from '../main/calendar-write'

const scope = { vault: 'test/vault', provider: 'proton', account: 'ada' }
const signal = new AbortController().signal
const event = {
  title: 'Review',
  time: {
    kind: 'timed' as const,
    start: '2026-07-14T16:00:00Z',
    end: '2026-07-14T17:00:00Z',
    timeZone: 'UTC',
  },
  attendees: [],
}
const existing = {
  event_id: 'event-id',
  calendar_id: 'cal-id',
  title: 'Review',
  start: '2026-07-14T16:00:00Z',
  end: '2026-07-14T17:00:00Z',
  all_day: false,
  zone: 'UTC',
  attendees: [],
}

test('creates an event with the pinned CLI flags and reads back its canonical event', async () => {
  const calls: { args: string[]; write?: boolean }[] = []
  const writes = protonCalendarWrites(scope, async (args, _signal, options) => {
    calls.push({ args, write: options?.write })
    if (args[0] === 'settings')
      return { calendars: [{ id: 'cal-id', kind: 'personal', name: 'Private' }] }
    if (args[1] === 'create')
      return {
        action: 'created',
        kind: 'event',
        count: 1,
        dry_run: false,
        ids: ['cal-id/event-id'],
      }
    return existing
  })
  await expect(writes.createEvent!({ calendarId: 'cal-id', event }, signal)).resolves.toMatchObject(
    {
      id: 'event-id',
      title: 'Review',
    },
  )
  expect(calls[1]).toEqual({
    args: [
      'events',
      'create',
      '--calendar=cal-id',
      '--title=Review',
      '--start=2026-07-14T16:00:00Z',
      '--end=2026-07-14T17:00:00Z',
      '--zone=UTC',
    ],
    write: true,
  })
})

test('checks the exact revision and receipt before updating an event', async () => {
  const calls: string[][] = []
  let stored = existing
  const writes = protonCalendarWrites(scope, async (args) => {
    calls.push(args)
    if (args[0] === 'settings')
      return { calendars: [{ id: 'cal-id', kind: 'personal', name: 'Private' }] }
    if (args[1] === 'get') return stored
    if (args[1] === 'update') {
      stored = { ...stored, title: 'New' }
      return {
        action: 'updated',
        kind: 'event',
        count: 1,
        dry_run: false,
        ids: ['cal-id/event-id'],
      }
    }
    return stored
  })
  await expect(
    writes.updateEvent!(
      {
        calendarId: 'cal-id',
        eventId: 'event-id',
        expectedRevision: decodeEvent(scope, existing).revision,
        event: { title: 'New' },
      },
      signal,
    ),
  ).resolves.toMatchObject({ title: 'New' })
  expect(calls).toContainEqual([
    'events',
    'update',
    '--title=New',
    '--zone=UTC',
    '--',
    'cal-id/event-id',
  ])
})

test('refuses to dispatch a deletion on a read-only calendar', async () => {
  const writes = protonCalendarWrites(scope, async (args) => {
    if (args[0] !== 'settings') throw new Error('Unexpected event access')
    return { calendars: [{ id: 'cal-id', kind: 'shared', access: 'viewer' }] }
  })
  await expect(
    writes.deleteEvent(
      { calendarId: 'cal-id', eventId: 'event-id', expectedRevision: 'old' },
      signal,
    ),
  ).rejects.toMatchObject({ error: { code: 'permission-denied' } })
})

test('edits the moved occurrence without using its moved time or its master as the write target', async () => {
  const occurrence = '2026-07-13T16:00'
  const ref = 'cal-id/event-id@' + occurrence
  const variant = { ...existing, occurrence, rrule: 'FREQ=WEEKLY', stored_id: 'override-id' }
  let stored = variant
  const writes = protonCalendarWrites(scope, async (args) => {
    if (args[0] === 'settings')
      return { calendars: [{ id: 'cal-id', kind: 'personal', name: 'Private' }] }
    if (args[1] === 'get') {
      expect(args.at(-1)).toBe(ref)
      return stored
    }
    if (args[1] === 'list')
      return { events: [stored], page: 0, page_size: 100, total: 1, has_more: false }
    expect(args.at(-1)).toBe(ref)
    stored = { ...stored, title: 'New occurrence title' }
    return { action: 'updated', kind: 'event', count: 1, dry_run: false, ids: [ref] }
  })
  const reviewed = decodeEvent(scope, variant)
  await expect(
    writes.updateEvent(
      {
        calendarId: 'cal-id',
        eventId: reviewed.id,
        recurrenceId: occurrence,
        expectedRevision: reviewed.revision,
        event: { title: 'New occurrence title' },
      },
      signal,
    ),
  ).resolves.toMatchObject({ id: reviewed.id, title: 'New occurrence title' })
})

test('marks a confirmed write uncertain if readback does not contain the requested edit', async () => {
  const writes = protonCalendarWrites(scope, async (args) => {
    if (args[0] === 'settings')
      return { calendars: [{ id: 'cal-id', kind: 'personal', name: 'Private' }] }
    if (args[1] === 'get') return existing
    return { action: 'updated', kind: 'event', count: 1, dry_run: false, ids: ['cal-id/event-id'] }
  })
  await expect(
    writes.updateEvent(
      {
        calendarId: 'cal-id',
        eventId: 'event-id',
        expectedRevision: decodeEvent(scope, existing).revision,
        event: { title: 'New' },
      },
      signal,
    ),
  ).rejects.toMatchObject({ error: { code: 'uncertain' } })
})

test('answers the selected invitation even when the calendar ID starts with a dash', async () => {
  const email = 'ada@example.test'
  const invitation = {
    ...existing,
    calendar_id: '-calendar',
    id: '-calendar/event-id',
    organizer: 'organizer@example.test',
    attendees: [{ email, answer: 'pending', role: 'required' }],
  }
  const writes = protonCalendarWrites(
    scope,
    async (args) => {
      if (args[0] === 'settings')
        return { calendars: [{ id: '-calendar', kind: 'personal', name: 'Private' }] }
      if (args[1] === 'get') return invitation
      expect(args).toEqual([
        'events',
        'respond',
        '--zone=UTC',
        '--answer=tentative',
        '--',
        '-calendar/event-id',
      ])
      return {
        action: 'responded',
        kind: 'event',
        count: 1,
        dry_run: false,
        ids: ['-calendar/event-id'],
      }
    },
    email,
  )
  const reviewed = decodeEvent(scope, invitation, email)
  await expect(
    writes.respondEvent(
      {
        calendarId: '-calendar',
        eventId: 'event-id',
        expectedRevision: reviewed.revision,
        response: 'tentative',
      },
      signal,
    ),
  ).resolves.toBeUndefined()
})
