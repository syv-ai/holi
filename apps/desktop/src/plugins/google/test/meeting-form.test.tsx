import { act, render, screen, waitFor } from '@/test/render'
import userEvent from '@testing-library/user-event'
import { getDefaultStore } from 'jotai'
import { activeRemoteAtom } from '@/plugin-api'
import { StrictMode, useCallback, useState } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import {
  EventCard,
  type EventCardAnchor,
  type EventCardState,
  type EventDraft,
  type MeetingFormDraft,
} from '../renderer/calendar/event-card'
import type { MeetingInput, MeetingOperation } from '../main/meeting-creation'

const cap = vi.hoisted(() => ({
  meetingState: vi.fn(),
  createMeeting: vi.fn(),
  checkMeeting: vi.fn(),
  finishMeeting: vi.fn(),
  contacts: vi.fn(),
  guestSuggestions: vi.fn(),
}))
vi.mock('../renderer/google-cap', () => ({ googleCap: cap }))

const toastError = vi.hoisted(() => vi.fn())
vi.mock('sonner', async (original) => {
  const actual = await original<typeof import('sonner')>()
  return { ...actual, toast: Object.assign(vi.fn(), actual.toast, { error: toastError }) }
})

const draft: EventDraft = {
  title: 'Synthetic planning',
  location: '',
  description: '',
  date: '2027-01-12',
  dateEnd: '2027-01-12',
  start: '10:00',
  end: '11:00',
  allDay: false,
  calendarName: 'Primary',
  color: 'var(--primary)',
}
const identity = { remote: 'owner/repo', sub: 'synthetic-account' }
const op: MeetingOperation = {
  input: {
    operation: '11111111-1111-4111-8111-111111111111',
    sub: identity.sub,
    title: draft.title,
    start: '2027-01-12T10:00:00Z',
    end: '2027-01-12T11:00:00Z',
    allDay: false,
    location: '',
    description: 'First line\nSecond line',
    guests: ['guest@example.com'],
    meet: true,
  },
  eventId: '11111111111141118111111111111111',
  conferenceRequestId: '22222222-2222-4222-8222-222222222222',
  fingerprint: 'synthetic',
  attempts: 1,
  accepted: false,
  conference: 'pending',
  htmlLink: null,
  conferenceUrl: null,
}
function card(options: { connected?: boolean; initial?: EventDraft; strict?: boolean } = {}) {
  const save = vi.fn().mockResolvedValue(true)
  const close = vi.fn()
  const created = vi.fn()
  const external = vi.fn()
  const state: EventCardState = { mode: 'create', draft: options.initial ?? draft, identity: 1 }
  const anchor: EventCardAnchor = {
    rect: new DOMRect(40, 40, 1, 1),
    element: null,
  }
  const element = (
    <EventCard
      meetingIdentity={options.connected === false ? null : identity}
      meetingDraft={{ guests: [], meet: false }}
      onMeetingDraftChange={vi.fn()}
      onCreated={created}
      state={state}
      anchor={anchor}
      saving={false}
      canCreateTask={false}
      onOpenChange={close}
      onEdit={vi.fn()}
      onDraftChange={vi.fn()}
      onSave={save}
      onDelete={vi.fn()}
      onCreateTask={vi.fn()}
      onOpenExternal={external}
    />
  )
  return {
    save,
    close,
    created,
    external,
    element,
    ...render(options.strict ? <StrictMode>{element}</StrictMode> : element),
  }
}
const ready = async () => waitFor(() => expect(screen.getByLabelText('Title')).toBeEnabled())
beforeEach(() => {
  getDefaultStore().set(activeRemoteAtom, identity.remote)
  localStorage.clear()
  for (const mock of Object.values(cap)) mock.mockReset()
  toastError.mockReset()
  cap.contacts.mockResolvedValue([])
  cap.guestSuggestions.mockResolvedValue({ people: [], limited: false, failed: false })
  cap.meetingState.mockResolvedValue({ meetSupported: true, operation: null })
  cap.createMeeting.mockImplementation(async (_remote: string, input: MeetingInput) => ({
    ...op,
    input,
    accepted: true,
    conference: input.meet ? 'pending' : 'none',
  }))
  cap.checkMeeting.mockResolvedValue(op)
  cap.finishMeeting.mockResolvedValue({ ok: true })
})

