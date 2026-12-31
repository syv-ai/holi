import { act, fireEvent, render, screen, waitFor, within } from '@/test/render'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createStore, getDefaultStore, Provider, useAtomValue } from 'jotai'
import { emptyVaultSnapshot } from '@holi/shared'
import { Input } from '@/components/ui/input'
import { installedPluginsAtom } from '@/state/plugins'
import { shellWorkspaceAtom } from '@/state/shell-tabs'
import { closeTab, emptyWorkspace, focusedView, openTab } from '@/state/shell-workspace'
import { tabKey } from '@/state/tab-descriptor'
import { openVaultAtom, snapshotAtom } from '@/state/vaults'
import { TabView } from '@/features/shell/tab-view'
import { useRetainedSurfaces } from '@/features/shell/retained-surfaces'
// eslint-disable-next-line no-restricted-imports
import { googleRenderer } from '../../../../../plugins/google/renderer/index'
import { activeRemoteAtom } from '@/plugin-api'
// eslint-disable-next-line no-restricted-imports
import { refreshGoogleAtom } from '../../../../../plugins/google/renderer/account'
import { settingsSectionAtom } from '@/state/settings-section'
// eslint-disable-next-line no-restricted-imports
import { ConnectionsSection } from '../../../../../plugins/google/renderer/connections-section'
// eslint-disable-next-line no-restricted-imports
import { openTarget } from '../../../../../plugins/apps/renderer/bridge-host'

const searchMock = vi.fn()
const threadMock = vi.fn()
const draftsMock = vi.fn()
const markReadMock = vi.fn()
const starMock = vi.fn()
const archiveMock = vi.fn()
const trashMock = vi.fn()
const saveDraftMock = vi.fn()
const saveDraftAccounts: string[] = []
const disconnectMock = vi.fn()
const toastMock = Object.assign(
  vi.fn<(...args: unknown[]) => string>(() => 'toast-id'),
  { dismiss: vi.fn() },
)
const openExternal = vi.fn()

let currentAccount: string | null = 'a'
let ownedAccounts = new Set(['a'])
const google: Record<string, (params: unknown) => unknown> = {
  status: () => ({
    account:
      currentAccount === null
        ? null
        : {
            email: currentAccount === 'a' ? 'ada@syv.ai' : 'ada@home.test',
            sub: currentAccount,
          },
    missingScopes: [],
    currentSub: currentAccount,
    defaultSub: currentAccount,
    accounts: [...ownedAccounts].map((sub) => ({
      email: sub === 'a' ? 'ada@syv.ai' : 'ada@home.test',
      sub,
      missingScopes: [],
    })),
    needsReconnect: false,
  }),
  validateNotificationBinding: (p) => {
    const target = p as { expectedAccountSub: string; expectedBindingRevision: string }
    if (
      !ownedAccounts.has(target.expectedAccountSub) ||
      target.expectedBindingRevision !== 'retention-binding-1'
    )
      throw new Error('Google account binding changed')
  },
  client: () => ({ id: 'fixture.apps.googleusercontent.com', source: 'own' }),
  mailMarkerPreferences: () => ({ enabledOrder: ['yellow-star'] }),
  mailLabelPreferences: (p) => {
    const expectedAccountSub = (p as { expectedAccountSub: string }).expectedAccountSub
    if (!ownedAccounts.has(expectedAccountSub)) throw new Error('Google account changed')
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
    if (!ownedAccounts.has(target.expectedAccountSub)) throw new Error('Google account changed')
    return Object.fromEntries(target.ids.map((id) => [id, { labels: [], revision: 0 }]))
  },
  disconnectVault: async (p) => {
    const sub = (p as { sub: string }).sub
    const result = await disconnectMock(sub)
    if (result?.ok !== false) {
      ownedAccounts.delete(sub)
      if (currentAccount === sub) currentAccount = null
    }
    return result
  },
  useAccount: (p) => {
    const sub = (p as { sub: string }).sub
    if (!ownedAccounts.has(sub)) return { ok: false }
    currentAccount = sub
    return { ok: true }
  },
  search: (p) => searchMock(p),
  thread: (p) => threadMock(p),
  drafts: () => draftsMock(),
  mailCounts: () => ({ unread: 2, total: 40 }),
  categoryCounts: () => ({}),
  contacts: () => [],
  sendAs: () => ['ada@syv.ai'],
  meeting: () => null,
  'mark-read': (p) => markReadMock(p),
  star: (p) => starMock(p),
  archive: (p) => archiveMock(p),
  trash: (p) => trashMock(p),
  saveDraft: (p) => {
    if (currentAccount === null) throw new Error('No connected account')
    saveDraftAccounts.push(currentAccount)
    return saveDraftMock(p)
  },
  imageSenders: () => [],
  allowImagesFrom: () => ({ ok: true }),
  forgetImageSenders: () => ({ ok: true }),
}

