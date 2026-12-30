import { activeRemoteAtom, snapshotAtom } from '@/plugin-api'
import { emptyVaultSnapshot, parseTaskFile, serializeTaskFile, TASKS_CLAIM } from '@holi/shared'
import { documentActionsHost } from '@/test/document-actions-host'
import userEvent from '@testing-library/user-event'
import { Provider, createStore } from 'jotai'
import { expect, test, vi } from 'vitest'
import { render, screen, waitFor } from '@/test/render'
import { communicationsRenderer } from '../renderer'
import { execute, communications } from '../renderer/service-cap'

vi.mock('../renderer/service-cap', () => ({
  execute: vi.fn(),
  communications: { list: vi.fn(), selections: vi.fn(), select: vi.fn() },
}))

test('removes unavailable apps and ignores discovery completing after vault teardown', async () => {
  const store = createStore()
  const plugin = communicationsRenderer([])
  const remote = 'owner/vault'
  const apps = () => store.get(plugin.sidebarApps).map((app) => app.id)
  vi.mocked(communications.list).mockResolvedValueOnce([
    { kind: 'mail', account: 'one', provider: 'limited', operations: ['messages', 'threads'] },
  ])
  vi.mocked(communications.selections).mockResolvedValueOnce({})
  vi.mocked(communications.select).mockImplementation(async (_remote, input) => ({
    [input.kind]: input.selection,
  }))
  const stop = plugin.vault(remote, store)
  await waitFor(() => expect(apps()).toEqual(['mail']))
  vi.mocked(communications.list).mockResolvedValueOnce([])
  vi.mocked(communications.selections).mockResolvedValueOnce({})
  plugin.events['services-changed']({ remote, payload: null }, store)
  await waitFor(() => expect(apps()).toEqual([]))
  vi.mocked(communications.list).mockResolvedValueOnce([
    { kind: 'calendar', account: 'two', provider: 'limited', operations: ['events', 'calendars'] },
  ])
  vi.mocked(communications.selections).mockResolvedValueOnce({})
  plugin.events['services-changed']({ remote, payload: null }, store)
  await Promise.resolve()
  stop()
  await Promise.resolve()
  expect(apps()).toEqual([])
})

test('mail uses only the explicitly selected independent contacts account', async () => {
  const store = createStore()
  const remote = 'owner/vault'
  store.set(activeRemoteAtom, remote)
  const plugin = communicationsRenderer([])
  vi.mocked(communications.list).mockResolvedValueOnce([
    {
      kind: 'mail',
      account: 'mail@example.com',
      provider: 'jmap',
      operations: ['messages', 'threads', 'createDraft'],
    },
    {
      kind: 'contacts',
      account: 'opaque-id',
      label: 'CardDAV — ada · contacts.example.com',
      provider: 'carddav',
      operations: ['addressBooks', 'contacts'],
    },
  ])
  vi.mocked(communications.selections).mockResolvedValueOnce({
    mail: { provider: 'jmap', account: 'mail@example.com' },
  })
  vi.mocked(execute).mockImplementation(async (_remote, _service, operation) =>
    operation === 'addressBooks'
      ? ['book']
      : {
          items: [{ name: 'Zoë', addresses: [{ name: 'Zoë', address: 'zoe@example.com' }] }],
          nextCursor: null,
        },
  )
  const stop = plugin.vault(remote, store)
  await waitFor(() => expect(store.get(plugin.sidebarApps)).toHaveLength(1))
  const app = store.get(plugin.sidebarApps)[0]!
  const view = render(
    <Provider store={store}>
      <app.render />
    </Provider>,
  )
  const user = userEvent.setup()
  expect(screen.getByRole('button', { name: 'Choose contacts account' })).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Choose contacts account' }))
  expect(await screen.findByText('CardDAV — ada · contacts.example.com')).toBeInTheDocument()
  view.unmount()
  stop()
})