it('requires an explicit button rather than Enter in a create field (regression)', async () => {
  const { save } = card({ connected: false })
  await userEvent.type(screen.getByLabelText('Title'), '{Enter}')
  expect(save).not.toHaveBeenCalled()
})

it('opening, typing and guest Enter never send; the explicit invitation button sends once', async () => {
  const user = userEvent.setup()
  card()
  await ready()
  expect(cap.createMeeting).not.toHaveBeenCalled()
  expect(screen.getByRole('switch', { name: 'Add Google Meet' })).not.toBeChecked()
  await user.type(screen.getByLabelText('Guests'), 'guest@example.com{Enter}')
  await user.type(screen.getByLabelText('Title'), '{Enter}')
  expect(cap.createMeeting).not.toHaveBeenCalled()
  await user.click(screen.getByRole('switch', { name: 'Add Google Meet' }))
  let complete!: (value: MeetingOperation) => void
  cap.createMeeting.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        complete = resolve
      }),
  )
  await user.dblClick(screen.getByRole('button', { name: 'Create and send invitations' }))
  expect(cap.createMeeting).toHaveBeenCalledTimes(1)
  expect(screen.getByText('Close', { selector: 'button' })).toBeInTheDocument()
  expect(screen.queryByText('Cancel', { selector: 'button' })).not.toBeInTheDocument()
  const sent = cap.createMeeting.mock.calls[0]![1] as MeetingInput
  expect(sent).toMatchObject({
    guests: ['guest@example.com'],
    meet: true,
    sub: identity.sub,
    title: draft.title,
  })
  expect(sent.operation).toMatch(/^[0-9a-f-]{36}$/)
  await act(async () => complete({ ...op, input: sent, accepted: true }))
  expect(await screen.findByText(/Google Meet is still pending/)).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Retry same meeting' })).not.toBeInTheDocument()
})

it('refuses a guest that is not an address and keeps every field', async () => {
  const user = userEvent.setup()
  card()
  await ready()
  await user.type(screen.getByLabelText('Guests'), 'invalid')
  await user.type(screen.getByLabelText('Location'), 'Synthetic venue')
  await user.click(screen.getByRole('button', { name: 'Create and send invitations' }))
  expect(toastError).toHaveBeenCalledWith(
    'Enter a valid email address for each guest.',
    expect.anything(),
  )
  expect(screen.getByLabelText('Title')).toHaveValue(draft.title)
  expect(screen.getByLabelText('Location')).toHaveValue('Synthetic venue')
  expect(screen.getByLabelText('Guests')).toHaveValue('invalid')
  expect(cap.createMeeting).not.toHaveBeenCalled()
})

it('restores unresolved intent on reopen, checks read-only, and explicitly retries the identical operation', async () => {
  cap.meetingState.mockResolvedValue({ meetSupported: true, operation: op })
  const user = userEvent.setup()
  const first = card()
  expect(await screen.findByText(/Delivery is uncertain/)).toBeInTheDocument()
  expect(screen.getByText('guest@example.com')).toBeInTheDocument()
  expect(screen.getByLabelText('Title')).toBeDisabled()
  expect(screen.getByLabelText('Description')).toHaveValue('First line\nSecond line')
  expect(screen.getByLabelText('Description')).toBeDisabled()
  expect(screen.getByText('Close', { selector: 'button' })).toBeInTheDocument()
  expect(screen.queryByText('Cancel', { selector: 'button' })).not.toBeInTheDocument()
  expect(cap.createMeeting).not.toHaveBeenCalled()
  cap.checkMeeting.mockRejectedValueOnce(new Error('Status is still unavailable.'))
  await user.click(screen.getByRole('button', { name: 'Check status' }))
  expect(cap.checkMeeting).toHaveBeenCalledWith(identity.remote, { sub: identity.sub })
  await waitFor(() =>
    expect(toastError).toHaveBeenCalledWith('Status is still unavailable.', expect.anything()),
  )
  expect(screen.getByLabelText('Title')).toBeDisabled()
  expect(cap.createMeeting).not.toHaveBeenCalled()
  first.unmount()
  card({ initial: { ...draft, title: 'A different form' } })
  await screen.findByText(/Delivery is uncertain/)
  expect(screen.getByLabelText('Title')).toHaveValue(draft.title)
  expect(screen.getByLabelText('Description')).toHaveValue('First line\nSecond line')
  await user.click(screen.getByRole('button', { name: 'Retry same meeting' }))
  await waitFor(() => expect(cap.createMeeting).toHaveBeenCalledWith(identity.remote, op.input))
})