vi.mock('sonner', async (original) => ({
  ...(await original<typeof import('sonner')>()),
  toast: Object.assign((...args: unknown[]) => toastMock(...args), {
    dismiss: (...args: unknown[]) => toastMock.dismiss(...args),
    error: (...args: unknown[]) => toastMock(...args),
    warning: (...args: unknown[]) => toastMock(...args),
  }),
}))

vi.mock('@/lib/trpc', () => ({
  trpc: {
    vaults: { open: { mutate: async () => emptyVaultSnapshot() } },
    cap: {
      run: {
        mutate: async ({ name, paramsJson }: { name: string; paramsJson?: string }) => {
          const params = paramsJson === undefined ? undefined : JSON.parse(paramsJson)
          const verb = google[name.replace(/^google\./, '')]
          if (verb === undefined) throw new Error(`unexpected ${name}`)
          return verb(params)
        },
      },
    },
  },
}))

function summary(overrides: Record<string, unknown> = {}) {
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
    ...overrides,
  }
}

function page(threads: unknown[], nextPageToken: string | null = null) {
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
      cc: [{ name: 'Lin Chen', email: 'lin@example.com' }],
      bcc: [],
      date: '2026-08-04T09:00:00.000Z',
      body: 'Earlier note',
      html: null,
      attachments: [],
    },
    {
      id: 'm2',
      from: { name: 'Jane Doe', email: 'jane@example.com' },
      to: [{ name: 'Ada', email: 'ada@syv.ai' }],
      cc: [{ name: 'Lin Chen', email: 'lin@example.com' }],
      bcc: [],
      date: '2026-08-04T10:00:00.000Z',
      body: 'See the sheet',
      html: '<p>See the <b>sheet</b></p><script>alert(1)</script>',
      attachments: [{ filename: 'q2.xlsx', mimeType: 'application/vnd.ms-excel', size: 20480 }],
    },
  ],
}

beforeEach(async () => {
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
  currentAccount = 'a'
  ownedAccounts = new Set(['a'])
  searchMock
    .mockReset()
    .mockImplementation(({ expectedAccountSub }: { expectedAccountSub: string }) =>
      Promise.resolve(
        page([
          summary({ subject: expectedAccountSub === 'b' ? 'Second account mail' : 'Q2 budget' }),
        ]),
      ),
    )
  threadMock.mockReset().mockImplementation(({ id }: { id: string }) =>
    Promise.resolve({
      ...thread,
      id,
      subject: id === 't2' ? 'Second thread' : thread.subject,
    }),
  )
  draftsMock.mockReset().mockResolvedValue([])
  markReadMock.mockReset().mockResolvedValue({ ok: true })
  starMock.mockReset().mockResolvedValue({ ok: true })
  archiveMock.mockReset().mockResolvedValue({ ok: true })
  trashMock.mockReset().mockResolvedValue({ ok: true })
  saveDraftMock.mockReset().mockResolvedValue({ id: 'draft-1' })
  saveDraftAccounts.length = 0
  disconnectMock.mockReset().mockImplementation(() => ({ ok: true }))
  toastMock.mockReset()
  openExternal.mockReset()
  getDefaultStore().set(activeRemoteAtom, 'syv-ai/vault')
  await getDefaultStore().set(openVaultAtom, 'syv-ai/vault')
  // @ts-expect-error: the preload bridge is not typed onto window in tests.
  window.holi = { openExternal }
})
afterEach(() => {
  // @ts-expect-error: as above.
  delete window.holi
  vi.restoreAllMocks()
})

const mailKey = tabKey({ kind: 'app', id: 'mail' })
const otherKey = tabKey({ kind: 'app', id: 'other' })
const sessionKey = tabKey({ kind: 'session', owner: 'agent', id: 'session-one' })
const codeKey = 'scratch.ts'
const noop = () => undefined

