import { Provider, createStore } from 'jotai'
import { useState } from 'react'
import { beforeEach, expect, test, vi } from 'vitest'
import { parseSettingsPatch, resolveVaultSettings, type SettingTarget } from '@holi/shared'
import { fireEvent, render, screen, waitFor } from '@/test/render'
import { vaultSettingsAtom } from '@/state/settings'
import { activeRemoteAtom } from '@/state/vaults'
import { EditorPage } from '../pages/editor-page'
import { Segmented } from '../settings-kit'
import { SettingsLayerContext } from '../settings-layer-context'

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
  const { patch, warnings } = parseSettingsPatch(input.localJson ?? input.committedJson!, [])
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete target[key]
    else target[key] = value
  }
  return { warnings }
})
vi.mock('@/lib/trpc', () => ({
  trpc: {
    settings: {
      read: { query: async () => resolve() },
      write: { mutate: (input: never) => mutate(input) },
    },
  },
}))

function Settings() {
  const [target, setTarget] = useState<SettingTarget>('local')
  return (
    <SettingsLayerContext.Provider value={target}>
      <Segmented
        label="Settings layer"
        value={target}
        onChange={setTarget}
        choices={[
          { value: 'committed', label: 'Vault' },
          { value: 'local', label: 'Your overrides' },
        ]}
      />
      <EditorPage />
    </SettingsLayerContext.Provider>
  )
}
function mount() {
  const store = createStore()
  store.set(activeRemoteAtom, 'test/vault')
  store.set(vaultSettingsAtom, { remote: 'test/vault', settings: resolve() })
  render(
    <Provider store={store}>
      <Settings />
    </Provider>,
  )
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
