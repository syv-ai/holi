import { activeRemoteAtom, snapshotAtom } from '@/plugin-api'
import { emptyVaultSnapshot, parseTaskFile, serializeTaskFile, TASKS_CLAIM } from '@holi/shared'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Button } from '@/components/ui/button'
import userEvent from '@testing-library/user-event'
import { Provider, createStore } from 'jotai'
import { expect, test, vi } from 'vitest'
import { render, screen, waitFor } from '@/test/render'
import { communicationsRenderer } from '../renderer'
import { execute, communications } from '../renderer/service-cap'

vi.mock('../renderer/service-cap', () => ({ execute: vi.fn(), communications: { list: vi.fn() } }))

test('removes unavailable apps and ignores discovery completing after vault teardown', async () => {
  const store = createStore()
  const plugin = communicationsRenderer([])
  const remote = 'owner/vault'
  const apps = () => store.get(plugin.sidebarApps).map((app) => app.id)
  vi.mocked(communications.list).mockResolvedValueOnce([
    { kind: 'mail', account: 'one', provider: 'limited', operations: ['messages', 'threads'] },
  ])
  const stop = plugin.vault(remote, store)
  await waitFor(() => expect(apps()).toEqual(['mail']))
  vi.mocked(communications.list).mockResolvedValueOnce([])
  plugin.events['services-changed']({ remote, payload: null }, store)
  await waitFor(() => expect(apps()).toEqual([]))
  vi.mocked(communications.list).mockResolvedValueOnce([
    { kind: 'calendar', account: 'two', provider: 'limited', operations: ['events', 'calendars'] },
  ])
  plugin.events['services-changed']({ remote, payload: null }, store)
  stop()
  await Promise.resolve()
  expect(apps()).toEqual([])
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
  const Mail = store.get(plugin.sidebarApps)[0]!.render
  let pending: (() => void) | undefined
  const Action = plugin.documentActions
  const user = userEvent.setup()
  const view = render(
    <Provider store={store}>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button>Actions</Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent onCloseAutoFocus={() => pending?.()}>
          <Action
            path={task.path}
            afterClose={(action) => {
              pending = action
            }}
          />
        </DropdownMenuContent>
      </DropdownMenu>
      <Mail visible />
    </Provider>,
  )
  await user.click(screen.getByText('Actions'))
  await user.click(await screen.findByText('Open source'))
  expect(await screen.findByText('Message in two')).toBeInTheDocument()
  expect(screen.queryByText('Message in one')).toBeNull()
  view.unmount()
  stop()
})
