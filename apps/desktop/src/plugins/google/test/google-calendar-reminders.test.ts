import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createCalendarReminderReceipts } from '../main/calendar-reminder-receipts'
import { startCalendarReminders } from '../main/calendar-reminders'
import type { CalendarEvent } from '../main/calendar'

const roots: string[] = []
async function tempDir() {
  const path = await mkdtemp(join(tmpdir(), 'holi-calendar-receipts-'))
  roots.push(path)
  return path
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

const event = (patch: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id: 'event-1',
  title: 'Review',
  start: new Date(60_000).toISOString(),
  end: new Date(120_000).toISOString(),
  allDay: false,
  htmlLink: 'https://calendar.google.com/event?eid=abc',
  calendarId: 'cal',
  calendarName: 'Work',
  mine: true,
  color: null,
  myResponse: 'accepted',
  kind: 'default',
  busy: true,
  description: null,
  attendeeCount: 0,
  organizer: null,
  organizerEmail: null,
  conferenceUrl: null,
  recurring: false,
  reminders: { useDefault: true, overrides: [{ method: 'popup', minutes: 0 }] },
  defaultReminders: [{ method: 'popup', minutes: 0 }],
  ...patch,
})

describe('Google calendar reminder receipts', () => {
  it('survive restart, prune expiry and reject corrupt or unwritable files', async () => {
    const root = await tempDir()
    expect(await createCalendarReminderReceipts(root).claim('identity', 10_000, 1)).toBe(true)
    expect(await createCalendarReminderReceipts(root).claim('identity', 10_000, 2)).toBe(false)
    expect(await createCalendarReminderReceipts(root).claim('identity', 10_000, 10_001)).toBe(false)
    expect(await createCalendarReminderReceipts(root).claim('identity', 20_000, 10_001)).toBe(true)
    const file = join(root, 'google-calendar-reminder-receipts.json')
    await writeFile(file, '{broken')
    await expect(createCalendarReminderReceipts(root).claim('other', 20_000, 1)).rejects.toThrow()
    const blocker = join(root, 'blocker')
    await writeFile(blocker, 'not a directory')
    await expect(
      createCalendarReminderReceipts(join(blocker, 'child')).claim('x', 5, 1),
    ).rejects.toThrow()
  })

  it('uses popup defaults and overrides only, ignores email and disabled reminders', async () => {
    const root = await tempDir()
    const notice = vi.fn()
    const make = (events: CalendarEvent[]) =>
      startCalendarReminders({
        ctx: {
          vaults: async () => [{ remote: 'a/b', root: '/vault' }],
          notify: notice,
          navigate: vi.fn(),
        },
        accounts: {
          list: () => [{ sub: 'c' }],
          bindingFor: async () => ({
            session: { googleSubject: 's' },
            revision: 'x',
            isCurrent: () => true,
          }),
          onChange: () => () => {},
        } as never,
        readSettings: async () => ({ calendars: {} }),
        dataForSession: () => ({ fetchAgenda: async () => events }) as never,
        receipts: createCalendarReminderReceipts(root),
        now: () => new Date(60_000),
        setInterval: () => 1 as never,
        clearInterval: () => {},
      })
    const mailOnly = event({
      reminders: { useDefault: false, overrides: [{ method: 'email', minutes: 0 }] },
    })
    const defaults = make([
      event({
        defaultReminders: [
          { method: 'popup', minutes: 0 },
          { method: 'popup', minutes: 0 },
          { method: 'email', minutes: 0 },
        ],
      }),
    ])
    await defaults.refresh()
    await defaults.close()
    expect(notice).toHaveBeenCalledTimes(1)
    const overrides = make([mailOnly])
    await overrides.refresh()
    await overrides.close()
    expect(notice).toHaveBeenCalledTimes(1)
  })

  it('interprets floating timed and all-day starts in their declared calendar zones', async () => {
    const root = await tempDir()
    const notice = vi.fn()
    const navigate = vi.fn()
    let current = true
    let at = new Date('2026-01-01T18:00:00Z')
    const binding = {
      session: { googleSubject: 'person' },
      revision: '1',
      isCurrent: () => current,
    }
    const handle = startCalendarReminders({
      ctx: { vaults: async () => [{ remote: 'a/b', root: '/v' }], notify: notice, navigate },
      accounts: {
        list: () => [{ sub: 'c' }],
        bindingFor: async () => binding,
        onChange: () => () => {},
      } as never,
      readSettings: async () => ({ calendars: {} }),
      dataForSession: () =>
        ({
          fetchAgenda: async () => [
            event({
              start: '2026-01-01T10:00:00',
              startTimeZone: 'America/Los_Angeles',
              htmlLink: undefined,
            }),
            event({ id: 'floating-no-zone', start: '2026-01-01T10:00:00' }),
            event({
              id: 'all-day',
              start: '2026-01-01',
              allDay: true,
              calendarTimeZone: 'America/Los_Angeles',
            }),
          ],
        }) as never,
      receipts: createCalendarReminderReceipts(root),
      now: () => at,
      setInterval: () => 1 as never,
      clearInterval: () => {},
    })
    await handle.refresh()
    expect(notice).toHaveBeenCalledTimes(1)
    const click = notice.mock.calls[0]?.[0].onClick
    expect(click).toBeTypeOf('function')
    current = false
    click?.()
    await vi.waitFor(() => expect(navigate).not.toHaveBeenCalled())
    current = true
    click?.()
    await vi.waitFor(() =>
      expect(navigate).toHaveBeenCalledWith('a/b', 'open-calendar-event', {
        expectedAccountSub: 'c',
        expectedBindingRevision: '1',
        calendarId: 'cal',
        eventId: 'event-1',
        start: '2026-01-01T18:00:00.000Z',
        allDay: false,
      }),
    )
    at = new Date('2026-01-01T08:00:00Z')
    await handle.refresh()
    expect(notice).toHaveBeenCalledTimes(2)
    notice.mock.calls[1]?.[0].onClick?.()
    await vi.waitFor(() =>
      expect(navigate).toHaveBeenLastCalledWith('a/b', 'open-calendar-event', {
        expectedAccountSub: 'c',
        expectedBindingRevision: '1',
        calendarId: 'cal',
        eventId: 'all-day',
        start: '2026-01-01',
        allDay: true,
      }),
    )
    await handle.close()
  })

  it('re-reads calendar settings and honors removed, declined, or disabled reminders', async () => {
    const root = await tempDir()
    const notice = vi.fn()
    let settings = { calendars: {} }
    let events = [event()]
    const handle = startCalendarReminders({
      ctx: {
        vaults: async () => [{ remote: 'a/b', root: '/v' }],
        notify: notice,
        navigate: vi.fn(),
      },
      accounts: {
        list: () => [{ sub: 'c' }],
        bindingFor: async () => ({
          session: { googleSubject: 'person' },
          revision: '1',
          isCurrent: () => true,
        }),
        onChange: () => () => {},
      } as never,
      readSettings: async () => settings,
      dataForSession: () =>
        ({
          fetchAgenda: async (_window: unknown, calendars: Record<string, boolean>) =>
            calendars.removed === false ? [] : events,
        }) as never,
      receipts: createCalendarReminderReceipts(root),
      now: () => new Date(60_000),
      setInterval: () => 1 as never,
      clearInterval: () => {},
    })
    await handle.refresh()
    events = [event({ id: 'removed' })]
    settings = { calendars: { removed: false } }
    await handle.refresh()
    events = [event({ id: 'declined', myResponse: 'declined' })]
    settings = { calendars: {} }
    await handle.refresh()
    await handle.close()
    expect(notice).toHaveBeenCalledTimes(1)
  })

  it('delivers per physical subject across vaults once, and allows a distinct subject', async () => {
    const root = await tempDir()
    const notice = vi.fn()
    const vaults = [
      { remote: 'a/one', root: '/one' },
      { remote: 'a/two', root: '/two' },
    ]
    const handle = startCalendarReminders({
      ctx: { vaults: async () => vaults, notify: notice, navigate: vi.fn() },
      accounts: {
        list: () => [{ sub: 'c' }],
        bindingFor: async (remote: string) => ({
          session: { googleSubject: remote === 'a/two' ? 'other' : 'same' },
          revision: '1',
          isCurrent: () => true,
        }),
        onChange: () => () => {},
      } as never,
      readSettings: async () => ({ calendars: {} }),
      dataForSession: () => ({ fetchAgenda: async () => [event()] }) as never,
      receipts: createCalendarReminderReceipts(root),
      now: () => new Date(60_000),
      setInterval: () => 1 as never,
      clearInterval: () => {},
    })
    await handle.refresh()
    await handle.close()
    expect(notice).toHaveBeenCalledTimes(2)
  })

  it('drops reminders that expire during a delayed fetch for both vaults sharing a subject', async () => {
    const root = await tempDir()
    const notice = vi.fn()
    const fireAt = new Date('2026-02-01T10:00:00Z').getTime()
    let at = new Date(fireAt - 4 * 60_000 - 59_000)
    let calls = 0
    const vaults = [
      { remote: 'a/one', root: '/one' },
      { remote: 'a/two', root: '/two' },
    ]
    const receipts = createCalendarReminderReceipts(root)
    const handle = startCalendarReminders({
      ctx: { vaults: async () => vaults, notify: notice, navigate: vi.fn() },
      accounts: {
        list: () => [{ sub: 'c' }],
        bindingFor: async () => ({
          session: { googleSubject: 'shared' },
          revision: '1',
          isCurrent: () => true,
        }),
        onChange: () => () => {},
      } as never,
      readSettings: async () => ({ calendars: {} }),
      dataForSession: () =>
        ({
          fetchAgenda: async () => {
            if (++calls === 1) at = new Date(fireAt + 5 * 60_000 + 1_000)
            return [event({ start: new Date(fireAt).toISOString() })]
          },
        }) as never,
      receipts,
      now: () => at,
      setInterval: () => 1 as never,
      clearInterval: () => {},
    })
    await handle.refresh()
    await handle.close()
    expect(notice).not.toHaveBeenCalled()
    expect(
      await receipts.claim(
        JSON.stringify(['shared', 'cal', 'event-1', new Date(fireAt).toISOString(), 0]),
        fireAt + 5 * 60_000,
        fireAt,
      ),
    ).toBe(true)
  })

  it('deduplicates a shared subject across vaults, refreshes, and runtime restarts', async () => {
    const root = await tempDir()
    const notice = vi.fn()
    const vaults = [
      { remote: 'a/one', root: '/one' },
      { remote: 'a/two', root: '/two' },
    ]
    const receipts = createCalendarReminderReceipts(root)
    const start = () =>
      startCalendarReminders({
        ctx: { vaults: async () => vaults, notify: notice, navigate: vi.fn() },
        accounts: {
          list: () => [{ sub: 'c' }],
          bindingFor: async () => ({
            session: { googleSubject: 'same-person' },
            revision: '1',
            isCurrent: () => true,
          }),
          onChange: () => () => {},
        } as never,
        readSettings: async () => ({ calendars: {} }),
        dataForSession: () => ({ fetchAgenda: async () => [event()] }) as never,
        receipts,
        now: () => new Date(60_000),
        setInterval: () => 1 as never,
        clearInterval: () => {},
      })
    const first = start()
    await first.refresh()
    await first.refresh()
    await first.close()
    expect(notice).toHaveBeenCalledTimes(1)
    const restarted = start()
    await restarted.refresh()
    await restarted.close()
    expect(notice).toHaveBeenCalledTimes(1)
  })

  it('filters explicit overrides and accepts the maximum reminder offset', async () => {
    const root = await tempDir()
    const notice = vi.fn()
    const events = [
      event({
        id: 'valid-one-minute',
        title: 'One minute',
        start: new Date(120_000).toISOString(),
        reminders: {
          useDefault: false,
          overrides: [
            ...[0, 1, 1, -1, 40_321, 1.5].map((minutes) => ({ method: 'popup' as const, minutes })),
            { method: 'email', minutes: 1 },
          ],
        },
      }),
      event({
        id: 'disabled',
        title: 'Disabled',
        start: new Date(120_000).toISOString(),
        reminders: { useDefault: false, overrides: [] },
      }),
      event({
        id: 'maximum',
        title: 'Maximum',
        start: new Date(40_320 * 60_000).toISOString(),
        reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 40_320 }] },
      }),
      event({ id: 'too-old', title: 'Too old', start: new Date(-6 * 60_000).toISOString() }),
    ]
    const handle = startCalendarReminders({
      ctx: {
        vaults: async () => [{ remote: 'a/b', root: '/v' }],
        notify: notice,
        navigate: vi.fn(),
      },
      accounts: {
        list: () => [{ sub: 'c' }],
        bindingFor: async () => ({
          session: { googleSubject: 's' },
          revision: '1',
          isCurrent: () => true,
        }),
        onChange: () => () => {},
      } as never,
      readSettings: async () => ({ calendars: {} }),
      dataForSession: () => ({ fetchAgenda: async () => events }) as never,
      receipts: createCalendarReminderReceipts(root),
      now: () => new Date(60_000),
      setInterval: () => 1 as never,
      clearInterval: () => {},
    })
    await handle.refresh()
    await handle.close()
    expect(notice.mock.calls.map(([item]) => item.title)).toEqual(['One minute', 'Maximum'])
  })

  it('resolves all-day midnight across DST and skips missing or invalid zones', async () => {
    const root = await tempDir()
    const notice = vi.fn()
    const handle = startCalendarReminders({
      ctx: {
        vaults: async () => [{ remote: 'a/b', root: '/v' }],
        notify: notice,
        navigate: vi.fn(),
      },
      accounts: {
        list: () => [{ sub: 'c' }],
        bindingFor: async () => ({
          session: { googleSubject: 's' },
          revision: '1',
          isCurrent: () => true,
        }),
        onChange: () => () => {},
      } as never,
      readSettings: async () => ({ calendars: {} }),
      dataForSession: () =>
        ({
          fetchAgenda: async () => [
            event({
              id: 'dst',
              title: 'DST midnight',
              start: '2026-03-09',
              allDay: true,
              calendarTimeZone: 'America/New_York',
            }),
            event({
              id: 'no-zone',
              title: 'No zone',
              start: '2026-03-09',
              allDay: true,
              calendarTimeZone: undefined,
            }),
            event({
              id: 'bad-zone',
              title: 'Bad zone',
              start: '2026-03-09',
              allDay: true,
              calendarTimeZone: 'Not/A_Zone',
            }),
          ],
        }) as never,
      receipts: createCalendarReminderReceipts(root),
      now: () => new Date('2026-03-09T04:00:00Z'),
      setInterval: () => 1 as never,
      clearInterval: () => {},
    })
    await handle.refresh()
    await handle.close()
    expect(notice.mock.calls.map(([item]) => item.title)).toEqual(['DST midnight'])
  })

  it('deduplicates across refreshes and refuses delivery after shutdown', async () => {
    const root = await tempDir()
    const notice = vi.fn()
    const data = { fetchAgenda: vi.fn(async () => [event()]) }
    let release!: (events: CalendarEvent[]) => void
    const blocked = new Promise<CalendarEvent[]>((resolve) => {
      release = resolve
    })
    data.fetchAgenda.mockImplementationOnce(async () => blocked)
    const binding = {
      session: { googleSubject: 'person' },
      revision: '1',
      isCurrent: () => true,
    }
    const handle = startCalendarReminders({
      ctx: {
        vaults: async () => [{ remote: 'a/b', root: '/v' }],
        notify: notice,
        navigate: vi.fn(),
      },
      accounts: {
        list: () => [{ sub: 'c' }],
        bindingFor: async () => binding,
        onChange: () => () => {},
      } as never,
      readSettings: async () => ({ calendars: {} }),
      dataForSession: () => data as never,
      receipts: createCalendarReminderReceipts(root),
      now: () => new Date(60_000),
      setInterval: () => 1 as never,
      clearInterval: () => {},
    })
    const first = handle.refresh()
    await vi.waitFor(() => expect(data.fetchAgenda).toHaveBeenCalled())
    const closing = handle.close()
    release([event()])
    await Promise.all([closing, first])
    expect(notice).not.toHaveBeenCalled()
  })
})
