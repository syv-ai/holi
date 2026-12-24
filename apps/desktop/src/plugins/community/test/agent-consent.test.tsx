import { act, fireEvent, render, screen, within } from '@/test/render'
import { Provider, createStore, useAtomValue, useSetAtom } from 'jotai'
import { expect, test, vi } from 'vitest'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { activeRemoteAtom, closePluginDialogAtom, shownDialogAtom } from '@/plugin-api'
import { PluginsSettings } from '../renderer/plugins-settings'
import { rowsAtom, updatesAtom, type PluginRow } from '../renderer/state'

const mocks = vi.hoisted(() => ({
  agentGrant: vi.fn(),
  agentRevoke: vi.fn(),
  list: vi.fn(),
  updates: vi.fn(),
  remove: vi.fn(),
  search: vi.fn(),
}))
vi.mock('../renderer/community-cap', () => ({
  communityCap: {
    agentGrant: mocks.agentGrant,
    agentRevoke: mocks.agentRevoke,
    list: mocks.list,
    updates: mocks.updates,
    remove: mocks.remove,
    search: mocks.search,
  },
  setPluginSwitch: vi.fn(),
}))

const remote = 'sample/vault'

function DialogHarness(): React.JSX.Element | null {
  const dialog = useAtomValue(shownDialogAtom)
  const close = useSetAtom(closePluginDialogAtom)
  if (dialog?.id !== 'plugin') return null
  const render = dialog.render
  return (
    <Dialog open onOpenChange={(open) => !open && close(render)}>
      <DialogContent size={dialog.size} aria-describedby={undefined}>
        {render(() => close(render))}
      </DialogContent>
    </Dialog>
  )
}
const baseRow = (): PluginRow => ({
  id: 'planner',
  name: 'Planner',
  description: '',
  opens: [],
  status: 'ready',
  on: true,
  running: true,
  pin: { repo: 'sample/planner', path: '', version: '1.0.0', commit: 'abc' },
  install: { kind: 'dev', folder: '/plugins/planner', version: 'dev' },
  setup: null,
  serve: null,
  apps: [],
  bin: [],
  cli: null,
  commandsNote: null,
  check: null,
  agent: { allow: ['Read', 'Edit(notes/**)'] },
  agentApproval: { provider: 'claude', token: 'safe-reference-123', approved: false },
})

function openSettings(row = baseRow()) {
  const store = createStore()
  store.set(activeRemoteAtom, remote)
  store.set(rowsAtom, { remote, rows: [row] })
  store.set(updatesAtom, {})
  mocks.list.mockResolvedValue([row])
  mocks.updates.mockResolvedValue({})
  const view = render(
    <Provider store={store}>
      <PluginsSettings remote={remote} />
      <DialogHarness />
    </Provider>,
  )
  return { store, row, ...view }
}

function reset() {
  vi.resetAllMocks()
  mocks.agentGrant.mockResolvedValue(undefined)
  mocks.agentRevoke.mockResolvedValue(undefined)
  mocks.list.mockResolvedValue([])
  mocks.updates.mockResolvedValue({})
  mocks.search.mockResolvedValue([])
}

test('approval submits the exact displayed token and refreshes the row', async () => {
  reset()
  const row = baseRow()
  mocks.list.mockResolvedValue([
    { ...row, agentApproval: { ...row.agentApproval!, approved: true } },
  ])
  openSettings(row)
  fireEvent.click(await screen.findByRole('button', { name: 'Allow agent…' }))
  expect(screen.getByText(/Approval reference: safe-reference-123/)).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Allow agent access' }))
  await act(async () => {})
  expect(mocks.agentGrant).toHaveBeenCalledWith(remote, {
    id: 'planner',
    token: 'safe-reference-123',
  })
  expect(screen.queryByRole('dialog')).toBeNull()
})

test('a file-type rule names its reach beside it, and a folder rule does not', async () => {
  reset()
  const row = baseRow()
  row.agent = { allow: ['Edit(notes/**)', 'Edit(**/*.meeting)'] }
  openSettings(row)
  fireEvent.click(await screen.findByRole('button', { name: 'Allow agent…' }))
  const [folder, type] = within(screen.getByRole('dialog')).getAllByRole('listitem')
  expect(folder!.querySelector('p')).toBeNull()
  expect(type!.querySelector('p')).toHaveTextContent('.meeting')
})

test('a whole file name in every folder names its reach', async () => {
  reset()
  const row = baseRow()
  row.agent = { allow: ['Edit(**/journal.md)'] }
  openSettings(row)
  fireEvent.click(await screen.findByRole('button', { name: 'Allow agent…' }))
  const item = within(screen.getByRole('dialog')).getByRole('listitem')
  expect(item.querySelector('p')).toHaveTextContent('journal.md')
})

