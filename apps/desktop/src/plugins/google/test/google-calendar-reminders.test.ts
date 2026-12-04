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
    expect(await createCalendarReminderReceipts(root).claim('identity', 10_000, 10_001)).toBe(true)
    const file = join(root, 'google-calendar-reminder-receipts.json')
    await writeFile(file, '{broken')
    await expect(createCalendarReminderReceipts(root).claim('other', 20_000, 1)).rejects.toThrow()
    await expect(
      createCalendarReminderReceipts(join('/dev/null', 'child')).claim('x', 5, 1),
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
          open: vi.fn(),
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
      ctx: { vaults: async () => [{ remote: 'a/b', root: '/v' }], notify: notice, open: vi.fn() },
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
    await handle.close()
    release([event()])
    await first
    expect(notice).not.toHaveBeenCalled()
  })
})
