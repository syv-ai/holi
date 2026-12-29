import { describe, expect, it } from 'vitest'
import { GoogleApi } from '../main/api'
import { calendarOperations } from '../main/provider-calendar'

const scope = { vault: 'vault', provider: 'google', account: 'account' }

describe('Google calendar provider', () => {
  it('maps calendar permissions and recurring events while preserving paged reads', async () => {
    const calls: string[] = []
    const api = new GoogleApi({
      accessToken: async () => 'opaque-token',
      fetch: async (input) => {
        const url = String(input)
        calls.push(url)
        if (url.includes('calendarList'))
          return new Response(
            JSON.stringify({ items: [{ id: 'team', summary: 'Team', accessRole: 'reader' }] }),
          )
        return new Response(
          JSON.stringify({
            items: [
              {
                id: 'instance',
                summary: 'Review',
                recurringEventId: 'series',
                originalStartTime: {
                  dateTime: '2027-01-02T10:00:00-05:00',
                  timeZone: 'America/New_York',
                },
                start: { dateTime: '2027-01-02T11:00:00-05:00', timeZone: 'America/New_York' },
                end: { dateTime: '2027-01-02T12:00:00-05:00', timeZone: 'America/New_York' },
                recurrence: ['RRULE:FREQ=WEEKLY'],
              },
            ],
            nextPageToken: 'next',
          }),
        )
      },
    })
    const operations = calendarOperations({ scope, api: () => api })
    expect(await operations.calendars!({}, new AbortController().signal)).toMatchObject({
      ok: true,
      value: [{ id: 'team', writable: false }],
    })
    expect(
      await operations.events!(
        { calendarId: 'team', from: '2027-01-01T00:00:00Z', to: '2027-02-01T00:00:00Z' },
        new AbortController().signal,
      ),
    ).toMatchObject({
      ok: true,
      value: {
        nextCursor: 'next',
        items: [
          {
            seriesId: 'series',
            recurrence: ['RRULE:FREQ=WEEKLY'],
            originalStart: { kind: 'timed', timeZone: 'America/New_York' },
            time: { kind: 'timed', timeZone: 'America/New_York' },
          },
        ],
      },
    })
    expect(calls[1]).toContain('/calendars/team/events')
  })

  it('edits the selected calendar with its time zone and refuses to notify attendees', async () => {
    const writes: Array<{ url: string; method: string; body?: string }> = []
    let attendees = [{ email: 'person@example.test' }]
    const api = new GoogleApi({
      accessToken: async () => 'opaque-token',
      fetch: async (input, init) => {
        const url = String(input)
        const method = init?.method ?? 'GET'
        if (method !== 'GET') writes.push({ url, method, body: String(init?.body ?? '') })
        if (method === 'GET')
          return new Response(
            JSON.stringify(
              url.includes('/calendarList/')
                ? { accessRole: 'writer' }
                : { id: 'event', summary: 'Old', attendees },
            ),
          )
        return new Response(
          JSON.stringify({
            id: 'event',
            summary: 'Updated',
            start: { dateTime: '2027-02-01T09:00:00-05:00', timeZone: 'America/New_York' },
            end: { dateTime: '2027-02-01T10:00:00-05:00', timeZone: 'America/New_York' },
          }),
        )
      },
    })
    const update = calendarOperations({ scope, api: () => api }).updateEvent!
    const input = {
      calendarId: 'team/cal',
      eventId: 'event',
      event: {
        title: 'Updated',
        time: {
          kind: 'timed' as const,
          start: '2027-02-01T09:00:00-05:00',
          end: '2027-02-01T10:00:00-05:00',
          timeZone: 'America/New_York',
        },
      },
    }
    expect(await update(input, new AbortController().signal)).toMatchObject({
      ok: false,
      error: { code: 'permission-denied' },
    })
    expect(writes).toHaveLength(0)
    attendees = []
    expect(
      await update(
        { ...input, event: { attendees: [{ address: 'guest@example.com' }] } },
        new AbortController().signal,
      ),
    ).toMatchObject({ ok: false, error: { code: 'permission-denied' } })
    expect(writes).toHaveLength(0)
    expect(await update(input, new AbortController().signal)).toMatchObject({
      ok: true,
      value: { calendarId: 'team/cal', time: { timeZone: 'America/New_York' } },
    })
    expect(writes.at(-1)?.url).toContain('/calendars/team%2Fcal/events/event')
    expect(JSON.parse(writes.at(-1)?.body ?? '{}')).toMatchObject({
      summary: 'Updated',
      start: { timeZone: 'America/New_York' },
    })
  })

  it('hides writes when disabled and refuses writes to read-only calendars', async () => {
    const disabled = calendarOperations(
      {
        scope,
        api: () => new GoogleApi({ accessToken: async () => 'opaque-token' }),
      },
      false,
    )
    expect(disabled.createEvent).toBeUndefined()
    expect(disabled.updateEvent).toBeUndefined()
    expect(disabled.deleteEvent).toBeUndefined()

    let writes = 0
    const api = new GoogleApi({
      accessToken: async () => 'opaque-token',
      fetch: async (_input, init) => {
        if (init?.method && init.method !== 'GET') writes += 1
        return new Response(JSON.stringify({ accessRole: 'reader' }))
      },
    })
    const result = await calendarOperations({ scope, api: () => api }).createEvent!(
      {
        calendarId: 'team',
        event: {
          title: 'Review',
          attendees: [],
          time: { kind: 'all-day', startDate: '2026-01-01', endDate: '2026-01-02' },
        },
      },
      new AbortController().signal,
    )
    expect(result).toMatchObject({ ok: false, error: { code: 'permission-denied' } })
    expect(writes).toBe(0)
  })

  it('maps an expired grant to permission denied', async () => {
    const api = new GoogleApi({
      accessToken: async () => 'opaque-token',
      fetch: async () => new Response('', { status: 403 }),
    })
    const result = await calendarOperations({ scope, api: () => api }).calendars!(
      {},
      new AbortController().signal,
    )
    expect(result).toMatchObject({ ok: false, error: { code: 'permission-denied' } })
  })
})