function MailTabs() {
  const workspace = useAtomValue(shellWorkspaceAtom)
  const key = focusedView(workspace)
  const retained = useRetainedSurfaces(
    key === null ? [] : [key],
    (tab, visible) =>
      tab === sessionKey ? (
        <Input aria-label="Retained agent terminal" data-visible={String(visible)} />
      ) : tab === codeKey ? (
        <Input aria-label="Retained code-file state" defaultValue="initial code" />
      ) : (
        <TabView
          tab={tab}
          visible={visible}
          focused={tab === key}
          settingsNavInSidebar={false}
          onOpen={noop}
          onOpenBeside={noop}
          onMoved={noop}
          onNewDocument={noop}
          onOpenSearch={noop}
        />
      ),
    (tab) => tab === sessionKey || tab === codeKey,
  )
  return (
    <div>
      {retained.content}
      {key !== null && retained.slot(key)}
    </div>
  )
}

async function mountMailTabs(showMail = true) {
  const store = createStore()
  store.set(activeRemoteAtom, 'syv-ai/vault')
  await store.set(openVaultAtom, 'syv-ai/vault')
  store.set(snapshotAtom, emptyVaultSnapshot())
  store.set(installedPluginsAtom, [
    {
      ...googleRenderer,
      sidebarApps: [
        ...googleRenderer.sidebarApps!,
        {
          id: 'other',
          label: 'Other',
          icon: () => null,
          order: 100,
          keepMounted: true,
          render: ({ visible, focused }) => (
            <Input
              aria-label="Other app state"
              defaultValue="initial"
              data-visible={String(visible)}
              data-focused={String(focused)}
            />
          ),
        },
      ],
    },
  ])
  const workspace = openTab(
    openTab(openTab(openTab(emptyWorkspace(), otherKey), codeKey), sessionKey),
    mailKey,
  )
  store.set(shellWorkspaceAtom, showMail ? workspace : openTab(workspace, otherKey))
  render(
    <Provider store={store}>
      <MailTabs />
    </Provider>,
  )
  return {
    store,
    show: (key: string) => act(() => store.set(shellWorkspaceAtom, (ws) => openTab(ws, key))),
  }
}

function removeApp(store: ReturnType<typeof createStore>, id: string) {
  act(() =>
    store.set(installedPluginsAtom, (plugins) =>
      plugins.map((plugin) => ({
        ...plugin,
        sidebarApps:
          plugin.sidebarApps === undefined
            ? []
            : ('read' in plugin.sidebarApps
                ? store.get(plugin.sidebarApps)
                : plugin.sidebarApps
              ).filter((app) => app.id !== id),
      })),
    ),
  )
}

test('retained ordinary app views receive display and focus lifecycle updates', async () => {
  const { show } = await mountMailTabs(false)
  const other = await screen.findByRole('textbox', { name: 'Other app state' })
  expect(other).toHaveAttribute('data-visible', 'true')
  expect(other).toHaveAttribute('data-focused', 'true')
  fireEvent.change(other, { target: { value: 'unsaved app state' } })

  show(mailKey)
  await screen.findByRole('list', { name: 'Inbox' })
  expect(other).toHaveAttribute('data-visible', 'false')
  expect(other).toHaveAttribute('data-focused', 'false')

  show(otherKey)
  expect(await screen.findByRole('textbox', { name: 'Other app state' })).toBe(other)
  expect(other).toHaveValue('unsaved app state')
  expect(other).toHaveAttribute('data-visible', 'true')
  expect(other).toHaveAttribute('data-focused', 'true')
})

