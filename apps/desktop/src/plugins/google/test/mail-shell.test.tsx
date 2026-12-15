import { vaultWorkflow } from '@/test/vault-workflow'
import { emptyVaultSnapshot } from '@holi/shared'
import { act, fireEvent, render, screen, waitFor, within } from '@/test/render'
import userEvent from '@testing-library/user-event'
import { Toaster } from 'sonner'
import { afterEach, beforeEach, expect, onTestFailed, test, vi } from 'vitest'
import { atom, createStore, getDefaultStore, Provider } from 'jotai'
import { activeRemoteAtom, saveBeforeClosing, sessionAtom } from '@/plugin-api'
import { refreshGoogleAtom } from '../renderer/account'
import { MailShell } from '../renderer/mail/mail-shell'
import { CalendarView } from '../renderer/calendar/calendar-view'
import { googleRenderer } from '../renderer'
import { OPEN_CALENDAR_EVENT, OPEN_MAIL_EVENT } from '../shared/types'
import type { googleCap } from '../renderer/google-cap'
import { mailCatchUpByVaultAtom } from '../renderer/mail/mail-catch-up'
import { ConnectionsSection } from '../renderer/connections-section'
import { resetMailImagesForTests } from '../renderer/mail-images'

const searchMock = vi.fn()
const listDetailsMock = vi.fn()
const statusMock = vi.fn()
const threadMock = vi.fn()
const draftsMock = vi.fn()
const saveDraftMock = vi.fn()
const sendMock = vi.fn()
const draftBodyMock = vi.fn()
const markReadMock = vi.fn()
const readAccountsMock = vi.fn<typeof googleCap.allAccounts>()
const connectMock = vi.fn<typeof googleCap.connect>()
const invitationMock = vi.fn<typeof googleCap.mailInvitation>()
const respondMock = vi.fn<typeof googleCap.respondToMailInvitation>()
const validateBinding = vi.fn<() => ReturnType<typeof googleCap.validateMailInvitationBinding>>()
const starMock = vi.fn()
const mailMarkersMock = vi.fn()
const mailLabelsMock = vi.fn()
const setMailMarkerMock = vi.fn()
const archiveMock = vi.fn()
const trashMock = vi.fn()
const useAccountMock = vi.fn()
const disconnectVaultMock = vi.fn()
const removeAccountMock = vi.fn()
const setClientMock = vi.fn()
const saveAttachmentMock = vi.fn()
let accountSub = 'a'
let connectedAccountSubs: string[] = []
let accountBinding = 1
let toastSequence = 0
const toastMock = Object.assign(
  vi.fn((..._args: unknown[]) => `mail-undo-${++toastSequence}`),
  {
    dismiss: vi.fn(),
  },
)
const openExternal = vi.fn()
const { agentStartMock, agentStopMock, agentServiceMock, tasksAvailabilityMock } = vi.hoisted(
  () => ({
    agentStartMock: vi.fn(),
    agentStopMock: vi.fn(),
    agentServiceMock: vi.fn(),
    tasksAvailabilityMock: vi.fn(),
  }),
)

vi.mock('@/plugin-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/plugin-api')>()
  return {
    ...actual,
    useAgentService: () => agentServiceMock(),
    useCapabilityAvailability: () => tasksAvailabilityMock(),
  }
})

const openVaultMock = vi.fn()
const google: Record<string, (params: unknown, remote: string) => unknown> = {
  status: async (p) => {
    const result = (await statusMock(p)) as Awaited<ReturnType<typeof googleCap.status>>
    connectedAccountSubs = result.accounts.map(({ sub }) => sub)
    return result
  },
  allAccounts: (_p, remote) => readAccountsMock(remote),
  connect: (_p, remote) => connectMock(remote),
  useAccount: (p) => useAccountMock(p),
  disconnectVault: () => disconnectVaultMock(),
  removeAccount: (p) => removeAccountMock(p),
  client: () => ({ id: 'holi.apps.googleusercontent.com', source: 'shipped' }),
  setClient: (p) => setClientMock(p),
  search: (p) => searchMock(p),
  mailListDetails: (p) => listDetailsMock(p),
  thread: async (p) => {
    const { expectedAccountSub } = p as Parameters<typeof googleCap.thread>[1]
    const binding = accountBinding
    const assertBinding = () => {
      if (
        expectedAccountSub !== undefined &&
        (expectedAccountSub !== accountSub || binding !== accountBinding)
      )
        throw Object.assign(new Error('Google account changed'), { data: { code: 'FORBIDDEN' } })
    }
    assertBinding()
    try {
      return await threadMock(p)
    } finally {
      assertBinding()
    }
  },
  drafts: (p) => draftsMock(p),
  saveDraft: (p) => saveDraftMock(p),
  draftBody: (p) => draftBodyMock(p),
  discardDraft: () => undefined,
  send: (p) => sendMock(p),
  mailCounts: () => ({ unread: 2, total: 40 }),
  categoryCounts: () => ({}),
  contacts: () => [],
  sendAs: () => ['ada@syv.ai'],
  mailInvitation: (p, remote) => {
    const target = p as Parameters<typeof googleCap.mailInvitation>[1]
    if (target.expectedAccountSub !== accountSub) throw new Error('Google account changed')
    return invitationMock(remote, target)
  },
  mailEvents: () => ({ events: [], bindingRevision: `shell-binding-${accountBinding}` }),
  validateNotificationBinding: async (p, remote) => {
    const target = p as unknown as {
      expectedAccountSub: string
      expectedBindingRevision: string
    }
    if (
      !remote ||
      !(await statusMock()).accounts.some(
        (entry: { sub: string }) => entry.sub === target.expectedAccountSub,
      ) ||
      target.expectedBindingRevision !== `shell-binding-${accountBinding}`
    )
      throw new Error('Google account binding changed')
  },
  validateMailInvitationBinding: async (p) => {
    await validateBinding()
    const target = p as Parameters<typeof googleCap.validateMailInvitationBinding>[1]
    if (
      target.expectedAccountSub !== accountSub ||
      target.expectedBindingRevision !== `shell-binding-${accountBinding}`
    )
      throw new Error('Google account binding changed')
  },
  respondToMailInvitation: (p, remote) => {
    const target = p as Parameters<typeof googleCap.respondToMailInvitation>[1]
    if (
      target.expectedAccountSub !== accountSub ||
      target.expectedBindingRevision !== `shell-binding-${accountBinding}`
    )
      throw new Error('Google account changed')
    return respondMock(remote, target)
  },
  saveAttachment: (p) => saveAttachmentMock(p),
  'mark-read': (p) => markReadMock(p),
  star: (p) => starMock(p),
  mailMarkerAnnotations: (p) => mailMarkersMock(p),
  mailMarkerPreferences: () => ({ enabledOrder: ['yellow-star'] }),
  mailLabelPreferences: (p) => {
    const expectedAccountSub = (p as { expectedAccountSub: string }).expectedAccountSub
    if (!connectedAccountSubs.includes(expectedAccountSub))
      throw new Error('Google account changed')
    return {
      enabled: [
        'reply-needed',
        'action-needed',
        'decision-needed',
        'subscriptions',
        'notification',
        'fyi',
      ],
      automatic: false,
      boardSync: true,
      revision: 0,
    }
  },
  mailLabels: (p) => {
    const target = p as { expectedAccountSub: string; ids: string[] }
    if (!connectedAccountSubs.includes(target.expectedAccountSub))
      throw new Error('Google account changed')
    return mailLabelsMock(p)
  },
  setMailMarkerPreferences: () => ({ ok: true }),
  setMailMarker: (p) => setMailMarkerMock(p),
  archive: (p) => archiveMock(p),
  trash: (p) => trashMock(p),
  imageSenders: () => [],
  allowImagesFrom: () => ({ ok: true }),
  forgetImageSenders: () => ({ ok: true }),
}

vi.mock('sonner', async (original) => {
  const sonner = await original<typeof import('sonner')>()
  return {
    ...sonner,
    toast: Object.assign((...args: unknown[]) => toastMock(...args), {
      dismiss: (id?: string | number) => {
        toastMock.dismiss(id)
        return sonner.toast.dismiss(id)
      },
      error: sonner.toast.error,
      info: sonner.toast.info,
      warning: sonner.toast.warning,
    }),
  }
})

vi.mock('@/lib/trpc', () => ({
  trpc: {
    vaults: { open: { mutate: () => openVaultMock() } },
    cap: {
      run: {
        mutate: async ({
          remote,
          name,
          paramsJson,
        }: {
          remote: string
          name: string
          paramsJson?: string
        }) => {
          const params = paramsJson === undefined ? undefined : JSON.parse(paramsJson)
          if (name === 'agent.stop') return agentStopMock(remote, params)
          const verb = google[name.replace(/^google\./, '')]
          if (verb === undefined) throw new Error(`unexpected ${name}`)
          return verb(params, remote)
        },
      },
    },
  },
}))

type SearchPage = Awaited<ReturnType<typeof googleCap.search>>
type SearchParams = NonNullable<Parameters<typeof googleCap.search>[1]>
type ThreadSummary = SearchPage['threads'][number]

function summary(overrides: Partial<ThreadSummary> = {}): ThreadSummary {
  return {
    id: 't1',
    subject: 'Q2 budget',
    from: { name: 'Jane Doe', email: 'jane@example.com' },
    date: '2026-08-04T09:00:00.000Z',
    snippet: 'Numbers attached',
    unread: true,
    answered: false,
    messageCount: 2,
    webUrl: 'https://mail.google.com/x',
    starred: false,
    important: false,
    hasDraft: false,
    category: 'updates',
    labels: ['Finance'],
    hasInvite: false,
    unsubscribeUrl: null,
    replied: false,
    lastReplyAt: null,
    addressedAs: 'unknown',
    automated: false,
    needsReply: true,
    ...overrides,
  }
}

function page(threads: ThreadSummary[], nextPageToken: string | null = null): SearchPage {
  return { threads, nextPageToken, syncedAt: new Date().toISOString() }
}

const thread = {
  id: 't1',
  subject: 'Q2 budget',
  webUrl: 'https://mail.google.com/x',
  messages: [
    {
      id: 'm1',
      from: { name: 'Jane Doe', email: 'jane@example.com' },
      to: [{ name: 'Ada', email: 'ada@syv.ai' }],
      cc: [],
      bcc: [],
      date: '2026-08-04T09:00:00.000Z',
      body: 'Earlier note',
      html: null,
      attachments: [],
      hasCalendarPayload: false,
    },
    {
      id: 'm2',
      from: { name: 'Jane Doe', email: 'jane@example.com' },
      to: [{ name: 'Ada', email: 'ada@syv.ai' }],
      cc: [],
      bcc: [],
      date: '2026-08-04T10:00:00.000Z',
      body: 'See the sheet',
      html: '<p>See the <b>sheet</b></p><script>alert(1)</script>',
      attachments: [{ filename: 'q2.xlsx', mimeType: 'application/vnd.ms-excel', size: 20480 }],
      hasCalendarPayload: false,
    },
  ],
}

beforeEach(async () => {
  window.localStorage.removeItem('holi.mail.single-column')
  const rect = HTMLElement.prototype.getBoundingClientRect
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.classList.contains('h-28') ? new DOMRect(0, 0, 500, 112) : rect.call(this)
  })
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.dataset.slot === 'scroll-area-viewport' ? 112 : 0
  })
  openVaultMock.mockReset().mockResolvedValue(emptyVaultSnapshot())

  searchMock.mockReset().mockResolvedValue(page([summary()]))
  listDetailsMock.mockReset().mockResolvedValue([])
  statusMock.mockReset().mockImplementation(() => ({
    account:
      accountSub === '' ? null : { email: accountSub === 'a' ? 'ada@syv.ai' : 'ada@home.test' },
    currentSub: accountSub || null,
    defaultSub: accountSub || null,
    accounts: accountSub
      ? [
          {
            sub: accountSub,
            email: accountSub === 'a' ? 'ada@syv.ai' : 'ada@home.test',
            missingScopes: [],
          },
        ]
      : [],
    missingScopes: [],
    needsReconnect: false,
  }))
  threadMock.mockReset().mockResolvedValue(thread)
  draftsMock.mockReset().mockResolvedValue([])
  saveDraftMock.mockReset().mockResolvedValue({ id: 'd-new' })
  sendMock.mockReset().mockResolvedValue({ id: 'sent' })
  draftBodyMock.mockReset().mockResolvedValue({
    draftId: 'd-new',
    threadId: null,
    to: [],
    cc: [],
    subject: '',
    markdown: '',
    html: null,
    foreign: false,
  })
  markReadMock.mockReset().mockResolvedValue({ ok: true })
  readAccountsMock.mockReset().mockImplementation(async () => ({
    accounts: [
      { sub: 'a', email: 'ada@syv.ai' },
      { sub: 'b', email: 'ada@home.test' },
    ],
    current: accountSub || null,
  }))
  connectMock.mockReset().mockRejectedValue(new Error('Unexpected Google consent request'))
  invitationMock.mockReset().mockResolvedValue(invitations())
  respondMock.mockReset().mockRejectedValue(new Error('Unexpected RSVP'))
  starMock.mockReset().mockResolvedValue({ ok: true })
  mailMarkersMock.mockReset().mockResolvedValue({})
  mailLabelsMock
    .mockReset()
    .mockImplementation(({ ids }: { ids: string[] }) =>
      Object.fromEntries(ids.map((id) => [id, { labels: [], revision: 0 }])),
    )
  setMailMarkerMock.mockReset().mockResolvedValue({ ok: true })
  archiveMock.mockReset().mockResolvedValue({ ok: true })
  trashMock.mockReset().mockResolvedValue({ ok: true })
  useAccountMock.mockReset().mockImplementation(async ({ sub }: { sub: string }) => {
    accountSub = sub
    accountBinding++
    return { ok: true }
  })
  disconnectVaultMock.mockReset().mockImplementation(async () => {
    accountSub = ''
    return { ok: true }
  })
  removeAccountMock.mockReset().mockResolvedValue({ ok: true })
  setClientMock.mockReset().mockResolvedValue({ ok: true })
  accountSub = 'a'
  connectedAccountSubs = []
  accountBinding = 1
  toastMock.mockClear()
  toastMock.dismiss.mockClear()
  render(<Toaster />)
  openExternal.mockReset()
  validateBinding.mockReset().mockResolvedValue(undefined)
  agentStopMock.mockReset().mockResolvedValue({ ok: true })
  agentStartMock.mockReset().mockResolvedValue({ ok: true })
  agentServiceMock.mockReset().mockReturnValue({
    start: agentStartMock,
    show: vi.fn().mockResolvedValue({ ok: true }),
    ask: vi.fn(),
    targets: atom({ default: 'new' }),
  })
  tasksAvailabilityMock.mockReset().mockReturnValue('available')
  getDefaultStore().set(mailCatchUpByVaultAtom, new Map())
  getDefaultStore().set(sessionAtom, { login: 'ada' } as never)
  getDefaultStore().set(activeRemoteAtom, 'syv-ai/vault')
  await vaultWorkflow(getDefaultStore()).open('syv-ai/vault')
  resetMailImagesForTests()
  // @ts-expect-error: the preload bridge is not typed onto window in tests.
  window.holi = { openExternal }
})
afterEach(() => {
  vi.restoreAllMocks()
  // @ts-expect-error: as above.
  delete window.holi
})

