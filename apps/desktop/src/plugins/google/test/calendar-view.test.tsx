import { vaultWorkflow } from '@/test/vault-workflow'
import { documentActionsHost } from '@/test/document-actions-host'
import { communicationsRenderer } from '../../communications/renderer'
import { emptyVaultSnapshot, parseTaskFile, serializeTaskFile, TASKS_CLAIM } from '@holi/shared'
import { act, fireEvent, render as renderUi, screen, waitFor, within } from '@/test/render'
import userEvent from '@testing-library/user-event'
import { createStore, Provider } from 'jotai'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { localDate } from '@holi/shared'
import { activeRemoteAtom, snapshotAtom } from '@/plugin-api'
import { ShellShortcutHost } from '@/test/shell-shortcut-host'
import { Toaster } from '@/components/ui/sonner'
import { CalendarView } from '../renderer/calendar/calendar-view'
import { GoogleApi } from '../main/api'
import { listAgenda, respondToEvent } from '../main/calendar'
import { googleRenderer } from '../renderer'
import { OPEN_CALENDAR_EVENT } from '../shared/types'
import { refreshGoogleAtom } from '../renderer/account'
import { requestNewEventAtom } from '../renderer/new-event-request'
import { ConnectionsSection } from '../renderer/connections-section'
import { clockLabel, type TimeFormat } from '../renderer/calendar/calendar-format'
import { GOOGLE_INFO } from '../info'
import { rangeWindow, toCalendarItem, type GoogleEvent } from '../renderer/calendar-data'
import type { MeetingInput, MeetingOperation } from '../main/meeting-creation'
import type {
  AttachEventFilesResult,
  DriveFilePage,
  EventAttachmentTarget,
} from '../shared/event-attachments'

const clock = GOOGLE_INFO.settings?.find((s) => s.key === 'timeFormat')?.default as TimeFormat

const renderCounts = vi.hoisted(() => ({ calendar: 0, timeSelect: 0 }))

vi.mock('@/components/ui/event-calendar/event-calendar', async (importOriginal) => {
  const React = await import('react')
  const actual =
    await importOriginal<typeof import('@/components/ui/event-calendar/event-calendar')>()
  return {
    ...actual,
    EventCalendar: (props: React.ComponentProps<typeof actual.EventCalendar>) =>
      React.createElement(
        React.Profiler,
        { id: 'calendar-render-counter', onRender: () => renderCounts.calendar++ },
        React.createElement(actual.EventCalendar, props),
      ),
  }
})

vi.mock('../renderer/calendar/event-fields', async (importOriginal) => {
  const React = await import('react')
  const actual = await importOriginal<typeof import('../renderer/calendar/event-fields')>()
  const component = actual.TimeSelect
  const implementation =
    (component as { type?: React.ComponentType<React.ComponentProps<typeof component>> }).type ??
    component
  const isMemo = implementation !== component
  const CountedTimeSelect = (props: React.ComponentProps<typeof component>) => {
    renderCounts.timeSelect++
    return React.createElement(implementation, props)
  }
  return {
    ...actual,
    TimeSelect: isMemo ? React.memo(CountedTimeSelect) : CountedTimeSelect,
  }
})

const ME = 'me@example.com'
const statusResult = (email: string, sub: string, missingScopes: string[] = []) => ({
  account: { email },
  currentSub: sub,
  defaultSub: sub,
  missingScopes,
  needsReconnect: false,
  accounts: [{ sub, email, missingScopes }],
})
const NOTES = 'git@github.com:syv-ai/notes.git'
const BRIEF = { id: 'brief', name: 'Workshop brief', mimeType: 'application/pdf' }
const AGENDA = { id: 'agenda', name: 'Workshop agenda', mimeType: 'application/pdf' }
const HANDOUT = {
  fileId: 'handout',
  title: 'Existing handout',
  fileUrl: 'https://drive.google.com/open?id=handout',
}
const attachmentOf = (file: { id: string; name: string }) => ({
  fileId: file.id,
  title: file.name,
  fileUrl: `https://drive.google.com/open?id=${file.id}`,
})

const at = (hour: number, minute = 0): string => {
  const now = new Date()
  return new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute).toISOString()
}

function googleEvent(overrides: Partial<GoogleEvent>): GoogleEvent {
  return {
    id: 'ev',
    title: 'Event',
    start: at(10),
    end: at(11),
    allDay: false,
    htmlLink: 'https://calendar.google.com/event?eid=1',
    calendarId: ME,
    calendarName: 'Me',
    mine: true,
    color: '#039be5',
    myResponse: null,
    kind: 'default',
    busy: true,
    description: null,
    attendeeCount: 0,
    organizer: null,
    organizerEmail: null,
    conferenceUrl: null,
    recurring: false,
    ...overrides,
  }
}

const FOCUS = googleEvent({ id: 'focus-1', title: 'Focus block', start: at(9), end: at(10) })
const SYNC = googleEvent({
  id: 'sync-1',
  title: 'Team sync',
  start: at(13),
  end: at(14),
  attendeeCount: 3,
  organizer: 'ada@example.com',
  conferenceUrl: 'https://meet.google.com/abc',
  myResponse: 'needsAction',
  canRespond: true,
})

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

async function confirmDriveFiles(user: ReturnType<typeof userEvent.setup>, names: string[]) {
  await user.click(await screen.findByRole('button', { name: 'Add from Drive' }))
  for (const name of names) await user.click(await screen.findByRole('checkbox', { name }))
  await user.click(screen.getByRole('button', { name: 'Review files' }))
  await user.click(screen.getByRole('button', { name: 'Attach and share with guests' }))
}

const statusMock = vi.fn()
const allAccountsMock = vi.fn()
const chooseAccountMock = vi.fn()
const agendaMock = vi.fn()
const agendaCachedMock = vi.fn()
const calendarsMock = vi.fn()
const scheduleMock = vi.fn()
const rescheduleMock = vi.fn()
const unscheduleMock = vi.fn()
const respondMock = vi.fn()
const setCalendarMock = vi.fn()
const namesMock = vi.fn()
const taskMock = vi.fn()
const meetingStateMock = vi.fn()
const finishMeetingMock = vi.fn()
const checkMeetingMock = vi.fn()
const eventAttachmentsMock = vi.fn()
const driveFilesMock = vi.fn()
const attachEventFilesMock = vi.fn()
const checkEventFileAccessMock = vi.fn()
const chooseLocalEventFileMock = vi.fn()
const submitLocalEventFileMock = vi.fn()
const localEventFileStatusMock = vi.fn()
const cancelLocalEventFileMock = vi.fn()
const finishConsentMock = vi.fn()

const google: Record<string, (params: Record<string, unknown>, remote: string) => unknown> = {
  'communications.availability': () => ({}),
  'communications.selections': () => ({
    mail: { provider: 'proton', account: 'personal' },
    calendar: { provider: 'google', account: '1' },
  }),
  'communications.list': () => [
    { kind: 'mail', provider: 'proton', account: 'personal', operations: ['messages', 'threads'] },
    { kind: 'calendar', provider: 'google', account: '1', operations: ['events', 'calendars'] },
  ],
  'google.status': (_p, remote) => statusMock(remote),
  'google.useAccount': (p, remote) => chooseAccountMock(remote, p),
  'google.allAccounts': (_p, remote) => allAccountsMock(remote),
  'google.agenda': (p, remote) => agendaMock(p, remote),
  'google.agendaCached': (p, remote) => agendaCachedMock(p, remote),
  'google.calendars': () => calendarsMock(),
  'google.setCalendar': (p) => setCalendarMock(p),
  'google.schedule': (p) => scheduleMock(p),
  'google.meetingState': () => meetingStateMock(),
  'google.createMeeting': (p) => scheduleMock(p),
  'google.checkMeeting': (p) => checkMeetingMock(p),
  'google.finishMeeting': (p) => finishMeetingMock(p),
  'google.eventAttachments': (p, remote) => eventAttachmentsMock(remote, p),
  'google.driveFiles': (p, remote) => driveFilesMock(remote, p),
  'google.attachEventFiles': (p, remote) => attachEventFilesMock(remote, p),
  'google.checkEventFileAccess': (p, remote) => checkEventFileAccessMock(remote, p),
  'google.chooseLocalEventFile': (p, remote) => chooseLocalEventFileMock(remote, p),
  'google.submitLocalEventFile': (p, remote) => submitLocalEventFileMock(remote, p),
  'google.localEventFileStatus': (p, remote) => localEventFileStatusMock(remote, p),
  'google.cancelLocalEventFile': (p, remote) => cancelLocalEventFileMock(remote, p),
  'google.connect': () => ({ url: 'https://accounts.google.com/' }),
  'google.awaitConnect': () => finishConsentMock(),
  'google.client': () => ({ id: 'example.apps.googleusercontent.com', source: 'shipped' }),
  'google.mailMarkerPreferences': () => ({ enabledOrder: ['yellow-star'] }),
  'google.reschedule': (p) => rescheduleMock(p),
  'google.unschedule': (p) => unscheduleMock(p),
  'google.respond': (p, remote) => respondMock(p, remote),
  'google.imageSenders': () => ({ senders: [], allSenders: false }),
  'tasks.create': (p) => taskMock(p),
}
vi.mock('@/lib/trpc', () => ({
  trpc: {
    vaults: { open: { mutate: async () => emptyVaultSnapshot() } },
    cap: {
      names: { query: async () => namesMock() },
      run: {
        mutate: async ({
          name,
          paramsJson,
          remote,
        }: {
          name: string
          paramsJson?: string
          remote: string
        }) => {
          const verb = google[name]
          if (verb === undefined) throw new Error(`no such method: ${name}`)
          return verb(JSON.parse(paramsJson ?? '{}') as Record<string, unknown>, remote)
        },
      },
    },
  },
}))

const toastError = vi.hoisted(() => vi.fn())
vi.mock('sonner', async (original) => {
  const actual = await original<typeof import('sonner')>()
  const error = (...args: Parameters<typeof actual.toast.error>) => {
    toastError(...args)
    return actual.toast.error(...args)
  }
  return { ...actual, toast: Object.assign(vi.fn(), actual.toast, { error }) }
})
const raised = (text: RegExp) =>
  waitFor(() => {
    const call = toastError.mock.calls.find(([message]) => text.test(String(message)))
    expect(call).toBeDefined()
    return call![1] as { action?: { onClick: (event: object) => void } } | undefined
  })

let store: ReturnType<typeof createStore>

function render(ui: React.ReactElement) {
  const withStore = (child: React.ReactElement) => <Provider store={store}>{child}</Provider>
  const result = renderUi(withStore(ui))
  return { ...result, rerender: (next: React.ReactElement) => result.rerender(withStore(next)) }
}

beforeEach(async () => {
  store = createStore()
  toastError.mockReset()
  statusMock.mockReset().mockResolvedValue(statusResult(ME, '1'))
  chooseAccountMock.mockReset().mockResolvedValue({ ok: true })
  allAccountsMock
    .mockReset()
    .mockResolvedValue({ accounts: [{ sub: '1', email: ME }], current: '1' })
  agendaMock.mockReset().mockResolvedValue([FOCUS, SYNC])
  agendaCachedMock.mockReset().mockResolvedValue(null)
  calendarsMock.mockReset().mockResolvedValue([
    { id: ME, name: 'Me', mine: true, color: '#039be5', enabled: true },
    { id: 'team', name: 'Team', mine: false, color: '#7986cb', enabled: false },
  ])
  scheduleMock
    .mockReset()
    .mockImplementation(async (input: MeetingInput): Promise<MeetingOperation> => ({
      input,
      eventId: input.operation.replaceAll('-', ''),
      conferenceRequestId: '22222222-2222-4222-8222-222222222222',
      fingerprint: 'synthetic',
      attempts: 1,
      accepted: true,
      conference: 'none',
      htmlLink: 'https://calendar.google.com/calendar/event?eid=synthetic',
      conferenceUrl: null,
    }))
  rescheduleMock.mockReset().mockResolvedValue({ ok: true })
  unscheduleMock.mockReset().mockResolvedValue({ ok: true })
  respondMock.mockReset().mockResolvedValue({ ok: true })
  setCalendarMock.mockReset().mockResolvedValue({ ok: true })
  namesMock.mockReset().mockResolvedValue([])
  taskMock.mockReset().mockResolvedValue({ path: 'Tasks/focus.md' })
  meetingStateMock.mockReset().mockResolvedValue({ meetSupported: true, operation: null })
  finishMeetingMock.mockReset().mockResolvedValue({ ok: true })
  checkMeetingMock.mockReset()
  eventAttachmentsMock.mockReset().mockResolvedValue({ attachments: [], canAttach: false })
  driveFilesMock.mockReset()
  attachEventFilesMock.mockReset()
  checkEventFileAccessMock.mockReset()
  chooseLocalEventFileMock.mockReset().mockResolvedValue(null)
  submitLocalEventFileMock.mockReset()
  localEventFileStatusMock.mockReset().mockResolvedValue(null)
  cancelLocalEventFileMock.mockReset().mockResolvedValue(undefined)
  finishConsentMock.mockReset()
  store.set(activeRemoteAtom, NOTES)
  await vaultWorkflow(store).open(NOTES)
  // @ts-expect-error — the preload bridge is not typed onto window in tests.
  window.holi = { openExternal: vi.fn(), plugin: { on: () => () => {} } }
})
afterEach(() => {
  // @ts-expect-error — as above.
  delete window.holi
  localStorage.removeItem('holi.calendar.rail-collapsed')
})

describe('mapping Google onto the calendar', () => {
  test('an all-day event starts and ends on local midnights, its end exclusive', () => {
    const item = toCalendarItem(
      googleEvent({ allDay: true, start: '2026-10-30', end: '2026-11-02' }),
      ME,
    )
    expect(item.allDay).toBe(true)
    expect(item.start).toEqual(new Date(2026, 9, 30))
    expect(item.end).toEqual(new Date(2026, 10, 2))
  })

  test('only a solo event on the primary calendar is editable', () => {
    expect(toCalendarItem(FOCUS, ME).data?.editable).toBe(true)
    expect(toCalendarItem(FOCUS, ME).readOnly).toBe(false)
    expect(toCalendarItem(SYNC, ME).data?.editable).toBe(false)
    expect(toCalendarItem({ ...FOCUS, calendarId: 'team' }, ME).readOnly).toBe(true)
    expect(toCalendarItem(FOCUS, null).readOnly).toBe(true)
  })

  test('two calendars carrying one meeting stay two items', () => {
    expect(toCalendarItem(FOCUS, ME).id).not.toBe(
      toCalendarItem({ ...FOCUS, calendarId: 'team' }, ME).id,
    )
  })

  test('a long range asks for no more than one call allows', () => {
    const start = new Date(2026, 0, 1)
    const { from, to } = rangeWindow({ start, end: new Date(2026, 11, 31) })
    expect((Date.parse(to) - Date.parse(from)) / 86_400_000).toBe(92)
  })
})

