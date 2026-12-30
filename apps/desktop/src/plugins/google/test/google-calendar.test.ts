import { GoogleReconnectRequiredError } from '../main/session'
import { describe, expect, it, vi } from 'vitest'
import { GoogleApi } from '../main/api'
import {
  createEvent,
  deleteEvent,
  listAgenda,
  resolveCalendars,
  respondToEvent,
  updateEvent,
} from '../main/calendar'

function googleApi(routes: Record<string, unknown | unknown[]>) {
  const seen: string[] = []
  const pageCounts: Record<string, number> = {}

  const fetchImpl = vi.fn(async (url: string) => {
    seen.push(url)
    const key = Object.keys(routes).find((k) => url.startsWith(k))
    if (key === undefined) {
      return { ok: false, status: 404, text: async () => '{}', json: async () => ({}) }
    }
    const route = routes[key]!
    const body = Array.isArray(route) ? route[pageCounts[key] ?? 0] : route
    pageCounts[key] = (pageCounts[key] ?? 0) + 1
    return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) }
  }) as unknown as typeof globalThis.fetch

  return {
    api: new GoogleApi({ accessToken: async () => 'at-1', fetch: fetchImpl }),
    seen,
    fetchImpl,
  }
}

const CAL_LIST = 'https://www.googleapis.com/calendar/v3/users/me/calendarList'
const COLORS = 'https://www.googleapis.com/calendar/v3/colors'
const eventsUrl = (id: string) =>
  `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(id)}/events`

const WINDOW = { timeMin: '2026-08-04T00:00:00Z', timeMax: '2026-08-05T00:00:00Z' }

function timed(id: string, summary: string, start: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    summary,
    htmlLink: `https://calendar.google.com/event?eid=${id}`,
    start: { dateTime: start },
    end: { dateTime: start },
    ...extra,
  }
}

describe('resolveCalendars', () => {
  const MIXED = {
    [CAL_LIST]: {
      items: [
        {
          id: 'primary',
          summary: 'Ada',
          primary: true,
          accessRole: 'owner',
          backgroundColor: '#039be5',
        },
        {
          id: 'holidays',
          summary: 'syv.ai holidays',
          accessRole: 'owner',
          backgroundColor: '#0b8043',
        },
        { id: 'jane', summary: 'Jane Doe', accessRole: 'reader', backgroundColor: '#d50000' },
        { id: 'room3', summary: 'Meeting Room 3', accessRole: 'freeBusyReader' },
      ],
    },
  }

  it('enables what you own and leaves what you merely watch switched off', async () => {
    const { api } = googleApi(MIXED)

    const calendars = await resolveCalendars(api, {})

    expect(calendars.map((c) => [c.id, c.enabled])).toEqual([
      ['primary', true],
      ['holidays', true],
      ['jane', false],
      ['room3', false],
    ])
  })

  it('says which are yours, so an event can be attributed', async () => {
    const { api } = googleApi(MIXED)

    const calendars = await resolveCalendars(api, {})

    expect(calendars.filter((c) => c.mine).map((c) => c.id)).toEqual(['primary', 'holidays'])
  })

  it('carries Google’s own colour for each calendar', async () => {
    const { api } = googleApi(MIXED)

    const calendars = await resolveCalendars(api, {})

    expect(calendars.find((c) => c.id === 'jane')?.color).toBe('#d50000')
    expect(calendars.find((c) => c.id === 'room3')?.color).toBeNull()
  })

  it('lets an explicit choice override the default, both ways', async () => {
    const { api } = googleApi(MIXED)

    const calendars = await resolveCalendars(api, { jane: true, holidays: false })

    expect(calendars.find((c) => c.id === 'jane')?.enabled).toBe(true)
    expect(calendars.find((c) => c.id === 'holidays')?.enabled).toBe(false)
  })

  it('leaves a calendar added later to the default rule, not to a stale list', async () => {
    const { api } = googleApi(MIXED)

    const calendars = await resolveCalendars(api, { jane: true })

    expect(calendars.find((c) => c.id === 'holidays')?.enabled).toBe(true)
  })

  it('prefers the name the user gave a subscribed calendar', async () => {
    const { api } = googleApi({
      [CAL_LIST]: {
        items: [
          {
            id: 'jane',
            summary: 'Jane Doe',
            summaryOverride: 'Jane (design)',
            accessRole: 'reader',
          },
        ],
      },
    })

    expect((await resolveCalendars(api, {}))[0]!.name).toBe('Jane (design)')
  })

  it('respects a calendar you own but unticked in Google', async () => {
    const { api } = googleApi({
      [CAL_LIST]: {
        items: [{ id: 'archive', summary: 'Archive 2024', accessRole: 'owner', selected: false }],
      },
    })

    expect(await resolveCalendars(api, {})).toMatchObject([{ id: 'archive', enabled: false }])
  })
})