test('retained mail saves before disconnecting this vault and keeps the draft on failure', async () => {
  const user = userEvent.setup()
  render(
    <>
      <MailShell />
      <ConnectionsSection />
    </>,
  )
  await screen.findByRole('list', { name: 'Inbox' })
  await user.click(screen.getByRole('button', { name: 'Compose new email' }))
  const editor = await screen.findByRole('textbox', { name: 'Subject' })
  await user.type(editor, 'still here')

  saveDraftMock.mockRejectedValueOnce(new Error('offline'))
  await user.click(await screen.findByRole('button', { name: 'Disconnect this vault' }))
  expect(await screen.findByRole('alert')).toHaveTextContent(/draft.*not changed/i)
  expect(disconnectVaultMock).not.toHaveBeenCalled()
  expect(editor).toHaveValue('still here')
  expect(screen.getByRole('button', { name: 'Google account ada@syv.ai' })).toBeInTheDocument()

  await user.click(screen.getByRole('button', { name: 'Disconnect this vault' }))
  await waitFor(() => expect(disconnectVaultMock).toHaveBeenCalledTimes(1))
  expect(saveDraftMock.mock.calls.at(-1)![0]).toMatchObject({ mail: { subject: 'still here' } })
  expect(await screen.findByRole('button', { name: 'Google account' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Connect' })).toBeInTheDocument()
})

test('removed selection cannot read the surviving default account through Drafts or address lookup', async () => {
  const user = userEvent.setup()
  const members = [
    { sub: 'a', email: 'ada@syv.ai', missingScopes: [] },
    { sub: 'b', email: 'ada@home.test', missingScopes: [] },
  ]
  statusMock.mockImplementation(() => ({
    account: members[0],
    currentSub: 'a',
    defaultSub: 'a',
    accounts: members,
    missingScopes: [],
    needsReconnect: false,
  }))
  const contacts = vi.spyOn(google, 'contacts')
  const sendAs = vi.spyOn(google, 'sendAs')
  try {
    render(<MailShell />)
    await screen.findByRole('list', { name: 'Inbox' })
    await screen.findByRole('button', { name: 'Google account ada@syv.ai' })
    accountSub = 'b'
    statusMock.mockResolvedValue({
      account: members[1],
      currentSub: 'b',
      defaultSub: 'b',
      accounts: members,
      missingScopes: [],
      needsReconnect: false,
    })
    await act(async () => getDefaultStore().set(refreshGoogleAtom))
    expect(screen.getByRole('button', { name: 'Google account ada@syv.ai' })).toBeInTheDocument()
    contacts.mockClear()
    sendAs.mockClear()
    statusMock.mockResolvedValue({
      account: members[1],
      currentSub: 'b',
      defaultSub: 'b',
      accounts: [members[1]],
      missingScopes: [],
      needsReconnect: false,
    })
    draftsMock.mockResolvedValue([
      {
        draftId: 'b-private',
        threadId: null,
        date: '2026-08-04',
        to: [],
        subject: 'B private draft',
      },
    ])
    await act(async () => getDefaultStore().set(refreshGoogleAtom))
    await screen.findByRole('button', { name: 'Google account' })
    await user.click(screen.getByRole('button', { name: 'Mailbox: Inbox' }))
    await user.click(await screen.findByRole('menuitemradio', { name: 'Drafts' }))
    expect(screen.queryByText('B private draft')).not.toBeInTheDocument()
    expect(draftsMock).not.toHaveBeenCalled()
    expect(contacts).not.toHaveBeenCalled()
    expect(sendAs).not.toHaveBeenCalled()
  } finally {
    contacts.mockRestore()
    sendAs.mockRestore()
  }
})

test('an open-mail notification loads the originating account inbox from another selected account', async () => {
  mailLabelsMock.mockImplementation(
    ({ expectedAccountSub, ids }: { expectedAccountSub: string; ids: string[] }) =>
      Object.fromEntries(
        ids.map((id) => [
          id,
          { labels: [expectedAccountSub === 'a' ? 'subscriptions' : 'fyi'], revision: 1 },
        ]),
      ),
  )
  accountSub = 'b'
  statusMock.mockImplementation(() => ({
    account: { email: 'ada@home.test' },
    currentSub: 'b',
    defaultSub: 'b',
    accounts: [
      { sub: 'a', email: 'ada@syv.ai', missingScopes: [] },
      { sub: 'b', email: 'ada@home.test', missingScopes: [] },
    ],
    missingScopes: [],
    needsReconnect: false,
  }))
  searchMock.mockImplementation(async (params: SearchParams) => {
    const owner = (params as SearchParams & { expectedAccountSub?: string }).expectedAccountSub
    return page([
      summary({ subject: owner === 'a' ? 'Origin account message' : 'Selected account message' }),
    ])
  })
  const store = createStore()
  store.set(sessionAtom, { login: 'ada' } as never)
  store.set(activeRemoteAtom, 'syv-ai/vault')
  await vaultWorkflow(store).open('syv-ai/vault')
  render(
    <Provider store={store}>
      <MailShell />
    </Provider>,
  )
  await screen.findByRole('list', { name: 'Inbox' })
  expect(screen.getByRole('button', { name: 'Google account ada@home.test' })).toBeVisible()
  expect(await screen.findByText('FYI')).toBeVisible()

  await act(async () => {
    googleRenderer.events![OPEN_MAIL_EVENT]!(
      {
        remote: 'syv-ai/vault',
        payload: {
          mailbox: 'inbox',
          expectedAccountSub: 'a',
          expectedBindingRevision: 'shell-binding-1',
        },
      },
      store,
    )
  })

  expect(await screen.findByText('Origin account message')).toBeVisible()
  expect(await screen.findByText('Subscriptions')).toBeVisible()
  expect(screen.queryByText('FYI')).not.toBeInTheDocument()
  expect(queryToast(/personal mail labels/i)).toBeNull()
  expect(screen.queryByText('Selected account message')).not.toBeInTheDocument()
  expect(screen.queryByText('Gmail')).not.toBeInTheDocument()
})

test('a failed composer save blocks an account notification without losing the draft', async () => {
  const user = userEvent.setup()
  statusMock.mockResolvedValue({
    account: { email: 'ada@syv.ai' },
    currentSub: 'a',
    defaultSub: 'a',
    accounts: [
      { sub: 'a', email: 'ada@syv.ai', missingScopes: [] },
      { sub: 'b', email: 'ada@home.test', missingScopes: [] },
    ],
    missingScopes: [],
    needsReconnect: false,
  })
  saveDraftMock.mockRejectedValue(new Error('offline'))
  const store = createStore()
  store.set(sessionAtom, { login: 'ada' } as never)
  store.set(activeRemoteAtom, 'syv-ai/vault')
  await vaultWorkflow(store).open('syv-ai/vault')
  render(
    <Provider store={store}>
      <MailShell />
    </Provider>,
  )
  await screen.findByRole('list', { name: 'Inbox' })
  await user.click(screen.getByRole('button', { name: 'Compose new email' }))
  const subject = await screen.findByRole('textbox', { name: 'Subject' })
  await user.type(subject, 'keep this draft')

  await act(async () => {
    googleRenderer.events![OPEN_MAIL_EVENT]!(
      {
        remote: 'syv-ai/vault',
        payload: {
          mailbox: 'inbox',
          expectedAccountSub: 'b',
          expectedBindingRevision: 'shell-binding-1',
        },
      },
      store,
    )
  })

  await screen.findByText('offline')
  expect(await screen.findByRole('textbox', { name: 'Subject' })).toHaveValue('keep this draft')
  expect(screen.getByRole('button', { name: 'Google account ada@syv.ai' })).toBeVisible()
  expect(screen.queryByText('Origin account message')).not.toBeInTheDocument()
})

test('a calendar notification preserves a retained Mail composer when its draft cannot save', async () => {
  const user = userEvent.setup()
  statusMock.mockResolvedValue({
    account: { email: 'ada@syv.ai' },
    currentSub: 'a',
    defaultSub: 'a',
    accounts: [
      { sub: 'a', email: 'ada@syv.ai', missingScopes: [] },
      { sub: 'b', email: 'ada@home.test', missingScopes: [] },
    ],
    missingScopes: [],
    needsReconnect: false,
  })
  google.agenda = () => []
  google.agendaCached = () => null
  google.calendars = () => []
  saveDraftMock.mockRejectedValue(new Error('offline'))
  const store = createStore()
  store.set(sessionAtom, { login: 'ada' } as never)
  store.set(activeRemoteAtom, 'syv-ai/vault')
  await vaultWorkflow(store).open('syv-ai/vault')
  try {
    render(
      <Provider store={store}>
        <MailShell />
        <CalendarView />
      </Provider>,
    )
    await screen.findByRole('list', { name: 'Inbox' })
    await user.click(screen.getByRole('button', { name: 'Compose new email' }))
    await user.type(await screen.findByRole('textbox', { name: 'Subject' }), 'retained mail draft')
    act(() => {
      googleRenderer.events![OPEN_CALENDAR_EVENT]!(
        {
          remote: 'syv-ai/vault',
          payload: {
            expectedAccountSub: 'b',
            expectedBindingRevision: 'shell-binding-1',
            calendarId: 'ada@home.test',
            eventId: 'target-event',
            start: new Date().toISOString(),
            allDay: false,
          },
        },
        store,
      )
    })
    await screen.findByText('offline')
    expect(screen.getByRole('textbox', { name: 'Subject' })).toHaveValue('retained mail draft')
    expect(
      screen.queryByRole('button', { name: 'Google account ada@home.test' }),
    ).not.toBeInTheDocument()
  } finally {
    delete google.agenda
    delete google.agendaCached
    delete google.calendars
  }
})

test('a calendar edit survives a pending mail notification and resumes it on close', async () => {
  const user = userEvent.setup()
  statusMock.mockResolvedValue({
    account: { email: 'ada@syv.ai' },
    currentSub: 'a',
    defaultSub: 'a',
    accounts: [
      { sub: 'a', email: 'ada@syv.ai', missingScopes: [] },
      { sub: 'b', email: 'ada@home.test', missingScopes: [] },
    ],
    missingScopes: [],
    needsReconnect: false,
  })
  const eventStart = new Date()
  eventStart.setHours(10, 0, 0, 0)
  const calendarEvent = {
    id: 'existing-event',
    title: 'Calendar title',
    editable: true,
    start: eventStart.toISOString(),
    end: new Date(eventStart.getTime() + 60 * 60 * 1000).toISOString(),
    allDay: false,
    htmlLink: 'https://calendar.google.com/event?eid=existing-event',
    calendarId: 'ada@syv.ai',
    calendarName: 'Ada',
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
  }
  google.localEventFileStatus = () => null
  google.agenda = () => [calendarEvent]
  google.agendaCached = () => null
  google.calendars = () => [
    { id: 'ada@syv.ai', name: 'Ada', mine: true, color: '#039be5', enabled: true },
  ]
  searchMock.mockImplementation(async (params: SearchParams) => {
    const owner = (params as SearchParams & { expectedAccountSub?: string }).expectedAccountSub
    return page([summary({ subject: owner === 'b' ? 'B Inbox message' : 'A Inbox message' })])
  })
  const store = createStore()
  store.set(sessionAtom, { login: 'ada' } as never)
  store.set(activeRemoteAtom, 'syv-ai/vault')
  await vaultWorkflow(store).open('syv-ai/vault')
  try {
    render(
      <Provider store={store}>
        <MailShell />
        <CalendarView />
      </Provider>,
    )
    await screen.findByRole('list', { name: 'Inbox' })
    await user.click((await screen.findAllByText('Calendar title'))[0]!)
    await user.click(await screen.findByRole('button', { name: 'Edit' }))
    const title = await screen.findByRole('textbox', { name: /title/i })
    await user.clear(title)
    await user.type(title, 'Unsaved calendar title')

    act(() => {
      googleRenderer.events![OPEN_MAIL_EVENT]!(
        {
          remote: 'syv-ai/vault',
          payload: {
            mailbox: 'inbox',
            expectedAccountSub: 'b',
            expectedBindingRevision: 'shell-binding-1',
          },
        },
        store,
      )
    })

    expect(await screen.findByRole('textbox', { name: /title/i })).toHaveValue(
      'Unsaved calendar title',
    )
    await user.click(await screen.findByRole('button', { name: 'Close' }))
    expect(await screen.findByText('B Inbox message')).toBeVisible()
  } finally {
    delete google.localEventFileStatus
    delete google.agenda
    delete google.agendaCached
    delete google.calendars
  }
})

test('a stale mail notification cannot replace the composer after its target reconnects', async () => {
  const user = userEvent.setup()
  statusMock.mockResolvedValue({
    account: { email: 'ada@syv.ai' },
    currentSub: 'a',
    defaultSub: 'a',
    accounts: [
      { sub: 'a', email: 'ada@syv.ai', missingScopes: [] },
      { sub: 'b', email: 'ada@home.test', missingScopes: [] },
    ],
    missingScopes: [],
    needsReconnect: false,
  })
  const pendingSave = deferred<{ id: string }>()
  let bRevision = 'b-old'
  const validator = vi
    .spyOn(google, 'validateNotificationBinding')
    .mockImplementation(async (params) => {
      const target = params as { expectedAccountSub: string; expectedBindingRevision: string }
      if (target.expectedAccountSub === 'b' && target.expectedBindingRevision !== bRevision)
        throw new Error('Google account binding changed')
    })
  saveDraftMock.mockImplementationOnce(() => pendingSave.promise)
  searchMock.mockImplementation(async (params: SearchParams) =>
    page([
      summary({
        subject: params.expectedAccountSub === 'b' ? 'B Inbox message' : 'A Inbox message',
      }),
    ]),
  )
  const store = createStore()
  store.set(sessionAtom, { login: 'ada' } as never)
  store.set(activeRemoteAtom, 'syv-ai/vault')
  await vaultWorkflow(store).open('syv-ai/vault')
  try {
    render(
      <Provider store={store}>
        <MailShell />
      </Provider>,
    )
    await screen.findByRole('list', { name: 'Inbox' })
    await user.click(screen.getByRole('button', { name: 'Compose new email' }))
    const subject = await screen.findByRole('textbox', { name: 'Subject' })
    await user.type(subject, 'A draft survives reconnect')
    act(() => {
      googleRenderer.events![OPEN_MAIL_EVENT]!(
        {
          remote: 'syv-ai/vault',
          payload: {
            mailbox: 'inbox',
            expectedAccountSub: 'b',
            expectedBindingRevision: 'b-old',
          },
        },
        store,
      )
    })
    await waitFor(() => expect(saveDraftMock).toHaveBeenCalled())
    bRevision = 'b-new'
    await act(async () => pendingSave.resolve({ id: 'saved-a-draft' }))
    expect(await screen.findByText(/notification.*no longer current/i)).toBeVisible()

    expect(await screen.findByRole('textbox', { name: 'Subject' })).toHaveValue(
      'A draft survives reconnect',
    )
    expect(screen.getByRole('button', { name: 'Google account ada@syv.ai' })).toBeVisible()
    expect(screen.queryByText('B Inbox message')).not.toBeInTheDocument()
  } finally {
    validator.mockRestore()
  }
})

test('lists the inbox with its sender, subject, unread state and personal labels', async () => {
  mailLabelsMock.mockImplementation(({ ids }: { ids: string[] }) =>
    Object.fromEntries(ids.map((id) => [id, { labels: ['subscriptions'], revision: 1 }])),
  )
  render(<MailShell />)

  const list = await screen.findByRole('list', { name: 'Inbox' })
  const row = within(list).getByRole('listitem')
  expect(within(row).getByText('Jane Doe')).toBeInTheDocument()
  expect(within(row).getByText('Q2 budget')).toBeInTheDocument()
  expect(within(row).getByRole('img', { name: 'Unread' })).toBeInTheDocument()
  expect(await within(row).findByText('Subscriptions')).toBeVisible()
  expect(within(row).queryByText('Updates')).not.toBeInTheDocument()
  expect(within(row).queryByText('Finance')).not.toBeInTheDocument()
  expect(searchMock).toHaveBeenCalledWith(
    expect.objectContaining({ uiList: expect.objectContaining({ owner: expect.any(String) }) }),
  )
  expect(searchMock.mock.calls[0]?.[0]).not.toHaveProperty('query')
})

test('readable mail metadata uses opaque semantic colors for rows, drafts, and attachments', async () => {
  searchMock.mockResolvedValue(
    page([
      summary({
        id: 'unread',
        subject: 'Q2 budget',
        unread: true,
        category: 'primary',
        labels: [],
      }),
      summary({
        id: 'read',
        unread: false,
        subject: 'Filed report',
        category: 'primary',
        labels: [],
      }),
    ]),
  )
  draftsMock.mockResolvedValue([
    {
      draftId: 'd1',
      threadId: null,
      to: [{ name: 'Grace Hopper', email: 'grace@example.com' }],
      subject: 'Compiler notes',
      snippet: 'Still working on the draft',
      date: '2026-08-04T09:00:00.000Z',
    },
  ])
  const user = userEvent.setup()
  render(<MailShell />)

  const list = await screen.findByRole('list', { name: 'Inbox' })
  const rows = within(list).getAllByRole('listitem')
  expect(rows).toHaveLength(2)
  const unreadRow = rows.find((row) => within(row).queryByText('Q2 budget'))!
  const readRow = rows.find((row) => within(row).queryByText('Filed report'))!
  for (const row of rows) {
    expect(
      [...row.querySelectorAll('*')].some((node) =>
        [...node.classList].some((name) => /^opacity-\d+$/.test(name)),
      ),
    ).toBe(false)
    expect(row.querySelector('[style*="opacity"]')).toBeNull()
  }
  const unread = within(unreadRow).getByText('Jane Doe')
  const unreadDate = unreadRow.querySelector('.tabular-nums')
  expect(unread).toHaveClass('text-foreground')
  expect(unreadDate).toHaveClass('type-caption')
  expect(within(unreadRow).getByText('Q2 budget')).toHaveClass('text-foreground')
  expect(within(unreadRow).getByText('Numbers attached')).toHaveClass('type-caption')
  expect(within(readRow).getByText('Jane Doe')).toHaveClass('text-foreground')
  expect(within(readRow).getByText('Filed report')).toHaveClass('text-foreground')
  expect(unreadRow.className).toContain('hover:bg-accent/60')
  await user.hover(unreadRow)
  expect(unreadRow.className).toContain('hover:bg-accent/60')

  await user.click(screen.getByRole('button', { name: 'Mailbox: Inbox' }))
  await user.click(await screen.findByRole('menuitemradio', { name: 'Drafts' }))
  const draftList = await screen.findByRole('list', { name: 'Drafts' })
  const draftRow = within(draftList).getByRole('listitem')
  expect(within(draftRow).getByText('Grace Hopper')).toHaveClass('type-body')
  expect(draftRow.querySelector('.tabular-nums')).toHaveClass('type-caption')
  expect(within(draftRow).getByText('Compiler notes')).toHaveClass('text-foreground')
  expect(within(draftRow).getByText('Still working on the draft')).toHaveClass('type-caption')
  expect(
    [...draftRow.querySelectorAll('*')].some((node) =>
      [...node.classList].some((name) => /^opacity-\d+$/.test(name)),
    ),
  ).toBe(false)
  expect(draftRow.querySelector('[style*="opacity"]')).toBeNull()

  await user.click(screen.getByRole('button', { name: 'Mailbox: Drafts' }))
  await user.click(await screen.findByRole('menuitemradio', { name: 'Inbox' }))
  await user.click(await screen.findByText('Q2 budget', { selector: 'p' }))
  const attachment = await screen.findByRole('button', { name: /^q2\.xlsx/ })
  const size = within(attachment).getByText('(20 KB)')
  expect(size).toHaveClass('text-muted-foreground')
  expect([...size.parentElement!.classList].some((name) => /^opacity-\d+$/.test(name))).toBe(false)
})

test('the Mail shell drops a missing overlap without offering a retry', async () => {
  searchMock.mockImplementation(
    async ({ pageToken, refresh }: SearchParams): Promise<SearchPage> => {
      if (pageToken === undefined && !refresh)
        return page([summary(), summary({ id: 'gone', subject: 'Removed thread' })], 'page-2')
      if (pageToken === 'page-2')
        return {
          ...page([summary({ id: 't2', subject: 'Second page thread' })]),
          notFoundThreadIds: ['gone'],
        }
      throw new Error('Unexpected Gmail continuation or retry')
    },
  )
  const user = userEvent.setup()
  render(<MailShell />)

  const list = within(await screen.findByRole('list', { name: 'Inbox' }))
  expect(list.getByText('Removed thread')).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Load more' }))

  expect(await list.findByText('Second page thread')).toBeVisible()
  expect(list.getByText('Q2 budget')).toBeVisible()
  expect(list.queryByText('Removed thread')).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument()
})

test('restarts pagination when retrying a partial continuation in the Mail shell', async () => {
  const existing = summary({ unread: false })
  const older = summary({ id: 't2', subject: 'Second page thread' })
  searchMock.mockImplementation(
    async ({ pageToken, refresh }: { pageToken?: string; refresh?: boolean }) => {
      if (pageToken === undefined && !refresh) return page([existing], 'page-2')
      if (pageToken === 'page-2') return { ...page([older]), unreadableThreadIds: ['oversized'] }
      if (pageToken === undefined && refresh)
        return { ...page([existing], 'fresh-page-2'), unreadableThreadIds: ['oversized'] }
      if (pageToken === 'fresh-page-2')
        return page([older, summary({ id: 'oversized', subject: 'Recovered thread' })])
      throw new Error('Invalid Gmail page token')
    },
  )
  const user = userEvent.setup()
  render(<MailShell />)

  await user.click(await screen.findByRole('button', { name: 'Load more' }))
  const alert = await findToast(/threads couldn’t be loaded/i)
  await user.click(within(alert).getByRole('button', { name: 'Retry' }))
  expect(await findToast(/threads couldn’t be loaded/i)).toBeInTheDocument()
  await user.click(await screen.findByRole('button', { name: 'Load more' }))
  expect(await screen.findByText('Recovered thread')).toBeInTheDocument()
  expect(screen.getByText('Second page thread')).toBeInTheDocument()
  await waitFor(() => expect(queryToast(/threads couldn’t be loaded/i)).toBeNull())
  await user.click(screen.getByText('Q2 budget', { selector: 'p' }))
  expect(await screen.findByRole('heading', { name: 'Q2 budget' })).toBeInTheDocument()
  expect(markReadMock).not.toHaveBeenCalled()
  expect(respondMock).not.toHaveBeenCalled()
})

test('opens a thread: marks it read, renders HTML in the sandboxed frame', async () => {
  const user = userEvent.setup()
  render(<MailShell />)

  await user.click(await screen.findByText('Q2 budget', { selector: 'p' }))

  expect(threadMock).toHaveBeenCalledWith({ id: 't1', expectedAccountSub: 'a' })
  expect(markReadMock).toHaveBeenCalledWith({ id: 't1', unread: false, expectedAccountSub: 'a' })
  expect(await screen.findByRole('heading', { name: 'Q2 budget' })).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'More actions' }))
  expect(screen.queryByRole('menuitem', { name: 'Open in Gmail' })).not.toBeInTheDocument()
  await user.keyboard('{Escape}')

  const frame = await waitFor(() => {
    const found = document.querySelector('iframe')
    expect(found).not.toBeNull()
    return found!
  })
  expect(frame.getAttribute('sandbox')).toBe('allow-same-origin')
  await waitFor(() => expect(frame.contentDocument?.body.textContent).toContain('See the sheet'))
  expect(frame.contentDocument?.querySelector('script')).toBeNull()
  expect(document.body.textContent).not.toContain('alert(1)')

  const collapsedMessage = screen.getByRole('button', { name: /Expand message 1 of 2/ })
  expect(collapsedMessage).toBeInTheDocument()
  expect(
    within(collapsedMessage.closest('article')!).queryByRole('button', { name: /^q2\.xlsx/ }),
  ).toBeNull()

  const expandedMessage = frame.closest('article')!
  const attachment = within(expandedMessage).getByRole('button', { name: /^q2\.xlsx/ })
  expect(attachment.compareDocumentPosition(frame) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  saveAttachmentMock.mockResolvedValueOnce({ path: 'attachments/q2.local.xlsx' })
  await user.click(attachment)
  expect(saveAttachmentMock).toHaveBeenCalledWith({
    expectedAccountSub: 'a',
    messageId: 'm2',
    index: 0,
    filename: 'q2.xlsx',
  })
  await user.click(within(expandedMessage).getByRole('button', { name: 'More for q2.xlsx' }))
  expect(screen.queryByRole('menuitem', { name: 'Open in Gmail' })).not.toBeInTheDocument()
  expect(screen.getByRole('menuitem', { name: 'Open in Holi' })).toBeInTheDocument()
})

type Invitation = Awaited<ReturnType<typeof googleCap.mailInvitation>>['invitations'][number]
type Response = Awaited<ReturnType<typeof googleCap.respondToMailInvitation>>
const invitation: Invitation = {
  kind: 'invitation',
  recurring: true,
  scope: 'occurrence',
  bindingRevision: 'shell-binding-1',
  responseTargetKey: 'c'.repeat(64),
  identity: {
    uid: 'q2-review',
    messageId: 'm2',
    sequence: 3,
    recurrenceId: '2026-08-18',
    dtstamp: '2026-08-14T12:15:00.000Z',
    materialKey: 'workshop-revision',
  },
  title: 'Budget workshop',
  start: '2026-08-18',
  end: '2026-08-20',
  allDay: true,
  floating: false,
  organizer: { name: 'Jane Doe', email: 'jane@example.com' },
  location: 'Workshop',
  conferenceUrl: 'https://meet.google.com/abc-defg-hij',
  conferenceLinkSource: 'calendar',
  htmlLink: null,
  htmlLinkSource: null,
  cancelled: false,
  responseStatus: 'needsAction',
  targetResponseStatus: null,
  recordedResponseStatus: null,
  sentResponseStatus: null,
  canRespond: true,
  unavailableReason: null,
  responsePending: false,
}

function invitations(
  ...cards: Awaited<ReturnType<typeof googleCap.mailInvitation>>['invitations']
) {
  return { invitations: cards, recoveryReason: null }
}

test.each(
  [{ name: 'MailShell', Reader: MailShell, reply: 'Reply all' }].flatMap((surface) =>
    ([404, 503] as const).map((status) => ({ ...surface, status })),
  ),
)(
  '$name handles continuation metadata $status while a reply is being edited',
  async ({ Reader, reply, status }) => {
    const original = summary({ hasInvite: true, unread: false })
    const initial = {
      ...thread,
      messages: [
        { ...thread.messages[1]!, html: null, body: 'Workshop agenda', hasCalendarPayload: true },
      ],
    }
    const accepted = {
      ...invitation,
      responseStatus: 'accepted',
      targetResponseStatus: 'accepted',
      recordedResponseStatus: 'accepted',
    } as const
    threadMock.mockResolvedValue(initial)
    invitationMock.mockResolvedValue(invitations(accepted))
    let finishPage!: (value: SearchPage) => void
    const continuation = new Promise<SearchPage>((resolve) => (finishPage = resolve))
    searchMock.mockImplementation(async ({ pageToken }: SearchParams) => {
      if (pageToken === undefined) return page([original], 'page-2')
      if (pageToken === 'page-2') return continuation
      if (pageToken === 'page-3') return page([summary({ id: 't3', subject: 'Older thread' })])
      throw new Error('Unexpected page token')
    })
    let finishJoin!: () => void
    validateBinding.mockReturnValue(new Promise<void>((resolve) => (finishJoin = resolve)))

    const user = userEvent.setup()
    render(<Reader />)
    await user.click(await screen.findByText(original.subject))
    expect(await screen.findByText('Response: Accepted')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Maybe' })).toBeEnabled()
    const join = screen.getByRole('button', { name: 'Join meeting' })
    expect(join).toBeEnabled()
    expect(
      screen.queryByRole('button', { name: 'Open in Google Calendar' }),
    ).not.toBeInTheDocument()
    await user.click(join)
    await screen.findByText('Checking invitation link…')
    await user.click(screen.getByRole('button', { name: reply }))
    await user.click(screen.getByRole('button', { name: 'Load more' }))
    const editor = await screen.findByRole('textbox', { name: 'Message' })
    await user.type(editor, 'My unsent reply')
    expect(editor).toHaveFocus()

    const next = page(
      [summary({ id: 't2', subject: 'Healthy continuation', snippet: '' })],
      'page-3',
    )
    await act(async () =>
      finishPage({
        ...next,
        ...(status === 404
          ? { notFoundThreadIds: [original.id] }
          : { unreadableThreadIds: [original.id] }),
      }),
    )
    expect(await screen.findByText('Healthy continuation')).toBeVisible()
    expect(screen.queryByText(original.snippet)).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: original.subject })).toBeVisible()
    expect(
      screen.getAllByText('Workshop agenda').find((node) => !editor.contains(node)),
    ).toBeVisible()
    expect(editor).toHaveTextContent('My unsent reply')
    expect(editor).toHaveFocus()

    if (status === 404) {
      const expectWithdrawn = () => {
        expect(screen.queryByText('Response: Accepted')).not.toBeInTheDocument()
        expect(
          screen.queryByRole('button', { name: /^(Join meeting|Accept|Maybe|Decline)$/ }),
        ).not.toBeInTheDocument()
      }
      const unavailable = await findToast(/thread is no longer available/i)
      expectWithdrawn()
      await act(async () => finishJoin())
      expect(openExternal).not.toHaveBeenCalled()

      await user.click(screen.getByRole('button', { name: 'Load more' }))
      expect(await screen.findByText('Older thread')).toBeVisible()
      expect(unavailable).toBeVisible()
      expectWithdrawn()

      threadMock.mockRejectedValueOnce(new Error('Gmail temporarily unavailable'))
      await user.click(within(unavailable).getByRole('button', { name: 'Retry' }))
      const stillUnavailable = await findToast(/thread is no longer available/i)
      expectWithdrawn()

      let finishRead!: (value: typeof initial) => void
      threadMock.mockImplementation(() => new Promise((resolve) => (finishRead = resolve)))
      invitationMock.mockResolvedValue(
        invitations({
          ...accepted,
          responseStatus: 'tentative',
          targetResponseStatus: 'tentative',
          recordedResponseStatus: 'tentative',
        }),
      )
      await user.click(within(stillUnavailable).getByRole('button', { name: 'Retry' }))
      expect(await screen.findByRole('status', { name: 'Refreshing the thread' })).toBeVisible()
      expectWithdrawn()
      await act(async () => finishRead(initial))
      expect(await screen.findByText('Response: Tentative')).toBeVisible()
      expect(screen.getByRole('button', { name: 'Join meeting' })).toBeEnabled()
      expect(editor).toHaveTextContent('My unsent reply')
      expect(markReadMock).not.toHaveBeenCalled()
    } else {
      const partial = await findToast(/threads couldn’t be loaded/i)
      expect(within(partial).getByRole('button', { name: 'Retry' })).toBeEnabled()
      expect(screen.getByText('Response: Accepted')).toBeVisible()
      await act(async () => finishJoin())
      expect(join).toBeEnabled()
      expect(openExternal).toHaveBeenCalledExactlyOnceWith(invitation.conferenceUrl)
    }
    expect(respondMock).not.toHaveBeenCalled()
  },
)