it('retains restored event fields after status clears a refusal and the card is parked', async () => {
  const restoredOperation: MeetingOperation = {
    ...op,
    input: {
      ...op.input,
      title: 'Recovered planning',
      location: 'Synthetic room',
      allDay: true,
      start: '2027-01-12',
      end: '2027-01-14',
      guests: ['guest@example.com'],
      meet: true,
    },
  }
  cap.meetingState.mockResolvedValueOnce({ meetSupported: true, operation: restoredOperation })
  cap.checkMeeting.mockResolvedValueOnce(null)

  function RetainedDraftHarness() {
    const [retainedDraft, setRetainedDraft] = useState(draft)
    const [retainedMeetingDraft, setRetainedMeetingDraft] = useState<MeetingFormDraft>({
      guests: [],
      meet: false,
    })
    const [parked, setParked] = useState(false)
    const retainDraft = useCallback((next: EventDraft) => setRetainedDraft(next), [])
    const retainMeetingDraft = useCallback((next: MeetingFormDraft) => {
      setRetainedMeetingDraft(next)
    }, [])
    const state: EventCardState = { mode: 'create', draft: retainedDraft, identity: 1 }
    const anchor: EventCardAnchor = { rect: new DOMRect(40, 40, 1, 1), element: null }
    return (
      <>
        <button type="button" onClick={() => setParked((value) => !value)}>
          {parked ? 'Return to Calendar' : 'Park Calendar'}
        </button>
        {!parked && (
          <EventCard
            meetingIdentity={identity}
            meetingDraft={retainedMeetingDraft}
            onMeetingDraftChange={retainMeetingDraft}
            onCreated={vi.fn()}
            state={state}
            anchor={anchor}
            saving={false}
            canCreateTask={false}
            onOpenChange={vi.fn()}
            onEdit={vi.fn()}
            onDraftChange={retainDraft}
            onSave={vi.fn().mockResolvedValue(true)}
            onDelete={vi.fn()}
            onCreateTask={vi.fn()}
            onOpenExternal={vi.fn()}
          />
        )}
      </>
    )
  }

  const startLabel = new Date('2027-01-12T00:00:00').toLocaleDateString(undefined, {
    dateStyle: 'medium',
  })
  const endLabel = new Date('2027-01-13T00:00:00').toLocaleDateString(undefined, {
    dateStyle: 'medium',
  })
  const user = userEvent.setup()
  render(<RetainedDraftHarness />)
  expect(await screen.findByText(/Delivery is uncertain/)).toBeInTheDocument()
  expect(screen.getByLabelText('Title')).toHaveValue('Recovered planning')
  expect(screen.getByLabelText('Location')).toHaveValue('Synthetic room')
  expect(screen.getByLabelText('Starts')).toHaveTextContent(startLabel)
  expect(screen.getByLabelText('Ends')).toHaveTextContent(endLabel)

  await user.click(screen.getByRole('button', { name: 'Check status' }))
  await waitFor(() => expect(screen.getByLabelText('Title')).toBeEnabled())
  expect(screen.getByRole('button', { name: 'Create and send invitations' })).toBeEnabled()
  const guests = screen.getByLabelText('Guests')
  expect(guests).toBeEnabled()
  await user.click(guests)
  expect(guests).toHaveFocus()
  await user.type(guests, 'not-an-address')
  expect(guests).toHaveValue('not-an-address')
  await user.click(screen.getByRole('button', { name: 'Park Calendar' }))
  await user.click(screen.getByRole('button', { name: 'Return to Calendar' }))

  await ready()
  expect(screen.getByLabelText('Title')).toHaveValue('Recovered planning')
  expect(screen.getByLabelText('Location')).toHaveValue('Synthetic room')
  expect(screen.getByLabelText('Starts')).toHaveTextContent(startLabel)
  expect(screen.getByLabelText('Ends')).toHaveTextContent(endLabel)
  expect(screen.getByText('guest@example.com')).toBeInTheDocument()
  expect(screen.getByLabelText('Guests')).toHaveValue('not-an-address')
  expect(screen.getByRole('switch', { name: 'Add Google Meet' })).toBeChecked()
  expect(screen.getByRole('button', { name: 'Create and send invitations' })).toBeEnabled()
  await user.click(screen.getByRole('button', { name: 'Create and send invitations' }))
  expect(toastError).toHaveBeenCalledWith(
    'Enter a valid email address for each guest.',
    expect.anything(),
  )
  expect(cap.createMeeting).not.toHaveBeenCalled()

  await user.clear(screen.getByLabelText('Guests'))
  await user.type(screen.getByLabelText('Guests'), 'corrected@example.com')
  await user.click(screen.getByRole('button', { name: 'Create and send invitations' }))
  await waitFor(() => expect(cap.createMeeting).toHaveBeenCalledTimes(1))
  expect(cap.createMeeting.mock.calls[0]![1]).toMatchObject({
    title: 'Recovered planning',
    guests: ['guest@example.com', 'corrected@example.com'],
    meet: true,
  })
})

