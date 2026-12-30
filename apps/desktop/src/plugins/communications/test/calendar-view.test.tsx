import userEvent from '@testing-library/user-event'
import { format } from 'date-fns'
import { act, fireEvent, render, screen, waitFor } from '@/test/render'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { CalendarView } from '../renderer/calendar-view'
import { contactSuggestions, execute } from '../renderer/service-cap'
import type { CalendarEvent, ProviderService } from '@holi/shared'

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
                  start: new Date(new Date().setHours(10, 0, 0, 0)).toISOString(),
                  end: new Date(new Date().setHours(11, 0, 0, 0)).toISOString(),
                  timeZone: 'UTC',
                },
                attendees: [],
              },
            ],
          },
  ),
  createTask: vi.fn(),
  contactSuggestions: vi.fn(async () => []),
  ProviderExecutionError: class ProviderExecutionError extends Error {
    constructor(readonly error: { code: string; message: string }) {
      super(error.message)
    }
  },
}))

const service = {
  kind: 'calendar',
  provider: 'limited',
  account: 'account-a',
  operations: ['calendars', 'events'],
} as unknown as ProviderService<'calendar'>

const run = vi.mocked(execute)

afterEach(() => {
  vi.clearAllMocks()
  run.mockReset()
})

describe('CalendarView', () => {
  test('distinguishes an outage from an empty account and recovers by keyboard', async () => {
    const user = userEvent.setup()
    run.mockRejectedValueOnce(
      new (await import('../renderer/service-cap')).ProviderExecutionError({
        code: 'offline',
        message: 'Offline',
      }),
    )
    render(<CalendarView remote="owner/vault" service={service} />)
    expect(await screen.findByRole('alert')).toHaveTextContent(/offline/i)
    expect(screen.queryByText(/no calendars available/i)).toBeNull()
    screen.getByRole('button', { name: 'Retry' }).focus()
    await user.keyboard('{Enter}')
    expect(await screen.findByText('Planning')).toBeVisible()
    expect(screen.queryByRole('alert')).toBeNull()
  })
  test('keeps an event edit bound to the account that opened it', async () => {
    const event: CalendarEvent = {
      id: 'event-a',
      vault: 'owner/vault',
      provider: 'limited',
      account: 'account-a',
      calendarId: 'cal-a',
      title: 'Planning',
      status: 'confirmed',
      attendees: [],
      time: {
        kind: 'timed',
        start: new Date(new Date().setHours(10, 0, 0, 0)).toISOString(),
        end: new Date(new Date().setHours(11, 0, 0, 0)).toISOString(),
        timeZone: 'UTC',
      },
    }
    run.mockImplementation(async (_remote, _bound, operation) => {
      if (operation === 'calendars') return [{ id: 'cal-a', name: 'Work', writable: true }] as never
      if (operation === 'events') return { items: [event] } as never
      return undefined as never
    })
    const first = {
      ...service,
      operations: ['calendars', 'events', 'updateEvent'],
    } as ProviderService<'calendar'>
    const view = render(<CalendarView remote="owner/vault" service={first} />)
    fireEvent.click(await screen.findByText('Planning'))
    view.rerender(
      <CalendarView remote="owner/vault" service={{ ...first, account: 'account-b' }} />,
    )
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Changed' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(run).toHaveBeenCalledWith(
        'owner/vault',
        first,
        'updateEvent',
        expect.objectContaining({ eventId: 'event-a' }),
      ),
    )
  })

  test('requires an explicit writable calendar selection when creating across calendars', async () => {
    run.mockImplementation(async (_remote, _service, operation) => {
      if (operation === 'calendars')
        return [
          { id: 'cal-a', name: 'Work', writable: true },
          { id: 'cal-b', name: 'Personal', writable: true },
        ] as never
      if (operation === 'events') return { items: [] } as never
      return undefined as never
    })
    render(
      <CalendarView
        remote="owner/vault"
        service={{ ...service, operations: ['calendars', 'events', 'createEvent'] }}
      />,
    )
    fireEvent.click(await screen.findByRole('button', { name: 'New event' }))
    expect(screen.getByLabelText('Calendar')).toHaveTextContent('Work')
    fireEvent.click(screen.getByLabelText('Calendar'))
    fireEvent.click(await screen.findByRole('option', { name: 'Personal' }))
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Personal plan' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(run).toHaveBeenCalledWith(
        'owner/vault',
        expect.anything(),
        'createEvent',
        expect.objectContaining({ calendarId: 'cal-b' }),
      ),
    )
  })

  test('does not offer edits or contact lookup for a read-only event on a writable calendar', async () => {
    const event: CalendarEvent = {
      id: 'event-a',
      vault: 'owner/vault',
      provider: 'limited',
      account: 'account-a',
      calendarId: 'cal-a',
      title: 'Read only',
      status: 'confirmed',
      attendees: [],
      writable: false,
      time: {
        kind: 'timed',
        start: new Date().toISOString(),
        end: new Date(Date.now() + 60_000).toISOString(),
        timeZone: 'UTC',
      },
    }
    run.mockImplementation(
      async (_remote, _service, operation) =>
        (operation === 'calendars'
          ? [{ id: 'cal-a', name: 'Work', writable: true }]
          : { items: [event] }) as never,
    )
    render(
      <CalendarView
        remote="owner/vault"
        service={{ ...service, operations: ['calendars', 'events', 'updateEvent', 'deleteEvent'] }}
        contacts={{
          kind: 'contacts',
          provider: 'dav',
          account: 'contacts-a',
          operations: ['contacts'],
        }}
      />,
    )
    fireEvent.click(await screen.findByText('Read only'))
    expect(screen.getByRole('heading', { name: 'Event' })).toBeInTheDocument()
    expect(screen.queryByLabelText('Guests')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument()
    expect(contactSuggestions).not.toHaveBeenCalled()
  })

  test('offers explicit invitation responses and submits the selected response once', async () => {
    const event: CalendarEvent = {
      id: 'event-a',
      vault: 'owner/vault',
      provider: 'limited',
      account: 'account-a',
      calendarId: 'cal-a',
      revision: 'etag:2',
      title: 'Invitation',
      status: 'confirmed',
      attendees: [],
      invitation: { organizer: 'organizer@example.com' },
      time: {
        kind: 'timed',
        start: new Date().toISOString(),
        end: new Date(Date.now() + 60_000).toISOString(),
        timeZone: 'UTC',
      },
    }
    run.mockImplementation(
      async (_remote, _service, operation) =>
        (operation === 'calendars'
          ? [{ id: 'cal-a', name: 'Work', writable: true }]
          : { items: [event] }) as never,
    )
    render(
      <CalendarView
        remote="owner/vault"
        service={{ ...service, operations: ['calendars', 'events', 'respondEvent'] }}
      />,
    )
    fireEvent.click(await screen.findByText('Invitation'))
    fireEvent.click(screen.getByRole('button', { name: 'Accept' }))
    await waitFor(() =>
      expect(run).toHaveBeenCalledWith(
        'owner/vault',
        expect.anything(),
        'respondEvent',
        expect.objectContaining({
          eventId: 'event-a',
          expectedRevision: 'etag:2',
          response: 'accept',
        }),
      ),
    )
  })

  test('shows events from a read-only non-Google calendar without create controls', async () => {
    render(<CalendarView remote="owner/vault" service={service} />)
    await waitFor(() => expect(screen.getByText('Planning')).toBeInTheDocument())
    expect(screen.queryByRole('button', { name: 'New event' })).not.toBeInTheDocument()
  })

  test('opens the exact source occurrence outside the current date range', async () => {
    const event: CalendarEvent = {
      id: 'event-a',
      vault: 'owner/vault',
      provider: 'limited',
      account: 'account-a',
      calendarId: 'cal-a',
      title: 'Planning',
      status: 'confirmed',
      seriesId: 'event-a',
      recurrenceId: '2021-03-04T10:00:00.000Z',
      originalStart: { kind: 'timed', start: '2021-03-04T10:00:00.000Z', timeZone: 'UTC' },
      attendees: [],
      time: {
        kind: 'timed',
        start: '2021-03-04T10:00:00.000Z',
        end: '2021-03-04T11:00:00.000Z',
        timeZone: 'UTC',
      },
    }
    run.mockImplementation(
      async (_remote, _service, operation) =>
        (operation === 'calendars'
          ? [{ id: 'cal-a', name: 'Work', writable: true }]
          : { items: [event] }) as never,
    )
    render(
      <CalendarView
        remote="owner/vault"
        service={{ ...service, operations: ['calendars', 'events', 'updateEvent'] }}
        source={{
          provider: 'limited',
          account: 'account-a',
          vault: 'owner/vault',
          kind: 'calendar-event',
          id: 'event-a',
          calendarId: 'cal-a',
          start: '2021-03-04T10:00:00.000Z',
          allDay: false,
          recurrenceId: '2021-03-04T10:00:00.000Z',
        }}
      />,
    )
    expect(await screen.findByRole('heading', { name: 'Edit event' })).toBeInTheDocument()
    expect(screen.getByLabelText('Start')).toHaveValue(
      format(new Date(event.time.kind === 'timed' ? event.time.start : ''), "yyyy-MM-dd'T'HH:mm"),
    )
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled()
  })

  test('sends the observed revision when editing an event', async () => {
    const event: CalendarEvent = {
      id: 'event-a',
      vault: 'owner/vault',
      provider: 'limited',
      account: 'account-a',
      calendarId: 'cal-a',
      revision: 'etag:1',
      title: 'Planning',
      status: 'confirmed',
      attendees: [],
      time: {
        kind: 'timed',
        start: new Date().toISOString(),
        end: new Date(Date.now() + 60 * 60_000).toISOString(),
        timeZone: 'UTC',
      },
    }
    run.mockImplementation(
      async (_remote, _service, operation) =>
        (operation === 'calendars'
          ? [{ id: 'cal-a', name: 'Work', writable: true }]
          : { items: [event] }) as never,
    )
    render(
      <CalendarView
        remote="owner/vault"
        service={{ ...service, operations: ['calendars', 'events', 'updateEvent'] }}
        source={{
          provider: 'limited',
          account: 'account-a',
          vault: 'owner/vault',
          kind: 'calendar-event',
          id: 'event-a',
          calendarId: 'cal-a',
          start: event.time.kind === 'timed' ? event.time.start : '',
          allDay: false,
        }}
      />,
    )
    fireEvent.change(await screen.findByLabelText('Title'), { target: { value: 'Changed' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(run).toHaveBeenCalledWith(
        'owner/vault',
        expect.anything(),
        'updateEvent',
        expect.objectContaining({ expectedRevision: 'etag:1' }),
      ),
    )
  })

  test('keeps an uncertain write visible and prevents an immediate replay', async () => {
    run.mockImplementation(async (_remote, _service, operation) => {
      if (operation === 'calendars') return [{ id: 'cal-a', name: 'Work', writable: true }] as never
      if (operation === 'events') return { items: [] } as never
      if (operation === 'createEvent')
        throw new (await import('../renderer/service-cap')).ProviderExecutionError({
          code: 'uncertain',
          message: 'Save status uncertain',
        })
      return undefined as never
    })
    render(
      <CalendarView
        remote="owner/vault"
        service={{ ...service, operations: ['calendars', 'events', 'createEvent'] }}
      />,
    )
    fireEvent.click(await screen.findByRole('button', { name: 'New event' }))
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'New plan' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText(/may have completed/i)).toBeInTheDocument()
    expect(screen.getByLabelText('Title')).toHaveValue('New plan')
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    expect(run.mock.calls.filter((call) => call[2] === 'createEvent')).toHaveLength(1)
  })

  test('shows contact lookup failures while allowing manual attendee entry', async () => {
    run.mockImplementation(
      async (_remote, _service, operation) =>
        (operation === 'calendars'
          ? [{ id: 'cal-a', name: 'Work', writable: true }]
          : { items: [] }) as never,
    )
    vi.mocked(contactSuggestions).mockRejectedValueOnce(
      new (await import('../renderer/service-cap')).ProviderExecutionError({
        code: 'offline',
        message: 'Contacts are offline.',
      }),
    )
    render(
      <CalendarView
        remote="owner/vault"
        service={{ ...service, operations: ['calendars', 'events', 'createEvent'] }}
        contacts={{
          kind: 'contacts',
          provider: 'dav',
          account: 'contacts-a',
          operations: ['contacts'],
        }}
      />,
    )
    fireEvent.click(await screen.findByRole('button', { name: 'New event' }))
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Plan' } })
    fireEvent.change(screen.getByLabelText('Guests'), { target: { value: 'ada' } })
    expect(await screen.findByRole('alert')).toHaveTextContent(/contacts are unavailable/i)
    expect(screen.getByLabelText('Guests')).toHaveValue('ada')
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled()
  })

  test('allows manually entered attendees when contacts are unavailable', async () => {
    run.mockImplementation(
      async (_remote, _service, operation) =>
        (operation === 'calendars'
          ? [{ id: 'cal-a', name: 'Work', writable: true }]
          : { items: [] }) as never,
    )
    render(
      <CalendarView
        remote="owner/vault"
        service={{ ...service, operations: ['calendars', 'events', 'createEvent'] }}
      />,
    )
    expect(await screen.findByRole('button', { name: 'New event' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'New event' }))
    expect(await screen.findByRole('heading', { name: 'New event' })).toBeInTheDocument()
    expect(screen.getByLabelText('Guests')).toBeInTheDocument()
  })
})