test.each(
  [{ name: 'MailShell', Reader: MailShell, reply: 'Reply all' }].flatMap((surface) =>
    (['cached delta refresh', 'off-page retry'] as const).map((path) => ({ ...surface, path })),
  ),
)(
  '$name withdraws a missing invitation after $path without losing the open reply',
  async ({ Reader, reply, path }) => {
    const offPage = path === 'off-page retry'
    const original = summary({ hasInvite: true, unread: false })
    const healthy = summary({ id: 't2', subject: 'Healthy inbox thread', snippet: '' })
    const older = summary({ id: 't3', subject: 'Older inbox thread', snippet: '' })
    const arrival = summary({ id: 't4', subject: 'New inbox arrival', snippet: '' })
    const searchHit = summary({ id: 't5', subject: 'Filed workshop notes', snippet: '' })
    const otherMissing = summary({ id: 't6', subject: 'Unrelated removed thread', snippet: '' })
    const first = offPage
      ? page([healthy, original, otherMissing], 'page-2')
      : page([original, healthy])
    threadMock.mockResolvedValue({
      ...thread,
      messages: [
        { ...thread.messages[1]!, html: null, body: 'Workshop agenda', hasCalendarPayload: true },
      ],
    })
    invitationMock.mockResolvedValue(
      invitations({
        ...invitation,
        responseStatus: 'accepted',
        targetResponseStatus: 'accepted',
        recordedResponseStatus: 'accepted',
      }),
    )
    let finishJoin!: () => void
    validateBinding.mockReturnValue(new Promise<void>((resolve) => (finishJoin = resolve)))
    let finishPage!: (result: SearchPage) => void
    const next = new Promise<SearchPage>((resolve) => (finishPage = resolve))
    let deltaReady = false
    searchMock.mockImplementation(async ({ pageToken, refresh, query }: SearchParams) => {
      if (offPage && pageToken === 'page-2' && !refresh) {
        return {
          ...page([older]),
          unreadableThreadIds: [original.id],
          notFoundThreadIds: [otherMissing.id],
        }
      }
      if (offPage && pageToken === 'fresh-page-2' && !refresh) return page([older])
      if (!offPage && query === 'subject:workshop' && pageToken === undefined && !refresh)
        return page([searchHit])
      if (pageToken === undefined && !query) {
        if (offPage && refresh) return next
        if (!refresh) return deltaReady ? next : first
      }
      throw new Error('Unexpected Gmail page request')
    })

    const user = userEvent.setup()
    render(<Reader />)
    await user.click(await screen.findByText(original.subject))
    expect(await screen.findByText('Response: Accepted')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Maybe' })).toBeEnabled()
    const join = screen.getByRole('button', { name: 'Join meeting' })
    expect(join).toBeEnabled()
    await user.click(join)
    await screen.findByText('Checking invitation link…')
    await user.click(screen.getByRole('button', { name: reply }))
    const editor = await screen.findByRole('textbox', { name: 'Message' })
    await user.type(editor, 'My unsent reply')

    if (offPage) {
      await user.click(screen.getByRole('button', { name: 'Load more' }))
      const partial = await findToast(/threads couldn’t be loaded/i)
      expect(screen.getByText('Response: Accepted')).toBeVisible()
      await user.click(within(partial).getByRole('button', { name: 'Retry' }))
    } else {
      deltaReady = true
      await user.click(screen.getByRole('button', { name: 'Refresh mail' }))
      await user.click(editor)
      expect(editor).toHaveFocus()
    }

    threadMock.mockRejectedValue(
      Object.assign(new Error('Gmail thread not found'), { data: { code: 'NOT_FOUND' } }),
    )
    await act(async () =>
      finishPage({
        ...(offPage ? page([arrival, healthy], 'fresh-page-2') : page([healthy])),
        notFoundThreadIds: [original.id],
      }),
    )
    await findToast(/thread is no longer available/i)
    expect(screen.getByText(healthy.subject)).toBeVisible()
    expect(screen.queryByText(original.snippet)).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: original.subject })).toBeVisible()
    expect(editor).toBeVisible()
    expect(
      screen.getAllByText('Workshop agenda').find((node) => !editor.contains(node)),
    ).toBeVisible()
    expect(editor).toHaveTextContent('My unsent reply')
    if (!offPage) expect(editor).toHaveFocus()
    const expectWithdrawn = () => {
      expect(screen.queryByText('Response: Accepted')).not.toBeInTheDocument()
      expect(
        screen.queryByRole('button', { name: /^(Join meeting|Accept|Maybe|Decline)$/ }),
      ).not.toBeInTheDocument()
    }
    expectWithdrawn()
    await act(async () => finishJoin())
    expect(openExternal).not.toHaveBeenCalled()
    expect(respondMock).not.toHaveBeenCalled()

    if (!offPage) {
      await user.click(screen.getByRole('button', { name: 'Search' }))
      await user.type(screen.getByLabelText('Search mail'), 'subject:workshop{Enter}')
      expect(await screen.findByText(searchHit.subject)).toBeVisible()
      expect(queryToast(/thread is no longer available/i)).not.toBeNull()
      expectWithdrawn()
    }
  },
)

function findToast(text: RegExp | string): Promise<HTMLElement> {
  return waitFor(() => {
    const toast = queryToast(text)
    if (toast === null) throw new Error(`No toast says ${String(text)}`)
    return toast
  })
}

function queryToast(text: RegExp | string = /./): HTMLElement | null {
  return (
    [...document.querySelectorAll<HTMLElement>('[data-sonner-toast]')].find((toast) => {
      if (toast.dataset.removed === 'true') return false
      const content = toast.textContent ?? ''
      return typeof text === 'string' ? content.includes(text) : text.test(content)
    }) ?? null
  )
}

async function chooseFromCatchUp(user: ReturnType<typeof userEvent.setup>, item: string) {
  await user.click(screen.getByRole('button', { name: 'Catch me up' }))
  await user.click(await screen.findByRole('menuitem', { name: item }))
}

async function expectCatchUpItem(
  user: ReturnType<typeof userEvent.setup>,
  item: string,
  disabled: boolean,
) {
  await user.click(screen.getByRole('button', { name: 'Catch me up' }))
  const found = await screen.findByRole('menuitem', { name: item })
  if (disabled) expect(found).toHaveAttribute('aria-disabled', 'true')
  else expect(found).not.toHaveAttribute('aria-disabled')
  await user.keyboard('{Escape}')
}

const expectCatchUpLocked = () =>
  expect(screen.getByRole('button', { name: 'Catch me up' })).toHaveAttribute(
    'aria-haspopup',
    'menu',
  )

const expectCatchUpFree = () => {
  const button = screen.getByRole('button', { name: 'Catch me up' })
  expect(button).toBeEnabled()
  expect(button).not.toHaveAttribute('aria-haspopup')
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}