test('Mail, session and code-file hosts retain and dispose independently', async () => {
  let deliverThread!: (value: typeof thread) => void
  threadMock.mockReturnValueOnce(
    new Promise<typeof thread>((resolve) => {
      deliverThread = resolve
    }),
  )
  const { store, show } = await mountMailTabs()
  const list = await screen.findByRole('list', { name: 'Inbox' })
  fireEvent.click(within(list).getByText('Q2 budget'))
  await screen.findByRole('heading', { name: 'Q2 budget' })
  deliverThread(thread)
  const frame = await screen.findByLabelText<HTMLIFrameElement>('Message from Jane Doe')
  show(sessionKey)
  const terminal = await screen.findByRole('textbox', { name: 'Retained agent terminal' })
  expect(list.isConnected).toBe(true)
  expect(frame.isConnected).toBe(true)
  expect(terminal.isConnected).toBe(true)
  expect(list.closest('[inert]')).not.toBeNull()

  show(codeKey)
  const code = await screen.findByRole('textbox', { name: 'Retained code-file state' })
  fireEvent.change(code, { target: { value: 'edited code' } })
  expect(list.isConnected).toBe(true)
  expect(terminal.isConnected).toBe(true)
  expect(terminal).toHaveAttribute('data-visible', 'false')

  show(mailKey)
  expect(await screen.findByRole('list', { name: 'Inbox' })).toBe(list)
  expect(document.querySelector('iframe')).toBe(frame)
  expect(terminal.isConnected).toBe(true)
  expect(terminal).toHaveAttribute('data-visible', 'false')
  expect(list.closest('[inert]')).toBeNull()
  expect(screen.getByRole('heading', { name: 'Q2 budget' })).toBeInTheDocument()
  show(codeKey)
  expect(screen.getByRole('textbox', { name: 'Retained code-file state' })).toBe(code)
  expect(code).toHaveValue('edited code')

  removeApp(store, 'mail')
  expect(frame.isConnected).toBe(false)
  expect(terminal.isConnected).toBe(true)
  expect(code.isConnected).toBe(true)
  act(() => store.set(shellWorkspaceAtom, (ws) => closeTab(ws, sessionKey)))
  expect(terminal.isConnected).toBe(false)
  expect(code.isConnected).toBe(true)
  act(() => store.set(shellWorkspaceAtom, (ws) => closeTab(ws, codeKey)))
  expect(code.isConnected).toBe(false)
})

test('a vault app opens mail by name into retained Mail and back', async () => {
  const { store, show } = await mountMailTabs(false)
  await screen.findByRole('textbox', { name: 'Other app state' })

  act(() => {
    expect(openTarget(store, { target: 'mail' })).toEqual({ ok: true })
  })
  const list = await screen.findByRole('list', { name: 'Inbox' })
  await userEvent.click(within(list).getByText('Q2 budget'))
  expect(await screen.findByRole('heading', { name: 'Q2 budget' })).toBeInTheDocument()

  show(otherKey)
  const foreground = await screen.findByRole('textbox', { name: 'Other app state' })
  expect(screen.queryByRole('heading', { name: 'Q2 budget' })).toBeNull()
  show(mailKey)
  expect(await screen.findByRole('heading', { name: 'Q2 budget' })).toBeInTheDocument()

  removeApp(store, 'mail')
  await waitFor(() => expect(screen.queryByRole('list', { name: 'Inbox' })).toBeNull())
  expect(foreground).toBeInTheDocument()
})

test('shell switch and back retains Mail selection and scroll while checking for new mail', async () => {
  const { show } = await mountMailTabs()
  const list = await screen.findByRole('list', { name: 'Inbox' })
  fireEvent.click(within(list).getByText('Q2 budget'))
  await screen.findByRole('heading', { name: 'Q2 budget' })
  const frame = await screen.findByLabelText<HTMLIFrameElement>('Message from Jane Doe')
  const listScroller = list.closest('[data-slot="scroll-area-viewport"]') as HTMLElement
  const readerScroller = frame.closest('.overflow-y-auto') as HTMLElement
  expect(frame).not.toBeNull()
  expect(listScroller).not.toBeNull()
  expect(readerScroller).not.toBeNull()
  listScroller.scrollTop = 180
  readerScroller.scrollTop = 275
  const threadCalls = threadMock.mock.calls.length

  show(otherKey)
  await screen.findByRole('textbox', { name: 'Other app state' })
  expect(list.isConnected).toBe(true)
  expect(frame.isConnected).toBe(true)
  expect(list.closest('[inert]')).not.toBeNull()
  expect(screen.queryByRole('heading', { name: 'Q2 budget' })).toBeNull()
  searchMock.mockResolvedValue(
    page([
      summary({ id: 'arrival', subject: 'Arrival after notification' }),
      summary({ unread: false }),
    ]),
  )

  show(mailKey)
  expect(await screen.findByRole('list', { name: 'Inbox' })).toBe(list)
  expect(await within(list).findByText('Arrival after notification')).toBeInTheDocument()
  expect(screen.getByRole('heading', { name: 'Q2 budget' })).toBeInTheDocument()
  expect(document.querySelector('iframe')).toBe(frame)
  expect(listScroller.scrollTop).toBe(180)
  expect(readerScroller.scrollTop).toBe(275)
  expect(threadMock).toHaveBeenCalledTimes(threadCalls)
})

