import { act, fireEvent, render, screen, within } from '@/test/render'
import { Provider, createStore, useAtomValue, useSetAtom } from 'jotai'
import { beforeEach, expect, test, vi } from 'vitest'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { activeRemoteAtom, closePluginDialogAtom, shownDialogAtom } from '@/plugin-api'
import { PluginsSettings } from '../renderer/plugins-settings'
import { rowsAtom, updatesAtom, type PluginRow } from '../renderer/state'

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  updates: vi.fn(),
  search: vi.fn(),
  consent: vi.fn(),
  setup: vi.fn(),
  agentGrant: vi.fn(),
  switch: vi.fn(),
}))
vi.mock('../renderer/community-cap', () => ({
  communityCap: {
    list: mocks.list,
    updates: mocks.updates,
    search: mocks.search,
    consent: mocks.consent,
    setup: mocks.setup,
    agentGrant: mocks.agentGrant,
  },
  setPluginSwitch: mocks.switch,
}))

const remote = 'sample/vault'
function DialogHarness() {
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
function row(): PluginRow {
  return {
    id: 'planner',
    name: 'Planner',
    description: '',
    opens: [],
    status: 'needs-consent',
    on: true,
    running: false,
    pin: null,
    install: { kind: 'release', repo: 'sample/planner', path: '', commit: 'abc', version: '1.0.0' },
    setup: null,
    serve: null,
    apps: [],
    bin: [],
    cli: null,
    commandsNote: null,
    check: null,
    sidebar: {
      label: 'Planner',
      icon: 'plug',
      serve: ['node', 'server.mjs', '{port}'],
      background: true,
    },
    agent: { allow: [] },
  }
}
function openSettings(value: PluginRow) {
  const store = createStore()
  store.set(activeRemoteAtom, remote)
  store.set(rowsAtom, { remote, rows: [value] })
  store.set(updatesAtom, {})
  mocks.list.mockResolvedValue([value])
  render(
    <Provider store={store}>
      <PluginsSettings remote={remote} />
      <DialogHarness />
    </Provider>,
  )
}
beforeEach(() => {
  vi.resetAllMocks()
  mocks.updates.mockResolvedValue({})
  mocks.search.mockResolvedValue([])
  mocks.setup.mockResolvedValue(true)
})

test('code consent discloses the sidebar command and closed-view background operation before allowing it', async () => {
  openSettings(row())
  fireEvent.click(await screen.findByRole('button', { name: 'Review and allow…' }))
  const dialog = within(screen.getByRole('dialog'))
  expect(dialog.getByText('node server.mjs {port}')).toBeInTheDocument()
  expect(
    dialog.getByText(/while Holi and this vault are active.*view is closed/i),
  ).toBeInTheDocument()
  expect(dialog.getByText(/disable the plugin.*separate approval/i)).toBeInTheDocument()
  expect(mocks.consent).not.toHaveBeenCalled()
  fireEvent.click(dialog.getByRole('button', { name: 'Allow and set up' }))
  await act(async () => {})
  expect(mocks.consent).toHaveBeenCalledWith(remote, { id: 'planner', commit: 'abc' })
  expect(mocks.agentGrant).not.toHaveBeenCalled()
})

test('trusted folders retain a persistent background disclosure and can be disabled without agent approval', async () => {
  const value = row()
  value.install = { kind: 'dev', folder: '/plugins/planner', version: '1.0.0' }
  value.status = 'ready'
  value.running = true
  openSettings(value)
  expect(
    screen.getByText(/runs in the background.*view closed.*disable the plugin/i),
  ).toBeInTheDocument()
  expect(screen.getByText('node server.mjs {port}')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('switch', { name: 'Use Planner in this vault' }))
  await act(async () => {})
  expect(mocks.switch).toHaveBeenCalledWith(remote, 'planner', false)
  expect(mocks.agentGrant).not.toHaveBeenCalled()
})