test.each([{ Reader: MailShell, name: 'MailShell', control: 'Try again', reply: 'Reply all' }])(
  '$name keeps healthy rows and honors exact absence when a history scan cannot finish',
  async ({ Reader, control, reply }) => {
    const selected = summary({ hasInvite: true, unread: false, snippet: 'Workshop invitation' })
    const healthy = summary({ id: 'healthy', subject: 'Unrelated inbox mail', unread: false })
    const recent = summary({ id: 'recent', subject: 'Mail from the new snapshot', unread: false })
    const inFlight = deferred<SearchPage>()
    const join = deferred<void>()
    const exact = deferred<typeof thread>()
    let scan = false
    searchMock.mockImplementation(
      async ({ pageToken, refresh, expectedAccountSub }: SearchParams) => {
        if (refresh && pageToken === undefined && expectedAccountSub === 'a')
          return page([recent, healthy])
        if (pageToken === 'older' && !scan) return page([selected])
        if (pageToken === undefined && !refresh)
          return scan ? inFlight.promise : page([healthy], 'older')
        throw new Error('Unexpected Gmail page request')
      },
    )
    threadMock.mockImplementation(
      async ({ id, expectedAccountSub }: Parameters<typeof googleCap.thread>[1]) => {
        if (id !== selected.id) throw new Error('Unexpected thread')
        if (scan) {
          if (expectedAccountSub !== 'a') throw new Error('Exact read is not account bound')
          return exact.promise
        }
        return {
          ...thread,
          messages: [
            {
              ...thread.messages[1]!,
              body: 'Workshop agenda',
              html: null,
              hasCalendarPayload: true,
            },
          ],
        }
      },
    )
    invitationMock.mockResolvedValue(invitations(invitation))
    validateBinding.mockReturnValueOnce(join.promise)

    const user = userEvent.setup()
    render(<Reader />)
    await user.click(await screen.findByRole('button', { name: 'Load more' }))
    await user.click(await screen.findByText(selected.snippet))
    await user.click(await screen.findByRole('button', { name: 'Join meeting' }))
    await screen.findByText('Checking invitation link…')
    await user.click(screen.getByRole('button', { name: reply }))
    const editor = await screen.findByRole('textbox', { name: 'Message' })
    await user.type(editor, 'Keep this reply')

    scan = true
    await user.click(screen.getByRole('button', { name: 'Refresh mail' }))
    await user.click(editor)
    await act(async () => {
      inFlight.resolve({
        ...page([]),
        syncedAt: '',
        historyRecoveryRequired: true,
        notFoundThreadIds: [selected.id],
        unreadableThreadIds: [healthy.id],
      })
    })
    const expectMissing = () => {
      expect(queryToast(/no longer available/i)).not.toBeNull()
      expect(
        screen.queryByRole('button', { name: /^(Join meeting|Accept|Maybe|Decline)$/ }),
      ).not.toBeInTheDocument()
    }
    await waitFor(expectMissing)
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled()
    expect(screen.getByText(healthy.subject)).toBeVisible()
    expect(screen.queryByText(selected.snippet)).not.toBeInTheDocument()
    expect(screen.queryByText(/^(Nothing in|No messages matching)/)).not.toBeInTheDocument()
    expect(
      screen.getAllByText('Workshop agenda').find((node) => !editor.contains(node)),
    ).toBeVisible()
    expect(editor).toHaveFocus()
    await act(async () => join.resolve())
    expect(openExternal).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: control }))
    expect(await screen.findByText(recent.subject)).toBeVisible()
    expect(screen.getByText(healthy.subject)).toBeVisible()
    expect(await screen.findByRole('status', { name: 'Refreshing the thread' })).toBeVisible()
    await act(async () => {
      exact.reject(
        Object.assign(new Error('Gmail unavailable'), { data: { code: 'SERVICE_UNAVAILABLE' } }),
      )
    })
    await waitFor(expectMissing)
    expect(screen.getByRole('textbox', { name: 'Message' })).toBe(editor)
    expect(editor).toHaveTextContent('Keep this reply')
    expect(respondMock).not.toHaveBeenCalled()
  },
)

test.each([
  { control: 'Try again', verdict: 404 },
  { control: 'Refresh mail', verdict: 503 },
])(
  '$control recovers history while another reader checks the continuation thread ($verdict)',
  { retry: 2 },
  async ({ control, verdict }) => {
    const started = performance.now()
    const phases: Array<{ name: string; elapsedMs: number }> = []
    const checkpoint = (name: string) => {
      phases.push({ name, elapsedMs: Math.round(performance.now() - started) })
    }
    onTestFailed(() => {
      console.error('Mail history recovery phase evidence', {
        control,
        verdict,
        elapsedMs: Math.round(performance.now() - started),
        phases,
      })
    })
    checkpoint('mount readers')
    const selected = summary({ hasInvite: true, unread: false })
    const healthy = summary({ id: 'healthy', subject: 'Healthy mail', snippet: '', unread: false })
    const newMail = summary({ id: 'recent', subject: 'New first page', snippet: '', unread: false })
    const tail = summary({ id: 'tail', subject: 'New continuation', snippet: '', unread: false })
    const opened = {
      ...thread,
      messages: [
        {
          ...thread.messages[1]!,
          html: null,
          body: 'Received workshop agenda',
          hasCalendarPayload: true,
        },
      ],
    }
    const oldJoin = deferred<void>()
    const snapshot = deferred<SearchPage>()
    const exact = deferred<typeof opened>()
    let refused = false
    let resets = 0
    let exactReads = 0
    searchMock.mockImplementation(
      async ({ pageToken, refresh, expectedAccountSub }: SearchParams) => {
        if (pageToken === 'old' && !refused) return page([selected])
        if (pageToken === 'new' && resets > 0) return page([tail])
        if (pageToken !== undefined) throw new Error('Stale page token')
        if (!refused && !refresh) return page([healthy], 'old')
        if (!refresh) return { ...page([]), historyRecoveryRequired: true }
        if (expectedAccountSub !== accountSub) throw new Error('Reset is not bound to the account')
        resets++
        if (verdict === 503 && resets === 1) throw new Error('Snapshot temporarily unavailable')
        return snapshot.promise
      },
    )
    threadMock.mockImplementation(
      async ({ id, expectedAccountSub }: Parameters<typeof googleCap.thread>[1]) => {
        if (id !== selected.id) throw new Error('Unexpected thread')
        if (!refused) return opened
        if (expectedAccountSub !== accountSub) throw new Error('Exact read is not account bound')
        if (++exactReads === 1) return exact.promise
        return opened
      },
    )
    invitationMock.mockResolvedValue(
      invitations({
        ...invitation,
        responseStatus: 'accepted',
        targetResponseStatus: 'accepted',
        recordedResponseStatus: 'accepted',
      }),
    )
    validateBinding.mockReturnValueOnce(oldJoin.promise)
    const user = userEvent.setup()
    const store = createStore()
    store.set(activeRemoteAtom, 'syv-ai/vault')
    await vaultWorkflow(store).open('syv-ai/vault')
    render(
      <Provider store={store}>
        <section aria-label="List that refreshes">
          <MailShell />
        </section>
        <section aria-label="Other reader">
          <MailShell />
        </section>
      </Provider>,
    )
    const driver = within(screen.getByRole('region', { name: 'List that refreshes' }))
    const reader = within(screen.getByRole('region', { name: 'Other reader' }))
    checkpoint('open continuation')
    await user.click(await reader.findByRole('button', { name: 'Load more' }))
    await user.click(await reader.findByText(selected.subject))
    await user.click(await reader.findByRole('button', { name: 'Join meeting' }))
    await reader.findByText('Checking invitation link…')
    await user.click(reader.getByRole('button', { name: 'Reply all' }))
    const editor = await reader.findByRole('textbox', { name: 'Message' })
    checkpoint('type reply')
    await user.type(editor, 'Keep this unsent reply')

    checkpoint('recover list history')
    refused = true
    await user.click(driver.getByRole('button', { name: 'Refresh mail' }))
    await screen.findByRole('button', { name: 'Try again' })
    expect(resets).toBe(0)
    expect(reader.queryByRole('button', { name: 'Join meeting' })).not.toBeInTheDocument()
    checkpoint('request recovery snapshot')
    await user.click(
      (control === 'Try again' ? screen : driver).getByRole('button', { name: control }),
    )
    if (verdict === 503) {
      const failure = await findToast('Snapshot temporarily unavailable')
      await user.click(within(failure).getByRole('button', { name: 'Retry' }))
    }
    const expectedResets = verdict === 503 ? 2 : 1
    fireEvent.click(driver.getByRole('button', { name: 'Refresh mail' }))
    expect(resets).toBe(expectedResets)
    checkpoint('restore reply focus')
    await user.click(editor)
    await act(async () => {
      checkpoint('settle snapshot and old join')
      oldJoin.resolve()
      snapshot.resolve(page([newMail, healthy], 'new'))
    })
    expect(openExternal).not.toHaveBeenCalled()
    expect(await driver.findByText(newMail.subject)).toBeVisible()
    expect(reader.getByRole('status', { name: 'Refreshing the thread' })).toBeVisible()
    checkpoint('settle exact reader')
    await act(async () => {
      if (verdict === 200) {
        invitationMock.mockResolvedValue(
          invitations({
            ...invitation,
            title: 'Rechecked workshop',
            conferenceUrl: 'https://meet.google.com/xyz-wxyz-klm',
          }),
        )
        exact.resolve(opened)
      } else {
        exact.reject(
          Object.assign(new Error('Thread temporarily unavailable'), {
            data: { code: verdict === 404 ? 'NOT_FOUND' : 'SERVICE_UNAVAILABLE' },
          }),
        )
      }
    })
    checkpoint('verify retained reader and classify result')
    const message = reader.getByRole('button', { name: /^Collapse message 1 of 1/ })
    expect(within(message.closest('article')!).getByText('Received workshop agenda')).toBeVisible()
    expect(reader.getByRole('textbox', { name: 'Message' })).toBe(editor)
    expect(editor).toHaveTextContent('Keep this unsent reply')
    expect(editor).toHaveFocus()
    if (verdict === 200) {
      expect(await reader.findByText('Rechecked workshop')).toBeVisible()
      await user.click(reader.getByRole('button', { name: 'Join meeting' }))
      expect(openExternal).toHaveBeenCalledExactlyOnceWith('https://meet.google.com/xyz-wxyz-klm')
    } else {
      const alert = await findToast(
        verdict === 404 ? /thread is no longer available/i : /temporarily unavailable/i,
      )
      expect(reader.queryByRole('button', { name: 'Join meeting' })).not.toBeInTheDocument()
      if (verdict === 503) {
        expect(alert).not.toHaveTextContent(/no longer available/i)
        await user.click(within(alert).getByRole('button', { name: 'Retry' }))
        expect(await reader.findByRole('button', { name: 'Join meeting' })).toBeEnabled()
      }
    }
    expect(respondMock).not.toHaveBeenCalled()
    checkpoint('load recovered continuation')
    await user.click(driver.getByRole('button', { name: 'Load more' }))
    expect(await driver.findByText(tail.subject)).toBeVisible()
    checkpoint('complete')
  },
)

test.each([{ name: 'MailShell', Reader: MailShell, reply: 'Reply all', hasInvite: true }])(
  '$name recovers an open invitation after a failed Google account read',
  { retry: 2 },
  async ({ Reader, reply, hasInvite }) => {
    searchMock.mockResolvedValue(page([summary({ hasInvite })]))
    const received = {
      ...thread.messages[1]!,
      body: 'Workshop agenda',
      html: null,
      hasCalendarPayload: true,
    }
    const opened = { ...thread, messages: [received] }
    threadMock.mockResolvedValue(opened)
    invitationMock.mockResolvedValue(
      invitations({
        ...invitation,
        responseStatus: 'accepted',
        targetResponseStatus: 'accepted',
        recordedResponseStatus: 'accepted',
      }),
    )
    const user = userEvent.setup()
    const getInvitation = () => within(screen.getByRole('region', { name: 'Calendar invitation' }))
    render(<Reader />)
    await user.click(await screen.findByText('Q2 budget'))
    expect(await screen.findByText('Response: Accepted')).toBeVisible()
    expect(getInvitation().getByRole('button', { name: 'Decline' })).toBeEnabled()
    expect(getInvitation().getByRole('button', { name: 'Join meeting' })).toBeEnabled()
    await user.click(screen.getByRole('button', { name: reply }))
    const editor = await screen.findByRole('textbox', { name: 'Message' })
    await user.type(editor, 'Keep the reply')
    const message = screen.getByRole('button', { name: /^Collapse message 1 of 1/ })
    const receivedArticle = within(message.closest('article')!)

    vi.useFakeTimers()
    try {
      statusMock.mockRejectedValue(new Error('Account information is temporarily unreadable'))
      await act(async () => {
        getDefaultStore().set(refreshGoogleAtom)
        await vi.runAllTimersAsync()
      })
      await act(async () => vi.advanceTimersByTimeAsync(0))
    } finally {
      vi.useRealTimers()
    }
    const expectUnverified = () => {
      expect(receivedArticle.getByText('Workshop agenda')).toBeVisible()
      expect(screen.getByRole('textbox', { name: 'Message' })).toBe(editor)
      expect(editor).toHaveTextContent('Keep the reply')
      expect(screen.queryByText('Response: Accepted')).not.toBeInTheDocument()
      for (const action of [
        'Accept',
        'Maybe',
        'Decline',
        'Join meeting',
        'Open in Google Calendar',
        'Open email link',
        'Connect',
        'Reconnect',
      ]) {
        expect(screen.queryByRole('button', { name: action })).not.toBeInTheDocument()
      }
    }
    await findToast(/could not verify the Google account/i)
    expectUnverified()
    const retry = getInvitation().getByRole('button', { name: 'Retry' })
    expect(retry).toBeEnabled()

    let finishStatus!: (result: Awaited<ReturnType<typeof googleCap.status>>) => void
    statusMock.mockImplementation(() => new Promise((resolve) => (finishStatus = resolve)))
    const exact = deferred<typeof opened>()
    threadMock.mockImplementation(
      async ({ id, expectedAccountSub }: Parameters<typeof googleCap.thread>[1]) => {
        if (id !== opened.id || expectedAccountSub !== accountSub)
          throw new Error('Expected an account-bound read of the open thread')
        return exact.promise
      },
    )
    const freshInvitation = deferred<ReturnType<typeof invitations>>()
    invitationMock.mockReturnValue(freshInvitation.promise)
    await user.click(retry)
    expect(await getInvitation().findByRole('status')).toHaveTextContent(
      /checking the Google connection/i,
    )
    expect(getInvitation().getByRole('button', { name: 'Retry' })).toBeDisabled()
    expectUnverified()
    await user.click(editor)

    await act(async () =>
      finishStatus({
        account: { email: 'ada@syv.ai' },
        currentSub: 'a',
        defaultSub: 'a',
        accounts: [{ sub: 'a', email: 'ada@syv.ai', missingScopes: [] }],
        missingScopes: [],
        needsReconnect: false,
      }),
    )
    expect(await screen.findByRole('status', { name: 'Refreshing the thread' })).toBeVisible()
    expectUnverified()
    await act(async () =>
      exact.resolve({ ...opened, messages: [{ ...received, body: 'Current workshop agenda' }] }),
    )
    expect(await screen.findByRole('status', { name: 'Loading calendar invitation' })).toBeVisible()
    expect(receivedArticle.getByText('Current workshop agenda')).toBeVisible()
    expect(getInvitation().queryByRole('button', { name: 'Join meeting' })).not.toBeInTheDocument()

    const current = {
      ...invitation,
      responseStatus: 'tentative',
      targetResponseStatus: 'tentative',
      recordedResponseStatus: 'tentative',
      conferenceUrl: 'https://meet.google.com/xyz-abcd-efg',
    } as const
    await act(async () => freshInvitation.resolve(invitations(current)))
    await waitFor(() => expect(queryToast(/could not verify the Google account/i)).toBeNull())
    expect(getInvitation().getByText('Response: Tentative')).toBeVisible()
    expect(screen.getByRole('textbox', { name: 'Message' })).toBe(editor)
    expect(editor).toHaveTextContent('Keep the reply')
    expect(editor).toHaveFocus()
    expect(getInvitation().getByRole('button', { name: 'Accept' })).toBeEnabled()
    expect(getInvitation().getByRole('button', { name: 'Maybe' })).toBeDisabled()
    expect(connectMock).not.toHaveBeenCalled()
    expect(useAccountMock).not.toHaveBeenCalled()
    expect(respondMock).not.toHaveBeenCalled()
    expect(openExternal).not.toHaveBeenCalled()

    await user.click(getInvitation().getByRole('button', { name: 'Join meeting' }))
    await waitFor(() => expect(openExternal).toHaveBeenCalledExactlyOnceWith(current.conferenceUrl))
  },
)

test.each([
  ['Accept', 'accepted', 'Accepted'],
  ['Maybe', 'tentative', 'Tentative'],
  ['Decline', 'declined', 'Declined'],
] as const)(
  'shows the invite and records %s only after Google confirms it',
  async (label, answer, confirmed) => {
    searchMock.mockResolvedValue(page([summary({ hasInvite: true })]))
    invitationMock.mockResolvedValue(invitations(invitation))
    let finish!: (result: Response) => void
    respondMock.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
    const user = userEvent.setup()
    render(<MailShell />)
    await user.click(await screen.findByText('Q2 budget', { selector: 'p' }))
    const region = within(await screen.findByRole('region', { name: 'Calendar invitation' }))
    expect(await region.findByRole('heading', { name: invitation.title })).toBeInTheDocument()
    const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'full', timeZone: 'UTC' })
    expect(
      region.getByText(
        `${date.format(new Date('2026-08-18'))} – ${date.format(new Date('2026-08-19'))} · All day`,
      ),
    ).toBeInTheDocument()
    expect(region.getByText('Jane Doe <jane@example.com>')).toBeInTheDocument()
    expect(region.getByText('Workshop')).toBeInTheDocument()
    expect(region.getByRole('button', { name: 'Join meeting' })).toBeEnabled()

    const button = region.getByRole('button', { name: label })
    fireEvent.click(button)
    fireEvent.click(button)
    for (const action of ['Accept', 'Maybe', 'Decline']) {
      expect(region.getByRole('button', { name: action })).toBeDisabled()
    }
    expect(region.queryByText(`Response: ${confirmed}`)).not.toBeInTheDocument()
    expect(respondMock).toHaveBeenCalledExactlyOnceWith('syv-ai/vault', {
      threadId: 't1',
      expectedAccountSub: 'a',
      expectedBindingRevision: invitation.bindingRevision,
      expectedResponseTargetKey: invitation.responseTargetKey,
      identity: invitation.identity,
      answer,
    })
    await act(async () =>
      finish({
        outcome: 'sent',
        channel: 'calendar',
        answer,
        invitation: {
          ...invitation,
          responseStatus: answer,
          targetResponseStatus: answer,
          recordedResponseStatus: answer,
        },
        refreshPending: false,
      }),
    )
    expect(await region.findByText(`Response: ${confirmed}`)).toBeInTheDocument()
    expect(button).toBeDisabled()
  },
)

const workshopSeries: Invitation = {
  ...invitation,
  scope: 'series',
  identity: {
    ...invitation.identity,
    messageId: 'm1',
    recurrenceId: null,
    materialKey: 'whole-workshop-revision',
  },
  title: 'Budget workshop series',
  responseTargetKey: 'd'.repeat(64),
  recordedResponseStatus: 'needsAction',
  targetResponseStatus: 'needsAction',
}
const workshopOccurrence: Invitation = {
  ...invitation,
  responseStatus: 'accepted',
  targetResponseStatus: 'accepted',
  recordedResponseStatus: 'accepted',
}
const acceptedWorkshopSeries: Invitation = {
  ...workshopSeries,
  responseStatus: 'accepted',
  targetResponseStatus: 'accepted',
  recordedResponseStatus: 'accepted',
  conferenceUrl: 'https://meet.google.com/klm-nopq-rst',
}
const cancelledWorkshopOccurrence: Invitation = {
  ...workshopOccurrence,
  cancelled: true,
  canRespond: false,
  responseStatus: null,
  targetResponseStatus: null,
  recordedResponseStatus: null,
  responseTargetKey: null,
  conferenceUrl: null,
  conferenceLinkSource: null,
  unavailableReason: 'This invitation was cancelled.',
}