test.each([
  ['mail view', 'Mail view: Inbox'],
  ['personal mail label', 'Personal mail label: All labels'],
  ['account', 'Google account ada@syv.ai'],
] as const)('parked Mail closes its %s menu', async (_name, triggerName) => {
  const user = userEvent.setup()
  if (_name === 'mail view') {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(200)
    vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(340)
  }
  const { show } = await mountMailTabs()
  await screen.findByRole('list', { name: 'Inbox' })
  await user.click(screen.getByRole('button', { name: triggerName }))
  const menu = await screen.findByRole('menu')
  expect(menu).toBeInTheDocument()
  if (_name === 'account') {
    expect(within(menu).getByRole('menuitem', { name: 'Manage connections' })).toBeInTheDocument()
    expect(within(menu).queryByRole('menuitem', { name: 'ada@home.test' })).toBeNull()
  }

  show(otherKey)
  const foreground = await screen.findByRole('textbox', { name: 'Other app state' })
  expect(screen.queryByRole('menu')).toBeNull()
  await user.click(foreground)
  await user.type(foreground, ' typed')
  expect(foreground).toHaveValue('initial typed')

  show(mailKey)
  expect(await screen.findByRole('list', { name: 'Inbox' })).toBeInTheDocument()
  expect(screen.queryByRole('menu')).toBeNull()
})

test('parked Mail hides an open tooltip', async () => {
  const user = userEvent.setup()
  const { show } = await mountMailTabs()
  await screen.findByRole('list', { name: 'Inbox' })
  await user.hover(screen.getByRole('button', { name: 'Refresh mail' }))
  expect(await screen.findByRole('tooltip')).toHaveTextContent('Refresh')

  show(otherKey)
  await screen.findByRole('textbox', { name: 'Other app state' })
  expect(screen.queryByRole('tooltip')).toBeNull()
})

test('parked Mail closes its More actions menu without losing the open thread', async () => {
  const user = userEvent.setup()
  const { show } = await mountMailTabs()
  const list = await screen.findByRole('list', { name: 'Inbox' })
  await user.click(within(list).getByText('Q2 budget'))
  await screen.findByRole('heading', { name: 'Q2 budget' })
  await user.click(screen.getByRole('button', { name: 'More actions' }))
  expect(await screen.findByRole('menu')).toBeInTheDocument()

  show(otherKey)
  expect(screen.queryByRole('menu')).toBeNull()
  const foreground = await screen.findByRole('textbox', { name: 'Other app state' })
  await user.click(foreground)
  await user.type(foreground, ' typed')
  expect(foreground).toHaveValue('initial typed')

  show(mailKey)
  expect(screen.getByRole('heading', { name: 'Q2 budget' })).toBeInTheDocument()
  expect(screen.queryByRole('menu')).toBeNull()
})

test('changing the default account keeps the selected account until an explicit choice', async () => {
  const { store } = await mountMailTabs()
  const list = await screen.findByRole('list', { name: 'Inbox' })
  await userEvent.click(within(list).getByText('Q2 budget'))
  await screen.findByRole('heading', { name: 'Q2 budget' })
  const frame = await screen.findByLabelText<HTMLIFrameElement>('Message from Jane Doe')
  ownedAccounts.add('b')
  currentAccount = 'b'
  act(() => store.set(refreshGoogleAtom))
  expect(await screen.findByRole('list', { name: 'Inbox' })).toHaveTextContent('Q2 budget')
  expect(frame.isConnected).toBe(true)
  expect(screen.getByRole('heading', { name: 'Q2 budget' })).toBeInTheDocument()

  render(
    <Provider store={store}>
      <ConnectionsSection />
    </Provider>,
  )
  const homeAccount = await screen.findByRole('group', { name: 'ada@home.test' })
  await userEvent.click(within(homeAccount).getByRole('button', { name: 'Use account' }))
  await screen.findByText('Second account mail', { selector: 'p' })
  expect(list.isConnected).toBe(false)
  expect(frame.isConnected).toBe(false)
  expect(screen.queryByRole('heading', { name: 'Q2 budget' })).toBeNull()
  expect(screen.getByText('Pick a thread to read it')).toBeInTheDocument()
})