test('removes a deleted Proton event only after the visible range refresh succeeds', async () => {
  vi.useFakeTimers()
  const start = new Date()
  start.setHours(10, 0, 0, 0)
  const end = new Date(start.getTime() + 3_600_000)
  const event: CalendarEvent = {
    id: 'remote-event',
    vault: 'owner/vault',
    provider: 'proton',
    account: service.account,
    calendarId: 'cal-a',
    title: 'Remotely deleted',
    status: 'confirmed',
    attendees: [],
    time: { kind: 'timed', start: start.toISOString(), end: end.toISOString(), timeZone: 'UTC' },
  }
  let items = [event]
  run.mockImplementation(
    async (_remote, _bound, operation) =>
      (operation === 'calendars'
        ? [{ id: 'cal-a', name: 'Work', writable: false }]
        : { items }) as never,
  )
  try {
    render(
      <CalendarView remote="owner/vault" service={{ ...service, provider: 'proton' }} visible />,
    )
    await act(async () => {})
    expect(screen.getByText('Remotely deleted')).toBeVisible()
    items = []
    await act(() => vi.advanceTimersByTimeAsync(60_000))
    expect(screen.queryByText('Remotely deleted')).not.toBeInTheDocument()
  } finally {
    vi.useRealTimers()
  }
})