const acceptedWorkshopResponse: Response = {
  outcome: 'sent',
  channel: 'calendar',
  answer: 'accepted',
  refreshPending: false,
  invitation: acceptedWorkshopSeries,
}

const workshopThread = {
  ...thread,
  messages: thread.messages.map((message) => ({ ...message, hasCalendarPayload: true })),
}

test.each([{ name: 'MailShell', Reader: MailShell }])(
  '$name retires a pending occurrence Join when the series response needs a fresh thread read',
  async ({ Reader }) => {
    searchMock.mockResolvedValue(page([summary({ hasInvite: true })]))
    threadMock.mockResolvedValue(workshopThread)
    let finishJoin!: () => void
    validateBinding.mockReturnValueOnce(new Promise<void>((resolve) => (finishJoin = resolve)))
    let finishRead!: () => void
    const reading = new Promise<void>((resolve) => (finishRead = resolve))
    let accepted = false
    invitationMock.mockImplementation(async () => {
      if (!accepted) return invitations(workshopSeries, workshopOccurrence)
      await reading
      return invitations(acceptedWorkshopSeries, cancelledWorkshopOccurrence)
    })
    respondMock.mockImplementationOnce(async () => {
      accepted = true
      return acceptedWorkshopResponse
    })

    const user = userEvent.setup()
    render(<Reader />)
    await user.click(await screen.findByText('Q2 budget'))
    const series = within(await screen.findByRole('article', { name: workshopSeries.title }))
    const occurrence = within(screen.getByRole('article', { name: workshopOccurrence.title }))
    expect(occurrence.getByText('Response: Accepted')).toBeVisible()
    await user.click(occurrence.getByRole('button', { name: 'Join meeting' }))
    expect(await occurrence.findByText('Checking invitation link…')).toBeVisible()
    await user.click(series.getByRole('button', { name: 'Accept' }))

    await waitFor(() =>
      expect(occurrence.queryByText('Response: Accepted')).not.toBeInTheDocument(),
    )
    expect(series.getByText('Response: Accepted')).toBeVisible()
    for (const name of ['Join meeting', 'Maybe', 'Decline']) {
      expect(occurrence.getByRole('button', { name })).toBeDisabled()
      expect(series.getByRole('button', { name })).toBeDisabled()
    }
    await act(async () => finishJoin())
    expect(openExternal).not.toHaveBeenCalled()
    expect(series.getByRole('button', { name: 'Join meeting' })).toBeDisabled()

    await act(async () => finishRead())
    expect(await occurrence.findByText(/invitation was cancelled/i)).toBeVisible()
    expect(occurrence.queryByText('Response: Accepted')).not.toBeInTheDocument()
    expect(
      occurrence.queryByRole('button', { name: /join meeting|accept|maybe|decline/i }),
    ).toBeNull()
    expect(series.getByRole('button', { name: 'Accept' })).toBeDisabled()
    await user.click(series.getByRole('button', { name: 'Join meeting' }))
    await waitFor(() =>
      expect(openExternal).toHaveBeenCalledExactlyOnceWith(acceptedWorkshopSeries.conferenceUrl),
    )
    expect(respondMock).toHaveBeenCalledExactlyOnceWith('syv-ai/vault', {
      threadId: 't1',
      expectedAccountSub: 'a',
      expectedBindingRevision: workshopSeries.bindingRevision,
      expectedResponseTargetKey: workshopSeries.responseTargetKey,
      identity: workshopSeries.identity,
      answer: 'accepted',
    })
  },
)

test.each(['sent', 'uncertain'] as const)(
  'keeps occurrence actions withdrawn after a failed read for a %s series response',
  async (outcome) => {
    searchMock.mockResolvedValue(page([summary({ hasInvite: true })]))
    threadMock.mockResolvedValue(workshopThread)
    const readUnavailable = 'Calendar status is temporarily unavailable'
    invitationMock.mockResolvedValueOnce(invitations(workshopSeries, workshopOccurrence))
    if (outcome === 'sent') {
      invitationMock.mockResolvedValueOnce({ invitations: [], recoveryReason: readUnavailable })
    } else {
      invitationMock.mockRejectedValueOnce(new Error(readUnavailable))
    }
    invitationMock.mockResolvedValue(
      invitations(acceptedWorkshopSeries, cancelledWorkshopOccurrence),
    )
    respondMock.mockResolvedValueOnce(
      outcome === 'sent'
        ? acceptedWorkshopResponse
        : { ...acceptedWorkshopResponse, outcome, invitation: null, refreshPending: true },
    )
    const user = userEvent.setup()
    render(<MailShell />)
    await user.click(await screen.findByText('Q2 budget'))
    const region = within(await screen.findByRole('region', { name: 'Calendar invitation' }))
    const series = within(await region.findByRole('article', { name: workshopSeries.title }))
    const occurrence = within(region.getByRole('article', { name: workshopOccurrence.title }))
    await user.click(series.getByRole('button', { name: 'Accept' }))
    if (outcome === 'uncertain') {
      expect(await series.findByText(/couldn’t confirm whether Google accepted/i)).toBeVisible()
      expect(occurrence.queryByText('Response: Accepted')).not.toBeInTheDocument()
      expect(occurrence.getByRole('button', { name: 'Join meeting' })).toBeDisabled()
      await user.click(region.getByRole('button', { name: 'Retry' }))
    }
    await findToast(/temporarily unavailable/i)
    if (outcome === 'sent') expect(series.getByText(/Google accepted your response/i)).toBeVisible()
    expect(occurrence.getByRole('heading', { name: workshopOccurrence.title })).toBeVisible()
    expect(occurrence.queryByText('Response: Accepted')).not.toBeInTheDocument()
    expect(occurrence.getByRole('button', { name: 'Join meeting' })).toBeDisabled()
    expect(occurrence.getByRole('button', { name: 'Decline' })).toBeDisabled()

    await user.click(region.getByRole('button', { name: 'Retry' }))
    expect(await occurrence.findByText(/invitation was cancelled/i)).toBeVisible()
    expect(series.getByText('Response: Accepted')).toBeVisible()
    expect(series.getByRole('button', { name: 'Join meeting' })).toBeEnabled()
    expect(respondMock).toHaveBeenCalledTimes(1)
    expect(openExternal).not.toHaveBeenCalled()
  },
)

test('shows a filename-less inline invitation in the mail shell', async () => {
  threadMock.mockResolvedValue({
    ...thread,
    messages: [
      thread.messages[0]!,
      {
        ...thread.messages[1]!,
        body: 'Please join the budget workshop.',
        html: null,
        attachments: [],
        hasCalendarPayload: true,
      },
    ],
  })
  invitationMock.mockResolvedValue(invitations(invitation))
  const user = userEvent.setup()
  render(<MailShell />)
  await user.click(await screen.findByText('Q2 budget', { selector: 'p' }))

  const region = within(await screen.findByRole('region', { name: 'Calendar invitation' }))
  expect(await region.findByRole('heading', { name: 'Budget workshop' })).toBeInTheDocument()
  expect(region.getByRole('button', { name: 'Accept' })).toBeEnabled()
  await user.click(region.getByRole('button', { name: 'Join meeting' }))
  await waitFor(() =>
    expect(openExternal).toHaveBeenCalledExactlyOnceWith(invitation.conferenceUrl),
  )
})

test('shows Calendar acceptance and the Gmail verification warning from response readback', async () => {
  searchMock.mockResolvedValue(page([summary({ hasInvite: true })]))
  const initial = {
    ...invitation,
    recordedResponseStatus: 'needsAction',
    targetResponseStatus: 'needsAction',
  } as const
  const unavailableReason = 'Gmail could not verify the latest sent response'
  const recorded = { ...initial, recordedResponseStatus: 'accepted' } as const
  invitationMock
    .mockResolvedValueOnce(invitations(initial))
    .mockResolvedValue(
      invitations({ ...recorded, responseStatus: 'accepted', targetResponseStatus: 'accepted' }),
    )
  respondMock.mockResolvedValueOnce({
    outcome: 'sent',
    channel: 'calendar',
    answer: 'accepted',
    refreshPending: true,
    invitation: {
      ...recorded,
      responseStatus: null,
      targetResponseStatus: null,
      sentResponseStatus: null,
      canRespond: false,
      unavailableReason,
    },
  })
  const user = userEvent.setup()
  render(<MailShell />)
  await user.click(await screen.findByText('Q2 budget', { selector: 'p' }))
  const region = within(await screen.findByRole('region', { name: 'Calendar invitation' }))
  await user.click(await region.findByRole('button', { name: 'Accept' }))
  expect(await region.findByText('Calendar: Accepted')).toBeVisible()
  expect(region.getByText(/Google accepted your response, but/i)).toBeVisible()
  expect(region.getByText(unavailableReason)).toBeVisible()
  expect(region.getByRole('button', { name: 'Join meeting' })).toBeEnabled()
  expect(region.queryByText('Response: Accepted')).not.toBeInTheDocument()
  for (const name of ['Accept', 'Maybe', 'Decline']) {
    expect(region.queryByRole('button', { name })).not.toBeInTheDocument()
  }
  await user.click(region.getByRole('button', { name: 'Retry' }))
  expect(await region.findByText('Response: Accepted')).toBeVisible()
  expect(region.queryByText(unavailableReason)).not.toBeInTheDocument()
  expect(respondMock).toHaveBeenCalledTimes(1)
})

test('Retry shows the Calendar answer without settling a contested Gmail send', async () => {
  searchMock.mockResolvedValue(page([summary({ hasInvite: true })]))
  const previous = {
    ...invitation,
    responseStatus: 'accepted',
    targetResponseStatus: 'accepted',
    sentResponseStatus: 'accepted',
  } as const
  invitationMock.mockResolvedValueOnce(invitations(previous)).mockResolvedValueOnce(
    invitations({
      ...invitation,
      recordedResponseStatus: 'declined',
      responseStatus: null,
      targetResponseStatus: null,
      sentResponseStatus: null,
      canRespond: false,
      responsePending: true,
      unavailableReason: 'Gmail could not verify the latest sent response',
    }),
  )
  const newConference = 'https://meet.google.com/new-link-xyz'
  invitationMock.mockResolvedValue(
    invitations({
      ...invitation,
      identity: { ...invitation.identity, messageId: 'revision', sequence: 4 },
      conferenceUrl: newConference,
      recordedResponseStatus: 'declined',
      responseStatus: 'declined',
      targetResponseStatus: 'declined',
      sentResponseStatus: 'declined',
    }),
  )
  respondMock.mockResolvedValueOnce({
    outcome: 'uncertain',
    channel: 'gmail',
    answer: 'declined',
    invitation: null,
    refreshPending: true,
  })
  const user = userEvent.setup()
  render(<MailShell />)
  await user.click(await screen.findByText('Q2 budget', { selector: 'p' }))
  const region = within(await screen.findByRole('region', { name: 'Calendar invitation' }))
  expect(await region.findByText('Response: Accepted')).toBeVisible()
  const join = region.getByRole('button', { name: 'Join meeting' })
  expect(join).toBeEnabled()
  await user.click(region.getByRole('button', { name: 'Decline' }))
  expect(await region.findByText(/couldn’t confirm whether Google accepted/i)).toBeVisible()
  expect(region.queryByText(/^Response:|^Calendar:/)).not.toBeInTheDocument()
  expect(region.getByRole('heading', { name: invitation.title })).toBeVisible()
  expect(join).toBeDisabled()
  fireEvent.click(join)
  expect(validateBinding).not.toHaveBeenCalled()
  expect(openExternal).not.toHaveBeenCalled()
  await user.click(region.getByRole('button', { name: 'Retry' }))
  expect(await region.findByText('Calendar: Declined')).toBeVisible()
  const refreshedJoin = region.getByRole('button', { name: 'Join meeting' })
  expect(refreshedJoin).toBeEnabled()
  expect(region.getByText(/Gmail.*verify/i)).toBeVisible()
  expect(region.getByText(/couldn’t confirm whether Google accepted/i)).toBeVisible()
  expect(region.queryByText(/^Response:/)).not.toBeInTheDocument()
  for (const name of ['Accept', 'Maybe', 'Decline']) {
    expect(region.queryByRole('button', { name })).not.toBeInTheDocument()
  }
  await user.click(refreshedJoin)
  await waitFor(() =>
    expect(openExternal).toHaveBeenCalledExactlyOnceWith(invitation.conferenceUrl),
  )
  const retry = region.getByRole('button', { name: 'Retry' })
  await waitFor(() => expect(retry).toBeEnabled())
  await user.click(retry)
  expect(await region.findByText('Response: Declined')).toBeVisible()
  expect(region.queryByText('Response: Accepted')).not.toBeInTheDocument()
  await user.click(region.getByRole('button', { name: 'Join meeting' }))
  await waitFor(() => expect(openExternal).toHaveBeenNthCalledWith(2, newConference))
  expect(respondMock).toHaveBeenCalledTimes(1)
})

