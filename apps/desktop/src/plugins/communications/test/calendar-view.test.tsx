import { render, screen, waitFor } from '@/test/render'
import { describe, expect, test, vi } from 'vitest'
import { CalendarView } from '../renderer/calendar-view'
import type { ProviderService } from '@holi/shared'

vi.mock('../renderer/service-cap', () => ({
  execute: vi.fn(
    async (_remote: string, _service: ProviderService<'calendar'>, operation: string) =>
      operation === 'calendars'
        ? [{ id: 'cal-a', name: 'Work', writable: false }]
        : {
            items: [
              {
                id: 'event-a',
                calendarId: 'cal-a',
                title: 'Planning',
                time: {
                  kind: 'timed',
                  start: new Date().toISOString(),
                  end: new Date(Date.now() + 60 * 60_000).toISOString(),
                  timeZone: 'UTC',
                },
                attendees: [],
              },
            ],
          },
  ),
  createTask: vi.fn(),
  contactSuggestions: vi.fn(async () => []),
}))

const service = {
  kind: 'calendar',
  provider: 'limited',
  account: 'account-a',
  operations: ['calendars', 'events'],
} as unknown as ProviderService<'calendar'>

describe('CalendarView', () => {
  test('shows events from a read-only non-Google calendar without create controls', async () => {
    render(<CalendarView remote="owner/vault" service={service} />)
    await waitFor(() => expect(screen.getByText('Planning')).toBeInTheDocument())
    expect(screen.queryByRole('button', { name: 'New event' })).not.toBeInTheDocument()
  })
})