describe('the calendar view', () => {
  test('RSVP answers an invitation and lets the attendee change the confirmed response', async () => {
    const user = userEvent.setup()
    render(<CalendarView />)
    await user.click((await screen.findAllByText('Team sync'))[0]!)
    const card = within(await screen.findByRole('dialog', { name: 'Team sync' }))
    for (const [label, answer] of [
      ['Accept', 'accepted'],
      ['Maybe', 'tentative'],
      ['Decline', 'declined'],
    ] as const) {
      await user.click(card.getByRole('button', { name: label }))
      await waitFor(() =>
        expect(card.getByRole('button', { name: label })).toHaveAttribute('aria-pressed', 'true'),
      )
      expect(respondMock).toHaveBeenLastCalledWith(
        { id: 'sync-1', calendarId: ME, answer, expectedAccountSub: '1' },
        NOTES,
      )
    }
  })

  test('RSVP can reopen a declined invitation and accept it using provider-backed agenda state', async () => {
    const invite = {
      id: SYNC.id,
      etag: '"revision-1"',
      summary: SYNC.title,
      start: { dateTime: SYNC.start },
      end: { dateTime: SYNC.end },
      organizer: { email: 'ada@example.com' },
      attendees: [{ self: true, email: ME, responseStatus: 'needsAction' }],
    }
    const api = new GoogleApi({
      accessToken: async () => 'synthetic',
      fetch: async (input, init) => {
        const path = new URL(String(input)).pathname
        if (path.endsWith('/calendarList'))
          return Response.json({
            items: [{ id: ME, summary: 'Me', primary: true, accessRole: 'owner' }],
          })
        if (path.endsWith('/colors')) return Response.json({})
        if (path.endsWith('/events')) return Response.json({ items: [invite] })
        if (path.endsWith('/events/sync-1')) {
          if (init?.method === 'PATCH') {
            if (new Headers(init.headers).get('If-Match') !== invite.etag)
              return new Response(null, { status: 412 })
            const patch = JSON.parse(String(init.body)) as { attendees: typeof invite.attendees }
            invite.attendees = patch.attendees
            invite.etag = '"revision-2"'
          }
          return Response.json(invite)
        }
        throw new Error('Unexpected calendar request')
      },
    })
    agendaMock.mockImplementation((p: { from: string; to: string }) =>
      listAgenda(api, { timeMin: p.from, timeMax: p.to }),
    )
    respondMock.mockImplementation(
      (p: { id: string; answer: 'accepted' | 'tentative' | 'declined'; calendarId: string }) =>
        respondToEvent(api, p.id, p.answer, undefined, p.calendarId),
    )
    const user = userEvent.setup()
    render(<CalendarView />)
    await user.click((await screen.findAllByText('Team sync'))[0]!)
    await user.click(screen.getByRole('button', { name: 'Decline' }))
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Decline' })).toHaveAttribute(
        'aria-pressed',
        'true',
      ),
    )
    await user.click(screen.getAllByRole('button', { name: 'Close' })[0]!)
    await user.click((await screen.findAllByText('Team sync'))[0]!)
    expect(screen.getByRole('button', { name: 'Decline' })).toHaveAttribute('aria-pressed', 'true')
    await user.click(screen.getByRole('button', { name: 'Accept' }))
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Accept' })).toHaveAttribute(
        'aria-pressed',
        'true',
      ),
    )
    expect(invite.attendees[0]?.responseStatus).toBe('accepted')
  })

  test('RSVP waits for confirmation, refuses duplicate clicks, and permits retry after failure', async () => {
    const user = userEvent.setup()
    let reject!: (error: Error) => void
    respondMock.mockImplementationOnce(
      () =>
        new Promise((_resolve, fail) => {
          reject = fail
        }),
    )
    render(<CalendarView />)
    await user.click((await screen.findAllByText('Team sync'))[0]!)
    const card = within(await screen.findByRole('dialog', { name: 'Team sync' }))
    const accept = card.getByRole('button', { name: 'Accept' })
    await user.click(accept)
    expect(accept).toBeDisabled()
    expect(accept).toHaveAttribute('aria-pressed', 'false')
    await user.click(card.getByRole('button', { name: 'Maybe' }))
    expect(respondMock).toHaveBeenCalledTimes(1)
    await act(async () => reject(new Error('Response was refused')))
    await raised(/Response was refused/)
    expect(accept).toBeEnabled()
    expect(accept).toHaveAttribute('aria-pressed', 'false')
    await user.click(accept)
    await waitFor(() => expect(accept).toHaveAttribute('aria-pressed', 'true'))
    expect(respondMock).toHaveBeenCalledTimes(2)
  })

  test('RSVP completion cannot change an event in a vault entered while it was pending', async () => {
    const user = userEvent.setup()
    const write = deferred<{ ok: boolean }>()
    respondMock.mockReturnValueOnce(write.promise)
    render(<CalendarView />)
    await user.click((await screen.findAllByText('Team sync'))[0]!)
    await user.click(screen.getByRole('button', { name: 'Accept' }))
    await act(async () => vaultWorkflow(store).open('git@github.com:syv-ai/other.git'))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await user.click((await screen.findAllByText('Team sync'))[0]!)
    const card = within(await screen.findByRole('dialog', { name: 'Team sync' }))
    await act(async () => write.resolve({ ok: true }))
    expect(card.getByRole('button', { name: 'Accept' })).toHaveAttribute('aria-pressed', 'false')
    expect(card.getByRole('button', { name: 'Accept' })).toBeEnabled()
  })

  test.each([
    ['organizer', { ...SYNC, canRespond: false, myResponse: 'accepted' as const }],
    ['solo', FOCUS],
    ['subscribed', { ...SYNC, canRespond: false, mine: false, calendarId: 'team' }],
  ])('RSVP is not offered for an ineligible %s event', async (_kind, event) => {
    agendaMock.mockResolvedValue([event])
    const user = userEvent.setup()
    render(<CalendarView />)
    await user.click((await screen.findAllByText(event.title))[0]!)
    const card = within(await screen.findByRole('dialog', { name: event.title }))
    expect(card.queryByRole('group', { name: 'Your response' })).not.toBeInTheDocument()
  })

  test('a read-only calendar grant offers no event creation or editing', async () => {
    statusMock.mockResolvedValue(
      statusResult(ME, '1', ['https://www.googleapis.com/auth/calendar.events']),
    )
    const user = userEvent.setup()
    render(<CalendarView />)
    await user.click((await screen.findAllByText('Focus block'))[0]!)
    const dialog = await screen.findByRole('dialog', { name: 'Focus block' })
    expect(screen.queryByRole('button', { name: 'New event' })).toBeNull()
    expect(within(dialog).queryByRole('button', { name: 'Edit' })).toBeNull()
    expect(within(dialog).queryByRole('button', { name: 'Delete' })).toBeNull()
  })

  test('reopens the linked Google event twice with Proton Mail selected', async () => {
    const user = userEvent.setup()
    agendaMock.mockResolvedValue([FOCUS])
    const plugin = communicationsRenderer([
      {
        provider: 'google',
        apps: googleRenderer.sidebarApps,
        account: googleRenderer.serviceAccount,
        serviceAccounts: googleRenderer.serviceAccounts,
        prepareService: googleRenderer.prepareService,
        setContacts: googleRenderer.setContacts,
        watchNavigation: googleRenderer.watchNavigation,
        recovery: googleRenderer.recovery,
        navigateSource: googleRenderer.navigateSource,
      },
    ])
    const task = parseTaskFile(
      serializeTaskFile({
        status: 'todo',
        tags: [],
        assignees: [],
        description: 'Check',
        source: {
          vault: NOTES,
          account: '1',
          provider: 'google',
          kind: 'calendar-event',
          id: FOCUS.id,
          calendarId: ME,
          start: FOCUS.start,
          allDay: false,
        },
      }),
      'task.check.md',
    )
    store.set(snapshotAtom, {
      ...emptyVaultSnapshot(),
      claimed: { [TASKS_CLAIM]: { items: [task], broken: [] } },
    })
    const stop = plugin.vault(NOTES, store)
    await waitFor(() =>
      expect(store.get(plugin.sidebarApps).map((app) => app.id)).toEqual(['mail', 'calendar']),
    )
    const { Workspace, openDocument } = documentActionsHost(
      store,
      plugin,
      task.path,
      store.get(plugin.sidebarApps).find((app) => app.id === 'calendar')!,
    )
    const view = render(<Workspace />)
    for (let i = 0; i < 2; i++) {
      await user.click(screen.getByRole('button', { name: 'Document actions' }))
      await user.click(await screen.findByRole('menuitem', { name: 'Open source' }))
      const dialog = await screen.findByRole('dialog', { name: 'Focus block' })
      await waitFor(() => expect(dialog).toContainElement(document.activeElement as HTMLElement))
      await user.keyboard('{Escape}')
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      act(() => {
        openDocument()
      })
    }
    view.unmount()
    stop()
  })

  test('opens a connected notification account when the selected account is disconnected', async () => {
    statusMock.mockResolvedValue({
      ...statusResult(ME, 'disconnected'),
      account: null,
      accounts: [{ sub: 'origin-sub', email: ME, missingScopes: [] }],
    })
    agendaMock.mockResolvedValue([FOCUS])
    render(<CalendarView />)
    act(() => {
      googleRenderer.events![OPEN_CALENDAR_EVENT]!(
        {
          remote: NOTES,
          payload: {
            expectedAccountSub: 'origin-sub',
            expectedBindingRevision: 'opaque-revision',
            calendarId: FOCUS.calendarId,
            eventId: FOCUS.id,
            start: FOCUS.start,
            allDay: FOCUS.allDay,
          },
        },
        store,
      )
    })
    expect(await screen.findByRole('dialog', { name: FOCUS.title })).toBeVisible()
  })

  test('a hidden invitation calendar offers recovery through the calendar picker without enabling it automatically', async () => {
    let enabled = false
    const currentEvent = { ...SYNC, title: 'Current invitation details' }
    calendarsMock.mockImplementation(async () => [
      { id: ME, name: 'Me', mine: true, color: '#039be5', enabled },
    ])
    agendaCachedMock.mockResolvedValue([SYNC])
    agendaMock.mockImplementation(async () => (enabled ? [currentEvent] : []))
    setCalendarMock.mockImplementation(async (params: { id: string; enabled: boolean }) => {
      if (params.id === ME) enabled = params.enabled
      return { ok: true }
    })
    const user = userEvent.setup()
    render(
      <>
        <CalendarView />
        <Toaster />
      </>,
    )
    act(() => {
      googleRenderer.events![OPEN_CALENDAR_EVENT]!(
        {
          remote: NOTES,
          payload: {
            expectedAccountSub: '1',
            expectedBindingRevision: 'opaque-revision',
            calendarId: SYNC.calendarId,
            eventId: SYNC.id,
            start: SYNC.start,
            allDay: SYNC.allDay,
          },
        },
        store,
      )
    })
    expect(await screen.findByText(/Me.*hidden.*Calendars/)).toBeVisible()
    expect(screen.queryByText(/no longer available/)).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(setCalendarMock).not.toHaveBeenCalled()
    await user.click(screen.getAllByRole('button', { name: 'Calendars' }).at(-1)!)
    const choice = await screen.findByRole('menuitemcheckbox', { name: 'Me' })
    expect(choice).toHaveAttribute('aria-checked', 'false')
    await user.click(choice)
    expect(setCalendarMock).toHaveBeenCalledWith({ id: ME, enabled: true })
    await user.keyboard('{Escape}')
    await user.click((await screen.findAllByText(currentEvent.title))[0]!)
    const card = within(await screen.findByRole('dialog', { name: currentEvent.title }))
    expect(card.getByRole('button', { name: 'Accept' })).toBeEnabled()
    expect(card.queryByText(SYNC.title)).not.toBeInTheDocument()
  })

  test('returns to ordinary calendar loading after a notification binding is retired', async () => {
    let retired = false
    agendaMock.mockImplementation(async (params: { expectedBindingRevision?: string }) => {
      if (params.expectedBindingRevision !== undefined) {
        retired = true
        throw Object.assign(new Error('Google binding changed'), { data: { code: 'FORBIDDEN' } })
      }
      return retired ? [{ ...FOCUS, title: 'Ordinary calendar recovered' }] : [FOCUS]
    })
    render(<CalendarView />)
    act(() => {
      googleRenderer.events![OPEN_CALENDAR_EVENT]!(
        {
          remote: NOTES,
          payload: {
            expectedAccountSub: '1',
            expectedBindingRevision: 'retired-revision',
            calendarId: FOCUS.calendarId,
            eventId: FOCUS.id,
            start: FOCUS.start,
            allDay: FOCUS.allDay,
          },
        },
        store,
      )
    })
    expect((await screen.findAllByText('Ordinary calendar recovered')).length).toBeGreaterThan(0)
    expect(screen.queryByRole('dialog', { name: FOCUS.title })).not.toBeInTheDocument()
  })

  test('opens a notified event from its originating account and calendar', async () => {
    const origin = googleEvent({
      id: 'shared-event',
      title: 'Origin workshop',
      start: '2031-04-15T10:00:00.000Z',
      end: '2031-04-15T11:00:00.000Z',
      calendarId: 'origin-calendar',
    })
    const duplicate = { ...origin, title: 'Wrong account duplicate', calendarId: 'wrong-calendar' }
    statusMock.mockResolvedValue({
      ...statusResult('wrong@example.com', 'wrong-sub'),
      accounts: [
        { sub: 'wrong-sub', email: 'wrong@example.com', missingScopes: [] },
        { sub: 'origin-sub', email: 'origin@example.com', missingScopes: [] },
      ],
    })
    agendaMock.mockImplementation(async (params) =>
      (params as { expectedAccountSub?: string }).expectedAccountSub === 'origin-sub'
        ? [duplicate, origin]
        : [duplicate],
    )
    render(<CalendarView />)
    act(() => {
      googleRenderer.events![OPEN_CALENDAR_EVENT]!(
        {
          remote: NOTES,
          payload: {
            expectedAccountSub: 'origin-sub',
            expectedBindingRevision: 'opaque-revision',
            calendarId: 'origin-calendar',
            eventId: 'shared-event',
            start: origin.start,
            allDay: false,
          },
        },
        store,
      )
    })
    const eventCard = await screen.findByRole('dialog', { name: 'Origin workshop' })
    expect(within(eventCard).getByText('Origin workshop')).toBeVisible()
    expect(within(eventCard).queryByText('Wrong account duplicate')).not.toBeInTheDocument()
    expect(agendaMock).toHaveBeenCalledWith(
      expect.objectContaining({ expectedAccountSub: 'origin-sub' }),
      NOTES,
    )
  })

  test('view shortcut works after selecting a date in an expanded calendar rail', async () => {
    const user = userEvent.setup()
    const { container } = render(
      <div data-state="open">
        <CalendarView />
      </div>,
    )
    await screen.findByRole('button', { name: 'Select view' })
    const rail = within(container.querySelector('aside')!)
    await user.click(rail.getByRole('button', { name: /today/i }))
    const selectedDay = rail.getByRole('button', { name: /today/i })
    selectedDay.focus()
    expect(selectedDay).toHaveFocus()
    await user.keyboard('m')
    await user.click(screen.getByRole('button', { name: 'Select view' }))
    expect(screen.getByRole('menuitem', { name: /Month/ })).toHaveAttribute('data-active', 'true')
  })

  test('view shortcut changes the calendar view without taking keys from inputs or hidden calendars', async () => {
    const user = userEvent.setup()
    const { rerender } = render(<CalendarView />)
    await screen.findByRole('button', { name: 'Select view' })

    for (const [key, name] of [
      ['m', /Month/],
      ['w', /Week/],
      ['a', /Agenda/],
      ['d', /Day/],
    ] as const) {
      await user.keyboard(key)
      await user.click(screen.getByRole('button', { name: 'Select view' }))
      expect(screen.getByRole('menuitem', { name })).toHaveAttribute('data-active', 'true')
      await user.keyboard('{Escape}')
    }

    const input = document.createElement('input')
    document.body.append(input)
    input.focus()
    await user.keyboard('w')
    expect(input).toHaveValue('w')
    input.remove()
    await user.click(screen.getByRole('button', { name: 'Select view' }))
    expect(screen.getByRole('menuitem', { name: /Day/ })).toHaveAttribute('data-active', 'true')
    await user.keyboard('{Escape}')

    rerender(<CalendarView visible={false} />)
    await user.keyboard('m')
    rerender(<CalendarView />)
    await user.click(screen.getByRole('button', { name: 'Select view' }))
    expect(screen.getByRole('menuitem', { name: /Day/ })).toHaveAttribute('data-active', 'true')
  })

  test('keeps the calendar rail hidden after a fresh mount', async () => {
    const user = userEvent.setup()
    const first = render(<CalendarView />)
    const toggle = await screen.findByRole('button', { name: 'Hide calendar rail' })
    await user.click(toggle)
    expect(screen.getByRole('button', { name: 'Show calendar rail' })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
    first.unmount()

    render(<CalendarView />)
    expect(await screen.findByRole('button', { name: 'Show calendar rail' })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
  })

  test('uses pane-width containers for the rail and toolbar controls', async () => {
    const { container } = render(<CalendarView />)
    const host = container.querySelector<HTMLElement>('[class*="@container/calendar-host"]')!
    const rail = container.querySelector<HTMLElement>('aside')!
    const calendar = container.querySelector<HTMLElement>('[data-slot="event-calendar"]')!
    const nav = container.querySelector<HTMLElement>('[data-slot="event-calendar-nav"]')!
    const toolbar = container.querySelector<HTMLElement>('[data-slot="event-calendar-toolbar"]')!
    const calendarsMenu = container.querySelector<HTMLElement>(
      '[class*="@min-[64rem]/calendar-host:hidden"]',
    )

    expect(host).toBeInTheDocument()
    expect(rail).toHaveClass('@min-[64rem]/calendar-host:flex')
    expect(calendar).toHaveClass('@container/calendar')
    expect(nav).toHaveClass('@min-[48rem]/calendar:w-auto')
    expect(toolbar).toHaveClass('@min-[48rem]/calendar:w-auto')
    expect(calendarsMenu).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Calendars' })).toHaveLength(2)
    expect(screen.getByRole('button', { name: 'Select view' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'New event' })).toBeInTheDocument()
  })

  test('collapses and restores the calendar rail without losing calendar controls or view state', async () => {
    const user = userEvent.setup()
    const { container } = render(<CalendarView />)
    await screen.findAllByText('Focus block')

    const rail = container.querySelector<HTMLElement>('aside')!
    const title = container.querySelector('[data-slot="event-calendar-title"]')?.textContent
    expect(rail).toHaveClass('@min-[64rem]/calendar-host:flex')
    expect(screen.getByRole('button', { name: 'Hide calendar rail' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )

    await user.click(screen.getByRole('button', { name: 'Hide calendar rail' }))
    expect(rail).toHaveClass('hidden')
    expect(rail).not.toHaveClass('@min-[64rem]/calendar-host:flex')
    expect(
      container.querySelector('[class*="@min-[64rem]/calendar-host:hidden"]'),
    ).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Show calendar rail' })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
    expect(screen.getAllByRole('button', { name: 'Calendars' })).toHaveLength(2)
    expect(container.querySelector('[data-slot="event-calendar-title"]')?.textContent).toBe(title)
    expect(screen.getAllByText('Focus block').length).toBeGreaterThan(0)

    const pickers = screen.getAllByRole('button', { name: 'Calendars' })
    await user.click(pickers.at(-1)!)
    await user.click(await screen.findByRole('menuitemcheckbox', { name: 'Team' }))
    expect(setCalendarMock).toHaveBeenCalledWith({ id: 'team', enabled: true })
    await user.keyboard('{Escape}')

    await user.click(screen.getByRole('button', { name: 'Show calendar rail' }))
    expect(rail).toHaveClass('@min-[64rem]/calendar-host:flex')
    expect(screen.getByRole('button', { name: 'Hide calendar rail' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(container.querySelector('[data-slot="event-calendar-title"]')?.textContent).toBe(title)
    expect(screen.getAllByText('Focus block').length).toBeGreaterThan(0)
  })

  test('one sideways swipe pages one week, and a vertical scroll pages none', async () => {
    const { container } = render(<CalendarView />)
    await screen.findAllByText('Focus block')
    const root = container.querySelector<HTMLElement>('[data-slot="event-calendar"]')!
    const title = () => container.querySelector('[data-slot="event-calendar-title"]')?.textContent
    const before = title()
    const from = () => Date.parse((agendaMock.mock.calls.at(-1)![0] as { from: string }).from)
    const first = from()

    fireEvent.wheel(root, { deltaY: 120 })
    fireEvent.wheel(root, { deltaX: 120, ctrlKey: true })
    expect(title()).toBe(before)

    for (let i = 0; i < 12; i++) {
      const event = new WheelEvent('wheel', {
        bubbles: true,
        cancelable: true,
        deltaX: 30,
        deltaY: 2,
      })
      Object.defineProperty(event, 'timeStamp', { value: i * 16 })
      fireEvent(root, event)
    }
    await waitFor(() => expect(title()).not.toBe(before))
    await waitFor(() => expect(from()).not.toBe(first))
    expect(Math.round((from() - first) / 86_400_000)).toBe(7)
  })

  test('pages backward and cleans up wheel and animation listeners on unmount', async () => {
    const { container, unmount } = render(<CalendarView />)
    await screen.findAllByText('Focus block')
    const root = container.querySelector<HTMLElement>('[data-slot="event-calendar"]')!
    const content = root.querySelector<HTMLElement>('[data-slot="event-calendar-content"]')!
    const first = Date.parse((agendaMock.mock.calls.at(-1)![0] as { from: string }).from)

    for (let i = 0; i < 12; i++) {
      const event = new WheelEvent('wheel', {
        bubbles: true,
        cancelable: true,
        deltaX: -30,
        deltaY: 2,
      })
      Object.defineProperty(event, 'timeStamp', { value: i * 16 })
      fireEvent(root, event)
    }
    await waitFor(() => {
      const from = Date.parse((agendaMock.mock.calls.at(-1)![0] as { from: string }).from)
      expect(Math.round((first - from) / 86_400_000)).toBe(7)
    })
    expect(content.className).toContain('motion-in-from-start')

    fireEvent.animationEnd(content)
    expect(content.className).not.toContain('motion-in-from-start')

    unmount()
    const calls = agendaMock.mock.calls.length
    fireEvent.wheel(root, { deltaX: -100 })
    expect(agendaMock).toHaveBeenCalledTimes(calls)
  })

  test.each([250, 500])(
    'keeps queued momentum in one swipe after a %i ms renderer stall',
    async (stall) => {
      const { container } = render(<CalendarView />)
      await screen.findAllByText('Focus block')
      const root = container.querySelector<HTMLElement>('[data-slot="event-calendar"]')!
      const first = Date.parse((agendaMock.mock.calls.at(-1)![0] as { from: string }).from)
      const dispatch = (timestamp: number, deltaX: number) => {
        const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaX })
        Object.defineProperty(event, 'timeStamp', { value: timestamp })
        root.dispatchEvent(event)
      }

      vi.useFakeTimers()
      try {
        dispatch(0, 30)
        dispatch(16, 30)
        await vi.advanceTimersByTimeAsync(stall)
        for (let i = 2; i < 12; i++) dispatch(i * 16, 30)
      } finally {
        vi.useRealTimers()
      }

      await waitFor(() => {
        const from = Date.parse((agendaMock.mock.calls.at(-1)![0] as { from: string }).from)
        expect(Math.round((from - first) / 86_400_000)).toBe(7)
      })

      dispatch(11 * 16 + stall + 1, 60)
      await waitFor(() => {
        const from = Date.parse((agendaMock.mock.calls.at(-1)![0] as { from: string }).from)
        expect(Math.round((from - first) / 86_400_000)).toBe(14)
      })
      await waitFor(() => {
        const from = Date.parse((agendaMock.mock.calls.at(-1)![0] as { from: string }).from)
        expect(Math.round((from - first) / 86_400_000)).toBe(14)
      })
    },
  )

  test('asks Google for the visible week and draws its events', async () => {
    render(<CalendarView />)
    expect((await screen.findAllByText('Focus block')).length).toBeGreaterThan(0)
    expect(screen.getAllByText('Team sync').length).toBeGreaterThan(0)
    const window = agendaMock.mock.calls.at(-1)![0] as { from: string; to: string }
    expect(Date.parse(window.from)).toBeLessThanOrEqual(Date.parse(FOCUS.start))
    expect(Date.parse(window.to)).toBeGreaterThan(Date.parse(SYNC.end))
    expect(new Date(window.from).getDay()).toBe(1)
  })

  test('preserves the viewed date until a hidden absence reaches thirty seconds', async () => {
    const focused = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    const user = userEvent.setup()
    const { rerender } = render(<CalendarView visible />)
    try {
      await screen.findAllByText('Focus block')
      const initial = agendaMock.mock.calls.at(-1)![0] as { from: string }
      await user.click(screen.getByRole('button', { name: 'Next' }))
      await waitFor(() => {
        expect((agendaMock.mock.calls.at(-1)![0] as { from: string }).from).not.toBe(initial.from)
      })

      vi.useFakeTimers()
      rerender(<CalendarView visible={false} />)
      await act(async () => vi.advanceTimersByTimeAsync(29_999))
      rerender(<CalendarView visible />)
      vi.useRealTimers()
      expect((agendaMock.mock.calls.at(-1)![0] as { from: string }).from).not.toBe(initial.from)

      vi.useFakeTimers()
      rerender(<CalendarView visible={false} />)
      await act(async () => vi.advanceTimersByTimeAsync(30_000))
      rerender(<CalendarView visible />)
      vi.useRealTimers()
      await waitFor(() => {
        expect((agendaMock.mock.calls.at(-1)![0] as { from: string }).from).toBe(initial.from)
      })
    } finally {
      vi.useRealTimers()
      focused.mockRestore()
    }
  })

  test('resets after a long blur or hidden-document absence', async () => {
    const focused = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    const user = userEvent.setup()
    render(<CalendarView />)
    try {
      await screen.findAllByText('Focus block')
      const initial = agendaMock.mock.calls.at(-1)![0] as { from: string }
      await user.click(screen.getByRole('button', { name: 'Next' }))
      await waitFor(() =>
        expect((agendaMock.mock.calls.at(-1)![0] as { from: string }).from).not.toBe(initial.from),
      )
      vi.useFakeTimers()

      focused.mockReturnValue(false)
      fireEvent.blur(window)
      await act(async () => vi.advanceTimersByTimeAsync(30_000))
      focused.mockReturnValue(true)
      fireEvent.focus(window)
      vi.useRealTimers()
      await waitFor(() =>
        expect((agendaMock.mock.calls.at(-1)![0] as { from: string }).from).toBe(initial.from),
      )

      await user.click(screen.getByRole('button', { name: 'Next' }))
      await waitFor(() =>
        expect((agendaMock.mock.calls.at(-1)![0] as { from: string }).from).not.toBe(initial.from),
      )
      vi.useFakeTimers()
      visibility.mockReturnValue('hidden')
      fireEvent(document, new Event('visibilitychange'))
      await act(async () => vi.advanceTimersByTimeAsync(30_000))
      visibility.mockReturnValue('visible')
      fireEvent(document, new Event('visibilitychange'))
      vi.useRealTimers()
      await waitFor(() =>
        expect((agendaMock.mock.calls.at(-1)![0] as { from: string }).from).toBe(initial.from),
      )
    } finally {
      vi.useRealTimers()
      focused.mockRestore()
      visibility.mockRestore()
    }
  })

  test('keeps one absence open across overlapping blur and hidden signals', async () => {
    const focused = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    const user = userEvent.setup()
    const { rerender } = render(<CalendarView />)
    try {
      await screen.findAllByText('Focus block')
      const initial = agendaMock.mock.calls.at(-1)![0] as { from: string }
      await user.click(screen.getByRole('button', { name: 'Next' }))
      await waitFor(() =>
        expect((agendaMock.mock.calls.at(-1)![0] as { from: string }).from).not.toBe(initial.from),
      )
      vi.useFakeTimers()

      focused.mockReturnValue(false)
      fireEvent.blur(window)
      visibility.mockReturnValue('hidden')
      fireEvent(document, new Event('visibilitychange'))
      rerender(<CalendarView visible={false} />)
      await act(async () => vi.advanceTimersByTimeAsync(20_000))
      rerender(<CalendarView visible />)
      fireEvent.blur(window)
      fireEvent(document, new Event('visibilitychange'))
      focused.mockReturnValue(true)
      fireEvent.focus(window)
      expect((agendaMock.mock.calls.at(-1)![0] as { from: string }).from).not.toBe(initial.from)
      await act(async () => vi.advanceTimersByTimeAsync(20_000))
      expect((agendaMock.mock.calls.at(-1)![0] as { from: string }).from).not.toBe(initial.from)
      rerender(<CalendarView visible={false} />)
      visibility.mockReturnValue('visible')
      fireEvent(document, new Event('visibilitychange'))
      expect((agendaMock.mock.calls.at(-1)![0] as { from: string }).from).not.toBe(initial.from)
      rerender(<CalendarView visible />)
      vi.useRealTimers()
      await waitFor(() =>
        expect((agendaMock.mock.calls.at(-1)![0] as { from: string }).from).toBe(initial.from),
      )
    } finally {
      vi.useRealTimers()
      focused.mockRestore()
      visibility.mockRestore()
    }
  })

  test('a focused visible idle period does not count toward a later short absence', async () => {
    const focused = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    const user = userEvent.setup()
    render(<CalendarView />)
    try {
      await screen.findAllByText('Focus block')
      const initial = agendaMock.mock.calls.at(-1)![0] as { from: string }
      await user.click(screen.getByRole('button', { name: 'Next' }))
      await waitFor(() =>
        expect((agendaMock.mock.calls.at(-1)![0] as { from: string }).from).not.toBe(initial.from),
      )
      vi.useFakeTimers()
      await act(async () => vi.advanceTimersByTimeAsync(40_000))
      focused.mockReturnValue(false)
      fireEvent.blur(window)
      await act(async () => vi.advanceTimersByTimeAsync(10_000))
      focused.mockReturnValue(true)
      fireEvent.focus(window)
      vi.useRealTimers()
      expect((agendaMock.mock.calls.at(-1)![0] as { from: string }).from).not.toBe(initial.from)
    } finally {
      vi.useRealTimers()
      focused.mockRestore()
    }
  })

  test('returns to the new today across midnight without changing the selected view', async () => {
    const focused = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 11, 13, 23, 59, 50))
    const user = userEvent.setup()
    const { rerender } = render(<CalendarView />)
    try {
      await user.click(await screen.findByRole('button', { name: 'Select view' }))
      await user.click(screen.getByText('Day', { exact: true }))
      await user.click(screen.getByRole('button', { name: 'Next' }))
      await user.click(screen.getByRole('button', { name: 'Next' }))
      expect(screen.getByRole('group', { name: /Tuesday.*15.*2026/ })).toBeVisible()
      rerender(<CalendarView visible={false} />)
      vi.setSystemTime(new Date(2026, 11, 14, 0, 0, 20))
      rerender(<CalendarView visible />)
      expect(screen.getByRole('group', { name: /Monday.*14.*2026/ })).toBeVisible()
      expect(screen.getByRole('button', { name: 'Select view' })).toHaveTextContent('Day')
    } finally {
      vi.useRealTimers()
      focused.mockRestore()
    }
  })

  test('keeps an unsent event draft when returning to today', async () => {
    const focused = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    const user = userEvent.setup()
    const { rerender } = render(<CalendarView />)
    try {
      await user.click(await screen.findByRole('button', { name: 'Next' }))
      await user.click(screen.getByRole('button', { name: 'New event' }))
      await user.type(await screen.findByRole('textbox', { name: 'Title' }), 'Unsent workshop')
      vi.useFakeTimers({ toFake: ['Date'] })
      const departed = new Date().getTime()
      rerender(<CalendarView visible={false} />)
      vi.setSystemTime(departed + 30_000)
      rerender(<CalendarView visible />)
      expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue('Unsent workshop')
      expect(scheduleMock).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
      focused.mockRestore()
    }
  })

  test('hiding the calendar cancels its in-flight and blocked gestures', async () => {
    const { container, rerender } = render(<CalendarView visible />)
    await screen.findAllByText('Focus block')
    const focus = container.querySelector<HTMLElement>(
      '[data-slot="event-calendar-event"][aria-label^="Focus block"]',
    )!
    const sync = container.querySelector<HTMLElement>(
      '[data-slot="event-calendar-event"][aria-label^="Team sync"]',
    )!
    const columns = container.querySelectorAll<HTMLElement>('[data-ec-day][data-ec-bounds-start]')
    const focusDay = new Date(FOCUS.start).setHours(0, 0, 0, 0)
    for (const column of columns) {
      const left = Number(column.dataset.ecDay) === focusDay ? 100 : 1000
      vi.spyOn(column, 'getBoundingClientRect').mockReturnValue(new DOMRect(left, 0, 100, 1440))
    }
    vi.spyOn(focus, 'getBoundingClientRect').mockReturnValue(new DOMRect(120, 540, 80, 60))
    const dispatchPointer = (
      target: Element | Window,
      type: 'pointerdown' | 'pointermove' | 'pointerup',
      pointerId: number,
      clientX: number,
      clientY: number,
    ) => {
      const event = new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX,
        clientY,
      })
      Object.defineProperty(event, 'pointerId', { value: pointerId })
      fireEvent(target, event)
    }

    const added = vi.spyOn(window, 'addEventListener')
    const removed = vi.spyOn(window, 'removeEventListener')
    const expectPointerListenersRemoved = () => {
      for (const [type, listener, options] of added.mock.calls) {
        if (!['pointermove', 'pointerup', 'pointercancel'].includes(type)) continue
        const capture = typeof options === 'boolean' ? options : (options?.capture ?? false)
        expect(removed.mock.calls).toContainEqual([type, listener, ...(capture ? [true] : [])])
      }
    }

    dispatchPointer(focus, 'pointerdown', 31, 130, 540)
    rerender(<CalendarView visible={false} />)
    expectPointerListenersRemoved()
    dispatchPointer(window, 'pointermove', 31, 130, 600)
    dispatchPointer(window, 'pointerup', 31, 130, 600)
    expect(document.querySelector('[data-slot="event-calendar-drag-carry"]')).toBeNull()
    expect(rescheduleMock).not.toHaveBeenCalled()

    rerender(<CalendarView visible />)
    dispatchPointer(focus, 'pointerdown', 32, 130, 540)
    dispatchPointer(window, 'pointermove', 32, 130, 600)
    expect(document.querySelector('[data-slot="event-calendar-drag-carry"]')).not.toBeNull()
    rerender(<CalendarView visible={false} />)
    expectPointerListenersRemoved()
    expect(document.querySelector('[data-slot="event-calendar-drag-carry"]')).toBeNull()
    expect(document.body).not.toHaveClass('ec-dragging')
    dispatchPointer(window, 'pointermove', 32, 130, 900)
    expect(focus).not.toHaveAttribute('data-dragging', 'true')
    rerender(<CalendarView visible />)
    dispatchPointer(window, 'pointerup', 32, 130, 600)
    expect(rescheduleMock).not.toHaveBeenCalled()

    dispatchPointer(sync, 'pointerdown', 33, 130, 540)
    dispatchPointer(window, 'pointermove', 33, 130, 550)
    expect(document.body).toHaveClass('ec-drag-blocked')
    rerender(<CalendarView visible={false} />)
    expectPointerListenersRemoved()
    expect(document.body).not.toHaveClass('ec-drag-blocked')
    dispatchPointer(window, 'pointerup', 33, 130, 550)

    rerender(<CalendarView visible />)
    dispatchPointer(focus, 'pointerdown', 34, 130, 540)
    dispatchPointer(window, 'pointermove', 34, 130, 900)
    expect(document.querySelector('[data-slot="event-calendar-drag-carry"]')).not.toBeNull()
    expect(focus).toHaveAttribute('data-dragging', 'true')
    dispatchPointer(window, 'pointerup', 34, 130, 900)
    expect(document.querySelector('[data-slot="event-calendar-drag-carry"]')).toBeNull()
    expect(rescheduleMock).toHaveBeenCalledExactlyOnceWith({
      expectedAccountSub: '1',
      id: 'focus-1',
      start: at(15),
      end: at(16),
    })
  })

  test('month overflow event pointer-down does not start slot creation', async () => {
    agendaMock.mockResolvedValue(
      Array.from({ length: 12 }, (_, index) =>
        googleEvent({ id: `overflow-${index}`, title: `Overflow event ${index}` }),
      ),
    )
    const user = userEvent.setup()
    render(<CalendarView />)
    await user.click(await screen.findByRole('button', { name: 'Select view' }))
    await user.click(await screen.findByText('Month'))
    await user.click(await screen.findByRole('button', { name: /more/i }))

    const overflow = await screen.findByRole('dialog')
    const event = within(overflow).getByRole('button', { name: /Overflow event 11/ })
    fireEvent.pointerDown(event, { button: 0, pointerId: 1 })
    expect(screen.queryByRole('textbox', { name: 'Title' })).toBeNull()
    expect(scheduleMock).not.toHaveBeenCalled()
  })

  test('clicking a month overflow event opens its card with focus', async () => {
    agendaMock.mockResolvedValue(
      Array.from({ length: 12 }, (_, index) =>
        googleEvent({ id: `overflow-${index}`, title: `Overflow event ${index}` }),
      ),
    )
    const user = userEvent.setup()
    render(<CalendarView />)
    await user.click(await screen.findByRole('button', { name: 'Select view' }))
    await user.click(await screen.findByText('Month'))
    await user.click(await screen.findByRole('button', { name: /more/i }))

    const overflow = await screen.findByRole('dialog')
    await user.click(within(overflow).getByRole('button', { name: /Overflow event 11/ }))
    const card = await screen.findByRole('dialog', { name: 'Overflow event 11' })
    expect(within(card).getByText('Overflow event 11')).toHaveFocus()
    expect(within(card).queryByRole('textbox', { name: 'Title' })).toBeNull()
  })

  test('month overflow keeps a long event list inside the bounded scroller', async () => {
    agendaMock.mockResolvedValue(
      Array.from({ length: 12 }, (_, index) =>
        googleEvent({ id: `overflow-${index}`, title: `Overflow event ${index}` }),
      ),
    )
    const user = userEvent.setup()
    render(<CalendarView />)
    await user.click(await screen.findByRole('button', { name: 'Select view' }))
    await user.click(await screen.findByText('Month'))
    await user.click(await screen.findByRole('button', { name: /more/i }))

    const overflow = await screen.findByRole('dialog')
    expect(within(overflow).getByText('Overflow event 11')).toBeInTheDocument()
    const viewport = overflow.querySelector('[data-slot="scroll-area-viewport"]')
    expect(viewport).toBeInTheDocument()
    expect(viewport?.parentElement).toHaveClass(
      '**:data-[slot=scroll-area-viewport]:max-h-(--ec-more-max-height,16rem)',
    )
  })

  test('an event of your own opens, and editing it reschedules it by its Google id', async () => {
    const description = '<p>Keep <strong>formatted</strong> details</p>'
    agendaMock.mockResolvedValue([{ ...FOCUS, description }, SYNC])
    const user = userEvent.setup()
    render(<CalendarView />)
    await user.click((await screen.findAllByText('Focus block'))[0]!)
    const sheet = await screen.findByRole('dialog')
    await user.click(within(sheet).getByRole('button', { name: 'Edit' }))
    const title = await screen.findByRole('textbox', { name: 'Title' })
    expect(title).toHaveFocus()
    await user.clear(title)
    await user.type(title, 'Deep work')
    agendaMock.mockClear()
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(rescheduleMock).toHaveBeenCalledTimes(1))
    const sent = rescheduleMock.mock.calls[0]![0] as Record<string, unknown>
    expect(sent).toMatchObject({ id: 'focus-1', title: 'Deep work', description })
    expect(Date.parse(sent['start'] as string)).toBe(Date.parse(FOCUS.start))
    expect(Date.parse(sent['end'] as string)).toBe(Date.parse(FOCUS.end))
    expect(sent['all-day']).toBeUndefined()
    await waitFor(() => expect(agendaMock).toHaveBeenCalled())
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  test('saved descriptions reload into the event form, including an explicit clear', async () => {
    let stored = { ...FOCUS, description: 'Original details' }
    agendaMock.mockImplementation(async () => [{ ...stored }])
    rescheduleMock.mockImplementation(async (params: Record<string, unknown>) => {
      if (typeof params.description === 'string')
        stored = { ...stored, description: params.description }
      return { ok: true }
    })
    const user = userEvent.setup()
    render(<CalendarView />)
    await user.click((await screen.findAllByText('Focus block'))[0]!)
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Edit' }),
    )
    expect(await screen.findByRole('textbox', { name: 'Description' })).toHaveValue(
      'Original details',
    )

    for (const description of ['Agenda\nNext steps', '']) {
      const field = screen.getByRole('textbox', { name: 'Description' })
      await user.clear(field)
      if (description) await user.paste(description)
      await user.click(screen.getByRole('button', { name: 'Save' }))
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      await user.click((await screen.findAllByText('Focus block'))[0]!)
      await user.click(
        within(await screen.findByRole('dialog')).getByRole('button', { name: 'Edit' }),
      )
      expect(await screen.findByRole('textbox', { name: 'Description' })).toHaveValue(description)
    }
  })

  test('typing in the event title does not re-render the calendar or unchanged time selects', async () => {
    const user = userEvent.setup()
    render(<CalendarView />)
    await user.click((await screen.findAllByText('Focus block'))[0]!)
    const sheet = await screen.findByRole('dialog')
    await user.click(within(sheet).getByRole('button', { name: 'Edit' }))
    await screen.findByRole('textbox', { name: 'Title' })

    renderCounts.calendar = 0
    renderCounts.timeSelect = 0
    await user.type(screen.getByRole('textbox', { name: 'Title' }), ' title')

    expect(renderCounts.calendar).toBe(0)
    expect(renderCounts.timeSelect).toBe(0)
  })

  test('canceling edits discards the title and time when the same event is reopened', async () => {
    const user = userEvent.setup()
    render(<CalendarView />)
    await user.click((await screen.findAllByText('Focus block'))[0]!)
    const sheet = await screen.findByRole('dialog')
    const form = within(sheet)
    await user.click(form.getByRole('button', { name: 'Edit' }))

    const title = await form.findByRole('textbox', { name: 'Title' })
    await user.clear(title)
    await user.paste('Changed title')
    await user.click(form.getByRole('combobox', { name: 'From' }))
    await user.keyboard('{ArrowDown}{ArrowDown}{Enter}')
    expect(form.getByRole('combobox', { name: 'From' })).toHaveValue(clockLabel('09:30', clock))
    await user.click(form.getByRole('button', { name: 'Cancel' }))

    await user.click((await screen.findAllByText('Focus block'))[0]!)
    const reopened = within(await screen.findByRole('dialog'))
    expect(reopened.getByText('Focus block')).toBeInTheDocument()
    await user.click(reopened.getByRole('button', { name: 'Edit' }))
    expect(await reopened.findByRole('textbox', { name: 'Title' })).toHaveValue('Focus block')
    expect(reopened.getByRole('combobox', { name: 'From' })).toHaveValue(clockLabel('09:00', clock))
    expect(rescheduleMock).not.toHaveBeenCalled()
  })

  test('delete confirmation stays pending and retries a refused delete', async () => {
    let rejectDelete!: (error: Error) => void
    unscheduleMock.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectDelete = reject
        }),
    )
    const user = userEvent.setup()
    render(<CalendarView />)
    await user.click((await screen.findAllByText('Focus block'))[0]!)
    const card = await screen.findByRole('dialog')
    await user.click(within(card).getByRole('button', { name: 'Delete' }))
    const confirm = await screen.findByRole('alertdialog')
    await user.click(within(confirm).getByRole('button', { name: 'Delete' }))
    expect(within(confirm).getByRole('button', { name: /Delete$/ })).toBeDisabled()
    await user.keyboard('{Escape}')
    expect(confirm).toBeInTheDocument()
    rejectDelete(new Error('Delete refused'))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    await raised(/Delete refused/)
    await user.click(within(card).getByRole('button', { name: 'Delete' }))
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete' }),
    )
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(unscheduleMock).toHaveBeenCalledTimes(2)
  })

  test('failed task creation explains the error and retries from the same event', async () => {
    namesMock.mockResolvedValue(['tasks.create'])
    taskMock.mockRejectedValueOnce(new Error('Task refused'))
    const user = userEvent.setup()
    render(<CalendarView />)
    await user.click((await screen.findAllByText('Focus block'))[0]!)
    const card = await screen.findByRole('dialog')
    expect(
      within(card).queryByRole('button', { name: 'Open in Google Calendar' }),
    ).not.toBeInTheDocument()
    await user.click(await within(card).findByRole('button', { name: 'Task' }))
    await raised(/Task refused/)
    await user.click(within(card).getByRole('button', { name: 'Task' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(taskMock).toHaveBeenCalledTimes(2)
    expect(taskMock).toHaveBeenLastCalledWith({
      title: 'Focus block',
      source: {
        kind: 'calendar-event',
        id: FOCUS.id,
        calendarId: ME,
        provider: 'google',
        account: '1',
        vault: NOTES,
        start: FOCUS.start,
        allDay: false,
      },
      folder: '',
      description: '',
    })
  })

  test('deleting your own event unschedules it', async () => {
    const user = userEvent.setup()
    render(<CalendarView />)
    await user.click((await screen.findAllByText('Focus block'))[0]!)
    const sheet = await screen.findByRole('dialog')
    await user.click(within(sheet).getByRole('button', { name: 'Delete' }))
    await user.click(await screen.findByRole('button', { name: 'Delete' }))
    await waitFor(() =>
      expect(unscheduleMock).toHaveBeenCalledWith({ expectedAccountSub: '1', id: 'focus-1' }),
    )
  })

  test('a meeting with guests reads, and offers no edit', async () => {
    const user = userEvent.setup()
    render(<CalendarView />)
    await user.click((await screen.findAllByText('Team sync'))[0]!)
    const sheet = await screen.findByRole('dialog')
    expect(within(sheet).queryByRole('button', { name: 'Edit' })).toBeNull()
    expect(within(sheet).queryByRole('button', { name: 'Delete' })).toBeNull()
    expect(within(sheet).getByText(/Has guests/)).toBeInTheDocument()
    expect(within(sheet).getByText('Invited')).toBeInTheDocument()
    expect(within(sheet).getByText('3 people')).toBeInTheDocument()
    await user.click(within(sheet).getByRole('button', { name: 'Join the call' }))
    expect(window.holi.openExternal).toHaveBeenCalledWith('https://meet.google.com/abc')
  })

  test.each(['vault'])(
    'withholds an old shared calendar row while the new %s agenda loads',
    async (changed) => {
      const user = userEvent.setup()
      const nextRemote = changed === 'vault' ? 'git@github.com:syv-ai/other.git' : NOTES
      const shared = { ...SYNC, calendarId: 'team', calendarName: 'Team', title: 'Shared workshop' }
      agendaMock.mockResolvedValue([shared])
      render(<CalendarView />)
      const staleChip = (await screen.findAllByText(shared.title))[0]!

      const newAgenda = deferred<GoogleEvent[]>()
      agendaMock.mockClear().mockReturnValue(newAgenda.promise)
      allAccountsMock.mockResolvedValue({ accounts: [{ sub: '2', email: ME }], current: '2' })
      statusMock.mockResolvedValue(statusResult(ME, '2'))
      await act(async () => {
        if (changed === 'vault') await vaultWorkflow(store).open(nextRemote)
        else store.set(refreshGoogleAtom)
      })
      await waitFor(() => expect(agendaMock).toHaveBeenCalledWith(expect.anything(), nextRemote))
      expect(screen.queryByText(shared.title)).not.toBeInTheDocument()
      fireEvent.click(staleChip)
      expect(screen.queryByRole('dialog', { name: shared.title })).not.toBeInTheDocument()
      expect(eventAttachmentsMock).not.toHaveBeenCalled()

      await act(async () => newAgenda.resolve([shared]))
      await user.click((await screen.findAllByText(shared.title))[0]!)
      expect(await screen.findByRole('dialog', { name: shared.title })).toBeInTheDocument()
      expect(eventAttachmentsMock).toHaveBeenCalledWith(nextRemote, {
        expectedAccountSub: '2',
        calendarId: 'team',
        eventId: shared.id,
      })
    },
  )

  test('rejects both cached and live agenda rows when the mapping changes before their reads finish', async () => {
    const user = userEvent.setup()
    const cached = deferred<void>()
    const live = deferred<void>()
    let mappedSub = '1'
    const sharedFrom = (title: string) => [{ ...SYNC, calendarId: 'team', title }]
    const read = async (
      release: Promise<void>,
      { expectedAccountSub }: { expectedAccountSub?: string },
      title: string,
    ) => {
      await release
      if (expectedAccountSub !== undefined && expectedAccountSub !== mappedSub) {
        throw Object.assign(new Error('Google account changed.'), { data: { code: 'FORBIDDEN' } })
      }
      return sharedFrom(title)
    }
    agendaCachedMock.mockImplementationOnce((params) =>
      read(cached.promise, params, 'Wrong cached workshop'),
    )
    agendaMock.mockImplementationOnce((params) => read(live.promise, params, 'Wrong live workshop'))
    const mounted = render(<CalendarView />)
    await waitFor(() => {
      for (const request of [agendaMock, agendaCachedMock]) {
        expect(request).toHaveBeenCalledWith(
          expect.objectContaining({ expectedAccountSub: '1' }),
          NOTES,
        )
      }
    })

    mappedSub = '2'
    allAccountsMock.mockResolvedValue({
      accounts: [{ sub: mappedSub, email: ME }],
      current: mappedSub,
    })
    statusMock.mockResolvedValue(statusResult(ME, mappedSub))
    await act(async () => cached.resolve())
    expect(screen.queryByText('Wrong cached workshop')).not.toBeInTheDocument()
    await act(async () => live.resolve())
    const failure = await raised(/Couldn’t/)
    expect(screen.queryByText('Wrong live workshop')).not.toBeInTheDocument()

    agendaMock.mockResolvedValue(sharedFrom('Current workshop'))
    act(() => failure?.action?.onClick({}))
    await waitFor(() => expect(agendaMock).toHaveBeenCalled())
    expect(screen.queryByText('Current workshop')).not.toBeInTheDocument()

    statusMock.mockResolvedValue({
      ...statusResult(ME, '2'),
      defaultSub: '2',
      accounts: [
        { sub: '1', email: 'old@example.com', missingScopes: [] },
        { sub: '2', email: ME, missingScopes: [] },
      ],
    })
    render(<ConnectionsSection />)
    await user.click(
      within(await screen.findByRole('group', { name: ME })).getByRole('button', {
        name: 'Use account',
      }),
    )
    await waitFor(() => expect(chooseAccountMock).toHaveBeenCalledWith(NOTES, { sub: '2' }))
    mounted.rerender(<CalendarView />)
    await user.click((await screen.findAllByText('Current workshop'))[0]!)
    const card = await screen.findByRole('dialog', { name: 'Current workshop' })
    expect(await within(card).findByText('No attachments')).toBeInTheDocument()
    expect(eventAttachmentsMock).toHaveBeenCalledWith(NOTES, {
      expectedAccountSub: '2',
      calendarId: 'team',
      eventId: SYNC.id,
    })
  })

  test('reviews a staged local file before uploading and discards it on dialog cancel', async () => {
    const user = userEvent.setup()
    const target: EventAttachmentTarget = {
      expectedAccountSub: '1',
      calendarId: ME,
      eventId: SYNC.id,
    }
    eventAttachmentsMock.mockResolvedValue({ attachments: [], canAttach: true })
    const selection = {
      operationId: 'upload-operation',
      name: 'minutes.pdf',
      size: 1536,
      mimeType: 'application/pdf',
    }
    chooseLocalEventFileMock.mockResolvedValue(selection)
    localEventFileStatusMock.mockResolvedValue(null)

    render(<CalendarView />)
    await user.click((await screen.findAllByText('Team sync'))[0]!)
    const detail = within(await screen.findByRole('dialog', { name: 'Team sync' }))
    const choose = await detail.findByRole('button', { name: 'Upload from this machine' })
    await user.click(choose)
    const reviewDialog = await screen.findByRole('dialog', { name: 'Upload and attach this file?' })
    const review = within(reviewDialog)
    expect(review.getByText('minutes.pdf')).toBeInTheDocument()
    expect(reviewDialog).toHaveTextContent(/1[,.]536 bytes/)
    expect(reviewDialog).toHaveTextContent(/current eligible guests/i)
    expect(reviewDialog).toHaveTextContent(/private viewer access/i)
    expect(reviewDialog).toHaveTextContent(/preserving existing stronger access/i)
    expect(reviewDialog).toHaveTextContent(/no public access will be granted/i)
    expect(reviewDialog).toHaveTextContent(/may email guests/i)
    expect(submitLocalEventFileMock).not.toHaveBeenCalled()
    const upload = review.getByRole('button', { name: 'Upload, attach and share' })
    upload.focus()
    await user.keyboard('{Enter}')
    expect(submitLocalEventFileMock).not.toHaveBeenCalled()
    await user.click(review.getByRole('button', { name: 'Cancel' }))
    expect(cancelLocalEventFileMock).toHaveBeenCalledWith(NOTES, {
      ...target,
      operationId: selection.operationId,
    })
    expect(submitLocalEventFileMock).not.toHaveBeenCalled()
    expect(choose).toHaveFocus()
  })

  test('a lost local-upload reply stays unknown and recovery only checks status', async () => {
    const user = userEvent.setup()
    const target: EventAttachmentTarget = {
      expectedAccountSub: '1',
      calendarId: ME,
      eventId: SYNC.id,
    }
    eventAttachmentsMock.mockResolvedValue({ attachments: [], canAttach: true })
    const selection = {
      operationId: 'lost-operation',
      name: 'notes.pdf',
      size: 120,
      mimeType: 'application/pdf',
    }
    chooseLocalEventFileMock.mockResolvedValue(selection)
    submitLocalEventFileMock.mockRejectedValue(new Error('The reply was lost.'))
    localEventFileStatusMock.mockResolvedValue(null)

    render(<CalendarView />)
    await user.click((await screen.findAllByText('Team sync'))[0]!)
    const detail = within(await screen.findByRole('dialog', { name: 'Team sync' }))
    await user.click(await detail.findByRole('button', { name: 'Upload from this machine' }))
    const review = within(
      await screen.findByRole('dialog', { name: 'Upload and attach this file?' }),
    )
    await user.click(review.getByRole('button', { name: 'Upload, attach and share' }))
    localEventFileStatusMock.mockResolvedValue({
      operationId: selection.operationId,
      name: selection.name,
      size: selection.size,
      upload: 'unknown',
      phase: 'unknown',
      pending: false,
      cancelled: false,
      reconnect: false,
      attachment: null,
      driveUrl: null,
      message:
        'Google may have received this file. Check Drive; this operation will not upload it again.',
    })
    expect(await detail.findByText(/outcome is unknown/i)).toBeInTheDocument()
    await user.click(detail.getByRole('button', { name: 'Check upload status (read-only)' }))
    expect(await detail.findByText(/will not upload it again/i)).toBeInTheDocument()
    expect(submitLocalEventFileMock).toHaveBeenCalledTimes(1)
    expect(localEventFileStatusMock).toHaveBeenCalledWith(NOTES, target)
  })

  test('attaches selected Drive search results only after confirming guest access', async () => {
    const user = userEvent.setup()
    const target: EventAttachmentTarget = {
      expectedAccountSub: '1',
      calendarId: ME,
      eventId: SYNC.id,
    }
    const actual = [HANDOUT, attachmentOf(AGENDA), attachmentOf(BRIEF)]
    let written = false
    eventAttachmentsMock.mockImplementation(async () => ({
      attachments: written ? actual : [HANDOUT],
      canAttach: true,
    }))
    let resolveBrowsing!: (page: DriveFilePage) => void
    driveFilesMock.mockImplementation(async (_remote, { query, pageToken }) => {
      if (!query)
        return new Promise<DriveFilePage>((resolve) => {
          resolveBrowsing = resolve
        })
      return pageToken === 'next-workshop'
        ? { files: [BRIEF] }
        : { files: [AGENDA], nextPageToken: 'next-workshop' }
    })
    attachEventFilesMock.mockImplementation(async (): Promise<AttachEventFilesResult> => {
      written = true
      return {
        attachments: actual,
        attachmentStatus: 'attached',
        sharing: [
          { fileId: AGENDA.id, guest: 'team@example.test', status: 'granted' },
          { fileId: BRIEF.id, guest: 'team@example.test', status: 'failed' },
          { fileId: BRIEF.id, guest: 'guest@example.test', status: 'unknown' },
        ],
      }
    })

    render(<CalendarView />)
    await user.click((await screen.findAllByText('Team sync'))[0]!)
    const detail = within(await screen.findByRole('dialog', { name: 'Team sync' }))
    await user.click(await detail.findByRole('button', { name: HANDOUT.title }))
    expect(window.holi.openExternal).toHaveBeenCalledWith(HANDOUT.fileUrl)
    expect(eventAttachmentsMock).toHaveBeenCalledWith(NOTES, target)
    expect(detail.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument()
    await user.click(detail.getByRole('button', { name: 'Add from Drive' }))

    const picker = within(await screen.findByRole('dialog', { name: 'Add from Google Drive' }))
    await user.type(picker.getByRole('searchbox'), 'workshop{Enter}')
    await user.click(await picker.findByRole('checkbox', { name: AGENDA.name }))
    await act(async () => resolveBrowsing({ files: [{ ...BRIEF, name: 'Stale browsing result' }] }))
    expect(
      picker.queryByRole('checkbox', { name: 'Stale browsing result' }),
    ).not.toBeInTheDocument()
    await user.click(picker.getByRole('button', { name: 'Load more' }))
    await user.click(await picker.findByRole('checkbox', { name: BRIEF.name }))
    expect(picker.getByRole('checkbox', { name: AGENDA.name })).toBeChecked()
    expect(driveFilesMock).toHaveBeenCalledWith(NOTES, {
      ...target,
      query: 'workshop',
      pageToken: 'next-workshop',
    })
    await user.click(picker.getByRole('button', { name: 'Review files' }))
    const confirmation = within(await screen.findByRole('dialog', { name: 'Confirm file sharing' }))
    expect(confirmation.getByText(AGENDA.name)).toBeInTheDocument()
    expect(confirmation.getByText(BRIEF.name)).toBeInTheDocument()
    expect(attachEventFilesMock).not.toHaveBeenCalled()
    await user.click(confirmation.getByRole('button', { name: 'Attach and share with guests' }))

    const write = { ...target, fileIds: [AGENDA.id, BRIEF.id] }
    expect(attachEventFilesMock).toHaveBeenCalledExactlyOnceWith(NOTES, write)
    expect(await detail.findByRole('button', { name: BRIEF.name })).toBeInTheDocument()
    const outcome = detail.getByRole('alert')
    expect(outcome).toHaveTextContent(/selected files are on the event/i)
    expect(outcome).toHaveTextContent(/guest access incomplete.*workshop brief.*team@example.test/i)
    expect(outcome).toHaveTextContent(/sharing not confirmed.*guest@example.test/i)
    expect(detail.getByRole('button', { name: 'Add from Drive' })).toBeEnabled()
    expect(
      detail.queryByRole('button', { name: /revise selection|review sharing retry/i }),
    ).not.toBeInTheDocument()

    const checked = {
      attachments: actual,
      attachmentStatus: 'attached',
      sharingComplete: false,
      sharing: [
        { fileId: AGENDA.id, guest: 'team@example.test', status: 'already-accessible' },
        { fileId: BRIEF.id, guest: 'team@example.test', status: 'blocked' },
        { fileId: BRIEF.id, guest: 'guest@example.test', status: 'unknown' },
        { fileId: HANDOUT.fileId, guest: 'team@example.test', status: 'failed' },
        { fileId: HANDOUT.fileId, guest: 'guest@example.test', status: 'failed' },
      ],
    } satisfies AttachEventFilesResult
    checkEventFileAccessMock.mockResolvedValueOnce(checked).mockResolvedValueOnce({
      ...checked,
      sharing: [
        ...checked.sharing.map((row) =>
          row.status === 'unknown' ? { ...row, status: 'already-accessible' } : row,
        ),
      ],
    })
    await user.click(detail.getByRole('button', { name: 'Check guest access' }))
    const check = await detail.findByRole('button', { name: 'Check guest access' })
    expect(detail.getByRole('alert')).toHaveTextContent(
      /sharing not confirmed.*guest@example.test/i,
    )
    expect(
      detail.queryByRole('button', { name: /revise selection|review sharing retry/i }),
    ).not.toBeInTheDocument()
    expect(checkEventFileAccessMock).toHaveBeenCalledExactlyOnceWith(NOTES, {
      ...target,
      fileIds: [HANDOUT.fileId, AGENDA.id, BRIEF.id],
    })
    await user.click(check)
    await waitFor(() =>
      expect(detail.getByRole('alert')).toHaveTextContent(
        /at last check: guest access confirmed for 2/i,
      ),
    )
    expect(detail.getByRole('alert')).not.toHaveTextContent(/sharing not confirmed/i)
    expect(attachEventFilesMock).toHaveBeenCalledTimes(1)

    expect(detail.getByRole('alert')).toHaveTextContent(/sharing blocked.*team@example.test/i)
    expect(detail.getByRole('alert')).toHaveTextContent(/manage access in Google Drive/i)
    expect(
      detail.queryByRole('button', { name: /revise selection|review sharing retry/i }),
    ).not.toBeInTheDocument()
  })

  test('keeps Drive result rows in keyboard order as a multi-selection changes', async () => {
    const user = userEvent.setup()
    const notes = { ...BRIEF, id: 'notes', name: 'Workshop notes' }
    eventAttachmentsMock.mockResolvedValue({ attachments: [], canAttach: true })
    driveFilesMock.mockImplementation(async (_remote, { query }): Promise<DriveFilePage> => ({
      files: [AGENDA, BRIEF, notes].filter(({ name }) => name.toLowerCase().includes(query ?? '')),
    }))

    render(<CalendarView />)
    await user.click((await screen.findAllByText('Team sync'))[0]!)
    await user.click(await screen.findByRole('button', { name: 'Add from Drive' }))
    const picker = within(await screen.findByRole('dialog', { name: 'Add from Google Drive' }))
    const agenda = await picker.findByRole('checkbox', { name: AGENDA.name })
    const brief = picker.getByRole('checkbox', { name: BRIEF.name })
    const notesRow = picker.getByRole('checkbox', { name: notes.name })
    const search = picker.getByRole('searchbox')

    await user.click(search)
    await user.tab()
    await user.tab()
    expect(agenda).toHaveFocus()
    await user.tab()
    expect(brief).toHaveFocus()
    await user.keyboard(' ')
    expect(brief).toBeChecked()
    expect(picker.getAllByRole('checkbox')).toEqual([agenda, brief, notesRow])
    await user.tab()
    expect(notesRow).toHaveFocus()
    await user.keyboard(' ')
    expect(notesRow).toBeChecked()
    expect(brief).toBeChecked()
    expect(picker.getAllByRole('checkbox')).toEqual([agenda, brief, notesRow])
    await user.tab({ shift: true })
    expect(brief).toHaveFocus()
    await user.keyboard(' ')
    expect(brief).not.toBeChecked()
    expect(picker.getAllByRole('checkbox')).toEqual([agenda, brief, notesRow])
    await user.tab()
    expect(notesRow).toHaveFocus()

    await user.type(search, 'agenda{Enter}')
    expect(await picker.findByRole('checkbox', { name: AGENDA.name })).not.toBeChecked()
    expect(picker.queryByRole('checkbox', { name: BRIEF.name })).not.toBeInTheDocument()
    expect(picker.getByRole('checkbox', { name: notes.name })).toBeChecked()
    await user.click(picker.getByRole('button', { name: 'Review files' }))
    const confirmation = within(await screen.findByRole('dialog', { name: 'Confirm file sharing' }))
    expect(confirmation.getByRole('list', { name: 'Files to attach' })).toHaveTextContent(
      notes.name,
    )
    expect(confirmation.queryByText(BRIEF.name)).not.toBeInTheDocument()
    expect(attachEventFilesMock).not.toHaveBeenCalled()
  })

  test('returns from Connections to check access without writing to attached files', async () => {
    const user = userEvent.setup()
    const actual = [attachmentOf(BRIEF)]
    const grant = { fileId: BRIEF.id, guest: 'first@example.test', status: 'granted' } as const
    const refusal = { fileId: BRIEF.id, guest: 'second@example.test', status: 'failed' } as const
    eventAttachmentsMock
      .mockResolvedValueOnce({ attachments: [], canAttach: true })
      .mockResolvedValue({ attachments: actual, canAttach: true })
    driveFilesMock.mockResolvedValue({ files: [BRIEF] })
    attachEventFilesMock.mockResolvedValue({
      attachments: actual,
      attachmentStatus: 'attached',
      sharingComplete: false,
      reconnect: true,
      sharing: [grant],
    } satisfies AttachEventFilesResult)
    checkEventFileAccessMock.mockResolvedValue({
      attachments: actual,
      attachmentStatus: 'attached',
      sharingComplete: false,
      sharing: [{ ...grant, status: 'already-accessible' }, refusal],
    } satisfies AttachEventFilesResult)
    finishConsentMock.mockImplementation(async () => {
      statusMock.mockResolvedValue(statusResult(ME, '1'))
      return { kind: 'granted' }
    })
    const shell = (settingsOpen: boolean) => (
      <>
        <div hidden={settingsOpen}>
          <CalendarView visible={!settingsOpen} />
        </div>
        {settingsOpen && <ConnectionsSection />}
      </>
    )
    const view = render(shell(false))
    await user.click((await screen.findAllByText('Team sync'))[0]!)
    await confirmDriveFiles(user, [BRIEF.name])
    expect(await screen.findByRole('button', { name: BRIEF.name })).toBeInTheDocument()
    const partial = screen.getByRole('alert')
    expect(partial).toHaveTextContent(/at last check: guest access incomplete/i)
    expect(partial).toHaveTextContent(/selected files are on the event/i)
    expect(partial).toHaveTextContent(/at last check: guest access confirmed for 1/i)
    statusMock.mockResolvedValue({
      ...statusResult(ME, '1', ['https://www.googleapis.com/auth/drive']),
    })
    await user.click(within(partial).getByRole('button', { name: 'Open Connections' }))
    view.rerender(shell(true))
    expect(partial).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'Team sync' })).not.toBeInTheDocument()
    await user.click(await screen.findByRole('button', { name: 'Reconnect' }))
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Reconnect' })).toBeEnabled()
      expect(screen.queryByText('Holi needs new permissions')).not.toBeInTheDocument()
    })

    view.rerender(shell(false))
    const returned = within(await screen.findByRole('dialog', { name: 'Team sync' }))
    expect(await returned.findByRole('button', { name: BRIEF.name })).toBeInTheDocument()
    expect(returned.getByRole('alert')).toHaveTextContent(
      /at last check: guest access confirmed for 1/i,
    )
    expect(attachEventFilesMock).toHaveBeenCalledTimes(1)
    expect(checkEventFileAccessMock).not.toHaveBeenCalled()
    await user.click(returned.getByRole('button', { name: 'Check guest access' }))
    expect(
      await returned.findByText(/guest access incomplete.*second@example.test/i),
    ).toBeInTheDocument()
    expect(
      returned.queryByRole('button', { name: /revise selection|review sharing retry/i }),
    ).not.toBeInTheDocument()
    expect(attachEventFilesMock).toHaveBeenCalledTimes(1)
  })

  test('checks quarantined access read-only even when the original guest gains access independently', async () => {
    const user = userEvent.setup()
    const brief = attachmentOf(BRIEF)
    const actual = [brief, { title: 'Reference link', fileUrl: 'https://example.test/ref' }]
    const pending = { fileId: BRIEF.id, guest: 'first@example.test', status: 'unknown' } as const
    const blocked = { fileId: BRIEF.id, guest: 'second@example.test', status: 'blocked' } as const
    eventAttachmentsMock.mockResolvedValue({ attachments: actual, canAttach: false })
    const checked = {
      attachments: actual,
      attachmentStatus: 'attached',
      guestsChecked: [pending.guest, blocked.guest],
      sharingComplete: false,
      sharing: [pending, blocked],
    } satisfies AttachEventFilesResult
    checkEventFileAccessMock.mockResolvedValueOnce(checked).mockResolvedValueOnce({
      ...checked,
      sharing: [{ ...pending, status: 'already-accessible' }, blocked],
    } satisfies AttachEventFilesResult)

    render(<CalendarView />)
    await user.click((await screen.findAllByText('Team sync'))[0]!)
    const check = await screen.findByRole('button', { name: 'Check guest access' })
    expect(checkEventFileAccessMock).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'Add from Drive' })).not.toBeInTheDocument()
    await user.click(check)
    expect(
      await screen.findByText(/sharing not confirmed.*first@example.test/i),
    ).toBeInTheDocument()
    expect(checkEventFileAccessMock).toHaveBeenCalledExactlyOnceWith(NOTES, {
      expectedAccountSub: '1',
      calendarId: ME,
      eventId: SYNC.id,
      fileIds: [BRIEF.id],
    })

    await user.click(screen.getByRole('button', { name: 'Check guest access' }))
    expect(await screen.findByText(/guest access confirmed for 1/i)).toBeInTheDocument()
    expect(screen.queryByText(/sharing not confirmed.*first@example.test/i)).not.toBeInTheDocument()
    expect(screen.getByText(/sharing blocked.*second@example.test/i)).toBeInTheDocument()
    expect(screen.getByText(/previous sharing request is unconfirmed/i)).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: /revise selection|review sharing retry/i }),
    ).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: BRIEF.name }))
    expect(window.holi.openExternal).toHaveBeenCalledWith(brief.fileUrl)
    expect(attachEventFilesMock).not.toHaveBeenCalled()
  })

  test('keeps an unconfirmed grant on a partial guest read but lets people add an unrelated file after the guest leaves', async () => {
    const user = userEvent.setup()
    const attached = [attachmentOf(BRIEF)]
    let current = attached
    eventAttachmentsMock.mockImplementation(async () => ({ attachments: current, canAttach: true }))
    driveFilesMock.mockResolvedValue({ files: [BRIEF, AGENDA] })
    const uncertain = {
      attachments: attached,
      attachmentsVerified: true,
      attachmentStatus: 'attached',
      sharingComplete: false,
      sharing: [{ fileId: BRIEF.id, guest: 'former@example.test', status: 'unknown' }],
    } satisfies AttachEventFilesResult
    const partial = {
      ...uncertain,
      message: 'Google did not provide a complete guest list.',
      sharing: [],
    }
    checkEventFileAccessMock
      .mockResolvedValueOnce(uncertain)
      .mockResolvedValueOnce(partial)
      .mockResolvedValueOnce({
        attachments: attached,
        attachmentsVerified: true,
        attachmentStatus: 'attached',
        guestsChecked: [],
        sharingComplete: true,
        sharing: [],
      } satisfies AttachEventFilesResult)
    attachEventFilesMock.mockImplementation(async (): Promise<AttachEventFilesResult> => {
      current = [...attached, attachmentOf(AGENDA)]
      return { attachments: current, attachmentStatus: 'attached', sharing: [] }
    })

    render(<CalendarView />)
    await user.click((await screen.findAllByText('Team sync'))[0]!)
    await user.click(await screen.findByRole('button', { name: 'Check guest access' }))
    expect(
      await screen.findByText(/sharing not confirmed.*former@example.test/i),
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Check guest access' }))
    expect(
      await screen.findByText(/Google did not provide a complete guest list/i),
    ).toBeInTheDocument()
    expect(
      screen.getByText(/prior result: sharing not confirmed.*former@example.test/i),
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Check guest access' }))
    expect(await screen.findByText('Guest access checked')).toBeInTheDocument()
    expect(screen.queryByText(/former@example.test/)).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Add from Drive' }))
    const alreadyAttached = await screen.findByRole('checkbox', {
      name: /Workshop brief.*already attached/i,
    })
    expect(alreadyAttached).toBeChecked()
    expect(alreadyAttached).toBeDisabled()
    await user.click(screen.getByRole('checkbox', { name: AGENDA.name }))
    await user.click(screen.getByRole('button', { name: 'Review files' }))
    expect(attachEventFilesMock).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Attach and share with guests' }))
    expect(await screen.findByRole('button', { name: AGENDA.name })).toBeInTheDocument()
    expect(attachEventFilesMock).toHaveBeenCalledExactlyOnceWith(NOTES, {
      expectedAccountSub: '1',
      calendarId: ME,
      eventId: SYNC.id,
      fileIds: [AGENDA.id],
    })
  })

  test('does not offer to share or reattach a file removed in Google after checking access', async () => {
    const user = userEvent.setup()
    const attached = [attachmentOf(BRIEF)]
    let current = attached
    eventAttachmentsMock.mockImplementation(async () => ({ attachments: current, canAttach: true }))
    checkEventFileAccessMock.mockImplementation(async (): Promise<AttachEventFilesResult> => ({
      attachments: current,
      attachmentStatus: current.length ? 'attached' : 'unknown',
      sharingComplete: false,
      sharing: current.length
        ? [{ fileId: BRIEF.id, guest: 'guest@example.test', status: 'failed' }]
        : [],
    }))

    render(<CalendarView />)
    await user.click((await screen.findAllByText('Team sync'))[0]!)
    await user.click(await screen.findByRole('button', { name: 'Check guest access' }))
    expect(await screen.findByText(/manage access in Google Drive/i)).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: /revise selection|review sharing retry/i }),
    ).not.toBeInTheDocument()

    current = []
    await user.click(screen.getByRole('button', { name: 'Check guest access' }))
    expect(await screen.findByText('No attachments')).toBeInTheDocument()
    expect(screen.getByRole('alert')).not.toHaveTextContent(/guest access confirmed/i)
    expect(screen.queryByRole('button', { name: BRIEF.name })).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: /revise selection|review sharing retry/i }),
    ).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Add from Drive' })).toBeEnabled()
    expect(attachEventFilesMock).not.toHaveBeenCalled()
  })

  test('prunes the access outcome for a removed file even when its guest remains', async () => {
    const user = userEvent.setup()
    const guest = 'guest@example.test'
    const remaining = [attachmentOf(AGENDA)]
    let current = [attachmentOf(BRIEF), ...remaining]
    const refreshed = deferred<{ attachments: typeof current; canAttach: boolean }>()
    eventAttachmentsMock.mockImplementation(async () => ({ attachments: current, canAttach: true }))
    checkEventFileAccessMock
      .mockResolvedValueOnce({
        attachments: current,
        attachmentsVerified: true,
        attachmentStatus: 'attached',
        guestsChecked: [guest],
        sharing: [{ fileId: BRIEF.id, guest, status: 'unknown' }],
      } satisfies AttachEventFilesResult)
      .mockResolvedValueOnce({
        attachments: remaining,
        attachmentsVerified: true,
        attachmentStatus: 'unknown',
        guestsChecked: [guest],
        sharingComplete: false,
        sharing: [{ fileId: AGENDA.id, guest, status: 'failed' }],
      } satisfies AttachEventFilesResult)
      .mockResolvedValueOnce({
        attachments: remaining,
        attachmentsVerified: true,
        attachmentStatus: 'attached',
        guestsChecked: [guest],
        sharingComplete: true,
        sharing: [{ fileId: AGENDA.id, guest, status: 'already-accessible' }],
      } satisfies AttachEventFilesResult)

    render(<CalendarView />)
    await user.click((await screen.findAllByText('Team sync'))[0]!)
    await user.click(await screen.findByRole('button', { name: 'Check guest access' }))
    expect(await screen.findByText(/sharing not confirmed.*workshop brief/i)).toBeInTheDocument()
    current = remaining
    eventAttachmentsMock.mockReturnValueOnce(refreshed.promise)
    await user.click(screen.getByRole('button', { name: 'Check guest access' }))
    expect(await screen.findByText(/guest access incomplete.*workshop agenda/i)).toBeInTheDocument()
    expect(
      screen.queryByText(/(?:guest access incomplete|sharing not confirmed).*workshop brief/i),
    ).not.toBeInTheDocument()
    await act(async () => refreshed.resolve({ attachments: current, canAttach: true }))
    expect(screen.queryByRole('button', { name: BRIEF.name })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Add from Drive' })).toBeEnabled()
    await user.click(screen.getByRole('button', { name: 'Check guest access' }))
    expect(await screen.findByText('Guest access checked')).toBeInTheDocument()
    expect(checkEventFileAccessMock).toHaveBeenLastCalledWith(NOTES, {
      expectedAccountSub: '1',
      calendarId: ME,
      eventId: SYNC.id,
      fileIds: [AGENDA.id],
    })
    expect(attachEventFilesMock).not.toHaveBeenCalled()
  })

  test('keeps a removed file off the card when the access check needs reconnect and a list read is late', async () => {
    const user = userEvent.setup()
    const actual = [attachmentOf(BRIEF), attachmentOf(AGENDA)]
    const remaining = [attachmentOf(BRIEF)]
    const beforeCheck = deferred<{ attachments: typeof actual; canAttach: boolean }>()
    const afterCheck = deferred<{ attachments: typeof actual; canAttach: boolean }>()
    eventAttachmentsMock
      .mockResolvedValueOnce({ attachments: [], canAttach: true })
      .mockReturnValueOnce(beforeCheck.promise)
      .mockReturnValue(afterCheck.promise)
    driveFilesMock.mockResolvedValue({ files: [BRIEF, AGENDA] })
    attachEventFilesMock.mockResolvedValue({
      attachments: actual,
      attachmentStatus: 'attached',
      sharingComplete: false,
      sharing: [{ fileId: AGENDA.id, guest: 'guest@example.test', status: 'granted' }],
    })
    checkEventFileAccessMock.mockResolvedValue({
      attachments: remaining,
      attachmentStatus: 'unknown',
      sharingComplete: false,
      reconnect: true,
      sharing: [],
    })
    render(<CalendarView />)
    await user.click((await screen.findAllByText('Team sync'))[0]!)
    await confirmDriveFiles(user, [BRIEF.name, AGENDA.name])
    await user.click(await screen.findByRole('button', { name: 'Check guest access' }))
    expect(await screen.findByRole('button', { name: 'Open Connections' })).toBeEnabled()
    await act(async () => beforeCheck.resolve({ attachments: actual, canAttach: true }))
    expect(screen.getByRole('alert')).not.toHaveTextContent(
      /files attached|guest access confirmed/i,
    )
    expect(screen.queryByRole('button', { name: AGENDA.name })).not.toBeInTheDocument()
    await act(async () => afterCheck.resolve({ attachments: remaining, canAttach: true }))
    expect(await screen.findByRole('button', { name: BRIEF.name })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: AGENDA.name })).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: /revise selection|review sharing retry/i }),
    ).not.toBeInTheDocument()
    expect(attachEventFilesMock).toHaveBeenCalledTimes(1)
  })

  test('allows explicit confirmation after a known no-write preflight and a fresh event read', async () => {
    const user = userEvent.setup()
    const refreshed = deferred<{ attachments: []; canAttach: boolean }>()
    eventAttachmentsMock
      .mockResolvedValueOnce({ attachments: [], canAttach: true })
      .mockReturnValueOnce(refreshed.promise)
      .mockResolvedValue({ attachments: [attachmentOf(BRIEF)], canAttach: true })
    driveFilesMock.mockResolvedValue({ files: [BRIEF] })
    attachEventFilesMock
      .mockResolvedValueOnce({
        attachments: [],
        attachmentStatus: 'failed',
        sharing: [],
        reconnect: true,
      })
      .mockResolvedValue({
        attachments: [attachmentOf(BRIEF)],
        attachmentStatus: 'attached',
        sharing: [],
      })
    render(<CalendarView />)
    await user.click((await screen.findAllByText('Team sync'))[0]!)
    await confirmDriveFiles(user, [BRIEF.name])
    expect(await screen.findByRole('alert')).toHaveTextContent(/attachment update refused/i)
    expect(
      screen.queryByRole('button', { name: /revise selection|review sharing retry/i }),
    ).not.toBeInTheDocument()
    await act(async () => refreshed.resolve({ attachments: [], canAttach: true }))
    await user.click(await screen.findByRole('button', { name: 'Revise selection' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Review files' })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: 'Review files' }))
    expect(attachEventFilesMock).toHaveBeenCalledTimes(1)
    expect(checkEventFileAccessMock).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Attach and share with guests' }))
    expect(await screen.findByRole('button', { name: BRIEF.name })).toBeInTheDocument()
    expect(attachEventFilesMock).toHaveBeenCalledTimes(2)
  })

  test('reopening unchanged attachments keeps revoked access qualified until an explicit read-only check', async () => {
    const user = userEvent.setup()
    const guest = 'guest@example.test'
    const attachments = [attachmentOf(BRIEF)]
    let attached = false
    let hasGuestAccess = false
    eventAttachmentsMock.mockImplementation(async () => ({
      attachments: attached ? attachments : [],
      canAttach: true,
    }))
    driveFilesMock.mockResolvedValue({ files: [BRIEF] })
    attachEventFilesMock.mockImplementation(async (): Promise<AttachEventFilesResult> => {
      attached = true
      hasGuestAccess = true
      return {
        attachments,
        attachmentsVerified: true,
        attachmentStatus: 'attached',
        calendarWriteStatus: 'confirmed',
        guestsChecked: [guest],
        sharingComplete: true,
        sharing: [{ fileId: BRIEF.id, guest, status: 'granted' }],
      }
    })
    checkEventFileAccessMock.mockImplementation(async (): Promise<AttachEventFilesResult> => ({
      attachments,
      attachmentsVerified: true,
      attachmentStatus: 'attached',
      guestsChecked: [guest],
      sharingComplete: hasGuestAccess,
      sharing: [
        { fileId: BRIEF.id, guest, status: hasGuestAccess ? 'already-accessible' : 'failed' },
      ],
    }))

    render(<CalendarView />)
    await user.click((await screen.findAllByText('Team sync'))[0]!)
    await confirmDriveFiles(user, [BRIEF.name])
    const lastConfirmation = /at last check: guest access confirmed for 1 file–guest pair/i
    expect(await screen.findByText(lastConfirmation)).toBeInTheDocument()

    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Team sync' })).not.toBeInTheDocument()
    hasGuestAccess = false
    await user.click((await screen.findAllByText('Team sync'))[0]!)
    expect(await screen.findByRole('button', { name: BRIEF.name })).toBeInTheDocument()
    expect(screen.getByText(lastConfirmation)).toBeInTheDocument()
    expect(checkEventFileAccessMock).not.toHaveBeenCalled()
    expect(attachEventFilesMock).toHaveBeenCalledTimes(1)

    await user.click(screen.getByRole('button', { name: 'Check guest access' }))
    expect(
      await screen.findByText(
        /at last check: guest access incomplete: workshop brief.*guest@example.test/i,
      ),
    ).toBeInTheDocument()
    expect(screen.queryByText(/guest access confirmed/i)).not.toBeInTheDocument()
    expect(await screen.findByRole('button', { name: BRIEF.name })).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent(/previously submitted: workshop brief/i)
    expect(checkEventFileAccessMock).toHaveBeenCalledExactlyOnceWith(NOTES, {
      expectedAccountSub: '1',
      calendarId: ME,
      eventId: SYNC.id,
      fileIds: [BRIEF.id],
    })
    expect(attachEventFilesMock).toHaveBeenCalledTimes(1)
  })

  test('keeps the submitted file and its write outcome separate from a later check of another file', async () => {
    const user = userEvent.setup()
    const guest = 'guest@example.test'
    let current: ReturnType<typeof attachmentOf>[] = []
    eventAttachmentsMock.mockImplementation(async () => ({ attachments: current, canAttach: true }))
    driveFilesMock.mockResolvedValue({ files: [BRIEF, AGENDA] })
    attachEventFilesMock.mockImplementation(async (): Promise<AttachEventFilesResult> => {
      current = [attachmentOf(BRIEF)]
      return {
        attachments: current,
        attachmentsVerified: true,
        attachmentStatus: 'attached',
        calendarWriteStatus: 'confirmed',
        guestsChecked: [guest],
        sharingComplete: true,
        sharing: [{ fileId: BRIEF.id, guest, status: 'granted' }],
      }
    })
    checkEventFileAccessMock.mockImplementation(async (): Promise<AttachEventFilesResult> => ({
      attachments: current,
      attachmentsVerified: true,
      attachmentStatus: 'attached',
      guestsChecked: [guest],
      sharingComplete: true,
      sharing: [{ fileId: AGENDA.id, guest, status: 'already-accessible' }],
    }))

    render(<CalendarView />)
    await user.click((await screen.findAllByText('Team sync'))[0]!)
    await confirmDriveFiles(user, [BRIEF.name])
    expect(await screen.findByText('Files attached')).toBeInTheDocument()

    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Team sync' })).not.toBeInTheDocument()
    current = [attachmentOf(AGENDA)]
    await user.click((await screen.findAllByText('Team sync'))[0]!)
    expect(await screen.findByRole('button', { name: AGENDA.name })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Check guest access' }))

    expect(await screen.findByText('Guest access checked')).toBeInTheDocument()
    const outcome = screen.getByRole('alert')
    expect(outcome).toHaveTextContent(/checked files: workshop agenda/i)
    expect(outcome).toHaveTextContent(/guest access confirmed for 1/i)
    expect(outcome).toHaveTextContent(/confirmed the earlier calendar update/i)
    expect(outcome).toHaveTextContent(/earlier files not on the event: workshop brief/i)
    expect(screen.queryByRole('button', { name: BRIEF.name })).not.toBeInTheDocument()
    expect(checkEventFileAccessMock).toHaveBeenCalledExactlyOnceWith(NOTES, {
      expectedAccountSub: '1',
      calendarId: ME,
      eventId: SYNC.id,
      fileIds: [AGENDA.id],
    })
    expect(attachEventFilesMock).toHaveBeenCalledTimes(1)
  })

  test('lets people add an unrelated file after a confirmed Calendar write and a Drive timeout', async () => {
    const user = userEvent.setup()
    let current = [HANDOUT]
    eventAttachmentsMock.mockImplementation(async () => ({ attachments: current, canAttach: true }))
    driveFilesMock.mockResolvedValue({ files: [BRIEF, AGENDA] })
    attachEventFilesMock.mockImplementationOnce(async (): Promise<AttachEventFilesResult> => {
      current = [...current, attachmentOf(BRIEF)]
      eventAttachmentsMock.mockRejectedValueOnce(new Error('Calendar is temporarily unavailable.'))
      return {
        attachments: [],
        attachmentsVerified: false,
        attachmentStatus: 'unknown',
        calendarWriteStatus: 'confirmed',
        sharingComplete: false,
        sharing: [
          { fileId: BRIEF.id, guest: 'granted@example.test', status: 'granted' },
          { fileId: BRIEF.id, guest: 'existing@example.test', status: 'already-accessible' },
          { fileId: BRIEF.id, guest: 'pending@example.test', status: 'unknown' },
        ],
        message:
          'Could not confirm that all selected files were attached. Guest access check timed out.',
      }
    })
    checkEventFileAccessMock.mockImplementation(async (): Promise<AttachEventFilesResult> => ({
      attachments: current,
      attachmentsVerified: true,
      attachmentStatus: 'attached',
      guestsChecked: [],
      sharingComplete: true,
      sharing: [],
    }))
    render(<CalendarView />)
    await user.click((await screen.findAllByText('Team sync'))[0]!)
    await confirmDriveFiles(user, [BRIEF.name])
    expect(await screen.findByText('Could not load attachments')).toBeInTheDocument()
    expect(screen.getByText('Current attachments not confirmed')).toBeInTheDocument()
    expect(
      screen.getByText(/earlier Drive observation: viewer access granted.*granted@example.test/i),
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        /earlier Drive observation: guest already had access.*existing@example.test/i,
      ),
    ).toBeInTheDocument()
    expect(
      screen.getByText(/earlier Drive observation: sharing not confirmed.*pending@example.test/i),
    ).toBeInTheDocument()
    expect(
      screen.queryByText(/guest access confirmed for|selected files are on the event/i),
    ).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: BRIEF.name })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByRole('button', { name: BRIEF.name })).toBeInTheDocument()
    const outcome = screen.getByRole('alert')
    expect(outcome).toHaveTextContent(/selected files are on the event/i)
    expect(outcome).toHaveTextContent(/guest access incomplete.*guest access check timed out/i)
    expect(outcome).toHaveTextContent(/confirmed the earlier calendar update/i)
    expect(outcome).not.toHaveTextContent(/current attachments not confirmed/i)
    const add = screen.getByRole('button', { name: 'Add from Drive' })
    expect(add).toBeEnabled()
    await user.click(add)
    expect(await screen.findByRole('checkbox', { name: AGENDA.name })).toBeEnabled()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))

    current = [HANDOUT]
    checkEventFileAccessMock.mockResolvedValueOnce({
      attachments: current,
      attachmentsVerified: true,
      attachmentStatus: 'unknown',
      guestsChecked: [],
      sharingComplete: false,
      sharing: [],
    } satisfies AttachEventFilesResult)
    await user.click(screen.getByRole('button', { name: 'Check guest access' }))
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: BRIEF.name })).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Add from Drive' })).toBeEnabled()
    })
    expect(screen.getByRole('alert')).toHaveTextContent(/confirmed the earlier calendar update/i)
    expect(screen.getByRole('alert')).not.toHaveTextContent(/selected files are on the event/i)
    await user.click(screen.getByRole('button', { name: 'Check guest access' }))
    expect(await screen.findByText('Guest access checked')).toBeInTheDocument()
    expect(attachEventFilesMock).toHaveBeenCalledTimes(1)
  })

  test('keeps a no-write refusal distinct from subsequently observed attachments and guest access', async () => {
    const user = userEvent.setup()
    const guest = 'guest@example.test'
    const reason = 'This event cannot be changed by this account.'
    const attachments = [attachmentOf(BRIEF)]
    const current = { attachments, canAttach: false, reason }
    const refreshed = deferred<typeof current>()
    eventAttachmentsMock
      .mockResolvedValueOnce({ attachments: [], canAttach: true })
      .mockReturnValueOnce(refreshed.promise)
      .mockResolvedValue(current)
    driveFilesMock.mockResolvedValue({ files: [BRIEF] })
    attachEventFilesMock.mockResolvedValue({
      attachments: [],
      attachmentStatus: 'failed',
      calendarWriteStatus: 'not-written',
      sharingComplete: false,
      sharing: [],
      message: reason,
    } satisfies AttachEventFilesResult)
    checkEventFileAccessMock.mockResolvedValue({
      attachments,
      attachmentStatus: 'attached',
      attachmentsVerified: true,
      guestsChecked: [guest],
      sharingComplete: false,
      sharing: [{ fileId: BRIEF.id, guest, status: 'failed' }],
    } satisfies AttachEventFilesResult)

    render(<CalendarView />)
    await user.click((await screen.findAllByText('Team sync'))[0]!)
    await confirmDriveFiles(user, [BRIEF.name])
    expect(await screen.findByRole('alert')).toHaveTextContent(reason)
    expect(screen.queryByRole('button', { name: BRIEF.name })).not.toBeInTheDocument()

    await act(async () => refreshed.resolve(current))
    expect(await screen.findByRole('button', { name: BRIEF.name })).toBeInTheDocument()
    const outcome = screen.getByRole('alert')
    expect(outcome).toHaveTextContent(/attachment update refused/i)
    expect(outcome).toHaveTextContent(/this request did not update Calendar/i)
    expect(outcome).toHaveTextContent(reason)
    expect(outcome).toHaveTextContent(/selected files are on the event/i)
    expect(outcome).toHaveTextContent(/guest access was not checked/i)
    expect(outcome).not.toHaveTextContent(/at last check|access granted|access confirmed/i)
    expect(checkEventFileAccessMock).not.toHaveBeenCalled()
    expect(attachEventFilesMock).toHaveBeenCalledTimes(1)

    await user.click(within(outcome).getByRole('button', { name: 'Check guest access' }))
    expect(
      await screen.findByText(
        /at last check: guest access incomplete: workshop brief.*guest@example.test/i,
      ),
    ).toBeInTheDocument()
    expect(screen.getByRole('alert')).not.toHaveTextContent(/guest access was not checked/i)
    expect(screen.getByRole('alert')).toHaveTextContent(
      /the earlier request did not update Calendar/i,
    )
    expect(screen.getByRole('alert')).toHaveTextContent(reason)
    expect(checkEventFileAccessMock).toHaveBeenCalledExactlyOnceWith(NOTES, {
      expectedAccountSub: '1',
      calendarId: ME,
      eventId: SYNC.id,
      fileIds: [BRIEF.id],
    })
    expect(attachEventFilesMock).toHaveBeenCalledTimes(1)
  })

  test('offers only a read-only access check when another writer already attached the selection', async () => {
    const user = userEvent.setup()
    const attachments = [attachmentOf(BRIEF)]
    const guest = 'guest@example.test'
    const access = {
      attachments,
      attachmentsVerified: true,
      attachmentStatus: 'attached',
      guestsChecked: [guest],
      sharingComplete: false,
      sharing: [
        { fileId: BRIEF.id, guest, status: 'failed', message: 'No viewer access was found.' },
      ],
    } satisfies AttachEventFilesResult
    eventAttachmentsMock
      .mockResolvedValueOnce({ attachments: [], canAttach: true })
      .mockResolvedValue({ attachments, canAttach: true })
    driveFilesMock.mockResolvedValue({ files: [BRIEF] })
    attachEventFilesMock.mockResolvedValue({
      ...access,
      calendarWriteStatus: 'not-written',
      message: 'Holi only checks guest access for files that were already attached.',
    } satisfies AttachEventFilesResult)
    checkEventFileAccessMock.mockResolvedValue(access)

    render(<CalendarView />)
    await user.click((await screen.findAllByText('Team sync'))[0]!)
    await confirmDriveFiles(user, [BRIEF.name])
    expect(await screen.findByRole('button', { name: BRIEF.name })).toBeInTheDocument()
    const outcome = within(screen.getByRole('alert'))
    expect(outcome.getByText(/selected files are on the event/i)).toBeInTheDocument()
    expect(
      outcome.getByText(/guest access incomplete.*workshop brief.*guest@example.test/i),
    ).toBeInTheDocument()
    expect(outcome.getByText(/can’t grant it for files already on the event/i)).toBeInTheDocument()
    expect(
      outcome.queryByRole('button', { name: /revise selection|share/i }),
    ).not.toBeInTheDocument()
    await user.click(outcome.getByRole('button', { name: 'Check guest access' }))
    expect(checkEventFileAccessMock).toHaveBeenCalledExactlyOnceWith(NOTES, {
      expectedAccountSub: '1',
      calendarId: ME,
      eventId: SYNC.id,
      fileIds: [BRIEF.id],
    })
    expect(attachEventFilesMock).toHaveBeenCalledTimes(1)
  })

  test('opens a URL-only Calendar entry but does not use its link to authorize a guest access check', async () => {
    const user = userEvent.setup()
    const { title, fileUrl } = attachmentOf(BRIEF)
    const attachments = [{ title, fileUrl }]
    eventAttachmentsMock
      .mockResolvedValueOnce({ attachments: [], canAttach: true })
      .mockResolvedValue({ attachments, canAttach: true })
    driveFilesMock.mockResolvedValue({ files: [BRIEF] })
    attachEventFilesMock.mockResolvedValue({
      attachments,
      attachmentStatus: 'failed',
      calendarWriteStatus: 'not-written',
      sharingComplete: false,
      sharing: [],
    } satisfies AttachEventFilesResult)

    render(<CalendarView />)
    await user.click((await screen.findAllByText('Team sync'))[0]!)
    await confirmDriveFiles(user, [BRIEF.name])
    await user.click(await screen.findByRole('button', { name: BRIEF.name }))
    expect(window.holi.openExternal).toHaveBeenCalledWith(fileUrl)
    expect(screen.getByText(/can’t check guest access to it/i)).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent(/did not update Calendar/i)
    expect(screen.getByRole('alert')).not.toHaveTextContent(
      /aren’t on the event|guest access confirmed for/i,
    )
    expect(screen.queryByRole('button', { name: 'Check guest access' })).not.toBeInTheDocument()
    expect(checkEventFileAccessMock).not.toHaveBeenCalled()
    expect(attachEventFilesMock).toHaveBeenCalledTimes(1)
  })

  test.each(['unknown result', 'lost reply'])(
    'blocks only the affected file after an attachment %s',
    async (failure) => {
      const user = userEvent.setup()
      let current: ReturnType<typeof attachmentOf>[] = []
      eventAttachmentsMock.mockImplementation(async () => ({
        attachments: current,
        canAttach: true,
      }))
      driveFilesMock.mockResolvedValue({ files: [BRIEF, AGENDA] })
      if (failure === 'lost reply') {
        attachEventFilesMock.mockRejectedValueOnce(new Error('Connection to Holi was interrupted.'))
      } else {
        attachEventFilesMock.mockResolvedValueOnce({
          attachments: [],
          attachmentsVerified: false,
          attachmentStatus: 'unknown',
          calendarWriteStatus: 'unknown',
          sharing: [],
        } satisfies AttachEventFilesResult)
      }
      checkEventFileAccessMock.mockResolvedValue({
        attachments: [],
        attachmentsVerified: true,
        attachmentStatus: 'unknown',
        sharing: [],
      } satisfies AttachEventFilesResult)
      attachEventFilesMock.mockImplementationOnce(async (): Promise<AttachEventFilesResult> => {
        current = [attachmentOf(AGENDA)]
        return {
          attachments: current,
          attachmentsVerified: true,
          attachmentStatus: 'attached',
          calendarWriteStatus: 'confirmed',
          sharing: [],
        }
      })
      render(<CalendarView />)
      await user.click((await screen.findAllByText('Team sync'))[0]!)
      await confirmDriveFiles(user, [BRIEF.name])
      expect(await screen.findByRole('alert')).toHaveTextContent(/attachment not confirmed/i)
      await user.click(await screen.findByRole('button', { name: 'Check guest access' }))
      expect(attachEventFilesMock).toHaveBeenCalledTimes(1)
      expect(screen.queryByRole('button', { name: 'Revise selection' })).not.toBeInTheDocument()

      await user.click(await screen.findByRole('button', { name: 'Add from Drive' }))
      const blockedName = /workshop brief.*previous calendar update not confirmed/i
      expect(await screen.findByRole('checkbox', { name: blockedName })).toBeDisabled()
      await user.click(screen.getByRole('checkbox', { name: AGENDA.name }))
      await user.click(screen.getByRole('button', { name: 'Review files' }))
      await user.click(screen.getByRole('button', { name: 'Attach and share with guests' }))
      expect(await screen.findByRole('button', { name: AGENDA.name })).toBeInTheDocument()
      expect(attachEventFilesMock).toHaveBeenLastCalledWith(NOTES, {
        expectedAccountSub: '1',
        calendarId: ME,
        eventId: SYNC.id,
        fileIds: [AGENDA.id],
      })
      await user.click(screen.getByRole('button', { name: 'Add from Drive' }))
      expect(await screen.findByRole('checkbox', { name: blockedName })).toBeDisabled()
    },
  )

  test('counts all existing attachments and lets people revise a selection after the limit changes', async () => {
    const user = userEvent.setup()
    const attachments = Array.from({ length: 23 }, (_, index) => ({
      title: `Resource ${index}`,
      fileUrl: `https://example.test/resource/${index}`,
    }))
    const changed = [...attachments, HANDOUT]
    eventAttachmentsMock
      .mockResolvedValueOnce({ attachments, canAttach: true })
      .mockResolvedValueOnce({ attachments: changed, canAttach: true })
      .mockResolvedValue({ attachments: [...changed, attachmentOf(AGENDA)], canAttach: true })
    driveFilesMock.mockResolvedValue({
      files: [AGENDA, BRIEF, { ...BRIEF, id: 'notes', name: 'Notes' }],
    })
    attachEventFilesMock
      .mockResolvedValueOnce({
        attachments: changed,
        attachmentStatus: 'failed',
        sharing: [],
        message: 'Attachment limit reached.',
      })
      .mockResolvedValueOnce({
        attachments: [...changed, attachmentOf(AGENDA)],
        attachmentStatus: 'attached',
        sharing: [],
      })

    render(<CalendarView />)
    await user.click((await screen.findAllByText('Team sync'))[0]!)
    const detail = within(await screen.findByRole('dialog', { name: 'Team sync' }))
    await user.click(await detail.findByRole('button', { name: 'Add from Drive' }))
    const picker = within(await screen.findByRole('dialog', { name: 'Add from Google Drive' }))
    expect(picker.getByRole('status', { name: '' })).toHaveTextContent(/2 attachment slots left/i)
    await user.click(await picker.findByRole('checkbox', { name: AGENDA.name }))
    await user.click(picker.getByRole('checkbox', { name: BRIEF.name }))
    expect(picker.getByRole('checkbox', { name: 'Notes' })).toBeDisabled()
    await user.click(picker.getByRole('button', { name: 'Review files' }))
    await user.click(screen.getByRole('button', { name: 'Attach and share with guests' }))
    expect(await detail.findByRole('alert')).toHaveTextContent(/attachment limit reached/i)

    await user.click(await detail.findByRole('button', { name: 'Revise selection' }))
    const revised = within(await screen.findByRole('dialog', { name: 'Add from Google Drive' }))
    expect(revised.getByRole('button', { name: 'Review files' })).toBeDisabled()
    await user.click(revised.getByRole('checkbox', { name: BRIEF.name }))
    await user.click(revised.getByRole('button', { name: 'Review files' }))
    const confirm = within(await screen.findByRole('dialog', { name: 'Confirm file sharing' }))
    expect(confirm.getByText(AGENDA.name)).toBeInTheDocument()
    expect(confirm.queryByText(BRIEF.name)).not.toBeInTheDocument()
    expect(attachEventFilesMock).toHaveBeenCalledTimes(1)
    await user.click(confirm.getByRole('button', { name: 'Attach and share with guests' }))
    expect(attachEventFilesMock).toHaveBeenLastCalledWith(
      NOTES,
      expect.objectContaining({ fileIds: [AGENDA.id] }),
    )
    expect(await detail.findByRole('button', { name: AGENDA.name })).toBeInTheDocument()
  })

  test('can start a reconnect after a runtime scope refusal even with no stored scope gaps', async () => {
    const user = userEvent.setup()
    eventAttachmentsMock.mockResolvedValue({ attachments: [], canAttach: true })
    driveFilesMock.mockRejectedValue(
      Object.assign(new Error('this Google permission was not granted'), {
        data: { code: 'FORBIDDEN' },
      }),
    )
    const consent = deferred<{ kind: 'denied' }>()
    finishConsentMock.mockReturnValue(consent.promise)
    const view = render(<CalendarView />)
    await user.click((await screen.findAllByText('Team sync'))[0]!)
    await user.click(await screen.findByRole('button', { name: 'Add from Drive' }))
    const picker = within(await screen.findByRole('dialog', { name: 'Add from Google Drive' }))
    await user.click(await picker.findByRole('button', { name: 'Open Connections' }))
    view.rerender(<ConnectionsSection />)
    expect(await screen.findByText('What Holi may do')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Reconnect' }))
    expect(screen.getByRole('button', { name: 'Connecting…' })).toBeDisabled()
    await act(async () => consent.resolve({ kind: 'denied' }))
    expect(await screen.findByRole('button', { name: 'Reconnect' })).toBeEnabled()
    expect(attachEventFilesMock).not.toHaveBeenCalled()
  })

  test('offers Drive read retry without suggesting reconnect when event editability changed', async () => {
    const user = userEvent.setup()
    eventAttachmentsMock.mockResolvedValue({ attachments: [], canAttach: true })
    driveFilesMock.mockRejectedValueOnce(
      Object.assign(new Error('This event cannot be changed by this account.'), {
        data: { code: 'FORBIDDEN' },
      }),
    )
    driveFilesMock.mockResolvedValueOnce({ files: [] })
    render(<CalendarView />)
    await user.click((await screen.findAllByText('Team sync'))[0]!)
    await user.click(await screen.findByRole('button', { name: 'Add from Drive' }))
    const dialog = within(await screen.findByRole('dialog', { name: 'Add from Google Drive' }))
    expect(await dialog.findByRole('alert')).toBeInTheDocument()
    expect(dialog.queryByRole('button', { name: 'Open Connections' })).not.toBeInTheDocument()
    await user.click(dialog.getByRole('button', { name: 'Retry' }))
    expect(await dialog.findByRole('button', { name: 'Refresh files' })).toBeEnabled()
    expect(dialog.getByRole('button', { name: 'Review files' })).toBeDisabled()
    expect(attachEventFilesMock).not.toHaveBeenCalled()
  })

  test('does not show the outcome of a write from a vault left while it was pending', async () => {
    const user = userEvent.setup()
    const otherVault = 'git@github.com:syv-ai/other.git'
    eventAttachmentsMock.mockImplementation(async (remote: string) => ({
      canAttach: true,
      attachments: remote === NOTES ? [] : [HANDOUT],
    }))
    driveFilesMock.mockResolvedValue({ files: [BRIEF] })
    let finishOldWrite!: (result: AttachEventFilesResult) => void
    attachEventFilesMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          finishOldWrite = resolve
        }),
    )

    render(<CalendarView />)
    await user.click((await screen.findAllByText('Team sync'))[0]!)
    await user.click(await screen.findByRole('button', { name: 'Add from Drive' }))
    await user.click(await screen.findByRole('checkbox', { name: BRIEF.name }))
    await user.click(screen.getByRole('button', { name: 'Review files' }))
    await user.click(screen.getByRole('button', { name: 'Attach and share with guests' }))
    expect(attachEventFilesMock).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('button', { name: BRIEF.name })).not.toBeInTheDocument()

    await act(async () => vaultWorkflow(store).open(otherVault))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await user.click((await screen.findAllByText('Team sync'))[0]!)
    const detail = within(await screen.findByRole('dialog', { name: 'Team sync' }))
    expect(await detail.findByRole('button', { name: HANDOUT.title })).toBeInTheDocument()
    await act(async () =>
      finishOldWrite({
        attachments: [attachmentOf(BRIEF)],
        attachmentStatus: 'attached',
        sharing: [],
      }),
    )
    expect(detail.queryByRole('button', { name: BRIEF.name })).not.toBeInTheDocument()
    expect(detail.queryByText('Files attached')).not.toBeInTheDocument()
  })

  test('New event creates a solo event only after explicit send', async () => {
    const user = userEvent.setup()
    render(<CalendarView />)
    await screen.findAllByText('Focus block')
    await user.click(screen.getByRole('button', { name: 'New event' }))
    const title = await screen.findByRole('textbox', { name: 'Title' })
    await waitFor(() => expect(title).toBeEnabled())
    await user.type(title, 'Lunch with Ada')
    expect(screen.getByRole('img', { name: 'About all-day events' })).toBeInTheDocument()
    await user.type(screen.getByRole('combobox', { name: 'Location' }), 'Café')
    expect(scheduleMock).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Add event' }))
    await waitFor(() => expect(scheduleMock).toHaveBeenCalledTimes(1))
    const sent = scheduleMock.mock.calls[0]![0] as Record<string, unknown>
    expect(sent).toMatchObject({
      title: 'Lunch with Ada',
      location: 'Café',
      guests: [],
      meet: false,
      sub: '1',
    })
    expect(sent.allDay).toBe(false)
    expect(localDate(new Date(sent['start'] as string))).toBe(localDate(new Date()))
    expect(await screen.findByText('Event created.')).toBeInTheDocument()
    expect(screen.queryByText(/Delivery is uncertain/)).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Done' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  test('an all-day event goes as days, its end the day after', async () => {
    const user = userEvent.setup()
    render(<CalendarView />)
    await screen.findAllByText('Focus block')
    await user.click(screen.getByRole('button', { name: 'New event' }))
    const title = await screen.findByRole('textbox', { name: 'Title' })
    await waitFor(() => expect(title).toBeEnabled())
    await user.type(title, 'Holiday')
    await user.click(screen.getByRole('switch', { name: /All day/ }))
    await user.click(screen.getByRole('button', { name: 'Add event' }))
    await waitFor(() => expect(scheduleMock).toHaveBeenCalledTimes(1))
    const sent = scheduleMock.mock.calls[0]![0] as Record<string, unknown>
    const today = new Date()
    expect(sent).toMatchObject({
      allDay: true,
      start: localDate(today),
      end: localDate(new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1)),
    })
  })

  test('guest meeting sends only from its explicit action with Meet enabled', async () => {
    const user = userEvent.setup()
    render(<CalendarView />)
    await screen.findAllByText('Focus block')
    await user.click(screen.getByRole('button', { name: 'New event' }))
    const title = await screen.findByRole('textbox', { name: 'Title' })
    await waitFor(() => expect(title).toBeEnabled())
    await user.type(title, 'Planning session')
    await user.type(
      screen.getByRole('combobox', { name: 'Guests' }),
      'ada@example.com, grace@example.com',
    )
    const meetSwitch = screen.getByRole('switch', { name: 'Add Google Meet' })
    await user.click(meetSwitch)
    expect(meetSwitch).toBeChecked()
    screen.getByRole('combobox', { name: 'Guests' }).focus()
    await user.keyboard('{Enter}')
    expect(scheduleMock).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Create and send invitations' }))
    await waitFor(() => expect(scheduleMock).toHaveBeenCalledTimes(1))
    expect(scheduleMock.mock.calls[0]![0]).toMatchObject({
      title: 'Planning session',
      guests: ['ada@example.com', 'grace@example.com'],
      meet: true,
      sub: '1',
    })
  })

  test('new meeting creation sends the multiline description to Google', async () => {
    const user = userEvent.setup()
    render(<CalendarView />)
    await screen.findAllByText('Focus block')
    await user.click(screen.getByRole('button', { name: 'New event' }))
    const card = await screen.findByRole('dialog', { name: 'New event' })
    await user.type(within(card).getByRole('textbox', { name: 'Title' }), 'Planning session')
    await user.type(
      within(card).getByRole('textbox', { name: 'Description' }),
      'First line{Enter}Second line',
    )
    await user.click(within(card).getByRole('button', { name: 'Add event' }))
    await waitFor(() => expect(scheduleMock).toHaveBeenCalledTimes(1))
    expect(scheduleMock.mock.calls[0]![0]).toMatchObject({
      title: 'Planning session',
      description: 'First line\nSecond line',
    })
  })

  test('Cancel and Close restore the connected origin', async () => {
    const user = userEvent.setup()
    render(<CalendarView />)
    await screen.findAllByText('Focus block')
    const trigger = screen.getByRole('button', { name: 'New event' })
    await user.click(trigger)
    await screen.findByRole('textbox', { name: 'Title' })
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(trigger).toHaveFocus())

    const event = (await screen.findAllByText('Focus block'))[0]!.closest('button')!
    await user.click(event)
    await user.click(await screen.findByRole('button', { name: 'Close' }))
    await waitFor(() => expect(event).toHaveFocus())
  })

  test('an invited event has one close control that restores its event trigger', async () => {
    const user = userEvent.setup()
    render(<CalendarView />)
    const event = (await screen.findAllByText('Team sync'))[0]!.closest('button')!
    await user.click(event)
    const card = await screen.findByRole('dialog', { name: 'Team sync' })
    const close = within(card).getByRole('button', { name: 'Close' })
    await user.click(close)
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(event).toHaveFocus()
  })

  test('nested date picker Escape preserves the card; card Escape restores its event trigger', async () => {
    const user = userEvent.setup()
    render(<CalendarView />)
    const eventButton = (await screen.findAllByText('Focus block'))[0]!.closest('button')!
    await user.click(eventButton)
    expect(await screen.findByRole('dialog', { name: 'Focus block' })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(eventButton).toHaveFocus()

    await user.click(screen.getByRole('button', { name: 'New event' }))
    await screen.findByRole('textbox', { name: 'Title' })
    await user.click(screen.getByRole('button', { name: 'Starts' }))
    expect(screen.getAllByRole('dialog')).toHaveLength(2)
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.getAllByRole('dialog')).toHaveLength(1))
    expect(screen.getByRole('textbox', { name: 'Title' })).toBeInTheDocument()
  })

  test.each(['submit', 'check'] as const)(
    '%s completion reloads the current week after navigation',
    async (completion) => {
      const user = userEvent.setup()
      const operation: MeetingOperation = {
        input: {
          operation: '11111111-1111-4111-8111-111111111111',
          sub: '1',
          title: 'Planning session',
          start: '2027-01-12T10:00:00Z',
          end: '2027-01-12T11:00:00Z',
          allDay: false,
          location: '',
          guests: ['guest@example.com'],
          meet: true,
        },
        eventId: 'new',
        conferenceRequestId: '22222222-2222-4222-8222-222222222222',
        fingerprint: 'synthetic',
        attempts: 1,
        accepted: false,
        conference: 'pending',
        htmlLink: null,
        conferenceUrl: null,
      }
      let resolve!: (value: MeetingOperation) => void
      if (completion === 'check') {
        meetingStateMock.mockResolvedValue({ meetSupported: true, operation })
        checkMeetingMock.mockReturnValueOnce(new Promise((done) => (resolve = done)))
      } else {
        scheduleMock.mockReturnValueOnce(new Promise((done) => (resolve = done)))
      }

      const { container } = render(<CalendarView />)
      await screen.findAllByText('Focus block')
      let card = screen.queryByRole('dialog')
      if (!card) {
        await user.click(screen.getByRole('button', { name: 'New event' }))
        card = await screen.findByRole('dialog', { name: 'New event' })
      }
      if (completion === 'check') {
        await user.click(within(card).getByRole('button', { name: 'Check status' }))
      } else {
        await user.type(within(card).getByRole('textbox', { name: 'Title' }), 'Planning session')
        await user.type(within(card).getByRole('combobox', { name: 'Guests' }), 'guest@example.com')
        await user.click(within(card).getByRole('switch', { name: 'Add Google Meet' }))
        await user.click(within(card).getByRole('button', { name: 'Create and send invitations' }))
      }

      const root = container.querySelector<HTMLElement>('[data-slot="event-calendar"]')!
      const requestFrom = () => (agendaMock.mock.calls.at(-1)![0] as { from: string }).from
      const originalWeek = Date.parse(requestFrom())
      for (let i = 0; i < 12; i++) {
        const event = new WheelEvent('wheel', {
          bubbles: true,
          cancelable: true,
          deltaX: 30,
          deltaY: 2,
        })
        Object.defineProperty(event, 'timeStamp', { value: i * 16 })
        fireEvent(root, event)
      }
      await waitFor(() => {
        expect(Math.round((Date.parse(requestFrom()) - originalWeek) / 86_400_000)).toBe(7)
      })
      const currentWeek = requestFrom()
      await act(async () => resolve({ ...operation, accepted: true }))
      await waitFor(() =>
        expect(agendaMock.mock.calls.at(-1)![0]).toMatchObject({ from: currentWeek }),
      )
    },
  )

  test('a pending write is single-flight and keeps its anchored card open', async () => {
    const user = userEvent.setup()
    let resolve!: (value: MeetingOperation) => void
    scheduleMock.mockReturnValueOnce(
      new Promise((done) => {
        resolve = done
      }),
    )
    render(<CalendarView />)
    await screen.findAllByText('Focus block')
    const trigger = screen.getByRole('button', { name: 'New event' })
    await user.click(trigger)
    const card = await screen.findByRole('dialog', { name: 'New event' })
    const title = within(card).getByRole('textbox', { name: 'Title' })
    expect(title).toHaveFocus()
    await user.type(title, 'Deferred event')
    await user.click(within(card).getByRole('button', { name: 'Add event' }))
    expect(within(card).getByRole('button', { name: 'Saving…' })).toBeDisabled()
    const closeButtons = within(card).getAllByRole('button', { name: 'Close' })
    expect(closeButtons).toHaveLength(2)
    for (const button of closeButtons) expect(button).toBeEnabled()
    expect(scheduleMock).toHaveBeenCalledTimes(1)
    const input = scheduleMock.mock.calls[0]![0] as MeetingInput
    resolve({
      input,
      eventId: 'new',
      conferenceRequestId: '22222222-2222-4222-8222-222222222222',
      fingerprint: 'synthetic',
      attempts: 1,
      accepted: true,
      conference: 'none',
      htmlLink: 'https://calendar.google.com/calendar/event?eid=new',
      conferenceUrl: null,
    })
    expect(await within(card).findByText('Event created.')).toBeInTheDocument()
    await user.click(within(card).getByRole('button', { name: 'Done' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  test('Enter does not send; the explicit action sends and restores focus on done', async () => {
    const user = userEvent.setup()
    render(<CalendarView />)
    await screen.findAllByText('Focus block')
    const trigger = screen.getByRole('button', { name: 'New event' })
    await user.click(trigger)
    const title = await screen.findByRole('textbox', { name: 'Title' })
    await user.type(title, 'Enter-saved event')
    await user.keyboard('{Enter}')
    expect(scheduleMock).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog', { name: 'New event' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Add event' }))
    await waitFor(() => expect(scheduleMock).toHaveBeenCalledTimes(1))
    await user.click(await screen.findByRole('button', { name: 'Done' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(trigger).toHaveFocus()
  })

  test('a failed save followed by outside-click navigation keeps the new card focused', async () => {
    const user = userEvent.setup()
    scheduleMock.mockRejectedValueOnce(new Error('Google said no'))
    render(<CalendarView />)
    await screen.findAllByText('Focus block')
    const viewButton = screen.getByRole('button', { name: 'Select view' })
    await user.click(screen.getByRole('button', { name: 'New event' }))
    const title = await screen.findByRole('textbox', { name: 'Title' })
    await user.type(title, 'Failed event')
    await user.click(screen.getByRole('button', { name: 'Add event' }))
    await raised(/Google said no/)

    fireEvent.pointerDown(viewButton, { button: 0, pointerId: 1 })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    viewButton.focus()
    expect(viewButton).toHaveFocus()
  })

  test('a stale save completion does not close a card in a new vault context', async () => {
    const user = userEvent.setup()
    let resolve!: (value: { id: string }) => void
    scheduleMock.mockReturnValueOnce(
      new Promise((done) => {
        resolve = done
      }),
    )
    render(<CalendarView />)
    await screen.findAllByText('Focus block')
    await user.click(screen.getByRole('button', { name: 'New event' }))
    const title = await screen.findByRole('textbox', { name: 'Title' })
    await user.type(title, 'Old vault event')
    await user.click(screen.getByRole('button', { name: 'Add event' }))
    expect(screen.getByRole('dialog', { name: 'New event' })).toBeInTheDocument()

    await vaultWorkflow(store).open('git@github.com:syv-ai/other.git')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await user.click(screen.getByRole('button', { name: 'New event' }))
    const currentCard = await screen.findByRole('dialog', { name: 'New event' })
    resolve({ id: 'old-vault-event' })
    expect(await within(currentCard).findByRole('textbox', { name: 'Title' })).toHaveFocus()
    expect(screen.getByRole('dialog', { name: 'New event' })).toBeInTheDocument()
  })

  test('composition Enter does not submit the event', async () => {
    const user = userEvent.setup()
    render(<CalendarView />)
    await screen.findAllByText('Focus block')
    await user.click(screen.getByRole('button', { name: 'New event' }))
    const title = await screen.findByRole('textbox', { name: 'Title' })
    await user.type(title, 'Composed event')
    fireEvent.keyDown(title, { key: 'Enter', isComposing: true })
    expect(scheduleMock).not.toHaveBeenCalled()
    expect(title).toHaveValue('Composed event')
    await user.keyboard('{Enter}')
    expect(scheduleMock).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Add event' }))
    await waitFor(() => expect(scheduleMock).toHaveBeenCalledTimes(1))
  })

  test('a refused save says why and keeps the form', async () => {
    const user = userEvent.setup()
    scheduleMock.mockRejectedValue(new Error('Google said no'))
    render(<CalendarView />)
    await screen.findAllByText('Focus block')
    await user.click(screen.getByRole('button', { name: 'New event' }))
    await user.click(await screen.findByRole('button', { name: 'Add event' }))
    await raised(/Give it a title/)
    await user.type(screen.getByRole('textbox', { name: 'Title' }), 'Standup')
    await user.click(screen.getByRole('button', { name: 'Add event' }))
    await raised(/Google said no/)
    expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue('Standup')
  })

  test('closing the event card closes the error about its fields', async () => {
    const user = userEvent.setup()
    render(
      <>
        <Toaster />
        <CalendarView />
      </>,
    )
    await screen.findAllByText('Focus block')
    await user.click(screen.getByRole('button', { name: 'New event' }))
    await user.click(await screen.findByRole('button', { name: 'Add event' }))
    await waitFor(() =>
      expect(document.querySelector('[data-sonner-toast][data-type=error]')).not.toBeNull(),
    )
    await user.click(screen.getByRole('textbox', { name: 'Title' }))
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New event' })).toBeNull())
    await waitFor(() => expect(document.querySelector('[data-sonner-toast]')).toBeNull())
  })

  test('a failed load keeps its Retry toast available after another failed attempt', async () => {
    agendaMock.mockRejectedValue(new Error('Google is down'))
    const user = userEvent.setup()
    render(
      <>
        <CalendarView />
        <Toaster />
      </>,
    )
    await raised(/Google is down/)
    const attempts = agendaMock.mock.calls.length
    const retry = await screen.findByRole('button', { name: 'Retry' })
    await user.click(retry)
    await waitFor(() => expect(agendaMock.mock.calls.length).toBeGreaterThan(attempts))
    expect(await screen.findByRole('button', { name: 'Retry' })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  test('parking closes calendar menus but retains the selected view and range', async () => {
    const user = userEvent.setup()
    const view = render(<CalendarView />)
    await screen.findAllByText('Focus block')
    const switcher = screen.getByRole('button', { name: 'Select view' })
    await user.click(switcher)
    expect(await screen.findByRole('menu')).toBeInTheDocument()
    view.rerender(<CalendarView visible={false} />)
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    view.rerender(<CalendarView visible />)
    expect(screen.getByRole('button', { name: 'Select view' })).toHaveTextContent('Week')
  })

  test('parking closes both calendar pickers without reopening either', async () => {
    const user = userEvent.setup()
    const view = render(<CalendarView />)
    await screen.findAllByText('Focus block')
    const triggers = screen.getAllByRole('button', { name: 'Calendars' })
    for (const trigger of triggers) {
      await user.click(trigger)
      expect(await screen.findByRole('menu')).toBeInTheDocument()
      view.rerender(<CalendarView visible={false} />)
      await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
      expect(document.body.style.pointerEvents).toBe('')
      view.rerender(<CalendarView visible />)
      expect(screen.queryByRole('menu')).toBeNull()
    }
  })

  test('a create draft survives parking and cancel discards it', async () => {
    const user = userEvent.setup()
    const view = render(<CalendarView />)
    await screen.findAllByText('Focus block')
    await user.click(screen.getByRole('button', { name: 'New event' }))
    await user.type(await screen.findByRole('textbox', { name: 'Title' }), 'Draft event')
    view.rerender(<CalendarView visible={false} />)
    expect(screen.queryByRole('dialog', { name: 'New event' })).toBeNull()
    view.rerender(<CalendarView visible />)
    expect(await screen.findByRole('textbox', { name: 'Title' })).toHaveValue('Draft event')
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await user.click(screen.getByRole('button', { name: 'New event' }))
    expect(await screen.findByRole('textbox', { name: 'Title' })).toHaveValue('')
  })

  test('a create draft retains guests and Meet through parking without sending', async () => {
    const user = userEvent.setup()
    const view = render(<CalendarView />)
    await screen.findAllByText('Focus block')
    await user.click(screen.getByRole('button', { name: 'New event' }))
    await user.type(await screen.findByRole('textbox', { name: 'Title' }), 'Draft event')
    await user.type(screen.getByRole('combobox', { name: 'Guests' }), 'guest@example.com')
    await user.click(screen.getByRole('switch', { name: 'Add Google Meet' }))
    expect(scheduleMock).not.toHaveBeenCalled()

    view.rerender(<CalendarView visible={false} />)
    view.rerender(<CalendarView visible />)
    expect(await screen.findByRole('textbox', { name: 'Title' })).toHaveValue('Draft event')
    expect(screen.getByText('guest@example.com')).toBeInTheDocument()
    expect(screen.getByRole('switch', { name: 'Add Google Meet' })).toBeChecked()
    expect(scheduleMock).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Create and send invitations' }))
    await waitFor(() => expect(scheduleMock).toHaveBeenCalledTimes(1))
    expect(scheduleMock.mock.calls[0]![0]).toMatchObject({
      title: 'Draft event',
      guests: ['guest@example.com'],
      meet: true,
    })
  })

  test('numbered tab navigation works while a calendar event card is open', async () => {
    const previousPlatform = document.documentElement.dataset.platform
    document.documentElement.dataset.platform = 'mac'
    try {
      const selectTab = vi.fn()
      render(
        <ShellShortcutHost
          tabIds={['first', 'calendar', 'last']}
          activeTabId="calendar"
          app="calendar"
          selectTab={selectTab}
        >
          <CalendarView />
        </ShellShortcutHost>,
      )
      const eventButton = (await screen.findAllByText('Focus block'))[0]!.closest('button')!
      await userEvent.setup().click(eventButton)
      const card = await screen.findByRole('dialog', { name: 'Focus block' })
      fireEvent.keyDown(card, { key: '1', metaKey: true })
      expect(selectTab).toHaveBeenCalledWith('first')
    } finally {
      if (previousPlatform === undefined) delete document.documentElement.dataset.platform
      else document.documentElement.dataset.platform = previousPlatform
    }
  })

  test('an edit draft survives parking and account changes clear it', async () => {
    const user = userEvent.setup()
    const view = render(<CalendarView />)
    await screen.findAllByText('Focus block')
    await user.click(screen.getAllByText('Focus block')[0]!)
    const details = await screen.findByRole('dialog', { name: 'Focus block' })
    await user.click(within(details).getByRole('button', { name: 'Edit' }))
    const title = await screen.findByRole('textbox', { name: 'Title' })
    await user.clear(title)
    await user.type(title, 'Edited focus')
    view.rerender(<CalendarView visible={false} />)
    view.rerender(<CalendarView visible />)
    expect(await screen.findByRole('textbox', { name: 'Title' })).toHaveValue('Edited focus')

    await vaultWorkflow(store).open('git@github.com:syv-ai/other.git')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await user.click(screen.getByRole('button', { name: 'New event' }))
    expect(await screen.findByRole('textbox', { name: 'Title' })).toHaveValue('')
  })

  test('without a connection it offers Connections', async () => {
    const refusal = Object.assign(new Error('Google is not connected'), {
      data: { code: 'UNAUTHORIZED' },
    })
    agendaMock.mockRejectedValue(refusal)
    render(<CalendarView />)
    expect(await screen.findByText('Google isn’t connected')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Open Connections' })).toBeInTheDocument()
  })

  describe('mail event handoff', () => {
    const requestBob = () =>
      act(() =>
        store.set(requestNewEventAtom, {
          remote: NOTES,
          sub: '1',
          guest: { name: 'Bob', email: 'bob@example.com' },
        }),
      )

    test.each([
      {
        now: new Date(2026, 9, 30, 23, 10),
        start: new Date(2026, 9, 30, 23, 30),
        end: new Date(2026, 9, 31, 0, 0),
      },
      {
        now: new Date(2026, 9, 30, 23, 40),
        start: new Date(2026, 9, 31, 0, 0),
        end: new Date(2026, 9, 31, 0, 30),
      },
    ])('submits the correct overnight interval at $now', async ({ now, start, end }) => {
      const user = userEvent.setup()
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(now)
      try {
        render(<CalendarView />)
        await waitFor(() => expect(screen.getByRole('button', { name: 'New event' })).toBeEnabled())
        requestBob()
        const title = await screen.findByRole('textbox', { name: 'Title' })
        expect(await screen.findByText('Bob')).toBeInTheDocument()
        await user.type(title, 'Late meeting')
        await user.click(screen.getByRole('button', { name: 'Create and send invitations' }))
        await waitFor(() => expect(scheduleMock).toHaveBeenCalledTimes(1))
        expect(scheduleMock.mock.calls[0]![0]).toMatchObject({
          title: 'Late meeting',
          guests: ['bob@example.com'],
          start: start.toISOString(),
          end: end.toISOString(),
        })
      } finally {
        vi.useRealTimers()
      }
    })

    test.each(['existing', 'incoming', 'retry'] as const)(
      'retains the $0 recovery through Close and Done without resending',
      async (entry) => {
        const user = userEvent.setup()
        const operation: MeetingOperation = {
          input: {
            operation: '11111111-1111-4111-8111-111111111111',
            sub: '1',
            title: 'Alice meeting',
            location: 'Room 4',
            description: 'Bring the notes',
            start: '2026-10-30T10:00:00.000Z',
            end: '2026-10-30T11:00:00.000Z',
            allDay: false,
            guests: ['alice@example.com'],
            meet: false,
          },
          eventId: 'alice-event',
          conferenceRequestId: '22222222-2222-4222-8222-222222222222',
          fingerprint: 'alice-fingerprint',
          attempts: 1,
          accepted: true,
          conference: 'none',
          htmlLink: 'https://calendar.google.com/event?eid=alice',
          conferenceUrl: null,
        }
        let durable: MeetingOperation | null = operation
        meetingStateMock.mockImplementation(async () => ({
          meetSupported: true,
          operation: durable,
        }))
        finishMeetingMock.mockImplementation(async () => {
          durable = null
          return { ok: true }
        })
        if (entry === 'retry')
          meetingStateMock.mockRejectedValueOnce(new Error('Options unavailable'))
        render(<CalendarView />)
        await screen.findAllByText('Focus block')
        if (entry === 'existing') {
          await user.click(screen.getByRole('button', { name: 'New event' }))
          await waitFor(() =>
            expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue('Alice meeting'),
          )
        }
        requestBob()
        if (entry === 'retry') {
          await user.click(await screen.findByRole('button', { name: 'Retry' }))
        }
        await waitFor(() =>
          expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue('Alice meeting'),
        )
        expect(screen.getByText('alice@example.com')).toBeInTheDocument()
        await user.click(screen.getByText('Close', { selector: 'button' }))
        expect(screen.queryByRole('textbox', { name: 'Title' })).toBeNull()
        expect(scheduleMock).not.toHaveBeenCalled()
        await user.click(screen.getByRole('button', { name: 'New event' }))
        expect(await screen.findByRole('textbox', { name: 'Title' })).toHaveValue('Alice meeting')
        await user.click(screen.getByRole('button', { name: 'Done' }))
        expect(finishMeetingMock).toHaveBeenCalled()
        await waitFor(() => expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue(''))
        expect(await screen.findByText('Bob')).toBeInTheDocument()
        expect(scheduleMock).not.toHaveBeenCalled()
      },
    )

    test.each(['vault', 'account'] as const)(
      'drops deferred intent across a $0 round trip',
      async (scope) => {
        const user = userEvent.setup()
        render(<CalendarView />)
        await screen.findAllByText('Focus block')
        await user.click(screen.getByRole('button', { name: 'New event' }))
        requestBob()
        if (scope === 'vault') {
          await act(async () => vaultWorkflow(store).open('git@github.com:syv-ai/other.git'))
        } else {
          statusMock.mockResolvedValue({
            ...statusResult('other@example.com', '2'),
          })
          allAccountsMock.mockResolvedValue({
            accounts: [{ sub: '2', email: 'other@example.com' }],
            current: '2',
          })
          await act(async () => {
            store.set(refreshGoogleAtom)
          })
        }
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
        if (scope === 'vault') {
          await act(async () => vaultWorkflow(store).open(NOTES))
        } else {
          statusMock.mockResolvedValue({
            ...statusResult(ME, '1'),
          })
          allAccountsMock.mockResolvedValue({ accounts: [{ sub: '1', email: ME }], current: '1' })
          await act(async () => {
            store.set(refreshGoogleAtom)
          })
        }
        await waitFor(() => expect(screen.getByRole('button', { name: 'New event' })).toBeEnabled())
        await user.click(screen.getByRole('button', { name: 'New event' }))
        expect(await screen.findByRole('textbox', { name: 'Title' })).toHaveValue('')
        expect(screen.queryByText('Bob')).toBeNull()
        expect(scheduleMock).not.toHaveBeenCalled()
      },
    )
  })
})