it('keeps accepted creation successful when browser storage cannot save location history', async () => {
  const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('Storage full', 'QuotaExceededError')
  })
  const user = userEvent.setup()
  const result = card()
  await ready()
  await user.type(screen.getByLabelText('Location'), 'Synthetic room')
  await user.click(screen.getByRole('button', { name: 'Add event' }))
  await waitFor(() => expect(result.created).toHaveBeenCalledTimes(1))
  expect(cap.createMeeting).toHaveBeenCalledWith(
    identity.remote,
    expect.objectContaining({ location: 'Synthetic room' }),
  )
  expect(toastError).not.toHaveBeenCalled()
  setItem.mockRestore()
})

it('remembers a restored accepted location after Done for the next form', async () => {
  const accepted = { ...op, accepted: true, input: { ...op.input, location: 'Synthetic room' } }
  cap.meetingState.mockResolvedValue({ meetSupported: true, operation: accepted })
  let durable: MeetingOperation | null = accepted
  cap.meetingState.mockImplementation(async () => ({ meetSupported: true, operation: durable }))
  cap.finishMeeting.mockImplementation(async () => {
    durable = null
    return { ok: true }
  })
  const user = userEvent.setup()
  const recovered = card()
  await screen.findByRole('button', { name: 'Done' })
  await user.click(screen.getByRole('button', { name: 'Done' }))
  await waitFor(() => expect(cap.finishMeeting).toHaveBeenCalledTimes(1))
  recovered.unmount()
  card()
  await ready()
  const location = screen.getByLabelText('Location')
  await user.type(location, 'Synth')
  expect(await screen.findByRole('option', { name: 'Synthetic room' })).toBeInTheDocument()
  await user.click(screen.getByRole('option', { name: 'Synthetic room' }))
  expect(location).toHaveValue('Synthetic room')
})

it('allows corrected submission after a definitive refusal with no unresolved operation', async () => {
  const user = userEvent.setup()
  cap.meetingState
    .mockResolvedValueOnce({ meetSupported: true, operation: null })
    .mockResolvedValueOnce({ meetSupported: true, operation: null })
  card()
  await ready()
  cap.createMeeting.mockRejectedValueOnce(new Error('Google refused the event.'))
  await user.type(screen.getByLabelText('Guests'), 'guest@example.com')
  await user.click(screen.getByRole('button', { name: 'Create and send invitations' }))
  await waitFor(() =>
    expect(toastError).toHaveBeenCalledWith('Google refused the event.', expect.anything()),
  )
  expect(cap.meetingState).toHaveBeenCalledTimes(2)
  expect(screen.getByLabelText('Title')).toBeEnabled()
  expect(screen.getByLabelText('Title')).toHaveValue(draft.title)
  expect(screen.getByRole('button', { name: 'Create and send invitations' })).toBeEnabled()
  await user.clear(screen.getByLabelText('Title'))
  await user.type(screen.getByLabelText('Title'), 'Corrected event')
  await user.click(screen.getByRole('button', { name: 'Create and send invitations' }))
  await waitFor(() => expect(cap.createMeeting).toHaveBeenCalledTimes(2))
  expect(cap.createMeeting.mock.calls[1]![1]).toMatchObject({
    title: 'Corrected event',
    guests: ['guest@example.com'],
  })
  expect(cap.createMeeting.mock.calls[1]![1].operation).toBe(
    cap.createMeeting.mock.calls[0]![1].operation,
  )
})