describe('listAgenda', () => {
  it('preserves calendar defaults and explicit event reminder overrides across pages', async () => {
    const { api } = googleApi({
      [CAL_LIST]: {
        items: [
          {
            id: 'primary',
            summary: 'Me',
            accessRole: 'owner',
            timeZone: 'America/New_York',
            defaultReminders: [{ method: 'popup', minutes: 15 }],
          },
        ],
      },
      [eventsUrl('primary')]: [
        {
          items: [
            timed('inherited', 'Inherited', '2026-08-04T09:00:00-04:00', {
              start: { dateTime: '2026-08-04T09:00:00-04:00', timeZone: 'America/New_York' },
            }),
          ],
          nextPageToken: 'next',
        },
        {
          items: [
            timed('none', 'No reminder', '2026-08-04T10:00:00-04:00', {
              start: { dateTime: '2026-08-04T10:00:00-04:00', timeZone: 'America/New_York' },
              reminders: { useDefault: false, overrides: [] },
            }),
          ],
        },
      ],
    })

    const events = await listAgenda(api, WINDOW)

    expect(events.map((item) => item.id)).toEqual(['inherited', 'none'])
    expect(events[0]).toMatchObject({
      calendarTimeZone: 'America/New_York',
      startTimeZone: 'America/New_York',
      defaultReminders: [{ method: 'popup', minutes: 15 }],
    })
    expect(events[1]?.reminders).toEqual({ useDefault: false, overrides: [] })
  })
  it('expands recurring events rather than returning the series rule', async () => {
    const { api, seen } = googleApi({
      [CAL_LIST]: { items: [{ id: 'primary', summary: 'Me', accessRole: 'owner' }] },
      [eventsUrl('primary')]: { items: [timed('e1', 'Stand-up', '2026-08-04T09:00:00Z')] },
    })

    await listAgenda(api, WINDOW)

    const eventsCall = seen.find((u) => u.includes('/events'))!
    expect(new URL(eventsCall).searchParams.get('singleEvents')).toBe('true')
    expect(new URL(eventsCall).searchParams.get('orderBy')).toBe('startTime')
  })

  it('passes the caller’s window through untouched', async () => {
    const { api, seen } = googleApi({
      [CAL_LIST]: { items: [{ id: 'primary', summary: 'Me', accessRole: 'owner' }] },
      [eventsUrl('primary')]: { items: [] },
    })

    await listAgenda(api, WINDOW)

    const params = new URL(seen.find((u) => u.includes('/events'))!).searchParams
    expect(params.get('timeMin')).toBe(WINDOW.timeMin)
    expect(params.get('timeMax')).toBe(WINDOW.timeMax)
  })

  it('keeps declined invitations discoverable but drops cancelled instances', async () => {
    const { api } = googleApi({
      [CAL_LIST]: { items: [{ id: 'primary', summary: 'Me', accessRole: 'owner' }] },
      [eventsUrl('primary')]: {
        items: [
          timed('keep', 'Keep', '2026-08-04T09:00:00Z'),
          timed('gone', 'Cancelled', '2026-08-04T10:00:00Z', { status: 'cancelled' }),
          timed('nope', 'Declined', '2026-08-04T11:00:00Z', {
            attendees: [{ self: true, responseStatus: 'declined' }],
          }),
          timed('yes', 'Accepted', '2026-08-04T12:00:00Z', {
            attendees: [{ self: true, responseStatus: 'accepted' }],
          }),
        ],
      },
    })

    expect((await listAgenda(api, WINDOW)).map((e) => e.id)).toEqual(['keep', 'nope', 'yes'])
    expect((await listAgenda(api, WINDOW, { includeDeclined: false })).map((e) => e.id)).toEqual([
      'keep',
      'yes',
    ])
  })

  it('asks only the calendars it was given, so a watched colleague stays off the agenda', async () => {
    const { api, seen } = googleApi({
      [CAL_LIST]: {
        items: [
          { id: 'primary', summary: 'Me', accessRole: 'owner' },
          { id: 'jane', summary: 'Jane', accessRole: 'reader' },
        ],
      },
      [eventsUrl('primary')]: { items: [timed('mine', 'Mine', '2026-08-04T09:00:00Z')] },
      [eventsUrl('jane')]: { items: [timed('hers', 'Hers', '2026-08-04T10:00:00Z')] },
    })

    const events = await listAgenda(api, WINDOW)

    expect(events.map((e) => e.id)).toEqual(['mine'])
    expect(seen.some((u) => u.includes(encodeURIComponent('jane')))).toBe(false)
  })

  it('applies overrides to readable calendars by declared ID, not to deleted or free/busy-only calendars', async () => {
    const { api } = googleApi({
      [CAL_LIST]: {
        items: [
          { id: 'me@example.com', summary: 'Me', primary: true, accessRole: 'owner' },
          { id: 'hidden', summary: 'Hidden', hidden: true, accessRole: 'owner' },
          { id: 'room', summary: 'Room', accessRole: 'freeBusyReader' },
          { id: 'old', summary: 'Old', accessRole: 'owner', deleted: true },
        ],
      },
      [eventsUrl('me@example.com')]: { items: [timed('mine', 'Mine', '2026-08-04T09:00:00Z')] },
      [eventsUrl('hidden')]: { items: [timed('override', 'Override', '2026-08-04T10:00:00Z')] },
    })
    const agenda = await listAgenda(api, WINDOW, {
      overrides: { primary: false, hidden: true, room: true, old: true },
    })
    expect(agenda.map(({ id }) => id)).toEqual(['mine', 'override'])
  })

  it('marks each event with whose calendar it came from, and its colour', async () => {
    const { api } = googleApi({
      [CAL_LIST]: {
        items: [
          { id: 'primary', summary: 'Me', accessRole: 'owner', backgroundColor: '#039be5' },
          { id: 'jane', summary: 'Jane Doe', accessRole: 'reader', backgroundColor: '#d50000' },
        ],
      },
      [eventsUrl('primary')]: { items: [timed('mine', 'Mine', '2026-08-04T09:00:00Z')] },
      [eventsUrl('jane')]: { items: [timed('hers', 'Hers', '2026-08-04T10:00:00Z')] },
    })

    const events = await listAgenda(api, WINDOW, { overrides: { jane: true } })

    expect(events.map((e) => [e.title, e.mine, e.calendarName, e.color])).toEqual([
      ['Mine', true, 'Me', '#039be5'],
      ['Hers', false, 'Jane Doe', '#d50000'],
    ])
  })

  it('merges calendars and sorts by start, all-day first on the same day', async () => {
    const { api } = googleApi({
      [CAL_LIST]: {
        items: [
          { id: 'primary', summary: 'Me', accessRole: 'owner' },
          { id: 'team', summary: 'Team', accessRole: 'owner' },
        ],
      },
      [eventsUrl('primary')]: {
        items: [
          timed('noon', 'Noon', '2026-08-04T12:00:00Z'),
          {
            id: 'offsite',
            summary: 'Offsite',
            htmlLink: 'h',
            start: { date: '2026-08-04' },
            end: { date: '2026-08-05' },
          },
        ],
      },
      [eventsUrl('team')]: { items: [timed('nine', 'Nine', '2026-08-04T09:00:00Z')] },
    })

    const agenda = await listAgenda(api, WINDOW)

    expect(agenda.map((e) => e.id)).toEqual(['offsite', 'nine', 'noon'])
    expect(agenda[0]).toMatchObject({ allDay: true, calendarName: 'Me' })
    expect(agenda[1]).toMatchObject({ allDay: false, calendarName: 'Team' })
  })

  it('carries Google’s own permalink through — the link written into a task', async () => {
    const { api } = googleApi({
      [CAL_LIST]: { items: [{ id: 'primary', summary: 'Me', accessRole: 'owner' }] },
      [eventsUrl('primary')]: {
        items: [
          timed('e1', 'Review', '2026-08-04T09:00:00Z', {
            hangoutLink: 'https://meet.google.com/x',
          }),
        ],
      },
    })

    const [event] = await listAgenda(api, WINDOW)

    expect(event).toMatchObject({
      htmlLink: 'https://calendar.google.com/event?eid=e1',
      meetLink: 'https://meet.google.com/x',
    })
  })

  it('follows pagination, so an afternoon is not silently missing', async () => {
    const { api } = googleApi({
      [CAL_LIST]: { items: [{ id: 'primary', summary: 'Me', accessRole: 'owner' }] },
      [eventsUrl('primary')]: [
        { items: [timed('a', 'A', '2026-08-04T09:00:00Z')], nextPageToken: 'p2' },
        { items: [timed('b', 'B', '2026-08-04T15:00:00Z')] },
      ],
    })

    expect((await listAgenda(api, WINDOW)).map((e) => e.id)).toEqual(['a', 'b'])
  })

  it('renders an untitled event rather than an empty row', async () => {
    const { api } = googleApi({
      [CAL_LIST]: { items: [{ id: 'primary', summary: 'Me', accessRole: 'owner' }] },
      [eventsUrl('primary')]: {
        items: [{ id: 'e1', htmlLink: 'h', start: { dateTime: '2026-08-04T09:00:00Z' }, end: {} }],
      },
    })

    expect((await listAgenda(api, WINDOW))[0]!.title).toBe('(no title)')
  })

  it('surfaces an invitation the user has not answered', async () => {
    const { api } = googleApi({
      [CAL_LIST]: { items: [{ id: 'primary', summary: 'Me', accessRole: 'owner' }] },
      [eventsUrl('primary')]: {
        items: [
          timed('ask', 'Design review', '2026-08-04T09:00:00Z', {
            attendees: [
              { self: true, responseStatus: 'needsAction', email: 'me@syv.ai' },
              { responseStatus: 'accepted', email: 'jane@syv.ai' },
            ],
          }),
        ],
      },
    })

    expect((await listAgenda(api, WINDOW))[0]!.myResponse).toBe('needsAction')
  })

  it('leaves myResponse null for an event with no attendees', async () => {
    const { api } = googleApi({
      [CAL_LIST]: { items: [{ id: 'primary', summary: 'Me', accessRole: 'owner' }] },
      [eventsUrl('primary')]: { items: [timed('solo', 'Write plan', '2026-08-04T09:00:00Z')] },
    })

    const [event] = await listAgenda(api, WINDOW)
    expect(event!.myResponse).toBeNull()
    expect(event!.attendeeCount).toBe(0)
  })

  it('drops workingLocation events, which Google creates every day', async () => {
    const { api } = googleApi({
      [CAL_LIST]: { items: [{ id: 'primary', summary: 'Me', accessRole: 'owner' }] },
      [eventsUrl('primary')]: {
        items: [
          timed('office', 'Office', '2026-08-04T00:00:00Z', { eventType: 'workingLocation' }),
          timed('real', 'Stand-up', '2026-08-04T09:00:00Z'),
        ],
      },
    })

    expect((await listAgenda(api, WINDOW)).map((e) => e.id)).toEqual(['real'])
  })

  it('marks out-of-office and focus-time so they do not read as meetings', async () => {
    const { api } = googleApi({
      [CAL_LIST]: { items: [{ id: 'primary', summary: 'Me', accessRole: 'owner' }] },
      [eventsUrl('primary')]: {
        items: [
          timed('ooo', 'Out of office', '2026-08-04T09:00:00Z', { eventType: 'outOfOffice' }),
          timed('focus', 'Focus', '2026-08-04T10:00:00Z', { eventType: 'focusTime' }),
          timed('meet', 'Sync', '2026-08-04T11:00:00Z'),
        ],
      },
    })

    expect((await listAgenda(api, WINDOW)).map((e) => e.kind)).toEqual([
      'outOfOffice',
      'focusTime',
      'default',
    ])
  })

  it('marks a transparent event as not blocking time', async () => {
    const { api } = googleApi({
      [CAL_LIST]: { items: [{ id: 'primary', summary: 'Me', accessRole: 'owner' }] },
      [eventsUrl('primary')]: {
        items: [
          timed('free', 'FYI: release', '2026-08-04T09:00:00Z', { transparency: 'transparent' }),
          timed('busy', 'Interview', '2026-08-04T10:00:00Z'),
        ],
      },
    })

    expect((await listAgenda(api, WINDOW)).map((e) => e.busy)).toEqual([false, true])
  })

  it('prefers a conferenceData entry point over hangoutLink, so Zoom and Teams work', async () => {
    const { api } = googleApi({
      [CAL_LIST]: { items: [{ id: 'primary', summary: 'Me', accessRole: 'owner' }] },
      [eventsUrl('primary')]: {
        items: [
          timed('z', 'Client call', '2026-08-04T09:00:00Z', {
            conferenceData: {
              entryPoints: [
                { entryPointType: 'phone', uri: 'tel:+4512345678' },
                { entryPointType: 'video', uri: 'https://syv.zoom.us/j/123' },
              ],
            },
          }),
        ],
      },
    })

    expect((await listAgenda(api, WINDOW))[0]!.conferenceUrl).toBe('https://syv.zoom.us/j/123')
  })

  it('falls back to hangoutLink when there is no conferenceData', async () => {
    const { api } = googleApi({
      [CAL_LIST]: { items: [{ id: 'primary', summary: 'Me', accessRole: 'owner' }] },
      [eventsUrl('primary')]: {
        items: [
          timed('m', 'Sync', '2026-08-04T09:00:00Z', {
            hangoutLink: 'https://meet.google.com/abc',
          }),
        ],
      },
    })

    expect((await listAgenda(api, WINDOW))[0]!.conferenceUrl).toBe('https://meet.google.com/abc')
  })

  it('finds the join link in the body of a Teams invite Google did not create', async () => {
    const description = [
      '<div>________________________________________________________________________________</div>',
      '<div>Microsoft Teams Need help? <a href="https://aka.ms/JoinTeamsMeeting">Join help</a></div>',
      '<div><a href="https://teams.microsoft.com/l/meetup-join/19%3ameeting_YjQ%40thread.v2/0',
      '?context=%7b%22Tid%22%3a%22aaa%22%2c%22Oid%22%3a%22bbb%22%7d">Join the meeting now</a></div>',
      '<div>Meeting ID: 123 456 789 012</div>',
      '<div><a href="https://www.microsoft.com/en-us/microsoft-teams/">Learn More</a></div>',
    ].join('')
    const { api } = googleApi({
      [CAL_LIST]: { items: [{ id: 'primary', summary: 'Me', accessRole: 'owner' }] },
      [eventsUrl('primary')]: {
        items: [
          timed('t', 'Sprint review', '2026-08-04T09:00:00Z', {
            location: 'Microsoft Teams Meeting',
            description,
          }),
        ],
      },
    })

    expect((await listAgenda(api, WINDOW))[0]!.conferenceUrl).toBe(
      'https://teams.microsoft.com/l/meetup-join/19%3ameeting_YjQ%40thread.v2/0' +
        '?context=%7b%22Tid%22%3a%22aaa%22%2c%22Oid%22%3a%22bbb%22%7d',
    )
  })

  it('reads no join link out of a body that only links to help pages', async () => {
    const { api } = googleApi({
      [CAL_LIST]: { items: [{ id: 'primary', summary: 'Me', accessRole: 'owner' }] },
      [eventsUrl('primary')]: {
        items: [
          timed('t', 'Coffee', '2026-08-04T09:00:00Z', {
            location: 'Kitchen',
            description: 'Notes: https://docs.google.com/document/d/1 and https://aka.ms/whatever',
          }),
        ],
      },
    })

    expect((await listAgenda(api, WINDOW))[0]!.conferenceUrl).toBeNull()
  })

  it('prefers conferenceData over a link in the body', async () => {
    const { api } = googleApi({
      [CAL_LIST]: { items: [{ id: 'primary', summary: 'Me', accessRole: 'owner' }] },
      [eventsUrl('primary')]: {
        items: [
          timed('t', 'Sync', '2026-08-04T09:00:00Z', {
            conferenceData: {
              entryPoints: [{ entryPointType: 'video', uri: 'https://syv.zoom.us/j/999' }],
            },
            description: 'Old room: https://teams.microsoft.com/l/meetup-join/19%3aold/0',
          }),
        ],
      },
    })

    expect((await listAgenda(api, WINDOW))[0]!.conferenceUrl).toBe('https://syv.zoom.us/j/999')
  })

  it('lets a per-event colour override the calendar colour', async () => {
    const { api } = googleApi({
      [CAL_LIST]: {
        items: [{ id: 'primary', summary: 'Me', accessRole: 'owner', backgroundColor: '#039be5' }],
      },
      [COLORS]: { event: { '5': { background: '#fbd75b' } } },
      [eventsUrl('primary')]: {
        items: [
          timed('tinted', 'Deadline', '2026-08-04T09:00:00Z', { colorId: '5' }),
          timed('plain', 'Sync', '2026-08-04T10:00:00Z'),
        ],
      },
    })

    expect((await listAgenda(api, WINDOW)).map((e) => e.color)).toEqual(['#fbd75b', '#039be5'])
  })

  it('offers RSVP only for a guest on an owned calendar, never the organizer or a subscribed copy', async () => {
    const guest = { self: true, email: 'me@example.test', responseStatus: 'accepted' }
    const { api } = googleApi({
      [CAL_LIST]: {
        items: [
          { id: 'primary', summary: 'Me', accessRole: 'owner' },
          { id: 'watched', summary: 'Watched', accessRole: 'reader' },
        ],
      },
      [eventsUrl('primary')]: {
        items: [
          timed('invited', 'Invited', '2026-08-04T09:00:00Z', {
            organizer: { email: 'other@example.test' },
            attendees: [guest],
          }),
          timed('organizer', 'Organizer', '2026-08-04T10:00:00Z', {
            organizer: { self: true },
            attendees: [guest],
          }),
          timed('solo', 'Solo', '2026-08-04T11:00:00Z'),
        ],
      },
      [eventsUrl('watched')]: {
        items: [timed('subscribed', 'Subscribed', '2026-08-04T12:00:00Z', { attendees: [guest] })],
      },
    })
    const events = await listAgenda(api, WINDOW, { overrides: { watched: true } })
    expect(events.filter((event) => event.canRespond).map((event) => event.id)).toEqual(['invited'])
  })

  it('counts attendees and names the organizer', async () => {
    const { api } = googleApi({
      [CAL_LIST]: { items: [{ id: 'primary', summary: 'Me', accessRole: 'owner' }] },
      [eventsUrl('primary')]: {
        items: [
          timed('big', 'All hands', '2026-08-04T09:00:00Z', {
            organizer: { displayName: 'Jane Doe', email: 'jane@syv.ai' },
            attendees: [
              { self: true, responseStatus: 'accepted', email: 'me@syv.ai' },
              { responseStatus: 'accepted', email: 'jane@syv.ai' },
              { responseStatus: 'needsAction', email: 'sam@syv.ai' },
            ],
          }),
        ],
      },
    })

    const [event] = await listAgenda(api, WINDOW)
    expect(event!.attendeeCount).toBe(3)
    expect(event!.organizer).toBe('Jane Doe')
    expect(event!.organizerEmail).toBe('jane@syv.ai')
  })

  it('does not count a meeting room as an attendee', async () => {
    const { api } = googleApi({
      [CAL_LIST]: { items: [{ id: 'primary', summary: 'Me', accessRole: 'owner' }] },
      [eventsUrl('primary')]: {
        items: [
          timed('room', 'Workshop', '2026-08-04T09:00:00Z', {
            attendees: [
              { self: true, responseStatus: 'accepted', email: 'me@syv.ai' },
              { resource: true, email: 'room3@syv.ai', displayName: 'Meeting Room 3' },
            ],
          }),
        ],
      },
    })

    expect((await listAgenda(api, WINDOW))[0]!.attendeeCount).toBe(1)
  })

  it('marks an instance of a recurring series', async () => {
    const { api } = googleApi({
      [CAL_LIST]: { items: [{ id: 'primary', summary: 'Me', accessRole: 'owner' }] },
      [eventsUrl('primary')]: {
        items: [
          timed('weekly', 'Stand-up', '2026-08-04T09:00:00Z', { recurringEventId: 'series-1' }),
          timed('once', 'Interview', '2026-08-04T10:00:00Z'),
        ],
      },
    })

    expect((await listAgenda(api, WINDOW)).map((e) => e.recurring)).toEqual([true, false])
  })

  it('carries the description through', async () => {
    const { api } = googleApi({
      [CAL_LIST]: { items: [{ id: 'primary', summary: 'Me', accessRole: 'owner' }] },
      [eventsUrl('primary')]: {
        items: [
          timed('d', 'Board call', '2026-08-04T09:00:00Z', {
            description: 'Dial-in 555-0100, agenda in the deck',
          }),
        ],
      },
    })

    expect((await listAgenda(api, WINDOW))[0]!.description).toBe(
      'Dial-in 555-0100, agenda in the deck',
    )
  })
})