test('keeps Google acceptance separate from a different response recorded after Retry', async () => {
  searchMock.mockResolvedValue(page([summary({ hasInvite: true })]))
  invitationMock.mockResolvedValueOnce(invitations(invitation))
  invitationMock.mockRejectedValueOnce(new Error('Refresh unavailable'))
  invitationMock.mockResolvedValue(
    invitations({
      ...invitation,
      responseStatus: 'tentative',
      targetResponseStatus: 'tentative',
      sentResponseStatus: 'tentative',
    }),
  )
  respondMock.mockResolvedValue({
    outcome: 'sent',
    channel: 'gmail',
    answer: 'accepted',
    invitation: {
      ...invitation,
      responseStatus: 'declined',
      targetResponseStatus: 'declined',
      sentResponseStatus: 'declined',
    },
    refreshPending: true,
  })
  const user = userEvent.setup()
  render(<MailShell />)
  await user.click(await screen.findByText('Q2 budget', { selector: 'p' }))
  const region = within(await screen.findByRole('region', { name: 'Calendar invitation' }))
  await user.click(await region.findByRole('button', { name: 'Accept' }))
  expect(await region.findByText('Response: Declined')).toBeInTheDocument()
  expect(region.getByRole('status')).toHaveTextContent(/current recorded response is different/i)
  expect(region.queryByText('Response: Accepted')).not.toBeInTheDocument()
  expect(region.getByRole('button', { name: 'Decline' })).toBeDisabled()
  await user.click(region.getByRole('button', { name: 'Retry' }))
  await findToast('Refresh unavailable')
  expect(region.getByRole('button', { name: 'Decline' })).toBeDisabled()
  await user.click(region.getByRole('button', { name: 'Retry' }))
  expect(await region.findByText('Response: Tentative')).toBeInTheDocument()
  expect(region.queryByText('Response: Accepted')).not.toBeInTheDocument()
  expect(region.getByRole('status')).toHaveTextContent(/current recorded response is different/i)
  expect(region.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()
  expect(respondMock).toHaveBeenCalledTimes(1)
})

test('a response from a previous vault opening cannot change the visible invite after A–B–A', async () => {
  searchMock.mockResolvedValue(page([summary({ hasInvite: true })]))
  invitationMock.mockResolvedValueOnce(invitations(invitation))
  invitationMock.mockImplementation(async (_remote, target) =>
    target.expectedAccountSub === 'b'
      ? invitations({
          ...invitation,
          bindingRevision: `shell-binding-${accountBinding}`,
          title: 'Another mailbox’s workshop',
          identity: { ...invitation.identity, messageId: 'm-other', uid: 'other-workshop' },
        })
      : invitations({
          ...invitation,
          bindingRevision: `shell-binding-${accountBinding}`,
          title: 'Budget workshop',
          responseStatus: 'accepted',
          targetResponseStatus: 'accepted',
          recordedResponseStatus: 'accepted',
        }),
  )
  let finish!: (result: Response) => void
  respondMock.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
  const user = userEvent.setup()
  render(<MailShell />)
  await user.click(await screen.findByText('Q2 budget', { selector: 'p' }))
  await user.click(await screen.findByRole('button', { name: 'Decline' }))
  expect(screen.getByRole('button', { name: 'Maybe' })).toBeDisabled()
  await vaultWorkflow(getDefaultStore()).open('syv-ai/other-vault')
  await waitFor(() => expect(screen.queryByRole('heading', { name: 'Budget workshop' })).toBeNull())
  await vaultWorkflow(getDefaultStore()).open('syv-ai/vault')
  await user.click(await screen.findByText('Q2 budget', { selector: 'p' }))
  expect(await screen.findByRole('heading', { name: 'Budget workshop' })).toBeInTheDocument()
  await act(async () =>
    finish({
      outcome: 'sent',
      channel: 'calendar',
      answer: 'declined',
      refreshPending: false,
      invitation: {
        ...invitation,
        responseStatus: 'declined',
        targetResponseStatus: 'declined',
        recordedResponseStatus: 'declined',
      },
    }),
  )
  expect(screen.getByText('Response: Accepted')).toBeInTheDocument()
  expect(screen.queryByText('Response: Declined')).not.toBeInTheDocument()
  expect(respondMock).toHaveBeenCalledExactlyOnceWith('syv-ai/vault', {
    threadId: 't1',
    expectedAccountSub: 'a',
    expectedBindingRevision: invitation.bindingRevision,
    expectedResponseTargetKey: invitation.responseTargetKey,
    identity: invitation.identity,
    answer: 'declined',
  })
})

test('the Unread tab asks Gmail for unread threads only', async () => {
  const user = userEvent.setup()
  render(<MailShell />)
  await screen.findByRole('list', { name: 'Inbox' })

  await user.click(screen.getByRole('tab', { name: 'Unread' }))

  await waitFor(() =>
    expect(searchMock).toHaveBeenLastCalledWith(expect.objectContaining({ unread: true })),
  )
})

test('search sends Gmail grammar on Enter and escapes the folder', async () => {
  const user = userEvent.setup()
  render(<MailShell />)
  await screen.findByRole('list', { name: 'Inbox' })

  await user.click(screen.getByRole('button', { name: 'Mailbox: Inbox' }))
  await user.click(await screen.findByRole('menuitemradio', { name: 'Sent' }))
  await waitFor(() =>
    expect(searchMock).toHaveBeenLastCalledWith(expect.objectContaining({ mailbox: 'sent' })),
  )

  await user.click(screen.getByRole('button', { name: 'Search' }))
  await user.type(screen.getByRole('textbox', { name: 'Search mail' }), 'from:jane{Enter}')
  await waitFor(() =>
    expect(searchMock).toHaveBeenLastCalledWith(expect.objectContaining({ query: 'from:jane' })),
  )
})

test('starred is one atomic navigation from Inbox and clears unread', async () => {
  const user = userEvent.setup()
  render(<MailShell />)
  await screen.findByRole('list', { name: 'Inbox' })
  await user.click(screen.getByRole('button', { name: 'Compose new email' }))
  await screen.findByRole('region', { name: 'Compose mail' })

  await user.click(screen.getByRole('tab', { name: 'Starred' }))

  await waitFor(() =>
    expect(searchMock).toHaveBeenLastCalledWith(expect.objectContaining({ query: 'is:starred' })),
  )
  expect(screen.getByRole('tab', { name: 'Starred' })).toHaveAttribute('data-state', 'active')
})

test('archive takes the thread out at once and offers Undo', async () => {
  const user = userEvent.setup()
  render(<MailShell />)
  await user.click(await screen.findByText('Q2 budget', { selector: 'p' }))

  await user.click(await screen.findByRole('button', { name: 'Archive thread' }))

  expect(archiveMock).toHaveBeenCalledWith({ id: 't1', expectedAccountSub: 'a' })
  await waitFor(() => expect(screen.queryByText('Q2 budget', { selector: 'p' })).toBeNull())
  await waitFor(() =>
    expect(toastMock).toHaveBeenCalledWith(
      'Thread archived',
      expect.objectContaining({ action: expect.objectContaining({ label: 'Undo' }) }),
    ),
  )
})

test('a refused primary marker reconciles the star and says why', async () => {
  const user = userEvent.setup()
  setMailMarkerMock.mockRejectedValue(new Error('Insufficient permission'))
  render(<MailShell />)
  await user.click(await screen.findByText('Q2 budget', { selector: 'p' }))

  const primary = within(screen.getByRole('toolbar', { name: 'Thread actions' })).getByRole(
    'button',
    {
      name: 'Star thread',
    },
  )
  await user.click(primary)

  await findToast(/Reconnect Google/)
  await waitFor(() => expect(primary).toHaveAttribute('aria-pressed', 'true'))
})

test('reader Retry settles a failed marker reconciliation', async () => {
  const user = userEvent.setup()
  render(<MailShell />)
  await user.click(await screen.findByText('Q2 budget', { selector: 'p' }))
  await waitFor(() => expect(mailMarkersMock).toHaveBeenCalled())
  mailMarkersMock
    .mockRejectedValueOnce(new Error('temporary annotation failure'))
    .mockResolvedValueOnce({ t1: 'yellow-star' })
  await user.click(
    within(await screen.findByRole('toolbar', { name: 'Thread actions' })).getByRole('button', {
      name: 'Star thread',
    }),
  )

  const readerHeader = screen.getByRole('heading', { name: 'Q2 budget' }).closest('header')!
  await user.click(within(readerHeader).getByRole('button', { name: 'Retry marker' }))

  expect((await screen.findAllByLabelText('Yellow star')).length).toBeGreaterThan(0)
  await waitFor(() => expect(mailMarkersMock.mock.calls.length).toBeGreaterThanOrEqual(3))
})

test('reader preserves a Gmail star when its personal marker is absent', async () => {
  const user = userEvent.setup()
  searchMock.mockImplementation(async ({ query }: { query?: string } = {}) =>
    page([summary({ starred: query === 'is:starred' || query === undefined })]),
  )
  setMailMarkerMock.mockRejectedValue(new Error('removal refused'))
  render(<MailShell />)
  await user.click(await screen.findByText('Q2 budget', { selector: 'p' }))
  const toolbar = await screen.findByRole('toolbar', { name: 'Thread actions' })
  await user.click(within(toolbar).getByRole('button', { name: 'Unstar thread' }))

  expect(within(toolbar).getByRole('button', { name: 'Unstar thread' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  expect(mailMarkersMock).toHaveBeenCalled()
})

test('drafts come from Gmail and say so when there are none', async () => {
  const user = userEvent.setup()
  render(<MailShell />)
  await screen.findByRole('list', { name: 'Inbox' })

  await user.click(screen.getByRole('button', { name: 'Mailbox: Inbox' }))
  await user.click(await screen.findByRole('menuitemradio', { name: 'Drafts' }))

  expect(await screen.findByText('No drafts')).toBeInTheDocument()
  expect(draftsMock).toHaveBeenCalled()
})

test('a failed load offers Try again, a disconnected one Connections', async () => {
  const user = userEvent.setup()
  searchMock.mockRejectedValueOnce(new Error('Gmail is down'))
  render(<MailShell />)

  expect(await screen.findByText('Couldn’t load your mail')).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Try again' }))
  expect(await screen.findByRole('list', { name: 'Inbox' })).toBeInTheDocument()

  searchMock.mockRejectedValueOnce(
    Object.assign(new Error('nope'), { data: { code: 'UNAUTHORIZED' } }),
  )
  await user.click(screen.getByRole('button', { name: 'Refresh mail' }))
  expect(await screen.findByText('Google isn’t connected')).toBeInTheDocument()
})

test('the Google account menu opens connection management without switching machine accounts', async () => {
  const user = userEvent.setup()
  render(<MailShell />)
  await screen.findByRole('list', { name: 'Inbox' })

  await user.click(await screen.findByRole('button', { name: 'Google account ada@syv.ai' }))
  expect(await screen.findByRole('menuitem', { name: 'Manage connections' })).toBeInTheDocument()
  expect(screen.queryByRole('menuitem', { name: 'ada@home.test' })).toBeNull()
  expect(useAccountMock).not.toHaveBeenCalled()
})

test('compose opens the existing composer inline in the reader', async () => {
  const user = userEvent.setup()
  render(<MailShell visible />)
  await screen.findByRole('list', { name: 'Inbox' })

  await user.click(screen.getByRole('button', { name: 'Compose new email' }))

  expect(await screen.findByText('New message')).toBeInTheDocument()
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

test('a failed composition save blocks thread, folder, compose, and account navigation', async () => {
  const user = userEvent.setup()
  saveDraftMock.mockRejectedValue(new Error('offline'))
  render(
    <>
      <MailShell />
      <ConnectionsSection />
    </>,
  )
  await screen.findByRole('list', { name: 'Inbox' })
  await user.click(screen.getByRole('button', { name: 'Compose new email' }))
  const subject = await screen.findByRole('textbox', { name: 'Subject' })
  await user.type(subject, 'unsaved words')

  await user.click(screen.getByText('Q2 budget', { selector: 'p' }))
  await waitFor(() => expect(screen.getByTestId('save-state')).toHaveTextContent('Not saved'))
  expect(screen.getByRole('textbox', { name: 'Subject' })).toHaveValue('unsaved words')
  expect(threadMock).not.toHaveBeenCalled()

  await user.click(screen.getByRole('button', { name: 'Mailbox: Inbox' }))
  await user.click(await screen.findByRole('menuitemradio', { name: 'Sent' }))
  expect(screen.getByRole('button', { name: 'Mailbox: Inbox' })).toBeInTheDocument()
  expect(screen.getByRole('textbox', { name: 'Subject' })).toHaveValue('unsaved words')

  await user.click(screen.getByRole('button', { name: 'Compose new email' }))
  expect(screen.getByRole('textbox', { name: 'Subject' })).toHaveValue('unsaved words')

  await user.click(screen.getByRole('button', { name: 'Disconnect this vault' }))
  expect(
    await screen.findByText(
      /could not save your mail draft, so the Google account was not changed/i,
    ),
  ).toBeVisible()
  expect(disconnectVaultMock).not.toHaveBeenCalled()
  expect(useAccountMock).not.toHaveBeenCalled()
  expect(screen.getByRole('textbox', { name: 'Subject' })).toHaveValue('unsaved words')
})

test('the shell close flush rejects an offline inline composition and leaves it editable', async () => {
  const user = userEvent.setup()
  saveDraftMock.mockRejectedValue(new Error('offline'))
  render(<MailShell />)
  await screen.findByRole('list', { name: 'Inbox' })
  await user.click(screen.getByRole('button', { name: 'Compose new email' }))
  const region = await screen.findByRole('region', { name: 'Compose mail' })
  await user.type(within(region).getByRole('textbox', { name: 'Subject' }), 'pending')

  let closed = false
  await expect(saveBeforeClosing(() => (closed = true), true)).rejects.toThrow('offline')
  expect(closed).toBe(false)
  expect(screen.getByRole('region', { name: 'Compose mail' })).toBeInTheDocument()
  expect(within(region).getByRole('textbox', { name: 'Subject' })).toHaveValue('pending')

  await expect(vaultWorkflow(getDefaultStore()).open('syv-ai/other-vault')).rejects.toThrow(
    'offline',
  )
  expect(getDefaultStore().get(activeRemoteAtom)).toBe('syv-ai/vault')
  expect(screen.getByRole('textbox', { name: 'Subject' })).toHaveValue('pending')
  expect(screen.getByRole('textbox', { name: 'Subject' })).toBeEnabled()
})

test('Close restores the reader selection behind standalone Compose', async () => {
  const user = userEvent.setup()
  render(<MailShell />)
  await user.click(await screen.findByText('Q2 budget', { selector: 'p' }))
  expect(await screen.findByRole('heading', { name: 'Q2 budget' })).toBeInTheDocument()

  await user.click(screen.getByRole('button', { name: 'Compose new email' }))
  const composeRegion = await screen.findByRole('region', { name: 'Compose mail' })
  await user.click(within(composeRegion).getByRole('button', { name: 'Close' }))

  await waitFor(() => expect(screen.queryByRole('region', { name: 'Compose mail' })).toBeNull())
  expect(screen.getByRole('heading', { name: 'Q2 budget' })).toBeInTheDocument()
})

test('Close waits for the latest draft save, then removes the composer and restores the reader', async () => {
  const user = userEvent.setup()
  const saves: Array<(value: { id: string }) => void> = []
  saveDraftMock.mockImplementation(() => new Promise((resolve) => saves.push(resolve)))
  render(<MailShell />)
  await user.click(await screen.findByText('Q2 budget', { selector: 'p' }))
  await screen.findByRole('heading', { name: 'Q2 budget' })
  await user.click(screen.getByRole('button', { name: 'Compose new email' }))
  const region = await screen.findByRole('region', { name: 'Compose mail' })
  const subject = within(region).getByRole('textbox', { name: 'Subject' })
  await user.type(subject, 'first')
  await new Promise((resolve) => setTimeout(resolve, 2100))
  await waitFor(() => expect(saveDraftMock).toHaveBeenCalledTimes(1))
  await user.type(subject, '-latest')
  await user.click(within(region).getByRole('button', { name: 'Close' }))
  expect(screen.getByRole('region', { name: 'Compose mail' })).toBeInTheDocument()
  expect(screen.getByRole('heading', { name: 'Q2 budget' })).toBeInTheDocument()

  saves[0]!({ id: 'd-new' })
  await waitFor(() => expect(saveDraftMock).toHaveBeenCalledTimes(2))
  expect(saveDraftMock.mock.calls[1]![0]).toMatchObject({ mail: { subject: 'first-latest' } })
  saves[1]!({ id: 'd-new' })
  await waitFor(() => expect(screen.queryByRole('region', { name: 'Compose mail' })).toBeNull())
  expect(screen.getByRole('heading', { name: 'Q2 budget' })).toBeInTheDocument()
})

test('vault departure waits for an in-flight Close save before composing in the next vault', async () => {
  const user = userEvent.setup()
  let finishSave: ((value: { id: string }) => void) | undefined
  saveDraftMock.mockImplementation(() => new Promise((resolve) => (finishSave = resolve)))
  render(<MailShell />)
  await screen.findByRole('list', { name: 'Inbox' })
  await user.click(screen.getByRole('button', { name: 'Compose new email' }))
  const oldRegion = await screen.findByRole('region', { name: 'Compose mail' })
  await user.type(within(oldRegion).getByRole('textbox', { name: 'Subject' }), 'old draft')
  await user.click(within(oldRegion).getByRole('button', { name: 'Close' }))
  await waitFor(() => expect(saveDraftMock).toHaveBeenCalledTimes(1))

  let departed = false
  let departure!: Promise<void>
  await act(async () => {
    departure = vaultWorkflow(getDefaultStore())
      .open('syv-ai/other-vault')
      .then(() => {
        departed = true
      })
  })
  expect(departed).toBe(false)
  expect(getDefaultStore().get(activeRemoteAtom)).toBe('syv-ai/vault')
  expect(within(oldRegion).getByRole('textbox', { name: 'Subject' })).toHaveValue('old draft')
  await act(async () => {
    finishSave?.({ id: 'd-old' })
    await departure
  })
  expect(departed).toBe(true)
  await waitFor(() => expect(screen.queryByRole('region', { name: 'Compose mail' })).toBeNull())
  await user.click(await screen.findByRole('button', { name: 'Compose new email' }))
  const newRegion = await screen.findByRole('region', { name: 'Compose mail' })
  await user.type(within(newRegion).getByRole('textbox', { name: 'Subject' }), 'new draft')

  expect(await screen.findByRole('region', { name: 'Compose mail' })).toBeInTheDocument()
  expect(within(newRegion).getByRole('textbox', { name: 'Subject' })).toHaveValue('new draft')
})

test('a failed Close keeps editing gated for the next navigation attempt', async () => {
  const user = userEvent.setup()
  saveDraftMock.mockRejectedValue(new Error('offline'))
  render(<MailShell />)
  await screen.findByRole('list', { name: 'Inbox' })
  await user.click(screen.getByRole('button', { name: 'Compose new email' }))
  const region = await screen.findByRole('region', { name: 'Compose mail' })
  const subject = within(region).getByRole('textbox', { name: 'Subject' })
  await user.type(subject, 'unsaved subject')
  const close = within(region).getByRole('button', { name: 'Close' })
  await user.pointer({ target: close, keys: '[MouseLeft>]' })
  await waitFor(() =>
    expect(within(region).getByTestId('save-state')).toHaveTextContent('Not saved'),
  )
  await user.pointer({ keys: '[/MouseLeft]' })
  expect(screen.getByRole('region', { name: 'Compose mail' })).toBeInTheDocument()
  expect(within(region).getByRole('textbox', { name: 'Subject' })).toHaveValue('unsaved subject')
  expect(within(region).getByRole('textbox', { name: 'Message' })).toHaveAttribute(
    'contenteditable',
    'true',
  )

  await user.type(within(region).getByRole('textbox', { name: 'Subject' }), ' again')
  saveDraftMock.mockClear()
  await user.click(screen.getByText('Q2 budget', { selector: 'p' }))
  await waitFor(() =>
    expect(saveDraftMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        mail: expect.objectContaining({ subject: 'unsaved subject again' }),
      }),
    ),
  )
  await waitFor(() =>
    expect(within(region).getByTestId('save-state')).toHaveTextContent('Not saved'),
  )
  expect(screen.getByRole('region', { name: 'Compose mail' })).toBeInTheDocument()
  expect(within(region).getByRole('textbox', { name: 'Subject' })).toHaveValue(
    'unsaved subject again',
  )
  expect(within(region).getByRole('textbox', { name: 'Message' })).toHaveAttribute(
    'contenteditable',
    'true',
  )
  expect(threadMock).not.toHaveBeenCalled()
})

test.each(['reply', 'forward'] as const)(
  '%s uses the shared save-before-replacement gate',
  async (mode) => {
    const user = userEvent.setup()
    saveDraftMock.mockRejectedValue(new Error('offline'))
    render(<MailShell />)
    await user.click(await screen.findByText('Q2 budget', { selector: 'p' }))
    if (mode === 'reply') {
      await user.click(await screen.findByRole('button', { name: 'Reply all' }))
    } else {
      await user.click(screen.getByRole('button', { name: 'More actions' }))
      await user.click(await screen.findByRole('menuitem', { name: 'Forward' }))
    }
    const subject = await screen.findByRole('textbox', { name: 'Subject' })
    await user.type(subject, 'edited')
    await user.click(screen.getByRole('button', { name: 'Compose new email' }))

    await waitFor(() => expect(screen.getByTestId('save-state')).toHaveTextContent('Not saved'))
    expect((screen.getByRole('textbox', { name: 'Subject' }) as HTMLInputElement).value).toContain(
      'edited',
    )
    expect(screen.getByRole('heading', { name: 'Q2 budget' })).toBeInTheDocument()
  },
)

test('opening a thread with a draft reopens and saves that same editable draft', async () => {
  const user = userEvent.setup()
  searchMock.mockResolvedValue(page([summary({ hasDraft: true })]))
  draftsMock.mockResolvedValue([
    {
      draftId: 'd-thread',
      threadId: 't1',
      date: '2026-08-04',
      to: [{ name: 'Jane', email: 'jane@example.com' }],
      subject: 'Working subject',
    },
  ])
  saveDraftMock.mockImplementation(async ({ draftId }) => ({ id: draftId ?? 'd-new' }))
  draftBodyMock.mockResolvedValue({
    draftId: 'd-thread',
    threadId: 't1',
    to: [{ name: 'Jane', email: 'jane@example.com' }],
    cc: [],
    subject: 'Working subject',
    markdown: 'Working body',
    html: null,
    foreign: false,
  })
  render(<MailShell />)
  await user.click(await screen.findByText('Q2 budget', { selector: 'p' }))
  const subject = await screen.findByRole('textbox', { name: 'Subject' })
  expect(subject).toHaveValue('Working subject')
  const message = await screen.findByRole('textbox', { name: 'Message' })
  expect(message).toHaveTextContent('Working body')
  await user.clear(subject)
  await user.type(subject, 'Updated subject')
  await user.type(message, ' edited')
  await waitFor(() => {
    expect(
      saveDraftMock.mock.calls.some(
        ([params]) =>
          params.draftId === 'd-thread' &&
          params.mail.subject === 'Updated subject' &&
          params.mail.body.includes('edited'),
      ),
    ).toBe(true)
  })
  expect(draftsMock).toHaveBeenCalled()
})

test('a deferred Continue draft is ignored after the selected thread changes', async () => {
  const user = userEvent.setup()
  let finishDrafts: ((value: unknown[]) => void) | undefined
  searchMock.mockResolvedValue(
    page([summary({ hasDraft: true }), summary({ id: 't2', subject: 'Other' })]),
  )
  draftsMock.mockImplementation(() => new Promise((resolve) => (finishDrafts = resolve)))
  render(<MailShell />)
  await user.click(await screen.findByText('Q2 budget', { selector: 'p' }))
  await user.click(screen.getByRole('button', { name: 'More actions' }))
  await user.click(await screen.findByRole('menuitem', { name: 'Continue your draft' }))
  await user.click(screen.getByText('Other', { selector: 'p' }))
  finishDrafts?.([
    { draftId: 'd-late', threadId: 't1', date: '2026-08-04', to: [], subject: 'Late draft' },
  ])

  await screen.findByRole('heading', { name: 'Q2 budget' })
  expect(threadMock).toHaveBeenCalledWith({ id: 't2', expectedAccountSub: 'a' })
  expect(screen.queryByText('New message')).toBeNull()
  expect(screen.queryByRole('textbox', { name: 'Subject' })).toBeNull()
})

test('a deferred Continue draft is ignored after a vault switch', async () => {
  const user = userEvent.setup()
  let finishDrafts: ((value: unknown[]) => void) | undefined
  searchMock.mockResolvedValue(page([summary({ hasDraft: true })]))
  draftsMock.mockImplementation(() => new Promise((resolve) => (finishDrafts = resolve)))
  render(<MailShell />)
  await user.click(await screen.findByText('Q2 budget', { selector: 'p' }))
  await user.click(screen.getByRole('button', { name: 'More actions' }))
  await user.click(await screen.findByRole('menuitem', { name: 'Continue your draft' }))

  getDefaultStore().set(activeRemoteAtom, 'syv-ai/other-vault')

  await vaultWorkflow(getDefaultStore()).open('syv-ai/other-vault')
  finishDrafts?.([
    { draftId: 'd-late', threadId: 't1', date: '2026-08-04', to: [], subject: 'Late draft' },
  ])
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(screen.queryByText('New message')).toBeNull()
  expect(screen.queryByRole('textbox', { name: 'Subject' })).toBeNull()
})

test('a departed sidebar does not navigate when its save completes', async () => {
  const user = userEvent.setup()
  let finishSave: ((value: { id: string }) => void) | undefined
  saveDraftMock.mockImplementation(() => new Promise((resolve) => (finishSave = resolve)))
  const view = render(<MailShell />)
  await screen.findByRole('list', { name: 'Inbox' })
  await user.click(screen.getByRole('button', { name: 'Compose new email' }))
  await user.type(await screen.findByRole('textbox', { name: 'Subject' }), 'unfinished')
  await user.click(screen.getByText('Q2 budget', { selector: 'p' }))
  await waitFor(() => expect(saveDraftMock).toHaveBeenCalledTimes(1))
  view.unmount()
  finishSave?.({ id: 'd-new' })
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(threadMock).not.toHaveBeenCalled()
})

test('thread navigation waits for the latest content save', async () => {
  const user = userEvent.setup()
  let finishSave: ((value: { id: string }) => void) | undefined
  saveDraftMock.mockImplementation(() => new Promise((resolve) => (finishSave = resolve)))
  render(<MailShell />)
  await screen.findByRole('list', { name: 'Inbox' })
  await user.click(screen.getByRole('button', { name: 'Compose new email' }))
  const subject = await screen.findByRole('textbox', { name: 'Subject' })
  await user.type(subject, 'first')
  await new Promise((resolve) => setTimeout(resolve, 2100))
  await waitFor(() => expect(saveDraftMock).toHaveBeenCalledTimes(1))
  await user.type(screen.getByRole('textbox', { name: 'Subject' }), '-latest')
  await user.click(screen.getByText('Q2 budget', { selector: 'p' }))
  expect(threadMock).not.toHaveBeenCalled()

  finishSave?.({ id: 'd-new' })
  await waitFor(() => expect(saveDraftMock).toHaveBeenCalledTimes(2))
  expect(saveDraftMock.mock.calls[1]![0]).toMatchObject({ mail: { subject: 'first-latest' } })
  finishSave?.({ id: 'd-new' })
  await waitFor(() =>
    expect(threadMock).toHaveBeenCalledWith({ id: 't1', expectedAccountSub: 'a' }),
  )
  expect(screen.queryByRole('textbox', { name: 'Subject' })).toBeNull()
})

test.each([
  { key: '{Enter}', label: 'Enter' },
  { key: ' ', label: 'Space' },
])(
  'Retry marker keyboard $label retries annotation without activating its mail row',
  async ({ key }) => {
    searchMock.mockResolvedValue(page([summary({ id: 'retry-thread', starred: true })]))
    mailMarkersMock
      .mockRejectedValueOnce(new Error('annotation read failed'))
      .mockResolvedValueOnce({ 'retry-thread': 'yellow-star' })
    const user = userEvent.setup()
    render(<MailShell />)
    const retry = await screen.findByRole('button', { name: 'Retry marker' })
    await waitFor(() => expect(mailMarkersMock).toHaveBeenCalledTimes(1))
    retry.focus()
    expect(retry).toHaveFocus()

    await user.keyboard(key)

    await waitFor(() => expect(mailMarkersMock).toHaveBeenCalledTimes(2))
    expect(mailMarkersMock.mock.calls[1]![0]).toMatchObject({
      ids: ['retry-thread'],
      expectedAccountSub: 'a',
    })
    expect(await screen.findByLabelText('Yellow star')).toBeInTheDocument()
    expect(threadMock).not.toHaveBeenCalled()
    expect(markReadMock).not.toHaveBeenCalled()
  },
)

test('the mail row itself still opens with keyboard activation', async () => {
  const user = userEvent.setup()
  render(<MailShell />)
  const row = await screen.findByRole('listitem')
  row.focus()
  expect(row).toHaveFocus()

  await user.keyboard('{Enter}')

  expect(await screen.findByRole('heading', { name: 'Q2 budget' })).toBeInTheDocument()
  expect(threadMock).toHaveBeenCalledWith({ id: 't1', expectedAccountSub: 'a' })
  expect(markReadMock).toHaveBeenCalledWith({ id: 't1', unread: false, expectedAccountSub: 'a' })
})

test('renders all configured marker symbols in the app-shell list', async () => {
  searchMock.mockResolvedValue(
    page([
      summary({ id: 'yellow', subject: 'Yellow marker', starred: true }),
      summary({ id: 'red', subject: 'Red marker', starred: true }),
      summary({ id: 'blue', subject: 'Blue marker', starred: true }),
    ]),
  )
  mailMarkersMock.mockResolvedValue({
    yellow: 'yellow-star',
    red: 'red-star',
    blue: 'blue-question',
  })
  render(<MailShell />)

  for (const label of ['Yellow star', 'Red star', 'Blue question mark'])
    expect(await screen.findByLabelText(label)).toBeInTheDocument()
  await waitFor(() => expect(mailMarkersMock).toHaveBeenCalledTimes(1))
  expect(mailMarkersMock.mock.calls[0]![0]).toMatchObject({
    ids: ['blue', 'red', 'yellow'],
    expectedAccountSub: 'a',
  })
})

test('simultaneous Mail surfaces share one catch-up admission', async () => {
  const user = userEvent.setup()
  let finish!: (value: { ok: true }) => void
  agentStartMock.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
  render(
    <>
      <MailShell />
      <MailShell />
    </>,
  )
  await screen.findAllByRole('button', { name: 'Catch me up' })
  const buttons = screen.getAllByRole('button', { name: 'Catch me up' })
  await user.click(buttons[0]!)
  await waitFor(() => expect(agentStartMock).toHaveBeenCalledTimes(1))
  await waitFor(() =>
    expect(screen.getAllByRole('button', { name: 'Starting catch-up' })).toHaveLength(2),
  )
  await user.click(screen.getAllByRole('button', { name: 'Starting catch-up' })[1]!)
  expect(agentStartMock).toHaveBeenCalledTimes(1)
  finish({ ok: true })
})

test('catch-up admission survives Mail unmount while startup is pending', async () => {
  const user = userEvent.setup()
  let finish!: (value: { ok: true }) => void
  agentStartMock.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
  const first = render(<MailShell />)
  await screen.findByRole('list', { name: 'Inbox' })
  await user.click(screen.getByRole('button', { name: 'Catch me up' }))
  await waitFor(() => expect(agentStartMock).toHaveBeenCalledTimes(1))
  first.unmount()

  render(<MailShell />)
  expect(await screen.findByRole('button', { name: 'Starting catch-up' })).toBeDisabled()
  await user.click(screen.getByRole('button', { name: 'Starting catch-up' }))
  expect(agentStartMock).toHaveBeenCalledTimes(1)
  finish({ ok: true })
  await waitFor(() => expect(screen.getByRole('button', { name: 'Catch me up' })).toBeEnabled())
})

test('catch-up uncertainty survives Mail remount and vault A-B-A for its origin', async () => {
  const user = userEvent.setup()
  const show = vi.fn().mockResolvedValue({ ok: true })
  agentServiceMock.mockReturnValue({
    start: agentStartMock,
    show,
    ask: vi.fn(),
    targets: atom({ default: 'new' }),
  })
  let finish!: (value: {
    ok: false
    cleanupUnconfirmed: true
    message: string
    sessionId: string
  }) => void
  agentStartMock.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
  const first = render(<MailShell />)
  await screen.findByRole('list', { name: 'Inbox' })
  await user.click(screen.getByRole('button', { name: 'Catch me up' }))
  await waitFor(() => expect(agentStartMock).toHaveBeenCalledTimes(1))
  first.unmount()

  getDefaultStore().set(activeRemoteAtom, 'syv-ai/other')

  await vaultWorkflow(getDefaultStore()).open('syv-ai/other')
  finish({
    ok: false,
    cleanupUnconfirmed: true,
    message: 'Cleanup unconfirmed: session may still be running.',
    sessionId: 'origin-survivor',
  })
  render(<MailShell />)
  await screen.findByRole('list', { name: 'Inbox' })
  expect(queryToast('Cleanup unconfirmed')).toBeNull()

  getDefaultStore().set(activeRemoteAtom, 'syv-ai/vault')

  await vaultWorkflow(getDefaultStore()).open('syv-ai/vault')
  await findToast('Cleanup unconfirmed')
  expectCatchUpLocked()
  await chooseFromCatchUp(user, 'Open surviving session')
  expect(show).toHaveBeenCalledWith({ session: 'origin-survivor', live: true })
  expect(agentStartMock).toHaveBeenCalledTimes(1)
})

test('catch-up starts a read-only prompt for the signed-in login without opening mail', async () => {
  const user = userEvent.setup()
  render(<MailShell />)
  await screen.findByRole('list', { name: 'Inbox' })
  await user.click(screen.getByRole('button', { name: 'Catch me up' }))

  await waitFor(() => expect(agentStartMock).toHaveBeenCalledTimes(1))
  const [{ name, prompt }] = agentStartMock.mock.calls[0]!
  expect(name).toBe('Mail catch-up')
  expect(prompt).toContain('signed-in GitHub login is ada')
  expect(prompt).toContain("holi google search 'in:inbox is:unread'")
  expect(prompt).toContain('holi google read <thread-id>')
  expect(prompt).toContain('holi tasks list --assignee ada --open --json')
  expect(prompt).toContain('priority and content')
  expect(prompt).toContain('subject and thread id')
  expect(prompt).not.toContain('Include the Gmail conversation link')
  expect(prompt).toContain('Do not mark mail read')
  expect(threadMock).not.toHaveBeenCalled()
  expect(markReadMock).not.toHaveBeenCalled()
})

test('catch-up confirms disabled tasks and lets an unresolved lookup degrade honestly', async () => {
  const user = userEvent.setup()
  tasksAvailabilityMock.mockReturnValue('unavailable')
  const { rerender } = render(<MailShell />)
  await screen.findByRole('list', { name: 'Inbox' })
  await user.click(screen.getByRole('button', { name: 'Catch me up' }))
  await waitFor(() => expect(agentStartMock).toHaveBeenCalledTimes(1))
  expect(agentStartMock.mock.calls[0]![0].prompt).toContain(
    'Tasks are unavailable in this vault. Say so',
  )

  agentStartMock.mockClear()
  tasksAvailabilityMock.mockReturnValue('unknown')
  rerender(<MailShell />)
  await user.click(screen.getByRole('button', { name: 'Catch me up' }))
  await waitFor(() => expect(agentStartMock).toHaveBeenCalledTimes(1))
  expect(agentStartMock.mock.calls[0]![0].prompt).toContain('Try reading tasks with')
  expect(agentStartMock.mock.calls[0]![0].prompt).not.toContain(
    'Tasks are unavailable in this vault',
  )
})

test('catch-up offers existing-session recovery and blocks another launch after uncertain cleanup', async () => {
  const user = userEvent.setup()
  const show = vi.fn().mockResolvedValue({ ok: true })
  agentServiceMock.mockReturnValue({
    start: agentStartMock,
    show,
    ask: vi.fn(),
    targets: atom({ default: 'new' }),
  })
  agentStartMock.mockResolvedValueOnce({
    ok: false,
    message: 'Cleanup unconfirmed: session may still be running.',
    cleanupUnconfirmed: true,
    sessionId: 'session-survivor',
  })
  render(<MailShell />)
  await screen.findByRole('list', { name: 'Inbox' })
  await user.click(screen.getByRole('button', { name: 'Catch me up' }))
  await findToast('Cleanup unconfirmed')
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
  expectCatchUpLocked()
  await chooseFromCatchUp(user, 'Open surviving session')
  expect(show).toHaveBeenCalledWith({ session: 'session-survivor', live: true })
  expect(agentStartMock).toHaveBeenCalledTimes(1)
})

test('catch-up admission survives vault A-B-A while startup is pending', async () => {
  const user = userEvent.setup()
  let finish!: (value: { ok: false; message: string }) => void
  agentStartMock.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
  render(<MailShell />)
  await screen.findByRole('list', { name: 'Inbox' })
  await user.click(screen.getByRole('button', { name: 'Catch me up' }))
  await waitFor(() => expect(agentStartMock).toHaveBeenCalledTimes(1))

  await vaultWorkflow(getDefaultStore()).open('syv-ai/other-vault')
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Starting catch-up' })).toBeDisabled(),
  )
  await vaultWorkflow(getDefaultStore()).open('syv-ai/vault')
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Starting catch-up' })).toBeDisabled(),
  )
  await user.click(screen.getByRole('button', { name: 'Starting catch-up' }))
  expect(agentStartMock).toHaveBeenCalledTimes(1)
  getDefaultStore().set(activeRemoteAtom, 'syv-ai/other')
  await vaultWorkflow(getDefaultStore()).open('syv-ai/other')
  getDefaultStore().set(activeRemoteAtom, 'syv-ai/vault')
  await vaultWorkflow(getDefaultStore()).open('syv-ai/vault')
  finish({ ok: false, message: 'stale startup result' })
  await waitFor(() => expect(screen.getByRole('button', { name: 'Catch me up' })).toBeEnabled())
  expect(queryToast('stale startup result')).toBeNull()
})

test('catch-up ignores a stale A-B-A completion', async () => {
  const user = userEvent.setup()
  let finish!: (value: { ok: false; message: string }) => void
  agentStartMock.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
  render(<MailShell />)
  await screen.findByRole('list', { name: 'Inbox' })
  await user.click(screen.getByRole('button', { name: 'Catch me up' }))
  await waitFor(() => expect(agentStartMock).toHaveBeenCalledTimes(1))

  getDefaultStore().set(activeRemoteAtom, 'syv-ai/other')

  await vaultWorkflow(getDefaultStore()).open('syv-ai/other')
  getDefaultStore().set(activeRemoteAtom, 'syv-ai/vault')
  await vaultWorkflow(getDefaultStore()).open('syv-ai/vault')
  finish({ ok: false, message: 'stale launch error' })
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(queryToast('stale launch error')).toBeNull()
})

test.each([
  { missing: 'login', message: /sign in to GitHub/i },
  { missing: 'vault', message: /no vault is open/i },
  { missing: 'agent', message: /no agent is running/i },
])('catch-up rejects missing $missing before starting', async ({ missing, message }) => {
  const user = userEvent.setup()
  if (missing === 'login') getDefaultStore().set(sessionAtom, null)
  if (missing === 'vault') getDefaultStore().set(activeRemoteAtom, null)
  if (missing === 'agent') agentServiceMock.mockReturnValue(null)
  render(<MailShell />)

  if (missing !== 'vault') {
    await screen.findByRole('list', { name: 'Inbox' })
    await user.click(screen.getByRole('button', { name: 'Catch me up' }))
  }
  if (missing === 'vault') expect(await screen.findByRole('alert')).toHaveTextContent(message)
  else await findToast(message)
  expect(agentStartMock).not.toHaveBeenCalled()
})

test('catch-up ignores duplicate clicks and permits retry after a failed launch', async () => {
  const user = userEvent.setup()
  let finish!: (value: { ok: boolean; message?: string }) => void
  agentStartMock.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
  render(<MailShell />)
  await screen.findByRole('list', { name: 'Inbox' })
  await user.click(screen.getByRole('button', { name: 'Catch me up' }))
  await user.click(screen.getByRole('button', { name: 'Starting catch-up' }))
  expect(agentStartMock).toHaveBeenCalledTimes(1)
  finish({ ok: false, message: 'Temporary launch failure' })
  await findToast('Temporary launch failure')
  await user.click(screen.getByRole('button', { name: 'Catch me up' }))
  await waitFor(() => expect(agentStartMock).toHaveBeenCalledTimes(2))
})

test('catch-up displays a provider refusal and clears it after a successful retry', async () => {
  const user = userEvent.setup()
  agentStartMock.mockResolvedValueOnce({
    ok: false,
    message: 'Pi is not installed. Install Pi before starting this session.',
  })
  render(<MailShell />)
  await screen.findByRole('list', { name: 'Inbox' })
  await user.click(screen.getByRole('button', { name: 'Catch me up' }))
  await findToast(/Pi is not installed/)

  await user.click(screen.getByRole('button', { name: 'Catch me up' }))
  await waitFor(() => expect(agentStartMock).toHaveBeenCalledTimes(2))
  await waitFor(() => expect(queryToast(/Pi is not installed/)).toBeNull())
  expect(screen.getByRole('button', { name: 'Catch me up' })).toBeEnabled()
})

test.each(['returned', 'thrown'] as const)(
  'a %s clean catch-up failure is shared with Mail remounted before settlement',
  async (failure) => {
    const user = userEvent.setup()
    let settle!: () => void
    agentStartMock.mockImplementationOnce(
      () =>
        new Promise((resolve, reject) => {
          settle = () =>
            failure === 'returned'
              ? resolve({ ok: false, message: 'Temporary startup failure' })
              : reject(new Error('Temporary startup failure'))
        }),
    )
    const first = render(<MailShell />)
    await screen.findByRole('list', { name: 'Inbox' })
    await user.click(screen.getByRole('button', { name: 'Catch me up' }))
    first.unmount()
    render(<MailShell />)
    expect(await screen.findByRole('button', { name: 'Starting catch-up' })).toBeDisabled()
    settle()
    await findToast('Temporary startup failure')
    await user.click(screen.getByRole('button', { name: 'Catch me up' }))
    await waitFor(() => expect(agentStartMock).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(queryToast('Temporary startup failure')).toBeNull())
  },
)

test('confirmed stop of the known survivor unlocks catch-up, but opening it does not', async () => {
  const user = userEvent.setup()
  agentStartMock.mockResolvedValueOnce({
    ok: false,
    cleanupUnconfirmed: true,
    sessionId: 'owned-survivor',
    message: 'Cleanup unconfirmed',
  })
  render(<MailShell />)
  await screen.findByRole('list', { name: 'Inbox' })
  await user.click(screen.getByRole('button', { name: 'Catch me up' }))
  await findToast('Cleanup unconfirmed')
  await chooseFromCatchUp(user, 'Open surviving session')
  expectCatchUpLocked()
  expect(agentStopMock).not.toHaveBeenCalled()
  await chooseFromCatchUp(user, 'Stop surviving session')
  await waitFor(() =>
    expect(agentStopMock).toHaveBeenCalledWith('syv-ai/vault', { id: 'owned-survivor' }),
  )
  await waitFor(expectCatchUpFree)
  await waitFor(() => expect(queryToast('Cleanup unconfirmed')).toBeNull())
  await user.click(screen.getByRole('button', { name: 'Catch me up' }))
  await waitFor(() => expect(agentStartMock).toHaveBeenCalledTimes(2))
})

test.each(['returned', 'thrown'] as const)(
  'a %s cleanup failure keeps catch-up locked with an explicit cleanup retry',
  async (failure) => {
    const user = userEvent.setup()
    agentStartMock.mockResolvedValueOnce({
      ok: false,
      cleanupUnconfirmed: true,
      sessionId: 'owned-survivor',
      message: 'Cleanup unconfirmed',
    })
    if (failure === 'returned')
      agentStopMock.mockResolvedValueOnce({ ok: false, message: 'Stop refused' })
    else agentStopMock.mockRejectedValueOnce(new Error('Stop refused'))
    render(<MailShell />)
    await screen.findByRole('list', { name: 'Inbox' })
    await user.click(screen.getByRole('button', { name: 'Catch me up' }))
    await findToast('Cleanup unconfirmed')
    await chooseFromCatchUp(user, 'Stop surviving session')
    await findToast('Stop refused')
    expectCatchUpLocked()
    expect(agentStartMock).toHaveBeenCalledTimes(1)
    await chooseFromCatchUp(user, 'Retry cleanup')
    await waitFor(() => expect(agentStopMock).toHaveBeenCalledTimes(2))
    await waitFor(expectCatchUpFree)
  },
)

test.each(['vault', 'account'] as const)(
  'switching %s during cleanup cannot consume the confirmation',
  async (scope) => {
    const user = userEvent.setup()
    let finish!: (result: { ok: true }) => void
    agentStopMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    agentStartMock.mockResolvedValue({
      ok: false,
      cleanupUnconfirmed: true,
      sessionId: 'owned-survivor',
      message: 'Cleanup unconfirmed',
    })
    render(
      <>
        <MailShell />
        {scope === 'account' && <ConnectionsSection />}
      </>,
    )
    await screen.findByRole('list', { name: 'Inbox' })
    await user.click(screen.getByRole('button', { name: 'Catch me up' }))
    await findToast('Cleanup unconfirmed')
    await chooseFromCatchUp(user, 'Stop surviving session')
    await expectCatchUpItem(user, 'Confirming stop…', true)
    if (scope === 'vault') {
      getDefaultStore().set(activeRemoteAtom, 'syv-ai/other')
      await vaultWorkflow(getDefaultStore()).open('syv-ai/other')
      await waitFor(expectCatchUpFree)
      await user.click(screen.getByRole('button', { name: 'Catch me up' }))
      await waitFor(expectCatchUpLocked)
      await expectCatchUpItem(user, 'Stop surviving session', false)
      getDefaultStore().set(activeRemoteAtom, 'syv-ai/vault')
      await vaultWorkflow(getDefaultStore()).open('syv-ai/vault')
      await waitFor(expectCatchUpLocked)
      await expectCatchUpItem(user, 'Confirming stop…', true)
    } else {
      await user.click(await screen.findByRole('button', { name: 'Disconnect this vault' }))
      await screen.findByRole('button', { name: 'Connect' })
      await expectCatchUpItem(user, 'Confirming stop…', true)
    }
    await act(async () => finish({ ok: true }))
    expectCatchUpLocked()
    await expectCatchUpItem(user, 'Stop surviving session', false)
    expect(getDefaultStore().get(mailCatchUpByVaultAtom).get('syv-ai/vault')?.kind).toBe(
      'uncertain',
    )
    if (scope === 'vault')
      expect(getDefaultStore().get(mailCatchUpByVaultAtom).get('syv-ai/other')?.kind).toBe(
        'uncertain',
      )
  },
)

test('an unknown native session id remains blocked without speculative stop or launch retry', async () => {
  const user = userEvent.setup()
  agentStartMock.mockResolvedValueOnce({
    ok: false,
    cleanupUnconfirmed: true,
    message: 'Native ownership unknown; identify the run in Claude Code before stopping it.',
  })
  const first = render(<MailShell />)
  await screen.findByRole('list', { name: 'Inbox' })
  await user.click(screen.getByRole('button', { name: 'Catch me up' }))
  await findToast('identify the run in Claude Code')
  first.unmount()
  render(<MailShell />)
  expect(await screen.findByRole('button', { name: 'Catch me up' })).toBeDisabled()
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Stop surviving session' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Open surviving session' })).toBeNull()
  expect(agentStopMock).not.toHaveBeenCalled()
  expect(agentStartMock).toHaveBeenCalledTimes(1)
})

