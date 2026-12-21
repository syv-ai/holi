import { Provider, createStore } from 'jotai'
import { beforeEach, expect, test, vi } from 'vitest'
import { parseSettingsPatch, resolveVaultSettings } from '@holi/shared'
import { fireEvent, render, screen, waitFor, within } from '@/test/render'
import { vaultSettingsAtom } from '@/state/settings'
import { activeRemoteAtom, vaultsAtom } from '@/state/vaults'
import { SettingsView } from '../settings-view'
import { settingsSectionAtom } from '@/state/settings-section'

let committed: Record<string, unknown>
let local: Record<string, unknown>
const resolve = () =>
  resolveVaultSettings(
    {
      app: JSON.stringify(committed),
      appLocal: JSON.stringify(local),
      plugins: null,
      pluginsLocal: null,
    },
    [],
  )
const mutate = vi.fn(async (input: { committedJson?: string; localJson?: string }) => {
  const target = input.localJson === undefined ? committed : local
  const { patch, warnings } = parseSettingsPatch(
    input.localJson ?? input.committedJson!,
    [],
    input.localJson === undefined ? 'committed' : 'local',
  )
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete target[key]
    else target[key] = value
  }
  return { warnings }
})
vi.mock('@/lib/trpc', () => ({
  trpc: {
    app: { loginItem: { query: async () => ({ openAtLogin: false }) } },
    github: { repoSize: { query: async () => ({ sizeKb: 0 }) } },
    settings: {
      read: { query: async () => resolve() },
      write: { mutate: (input: never) => mutate(input) },
    },
  },
}))

function mount(section = 'editor') {
  const store = createStore()
  store.set(activeRemoteAtom, 'test/vault')
  store.set(vaultsAtom, [
    {
      remote: 'test/vault',
      name: 'vault',
      path: '/test/vault',
      lastOpenedAt: new Date(0).toISOString(),
    },
  ])
  store.set(settingsSectionAtom, section)
  store.set(vaultSettingsAtom, { remote: 'test/vault', settings: resolve() })
  render(
    <Provider store={store}>
      <SettingsView navHidden={false} visible />
    </Provider>,
  )
  return store
}
beforeEach(() => {
  committed = { dailyNotes: true }
  local = { dailyNotes: false }
  mutate.mockClear()
})
test('edits the selected vault value without replacing the personal override, then resets it', async () => {
  mount()
  const daily = screen.getByRole('switch', { name: 'Keep a daily note' })
  expect(daily).not.toBeChecked()
  expect(screen.getByText('Vault: On · Yours: Off')).toBeVisible()
  expect(screen.getByText('Applies: Off · Your override')).toBeVisible()
  fireEvent.click(screen.getByRole('radio', { name: 'Vault' }))
  expect(daily).toBeChecked()
  fireEvent.click(daily)
  await waitFor(() => expect(committed.dailyNotes).toBe(false))
  expect(local.dailyNotes).toBe(false)
  fireEvent.click(daily)
  await waitFor(() => expect(committed.dailyNotes).toBe(true))
  fireEvent.click(screen.getByRole('radio', { name: 'Your overrides' }))
  const reset = screen
    .getAllByRole('button', { name: 'Reset override' })
    .find((button) => !button.hasAttribute('disabled'))!
  fireEvent.click(reset)
  await waitFor(() => expect(daily).toBeChecked())
  expect(local.dailyNotes).toBeUndefined()
  expect(screen.getByText('Applies: On · Vault')).toBeVisible()
})
test('creates a personal override when the local file has no answer', async () => {
  local = {}
  mount()
  const daily = screen.getByRole('switch', { name: 'Keep a daily note' })
  expect(daily).toBeChecked()
  fireEvent.click(daily)
  await waitFor(() => expect(daily).not.toBeChecked())
  expect(committed.dailyNotes).toBe(true)
  expect(local.dailyNotes).toBe(false)
})

test('removes a malformed personal override to restore the vault answer', async () => {
  committed = { dailyNotes: false }
  local = { dailyNotes: 'invalid' }
  mount()
  const daily = screen.getByRole('switch', { name: 'Keep a daily note' })
  expect(daily).toBeChecked()
  expect(screen.getByText('Vault: Off · Yours: Invalid')).toBeVisible()
  const row = daily.closest('[data-slot=field]')!
  fireEvent.click(within(row as HTMLElement).getByRole('button', { name: 'Reset override' }))
  await waitFor(() => expect(daily).not.toBeChecked())
  expect(local.dailyNotes).toBeUndefined()
})

test('new files start local always writes this machine’s setting, even with Vault selected', async () => {
  committed = { newFilesStartLocal: false }
  local = { newFilesStartLocal: false }
  mount('general')
  const startLocal = screen.getByRole('switch', { name: /New files start local/ })
  fireEvent.click(screen.getByRole('radio', { name: 'Vault' }))
  fireEvent.click(startLocal)
  await waitFor(() => expect(local.newFilesStartLocal).toBe(true))
  expect(committed.newFilesStartLocal).toBe(false)
})

test('the Updates page edits and resets skills defaults without redirecting machine controls', async () => {
  committed = { autoUpdateSkills: false }
  local = { autoUpdateSkills: true }
  mount('updates')
  const skills = screen.getByRole('switch', { name: 'Update skills automatically' })
  expect(skills).toBeChecked()
  fireEvent.click(screen.getByRole('radio', { name: 'Vault' }))
  expect(skills).not.toBeChecked()
  fireEvent.click(skills)
  await waitFor(() => expect(committed.autoUpdateSkills).toBe(true))
  fireEvent.click(screen.getByRole('radio', { name: 'Your overrides' }))
  const row = skills.closest('[data-slot=field]')!
  fireEvent.click(within(row as HTMLElement).getByRole('button', { name: 'Reset override' }))
  await waitFor(() => expect(local.autoUpdateSkills).toBeUndefined())
  expect(screen.getByRole('switch', { name: 'Open at login' })).toBeVisible()
})