test('a parked Mail keeps its inline reply open', async () => {
  const user = userEvent.setup()
  const { show } = await mountMailTabs()
  const list = await screen.findByRole('list', { name: 'Inbox' })
  await user.click(within(list).getByText('Q2 budget'))
  await screen.findByRole('heading', { name: 'Q2 budget' })
  await user.click(screen.getByRole('button', { name: 'Reply all' }))
  const composer = await screen.findByRole('region', { name: 'Compose mail' })
  const subject = within(composer).getByRole('textbox', { name: 'Subject' })
  await user.clear(subject)
  await user.type(subject, 'Unsent retained reply')

  show(otherKey)
  await screen.findByRole('textbox', { name: 'Other app state' })
  expect(composer.isConnected).toBe(true)
  show(mailKey)
  expect(await screen.findByRole('region', { name: 'Compose mail' })).toBe(composer)
  expect(subject).toHaveValue('Unsent retained reply')
})

test('a pristine inline reply is released when its thread changes and is not restored on return', async () => {
  const user = userEvent.setup()
  searchMock.mockResolvedValue(page([summary(), summary({ id: 't2', subject: 'Second thread' })]))
  await mountMailTabs()
  const list = await screen.findByRole('list', { name: 'Inbox' })
  await user.click(within(list).getByText('Q2 budget'))
  await screen.findByRole('heading', { name: 'Q2 budget' })
  await user.click(screen.getByRole('button', { name: 'Reply all' }))
  await screen.findByRole('region', { name: 'Compose mail' })

  await user.click(within(list).getByText('Second thread'))
  await screen.findByRole('heading', { name: 'Second thread' })
  expect(screen.queryByRole('region', { name: 'Compose mail' })).toBeNull()

  await user.click(within(list).getByText('Q2 budget'))
  await screen.findByRole('heading', { name: 'Q2 budget' })
  expect(screen.queryByRole('region', { name: 'Compose mail' })).toBeNull()
})

test('archiving a thread releases its pristine inline reply guard', async () => {
  const user = userEvent.setup()
  await mountMailTabs()
  const list = await screen.findByRole('list', { name: 'Inbox' })
  await user.click(within(list).getByText('Q2 budget'))
  await screen.findByRole('heading', { name: 'Q2 budget' })
  await user.click(screen.getByRole('button', { name: 'Reply all' }))
  await screen.findByRole('region', { name: 'Compose mail' })

  await user.click(screen.getByRole('button', { name: 'Archive thread' }))
  await screen.findByText('Pick a thread to read it')
  expect(screen.queryByRole('region', { name: 'Compose mail' })).toBeNull()
})

test('a native mail notice focuses Inbox through the retained composer save guard', async () => {
  const user = userEvent.setup()
  const { store, show } = await mountMailTabs()
  await screen.findByRole('list', { name: 'Inbox' })
  await user.click(screen.getByRole('tab', { name: 'Sent' }))
  expect(screen.getByRole('tab', { name: 'Sent' })).toHaveAttribute('aria-selected', 'true')
  await user.click(screen.getByRole('button', { name: 'Compose new email' }))
  const composer = await screen.findByRole('region', { name: 'Compose mail' })
  const subject = within(composer).getByRole('textbox', { name: 'Subject' })
  await user.type(subject, 'unsaved notice draft')
  saveDraftMock.mockRejectedValue(new Error('offline'))

  show(otherKey)
  await screen.findByRole('textbox', { name: 'Other app state' })
  act(() =>
    googleRenderer.events!['open-mail']!(
      {
        remote: 'syv-ai/vault',
        payload: {
          mailbox: 'inbox',
          expectedAccountSub: 'a',
          expectedBindingRevision: 'retention-binding-1',
        },
      },
      store,
    ),
  )

  await waitFor(() => expect(focusedView(store.get(shellWorkspaceAtom))).toBe(mailKey))
  expect(await screen.findByRole('region', { name: 'Compose mail' })).toBe(composer)
  await screen.findByText('Not saved')
  expect(screen.getByRole('tab', { name: 'Sent' })).toHaveAttribute('aria-selected', 'true')
  expect(subject).toHaveValue('unsaved notice draft')

  saveDraftMock.mockResolvedValue({ id: 'draft-1' })
  act(() =>
    googleRenderer.events!['open-mail']!(
      {
        remote: 'syv-ai/vault',
        payload: {
          mailbox: 'inbox',
          expectedAccountSub: 'a',
          expectedBindingRevision: 'retention-binding-1',
        },
      },
      store,
    ),
  )
  await waitFor(() => expect(screen.queryByRole('region', { name: 'Compose mail' })).toBeNull())
  expect(screen.getByRole('tab', { name: 'Inbox' })).toHaveAttribute('aria-selected', 'true')
})