test('mail waits for public vault opening before requesting mail or offering actions', async () => {
  let finishOpen!: (snapshot: ReturnType<typeof emptyVaultSnapshot>) => void
  openVaultMock.mockReturnValueOnce(new Promise((resolve) => (finishOpen = resolve)))
  let opening!: Promise<boolean>
  await act(async () => {
    opening = vaultWorkflow(getDefaultStore()).open('syv-ai/vault')
  })
  render(<MailShell />)
  expect(screen.getByRole('status', { name: 'Loading Google account' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Compose new email' })).toBeNull()
  expect(searchMock).not.toHaveBeenCalled()
  expect(statusMock).not.toHaveBeenCalled()
  await act(async () => {
    finishOpen(emptyVaultSnapshot())
    await opening
  })
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: 'Compose new email' }))
  const subject = await screen.findByRole('textbox', { name: 'Subject' })
  await user.type(subject, 'Account-backed draft')
  expect(subject).toHaveValue('Account-backed draft')
  expect(searchMock).toHaveBeenCalledTimes(1)
})

test('a failed known-account refresh retains the mounted editable draft', async () => {
  const user = userEvent.setup()
  render(<MailShell />)
  await user.click(await screen.findByRole('button', { name: 'Compose new email' }))
  const subject = await screen.findByRole('textbox', { name: 'Subject' })
  await user.type(subject, 'Keep this draft')
  statusMock.mockClear().mockRejectedValue(new Error('offline'))
  act(() => getDefaultStore().set(refreshGoogleAtom))
  await waitFor(() => expect(statusMock).toHaveBeenCalledTimes(3), { timeout: 3000 })
  expect(screen.getByRole('textbox', { name: 'Subject' })).toBe(subject)
  await user.type(subject, ' and edit it')
  expect(subject).toHaveValue('Keep this draft and edit it')
  expect(screen.queryByRole('status', { name: 'Loading Google account' })).toBeNull()
})