it('Close parks a durable operation; Done clears it for the next editor', async () => {
  let durable: MeetingOperation | null = op
  cap.meetingState.mockImplementation(async () => ({ meetSupported: true, operation: durable }))
  cap.finishMeeting.mockImplementation(async () => {
    durable = null
    return { ok: true }
  })
  const user = userEvent.setup()
  const first = card()
  expect(await screen.findByText(/Delivery is uncertain/)).toBeInTheDocument()
  await user.click(screen.getByText('Close', { selector: 'button' }))
  expect(cap.finishMeeting).not.toHaveBeenCalled()
  first.unmount()

  const recovery = card()
  expect(await screen.findByText(/Delivery is uncertain/)).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Retry same meeting' }))
  await waitFor(() => expect(cap.createMeeting).toHaveBeenCalledTimes(1))
  await user.click(await screen.findByRole('button', { name: 'Done' }))
  await waitFor(() => expect(cap.finishMeeting).toHaveBeenCalledTimes(1))
  recovery.unmount()

  card()
  await ready()
  expect(screen.queryByText(/Delivery is uncertain/)).not.toBeInTheDocument()
  expect(cap.createMeeting).toHaveBeenCalledTimes(1)
})

it('accepted Meet failure has status recovery and a conference link, never a Google Calendar shortcut or create retry', async () => {
  const accepted = {
    ...op,
    accepted: true,
    conference: 'failure' as const,
    htmlLink: 'https://calendar.google.com/calendar/event?eid=synthetic',
  }
  cap.meetingState.mockResolvedValue({ meetSupported: true, operation: accepted })
  const user = userEvent.setup()
  const r = card()
  expect(await screen.findByText(/Google Meet failed/)).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Retry same meeting' })).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Open in Google Calendar' })).not.toBeInTheDocument()
  cap.checkMeeting.mockResolvedValue({
    ...accepted,
    conference: 'success',
    conferenceUrl: 'https://meet.google.com/abc-defg-hij',
  })
  await user.click(screen.getByRole('button', { name: 'Check status' }))
  await user.click(await screen.findByRole('button', { name: 'Join the call' }))
  expect(r.external).toHaveBeenCalledWith('https://meet.google.com/abc-defg-hij')
  await user.click(screen.getByRole('button', { name: 'Done' }))
  await waitFor(() => expect(r.close).toHaveBeenCalledWith(false))
  expect(cap.finishMeeting).toHaveBeenCalledWith(identity.remote, {
    sub: identity.sub,
    operation: op.input.operation,
  })
  expect(cap.createMeeting).not.toHaveBeenCalled()
})

it('late submission results cannot overwrite or close a reopened card', async () => {
  let complete!: (value: MeetingOperation) => void
  cap.createMeeting.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        complete = resolve
      }),
  )
  const user = userEvent.setup()
  const first = card()
  await ready()
  await user.click(screen.getByRole('button', { name: 'Add event' }))
  await waitFor(() => expect(cap.createMeeting).toHaveBeenCalledTimes(1))
  first.unmount()
  const second = card({ initial: { ...draft, title: 'New synthetic draft' } })
  await ready()
  await act(async () => complete({ ...op, accepted: true }))
  await waitFor(() => expect(screen.getByLabelText('Title')).toHaveValue('New synthetic draft'))
  expect(second.close).not.toHaveBeenCalled()
  expect(first.created).not.toHaveBeenCalled()
  expect(second.created).not.toHaveBeenCalled()
  expect(cap.createMeeting).toHaveBeenCalledTimes(1)
})

