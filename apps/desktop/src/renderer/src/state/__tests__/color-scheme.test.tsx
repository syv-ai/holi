import { Provider, createStore } from 'jotai'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { render, waitFor } from '@/test/render'
import { useColorScheme } from '../color-scheme'
import { vaultSettingsAtom } from '../settings'
import { VAULT_SETTING_DEFAULTS, type ResolvedVaultSettings } from '@holi/shared'

let listeners: ((event: MediaQueryListEvent) => void)[] = []
let systemDark = false

function installMatchMedia() {
  listeners = []
  vi.stubGlobal('matchMedia', (query: string) => ({
    media: query,
    get matches() {
      return query.includes('dark') ? systemDark : false
    },
    addEventListener: (_: string, cb: (event: MediaQueryListEvent) => void) => listeners.push(cb),
    removeEventListener: (_: string, cb: (event: MediaQueryListEvent) => void) => {
      listeners = listeners.filter((l) => l !== cb)
    },
    addListener: () => {},
    removeListener: () => {},
    onchange: null,
    dispatchEvent: () => false,
  }))
}

function setSystemDark(next: boolean) {
  systemDark = next
  for (const l of [...listeners]) l({ matches: next } as MediaQueryListEvent)
}

const settings = (colorScheme: ResolvedVaultSettings['colorScheme']): ResolvedVaultSettings => ({
  ...VAULT_SETTING_DEFAULTS,
  colorScheme,
  warnings: [],
})

function Probe(): null {
  useColorScheme()
  return null
}

function mount(scheme?: ResolvedVaultSettings['colorScheme']) {
  const store = createStore()
  if (scheme !== undefined) {
    store.set(vaultSettingsAtom, { remote: 'me/notes', settings: settings(scheme) })
  }
  const view = render(
    <Provider store={store}>
      <Probe />
    </Provider>,
  )
  return { store, view }
}

const stamped = () => document.documentElement.dataset.theme

beforeEach(() => {
  systemDark = false
  installMatchMedia()
  delete document.documentElement.dataset.theme
})

afterEach(() => {
  vi.unstubAllGlobals()
  delete document.documentElement.dataset.theme
})

test('stamps dark explicitly, not by leaving the attribute off', async () => {
  mount('dark')
  await waitFor(() => expect(stamped()).toBe('dark'))
})

test('stamps light', async () => {
  mount('light')
  await waitFor(() => expect(stamped()).toBe('light'))
})

test('an explicit choice ignores the OS', async () => {
  systemDark = true
  mount('light')
  await waitFor(() => expect(stamped()).toBe('light'))
})

test('system follows the OS at mount', async () => {
  systemDark = true
  mount('system')
  await waitFor(() => expect(stamped()).toBe('dark'))
})

test('system follows the OS while the app is running', async () => {
  mount('system')
  await waitFor(() => expect(stamped()).toBe('light'))

  setSystemDark(true)
  await waitFor(() => expect(stamped()).toBe('dark'))
})

test('an explicit choice does not move when the OS does', async () => {
  mount('dark')
  await waitFor(() => expect(stamped()).toBe('dark'))

  setSystemDark(true)
  await waitFor(() => expect(stamped()).toBe('dark'))
})

test('follows the OS before any vault is open', async () => {
  systemDark = false
  mount()
  await waitFor(() => expect(stamped()).toBe('light'))
})

test('takes the OS listener down on unmount', async () => {
  const { view } = mount('system')
  await waitFor(() => expect(listeners).toHaveLength(1))
  view.unmount()
  expect(listeners).toHaveLength(0)
})

test('follows a vault switch', async () => {
  const { store } = mount('dark')
  await waitFor(() => expect(stamped()).toBe('dark'))

  store.set(vaultSettingsAtom, { remote: 'me/other', settings: settings('light') })
  await waitFor(() => expect(stamped()).toBe('light'))
})