test('pending mail details retain personal labels and the row while invitation metadata resolves', async () => {
  const pending = deferred<ThreadSummary[]>()
  mailLabelsMock.mockImplementation(({ ids }: { ids: string[] }) =>
    Object.fromEntries(ids.map((id) => [id, { labels: ['subscriptions'], revision: 1 }])),
  )
  searchMock.mockResolvedValue(page([summary({ detailsPending: true, labels: [] })]))
  listDetailsMock.mockReturnValue(pending.promise)
  render(<MailShell />)
  const inbox = within(await screen.findByRole('list', { name: 'Inbox' }))
  const subject = inbox.getByText('Q2 budget', { selector: 'p' })
  expect(await inbox.findByText('Subscriptions')).toBeVisible()
  expect(inbox.queryByRole('img', { name: 'Meeting invite' })).not.toBeInTheDocument()
  await act(async () => pending.resolve([summary({ hasInvite: true, labels: ['Finance'] })]))
  expect(await inbox.findByRole('img', { name: 'Meeting invite' })).toBeVisible()
  expect(inbox.queryByText('Finance')).not.toBeInTheDocument()
  expect(inbox.getByText('Q2 budget', { selector: 'p' })).toBe(subject)
  expect(inbox.getByRole('img', { name: 'Unread' })).toBeInTheDocument()
  expect(inbox.getByText('Subscriptions')).toBeVisible()
})

test('single-column Mail replaces the overview with a reader and remembers the layout', async () => {
  const user = userEvent.setup()
  render(<MailShell />)
  const list = await screen.findByRole('list', { name: 'Inbox' })
  expect(screen.queryByRole('button', { name: 'Back to mail list' })).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Use single-column mail layout' }))
  expect(window.localStorage.getItem('holi.mail.single-column')).toBe('true')
  await user.click(within(list).getByRole('listitem'))
  expect(await screen.findByRole('button', { name: 'Back to mail list' })).toBeInTheDocument()
  expect(screen.queryByRole('list', { name: 'Inbox' })).toBeNull()
  await user.click(screen.getByRole('button', { name: 'Back to mail list' }))
  expect(await screen.findByRole('list', { name: 'Inbox' })).toBe(list)
  expect(list).toBeVisible()
})

test(
  'single-column navigation visits read conversations, restores focus and retains scroll',
  { retry: 2 },
  async () => {
    const user = userEvent.setup()
    localStorage.setItem('holi.mail.single-column', 'true')
    searchMock.mockResolvedValue(
      page([summary(), summary({ id: 't2', subject: 'Already read plan', unread: false })]),
    )
    threadMock.mockImplementation(async ({ id }: { id: string }) => ({
      ...thread,
      id,
      subject: id === 't1' ? 'Q2 budget' : 'Already read plan',
    }))
    render(<MailShell />)
    const list = await screen.findByRole('list', { name: 'Inbox' })
    const viewport = list.closest<HTMLElement>('[data-slot="scroll-area-viewport"]')!
    viewport.scrollTop = 73
    fireEvent.scroll(viewport)
    const first = within(list).getAllByRole('listitem')[0]!
    first.focus()
    await user.keyboard('{Enter}')
    const back = await screen.findByRole('button', { name: 'Back to mail list' })
    expect(back).toHaveFocus()
    expect(screen.getByRole('button', { name: 'Previous thread' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Next thread' }))
    expect(await screen.findByRole('heading', { name: 'Already read plan' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Next thread' })).toBeDisabled()
    await user.hover(screen.getByRole('button', { name: 'Previous thread' }))
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Previous thread')
    await user.click(back)
    expect(screen.getByRole('list', { name: 'Inbox' })).toBe(list)
    expect(within(list).getAllByRole('listitem')[1]).toHaveFocus()
    expect(viewport.scrollTop).toBe(73)
  },
)

test('Mail reopens its saved layout and can restore split without remounting its list', async () => {
  const user = userEvent.setup()
  const first = render(<MailShell />)
  const list = await screen.findByRole('list', { name: 'Inbox' })
  expect(screen.getByText('Pick a thread to read it')).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Use single-column mail layout' }))
  expect(screen.getByRole('list', { name: 'Inbox' })).toBe(list)
  expect(screen.queryByText('Pick a thread to read it')).not.toBeVisible()
  first.unmount()
  render(<MailShell />)
  const restored = await screen.findByRole('list', { name: 'Inbox' })
  await user.click(screen.getByRole('button', { name: 'Use split mail layout' }))
  expect(screen.getByText('Pick a thread to read it')).toBeVisible()
  expect(screen.getByRole('list', { name: 'Inbox' })).toBe(restored)
  expect(localStorage.getItem('holi.mail.single-column')).toBe('false')
})

test('reply actions expose identifying tooltips on hover and keyboard focus', async () => {
  const user = userEvent.setup()
  render(<MailShell />)
  await user.click(await screen.findByText('Q2 budget', { selector: 'p' }))
  const reply = await screen.findByRole('button', { name: 'Reply' })
  await user.hover(reply)
  expect(await screen.findByRole('tooltip', { name: 'Reply' })).toBeVisible()
  await user.unhover(reply)
  const replyAll = screen.getByRole('button', { name: 'Reply all' })
  act(() => replyAll.focus())
  expect(await screen.findByRole('tooltip', { name: 'Reply all' })).toBeVisible()
})

test('sender-only Reply excludes other participants while Reply all includes them', async () => {
  threadMock.mockResolvedValue({
    ...thread,
    messages: thread.messages.map((message) => ({
      ...message,
      to: [...message.to, { name: 'Grace Hopper', email: 'grace@example.com' }],
    })),
  })
  const user = userEvent.setup()
  render(<MailShell />)
  await user.click(await screen.findByText('Q2 budget', { selector: 'p' }))
  await user.click(await screen.findByRole('button', { name: 'Reply' }))
  await screen.findByRole('textbox', { name: 'Message' })
  const composer = () => within(screen.getByRole('region', { name: 'Compose mail' }))
  expect(composer().getByText('Jane Doe')).toBeVisible()
  expect(composer().queryByText('Grace Hopper')).toBeNull()
  expect(composer().queryByText('Ada')).toBeNull()
  await user.click(screen.getByRole('button', { name: 'Reply all' }))
  await waitFor(() => expect(composer().getByText('Grace Hopper')).toBeVisible())
  expect(composer().getByText('Jane Doe')).toBeVisible()
})

test('reply Send lives in the thread toolbar and disables while sending', async () => {
  const user = userEvent.setup()
  let finishSend!: (value: { id: string }) => void
  sendMock.mockReturnValue(new Promise((resolve) => (finishSend = resolve)))
  render(<MailShell />)
  await user.click(await screen.findByText('Q2 budget', { selector: 'p' }))
  await user.click(await screen.findByRole('button', { name: 'Reply all' }))
  const toolbar = screen.getByRole('toolbar', { name: 'Thread actions' })
  const send = within(toolbar).getByRole('button', { name: 'Send' })
  expect(send).toBeVisible()
  expect(toolbar).toContainElement(send)
  await user.click(send)
  expect(send).toBeDisabled()
  await act(async () => finishSend({ id: 'sent' }))
  await waitFor(() => expect(screen.queryByRole('region', { name: 'Compose mail' })).toBeNull())
  expect(sendMock).toHaveBeenCalledTimes(1)
})

test('header Send asks in a dialog before sending a reply without a subject', async () => {
  const user = userEvent.setup()
  render(<MailShell />)
  await user.click(await screen.findByText('Q2 budget', { selector: 'p' }))
  await user.click(await screen.findByRole('button', { name: 'Reply' }))
  await user.clear(screen.getByRole('textbox', { name: 'Subject' }))
  const toolbar = screen.getByRole('toolbar', { name: 'Thread actions' })
  await user.click(within(toolbar).getByRole('button', { name: 'Send' }))
  const confirmation = await screen.findByRole('alertdialog', { name: 'Send without a subject?' })
  expect(sendMock).not.toHaveBeenCalled()
  await user.click(within(confirmation).getByRole('button', { name: 'Go back' }))
  expect(screen.getByRole('region', { name: 'Compose mail' })).toBeVisible()
  expect(sendMock).not.toHaveBeenCalled()
  await user.click(within(toolbar).getByRole('button', { name: 'Send' }))
  await user.click(screen.getByRole('button', { name: 'Send anyway' }))
  await waitFor(() => expect(sendMock).toHaveBeenCalledTimes(1))
  expect(sendMock.mock.calls[0]?.[0]).toMatchObject({ mail: { subject: '' } })
})

test('reply all opens the focused composer before the thread messages', async () => {
  const user = userEvent.setup()
  render(<MailShell />)
  await user.click(await screen.findByText('Q2 budget', { selector: 'p' }))
  await user.click(await screen.findByRole('button', { name: 'Reply all' }))
  const editor = await screen.findByRole('textbox', { name: 'Message' })
  expect(editor).toHaveFocus()
  expect(editor.compareDocumentPosition(screen.getAllByRole('article')[0]!)).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  )
})

test('switching layout keeps the editable reply and Back refuses a failed draft save', async () => {
  const user = userEvent.setup()
  saveDraftMock.mockRejectedValue(new Error('offline'))
  render(<MailShell />)
  await user.click(await screen.findByText('Q2 budget', { selector: 'p' }))
  await user.click(await screen.findByRole('button', { name: 'Reply all' }))
  const editor = await screen.findByRole('textbox', { name: 'Message' })
  await user.type(editor, 'Keep these reply words')
  await user.click(screen.getByRole('button', { name: 'Use single-column mail layout' }))
  expect(screen.getByRole('textbox', { name: 'Message' })).toBe(editor)
  expect(editor).toHaveTextContent('Keep these reply words')
  await user.click(screen.getByRole('button', { name: 'Back to mail list' }))
  await waitFor(() => expect(screen.getByTestId('save-state')).toHaveTextContent('Not saved'))
  expect(screen.getByRole('textbox', { name: 'Message' })).toBe(editor)
  expect(editor).toHaveTextContent('Keep these reply words')
  expect(screen.queryByRole('list', { name: 'Inbox' })).toBeNull()
})