describe('refusals are classified, not passed through raw', () => {
  it('reads a 401 as reconnect', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: false,
      status: 401,
      text: async () => '{}',
      json: async () => ({}),
    })) as unknown as typeof globalThis.fetch
    const api = new GoogleApi({ accessToken: async () => 'at', fetch: fetchImpl })

    await expect(api.get('https://x')).rejects.toMatchObject({ code: 'reconnect' })
  })

  it('separates a rate limit from a missing scope — both arrive as 403', async () => {
    const body = (reason: string) => JSON.stringify({ error: { errors: [{ reason }] } })

    for (const [reason, code] of [
      ['rateLimitExceeded', 'rate-limit'],
      ['insufficientPermissions', 'scope'],
    ] as const) {
      const fetchImpl = vi.fn(async () => ({
        ok: false,
        status: 403,
        text: async () => body(reason),
        json: async () => JSON.parse(body(reason)),
      })) as unknown as typeof globalThis.fetch
      const api = new GoogleApi({ accessToken: async () => 'at', fetch: fetchImpl })

      await expect(api.get('https://x')).rejects.toMatchObject({ code })
    }
  })

  it('reports a dead grant as reconnect before any request is made', async () => {
    const fetchImpl = vi.fn() as unknown as typeof globalThis.fetch
    const api = new GoogleApi({
      accessToken: async () => {
        throw new GoogleReconnectRequiredError()
      },
      fetch: fetchImpl,
    })

    await expect(api.get('https://x')).rejects.toMatchObject({ code: 'reconnect' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})

describe('calendar writes', () => {
  function writable(event?: Record<string, unknown>) {
    const writes: { url: string; method: string; body: unknown; ifMatch?: string }[] = []
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      if (method !== 'GET') {
        writes.push({
          url,
          method,
          body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
          ...(new Headers(init?.headers).get('If-Match') === null
            ? {}
            : { ifMatch: new Headers(init?.headers).get('If-Match')! }),
        })
        return {
          ok: true,
          status: 200,
          json: async () => ({ id: 'ev-1' }),
          text: async (): Promise<string> => '{}',
        }
      }
      return {
        ok: true,
        status: 200,
        json: async () => event ?? {},
        text: async (): Promise<string> => JSON.stringify(event ?? {}),
      }
    }) as unknown as typeof globalThis.fetch
    return {
      writes,
      api: new GoogleApi({ accessToken: async () => 'at-1', fetch: fetchImpl }),
    }
  }

  const PRIMARY = 'https://www.googleapis.com/calendar/v3/calendars/primary/events'
  const SOLO = { id: 'ev-1', summary: 'Deep work' }
  const WITH_ATTENDEES = {
    id: 'ev-2',
    summary: 'Q2 review',
    attendees: [{ email: 'ada@syv.ai' }, { email: 'bo@syv.ai' }],
  }

  it('creates a timed event with dateTime and a time zone', async () => {
    const { writes, api } = writable()

    const result = await createEvent(api, {
      title: 'Deep work',
      start: '2026-08-06T09:00:00Z',
      end: '2026-08-06T11:00:00Z',
    })

    expect(writes).toHaveLength(1)
    expect(writes[0]!.method).toBe('POST')
    expect(writes[0]!.url).toContain(PRIMARY)
    const body = writes[0]!.body as { start: Record<string, string>; end: Record<string, string> }
    expect(body.start.dateTime).toBe('2026-08-06T09:00:00Z')
    expect(body.start.date).toBeUndefined()
    expect(body.start.timeZone).toBeTruthy()
    expect(result.id).toBe('ev-1')
  })

  it('creates an all-day event with date, not dateTime', async () => {
    const { writes, api } = writable()

    await createEvent(api, {
      title: 'Off',
      start: '2026-08-06',
      end: '2026-08-07',
      allDay: true,
    })

    const body = writes[0]!.body as { start: Record<string, string>; end: Record<string, string> }
    expect(body.start.date).toBe('2026-08-06')
    expect(body.start.dateTime).toBeUndefined()
    expect(body.end.date).toBe('2026-08-07')
  })

  it('carries sendUpdates=none on every write', async () => {
    const { writes, api } = writable(SOLO)

    await createEvent(api, {
      title: 'A',
      start: '2026-08-06T09:00:00Z',
      end: '2026-08-06T10:00:00Z',
    })
    await updateEvent(api, 'ev-1', { start: '2026-08-06T10:00:00Z' })
    await deleteEvent(api, 'ev-1')

    expect(writes).toHaveLength(3)
    for (const write of writes) expect(write.url).toContain('sendUpdates=none')
  })

  it('refuses to delete an event that has attendees, without calling Google', async () => {
    const { writes, api } = writable(WITH_ATTENDEES)

    let message = ''
    await deleteEvent(api, 'ev-2').catch((error: Error) => {
      message = error.message
    })
    expect(message).toMatch(/attendee/i)
    expect(message).not.toMatch(/Google Calendar/i)

    expect(writes).toHaveLength(0)
  })

  it('refuses to modify an event that has attendees, without calling Google', async () => {
    const { writes, api } = writable(WITH_ATTENDEES)

    let message = ''
    await updateEvent(api, 'ev-2', { description: 'Changed details' }).catch((error: Error) => {
      message = error.message
    })
    expect(message).toMatch(/attendee/i)
    expect(message).not.toMatch(/Google Calendar/i)

    expect(writes).toHaveLength(0)
  })

  it('deletes a solo event', async () => {
    const { writes, api } = writable(SOLO)

    await deleteEvent(api, 'ev-1')

    expect(writes).toHaveLength(1)
    expect(writes[0]!.method).toBe('DELETE')
    expect(writes[0]!.url).toContain('/events/ev-1')
  })

  it('moves a solo event by patching only what changed', async () => {
    const { writes, api } = writable(SOLO)

    await updateEvent(api, 'ev-1', { start: '2026-08-06T10:00:00Z', end: '2026-08-06T12:00:00Z' })

    expect(writes[0]!.method).toBe('PATCH')
    const body = writes[0]!.body as Record<string, unknown>
    expect(body.summary).toBeUndefined()
    expect(body).not.toHaveProperty('description')
    expect((body.start as Record<string, string>).dateTime).toBe('2026-08-06T10:00:00Z')
  })

  it.each(['Agenda\nNext steps', ''])(
    'patches an explicitly supplied description (%j)',
    async (description) => {
      const { writes, api } = writable({ ...SOLO, description: 'Previous details' })

      await updateEvent(api, 'ev-1', { description })

      expect(writes).toEqual([
        {
          method: 'PATCH',
          url: `${PRIMARY}/ev-1?sendUpdates=none`,
          body: { description },
        },
      ])
    },
  )

  it('treats an empty attendees array as no attendees', async () => {
    const { writes, api } = writable({ id: 'ev-1', summary: 'Deep work', attendees: [] })

    await deleteEvent(api, 'ev-1')

    expect(writes).toHaveLength(1)
  })

  describe('answering an invitation', () => {
    const INVITE = {
      id: 'ev-3',
      etag: 'etag-reviewed',
      summary: 'Q2 review',
      organizer: { email: 'bo@syv.ai' },
      attendees: [
        { email: 'bo@syv.ai', organizer: true, responseStatus: 'accepted' },
        { email: 'ada@syv.ai', self: true, responseStatus: 'needsAction', additionalGuests: 1 },
        { email: 'cy@syv.ai', responseStatus: 'declined' },
      ],
    }

    it("patches only the person's own entry, and tells the organizer", async () => {
      const { writes, api } = writable(INVITE)

      await respondToEvent(api, 'ev-3', 'tentative', 'can we move to 14:00?')

      expect(writes).toEqual([
        {
          method: 'PATCH',
          url: `${PRIMARY}/ev-3?sendUpdates=all`,
          ifMatch: 'etag-reviewed',
          body: {
            attendeesOmitted: true,
            attendees: [
              {
                email: 'ada@syv.ai',
                self: true,
                responseStatus: 'tentative',
                additionalGuests: 1,
                comment: 'can we move to 14:00?',
              },
            ],
          },
        },
      ])
    })

    it('answers an invitation on its exact non-primary calendar', async () => {
      const { writes, api } = writable(INVITE)

      await respondToEvent(api, 'ev-3', 'accepted', undefined, 'team-calendar@example.com')

      expect(writes[0]?.url).toBe(
        `https://www.googleapis.com/calendar/v3/calendars/team-calendar%40example.com/events/ev-3?sendUpdates=all`,
      )
    })

    it('checks the loaded invitation before responding', async () => {
      const { writes, api } = writable(INVITE)
      let checked: unknown

      await respondToEvent(api, 'ev-3', 'accepted', undefined, 'primary', (event) => {
        checked = event
        throw new Error('invitation changed')
      }).catch(() => undefined)

      expect(checked).toMatchObject({ id: 'ev-3', summary: 'Q2 review' })
      expect(writes).toHaveLength(0)
    })

    it('refuses an event the person is not invited to', async () => {
      const { writes, api } = writable(WITH_ATTENDEES)

      await expect(respondToEvent(api, 'ev-2', 'accepted')).rejects.toThrow(/guest/)
      expect(writes).toHaveLength(0)
    })

    it('refuses an event the person organises', async () => {
      const { writes, api } = writable({
        ...INVITE,
        organizer: { email: 'ada@syv.ai', self: true },
      })

      let message = ''
      await respondToEvent(api, 'ev-3', 'declined').catch((error: Error) => {
        message = error.message
      })
      expect(message).toMatch(/organises/)
      expect(message).not.toMatch(/Google Calendar/i)
      expect(writes).toHaveLength(0)
    })
  })
})
