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
          openExternal: vi.fn(),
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
    const openExternal = vi.fn()
    let current = true
    let at = new Date('2026-01-01T18:00:00Z')
    const binding = {
      session: { googleSubject: 'person' },
      revision: '1',
      isCurrent: () => current,
    }
    const handle = startCalendarReminders({
      ctx: { vaults: async () => [{ remote: 'a/b', root: '/v' }], notify: notice, openExternal },
      accounts: {
        list: () => [{ sub: 'c' }],
        bindingFor: async () => binding,
        onChange: () => () => {},
      } as never,
      readSettings: async () => ({ calendars: {} }),
      dataForSession: () =>
        ({
          fetchAgenda: async () => [
            event({ start: '2026-01-01T10:00:00', startTimeZone: 'America/Los_Angeles' }),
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
    await vi.waitFor(() => expect(openExternal).not.toHaveBeenCalled())
    current = true
    at = new Date('2026-01-01T08:00:00Z')
    await handle.refresh()
    expect(notice).toHaveBeenCalledTimes(2)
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
        openExternal: vi.fn(),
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
      ctx: { vaults: async () => vaults, notify: notice, openExternal: vi.fn() },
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
        openExternal: vi.fn(),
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