test('a linked thread with a colliding id opens in the source account only', async () => {
  const store = createStore()
  const remote = 'owner/vault'
  store.set(activeRemoteAtom, remote)
  const task = parseTaskFile(
    serializeTaskFile({
      status: 'todo',
      tags: [],
      assignees: [],
      description: 'Check',
      source: {
        kind: 'mail-thread',
        id: 'shared',
        provider: 'limited',
        vault: remote,
        account: 'two',
      },
    }),
    'task.check.md',
  )
  store.set(snapshotAtom, {
    ...emptyVaultSnapshot(),
    claimed: { [TASKS_CLAIM]: { items: [task], broken: [] } },
  })
  const plugin = communicationsRenderer([])
  vi.mocked(communications.list).mockResolvedValueOnce(
    ['one', 'two'].map((account) => ({
      kind: 'mail',
      account,
      provider: 'limited',
      operations: ['messages', 'threads'],
    })),
  )
  vi.mocked(communications.selections).mockResolvedValueOnce({})
  vi.mocked(execute).mockImplementation(async (_remote, service, op) =>
    op === 'messages'
      ? [
          {
            id: 'm',
            subject: 'Follow up',
            from: { address: 'test@example.com' },
            attachments: [],
            bodyText: 'Message in ' + service.account,
          },
        ]
      : { items: [], nextCursor: null },
  )
  const stop = plugin.vault(remote, store)
  await waitFor(() => expect(store.get(plugin.sidebarApps)).toHaveLength(1))
  const { Workspace } = documentActionsHost(
    store,
    plugin,
    task.path,
    store.get(plugin.sidebarApps)[0]!,
  )
  const user = userEvent.setup()
  const view = render(
    <Provider store={store}>
      <Workspace />
    </Provider>,
  )
  await user.click(screen.getByRole('button', { name: 'Document actions' }))
  await user.click(await screen.findByText('Open source'))
  expect(await screen.findByText('Message in two')).toBeInTheDocument()
  expect(screen.queryByText('Message in one')).toBeNull()
  view.unmount()
  stop()
})

test('settings remember a second mailbox without switching to the first when it disappears', async () => {
  const remote = 'owner/home'
  const store = createStore()
  store.set(activeRemoteAtom, remote)
  const user = userEvent.setup()
  const plugin = communicationsRenderer([])
  const mail = ['ada', 'bea'].map((account) => ({
    kind: 'mail' as const,
    provider: 'proton',
    account,
    bindingId: account + '-binding',
    label: account + '@example.org',
    operations: ['messages', 'threads', 'createDraft'] as const,
  }))
  let available = mail
  let saved: Awaited<ReturnType<typeof communications.selections>> = {
    mail: { provider: 'proton', account: 'ada', bindingId: 'ada-binding' },
  }
  vi.mocked(communications.list).mockImplementation(async () => available)
  vi.mocked(communications.selections).mockImplementation(async () => saved)
  vi.mocked(communications.select).mockImplementation(
    async (_remote, input) => (saved = { ...saved, [input.kind]: input.selection }),
  )
  vi.mocked(execute).mockResolvedValue({ items: [], nextCursor: null })
  let stop = plugin.vault(remote, store)
  await waitFor(() => expect(store.get(plugin.sidebarApps)).toHaveLength(1))
  const Settings = plugin.settingsSections[0]!.Component
  const App = store.get(plugin.sidebarApps)[0]!.render
  const view = render(
    <Provider store={store}>
      <Settings remote={remote} />
      <App />
    </Provider>,
  )
  const picker = () => screen.getByRole('combobox', { name: 'Mail' })
  await user.click(picker())
  await user.click(await screen.findByRole('option', { name: /bea@example/ }))
  await waitFor(() => expect(picker()).toHaveTextContent('bea@example.org'))
  view.unmount()
  stop()
  available = mail.slice(0, 1)
  stop = plugin.vault(remote, store)
  await waitFor(() => expect(store.get(plugin.sidebarApps)).toHaveLength(1))
  const restarted = render(
    <Provider store={store}>
      <Settings remote={remote} />
      <App />
    </Provider>,
  )
  expect(picker()).toHaveTextContent(/Unavailable/)
  expect(screen.queryByRole('button', { name: 'Compose' })).toBeNull()
  restarted.unmount()
  stop()
})