test('Connections preserves a parked reply when flushing fails and disconnects only after it saves', async () => {
  const user = userEvent.setup()
  const { store, show } = await mountMailTabs()

  const list = await screen.findByRole('list', { name: 'Inbox' })
  await user.click(within(list).getByText('Q2 budget'))
  await screen.findByRole('heading', { name: 'Q2 budget' })
  await user.click(screen.getByRole('button', { name: 'Reply all' }))
  const composer = await screen.findByRole('region', { name: 'Compose mail' })
  const subject = within(composer).getByRole('textbox', { name: 'Subject' })
  await user.clear(subject)
  await user.type(subject, 'Private reply text')
  saveDraftMock.mockRejectedValue(new Error('offline'))
  fireEvent.blur(subject)
  await screen.findByText('Not saved')

  await user.click(screen.getByRole('button', { name: 'Google account ada@syv.ai' }))
  await user.click(await screen.findByRole('menuitem', { name: 'Manage connections' }))
  expect(store.get(settingsSectionAtom)).toBe('connections')
  show(otherKey)
  render(
    <Provider store={store}>
      <ConnectionsSection />
    </Provider>,
  )
  const confirmDisconnect = async () => {
    await user.click(await screen.findByRole('button', { name: 'Disconnect ada@syv.ai' }))
    const dialog = within(await screen.findByRole('alertdialog', { name: 'Disconnect Google?' }))
    expect(disconnectMock).not.toHaveBeenCalled()
    await user.click(dialog.getByRole('button', { name: 'Disconnect', exact: true }))
  }
  await confirmDisconnect()
  await screen.findByText(/Could not save your mail draft/)
  expect(disconnectMock).not.toHaveBeenCalled()
  expect(composer.isConnected).toBe(true)
  expect(subject).toHaveValue('Private reply text')
  expect(saveDraftAccounts).not.toContain('b')

  saveDraftMock.mockResolvedValue({ id: 'draft-1' })
  await confirmDisconnect()
  await screen.findByRole('button', { name: 'Connect' })
  await waitFor(() => expect(composer.isConnected).toBe(false))
  expect(disconnectMock).toHaveBeenCalledTimes(1)
  expect(saveDraftAccounts.every((account) => account === 'a')).toBe(true)
})

test('Mail and opted-in destinations mount lazily and retain without workspace entries', async () => {
  const { store, show } = await mountMailTabs(false)
  const other = screen.getByRole('textbox', { name: 'Other app state' })
  fireEvent.change(other, { target: { value: 'temporary' } })
  expect(searchMock).not.toHaveBeenCalled()
  show(mailKey)
  const list = await screen.findByRole('list', { name: 'Inbox' })
  expect(other.isConnected).toBe(true)
  expect(store.get(shellWorkspaceAtom).entries).toEqual([codeKey, sessionKey])
  show(otherKey)
  expect(screen.getByRole('textbox', { name: 'Other app state' })).toBe(other)
  expect(other).toHaveValue('temporary')
  expect(list.closest('[inert]')).not.toBeNull()
})

test('parked Mail is disposed when its plugin is removed or its vault changes', async () => {
  const { store, show } = await mountMailTabs()
  const list = await screen.findByRole('list', { name: 'Inbox' })
  show(otherKey)
  const plugins = store.get(installedPluginsAtom)
  act(() => store.set(installedPluginsAtom, []))
  expect(list.isConnected).toBe(false)
  act(() => store.set(installedPluginsAtom, plugins))
  expect(document.querySelector('[role="list"][aria-label="Inbox"]')).toBeNull()
  show(mailKey)
  const nextList = await screen.findByRole('list', { name: 'Inbox' })
  show(otherKey)
  act(() => store.set(activeRemoteAtom, 'syv-ai/another-vault'))
  expect(nextList.isConnected).toBe(false)
})