test('a file type the plugin does not open reads differently from one it opens', async () => {
  const reach = async (declared: Pick<PluginRow, 'opens' | 'folder'>) => {
    reset()
    const row = { ...baseRow(), ...declared, agent: { allow: ['Edit(**/*.meeting)'] } }
    const { unmount } = openSettings(row)
    fireEvent.click(await screen.findByRole('button', { name: 'Allow agent…' }))
    const item = within(screen.getByRole('dialog')).getByRole('listitem')
    const text = item.querySelector('p')!.textContent
    unmount()
    return text
  }
  const undeclared = await reach({ opens: [] })
  expect(await reach({ opens: ['*.meeting'] })).toBe(undeclared)
  expect(await reach({ opens: [], folder: { suffix: '.meeting', entry: 'a.md' } })).toBe(undeclared)
  expect(await reach({ opens: ['*.deck'] })).not.toBe(undeclared)
})

test('a differently cased extension does not match the declared opener', async () => {
  reset()
  const row = { ...baseRow(), opens: ['*.meeting'], agent: { allow: ['Edit(**/*.MEETING)'] } }
  openSettings(row)
  fireEvent.click(await screen.findByRole('button', { name: 'Allow agent…' }))
  const item = within(screen.getByRole('dialog')).getByRole('listitem')
  expect(item.querySelector('p')).toHaveTextContent(
    'This plugin does not open .MEETING files itself.',
  )
})

test('a refused rule shows no reach, and none of the characters that reorder it', async () => {
  reset()
  const row = baseRow()
  row.agent = { allow: ['Edit(**/*.meeting)', 'Edit(notes/\u202egnp.md)'] }
  row.agentApproval = {
    provider: 'claude',
    token: '',
    approved: false,
    error: 'Refused.',
    refused: true,
  }
  openSettings(row)
  fireEvent.click(await screen.findByRole('button', { name: 'Allow agent…' }))
  const items = within(screen.getByRole('dialog')).getAllByRole('listitem')
  for (const item of items) expect(item.querySelector('p')).toBeNull()
  expect(items[1]!.textContent).toBe('Edit(notes/gnp.md)')
})

test('declining leaves agent delegation untouched and the plugin switch on', async () => {
  reset()
  openSettings()
  fireEvent.click(await screen.findByRole('button', { name: 'Allow agent…' }))
  fireEvent.click(screen.getByRole('button', { name: 'Not now' }))
  expect(mocks.agentGrant).not.toHaveBeenCalled()
  expect(screen.getByRole('switch', { name: 'Use Planner in this vault' })).toBeChecked()
})

test('approved delegation can be revoked', async () => {
  reset()
  const row = baseRow()
  row.agentApproval = { ...row.agentApproval!, approved: true }
  openSettings(row)
  fireEvent.click(await screen.findByRole('button', { name: 'Revoke agent access' }))
  await act(async () => {})
  expect(mocks.agentRevoke).toHaveBeenCalledWith(remote, { id: 'planner' })
})

test('a failed revoke shows a retry without exposing the underlying error', async () => {
  reset()
  const row = baseRow()
  row.agentApproval = { ...row.agentApproval!, approved: true }
  mocks.agentRevoke.mockRejectedValueOnce(new Error('private token content'))
  openSettings(row)
  fireEvent.click(await screen.findByRole('button', { name: 'Revoke agent access' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not revoke agent access.')
  expect(screen.queryByText('private token content')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  await act(async () => {})
  expect(mocks.agentRevoke).toHaveBeenCalledTimes(2)
})

test('a stale row snapshot or changed provider cannot grant access', async () => {
  reset()
  const { store, row } = openSettings()
  fireEvent.click(await screen.findByRole('button', { name: 'Allow agent…' }))
  act(() => {
    store.set(rowsAtom, {
      remote,
      rows: [{ ...row, agentApproval: { ...row.agentApproval!, provider: 'pi' } }],
    })
  })
  const grant = screen.getByRole('button', { name: 'Allow agent access' })
  expect(grant).toBeDisabled()
  expect(mocks.agentGrant).not.toHaveBeenCalled()
})

test('development-folder plugins expose consent while running', async () => {
  reset()
  const row = baseRow()
  openSettings(row)
  expect(await screen.findByRole('button', { name: 'Allow agent…' })).toBeInTheDocument()
})

test('a plugin with refused rules says so on its row and cannot be approved', async () => {
  reset()
  const row = baseRow()
  const reason = 'The rule Edit is refused.'
  row.agentApproval = {
    provider: 'claude',
    token: '',
    approved: false,
    error: reason,
    refused: true,
  }
  openSettings(row)
  const open = await screen.findByRole('button', { name: 'Allow agent…' })
  expect(screen.getAllByRole('alert')).toHaveLength(1)
  fireEvent.click(open)
  const dialog = screen.getByRole('dialog')
  expect(within(dialog).getByRole('alert')).toHaveTextContent(reason)
  expect(within(dialog).getByRole('button', { name: 'Allow agent access' })).toBeDisabled()
  expect(within(dialog).queryByText(/Approval reference/)).toBeNull()
  expect(mocks.agentGrant).not.toHaveBeenCalled()
})

test('a plugin whose rules pass has no note on its row', async () => {
  reset()
  openSettings()
  await screen.findByRole('button', { name: 'Allow agent…' })
  expect(screen.queryByRole('alert')).toBeNull()
})