it('read/reconnect errors keep the form and Retry only reads options', async () => {
  cap.meetingState.mockRejectedValueOnce(new Error('Synthetic reconnect required'))
  const user = userEvent.setup()
  card()
  await waitFor(() =>
    expect(toastError).toHaveBeenCalledWith('Synthetic reconnect required', expect.anything()),
  )
  expect(screen.queryByRole('button', { name: 'Add event' })).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Retry' }))
  await ready()
  expect(screen.getByLabelText('Title')).toHaveValue(draft.title)
  expect(cap.createMeeting).not.toHaveBeenCalled()
})

it('drops an old StrictMode options response rather than overwriting a submitted meeting', async () => {
  let complete!: (value: { meetSupported: boolean; operation: null }) => void
  cap.meetingState.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        complete = resolve
      }),
  )
  const user = userEvent.setup()
  card({ strict: true })
  await ready()
  await user.click(screen.getByRole('button', { name: 'Add event' }))
  expect(await screen.findByText('Event created.')).toBeInTheDocument()
  await act(async () => complete({ meetSupported: true, operation: null }))
  await waitFor(() => expect(screen.getByRole('button', { name: 'Done' })).toBeInTheDocument())
  expect(cap.createMeeting).toHaveBeenCalledTimes(1)
})

it('account and vault changes discard late form results without sending again', async () => {
  let complete!: (value: MeetingOperation) => void
  cap.createMeeting.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        complete = resolve
      }),
  )
  const user = userEvent.setup()
  const r = card()
  await ready()
  await user.click(screen.getByRole('button', { name: 'Add event' }))
  r.rerender(
    <EventCard
      meetingIdentity={{ remote: 'owner/other', sub: 'synthetic-other' }}
      meetingDraft={{ guests: [], meet: false }}
      onMeetingDraftChange={vi.fn()}
      onCreated={r.created}
      state={{ mode: 'create', draft: { ...draft, title: 'Different account draft' }, identity: 2 }}
      anchor={{ rect: new DOMRect(40, 40, 1, 1), element: null }}
      saving={false}
      canCreateTask={false}
      onOpenChange={r.close}
      onEdit={vi.fn()}
      onDraftChange={vi.fn()}
      onSave={r.save}
      onDelete={vi.fn()}
      onCreateTask={vi.fn()}
      onOpenExternal={r.external}
    />,
  )
  await ready()
  await act(async () => complete({ ...op, accepted: true }))
  await waitFor(() => expect(screen.getByLabelText('Title')).toHaveValue('Different account draft'))
  expect(r.created).not.toHaveBeenCalled()
  expect(r.close).not.toHaveBeenCalled()
  expect(cap.createMeeting).toHaveBeenCalledTimes(1)
})

it('keeps guest entry available while suggestions load and after a failed lookup', async () => {
  const user = userEvent.setup()
  let finish!: (value: { people: never[]; limited: boolean; failed: boolean }) => void
  cap.guestSuggestions.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  card()
  await ready()
  expect(screen.getByLabelText('Guests')).toBeEnabled()
  expect(screen.getByRole('status', { name: 'Loading guest suggestions' })).toBeInTheDocument()
  await user.type(screen.getByLabelText('Guests'), 'manual@example.com{Enter}')
  await act(async () => finish({ people: [], limited: false, failed: true }))
  expect(screen.getByText(/Some guest suggestions could not be loaded/)).toBeInTheDocument()
  expect(screen.getByLabelText('Guests')).toBeEnabled()
  await user.type(screen.getByLabelText('Guests'), 'next@example.com{Enter}')
  expect(screen.getAllByTestId('chip-name').map((chip) => chip.textContent)).toEqual([
    'manual@example.com',
    'next@example.com',
  ])
})

it('shows bounded-history guidance and retries guest suggestions explicitly', async () => {
  const user = userEvent.setup()
  cap.guestSuggestions.mockResolvedValueOnce({ people: [], limited: true, failed: false })
  card()
  await ready()
  await waitFor(() => expect(screen.getByText(/recent.*history/)).toBeInTheDocument())
  await user.click(screen.getByRole('button', { name: 'Retry suggestions' }))
  await waitFor(() => expect(cap.guestSuggestions).toHaveBeenCalledTimes(2))
  expect(cap.guestSuggestions).toHaveBeenLastCalledWith(identity.remote, {
    expectedAccountSub: identity.sub,
    refresh: true,
  })
})
