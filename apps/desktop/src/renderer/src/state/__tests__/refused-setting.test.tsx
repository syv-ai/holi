import { VAULT_SETTING_DEFAULTS, type ResolvedVaultSettings } from '@holi/shared'
import { createStore } from 'jotai'
import { toast } from '@/lib/toast'
import { expect, it, vi } from 'vitest'
import { writeColorSchemeAtom } from '../color-scheme'
import { vaultSettingsAtom } from '../settings'
import { activeRemoteAtom } from '../vaults'
import { writeWindowGlassAtom } from '../window-glass'

const REFUSAL = 'app.local.yaml cannot be read'
const onDisk: ResolvedVaultSettings = {
  ...VAULT_SETTING_DEFAULTS,
  colorScheme: 'light',
  windowGlass: 'solid',
  warnings: [],
}

vi.mock('@/lib/toast', () => ({ toast: { error: vi.fn() } }))
vi.mock('@/lib/trpc', () => ({
  trpc: {
    settings: {
      read: { query: async () => onDisk },
      write: {
        mutate: async () => {
          throw new Error(REFUSAL)
        },
      },
    },
  },
}))

it.each([
  {
    name: 'colour scheme',
    write: (store: ReturnType<typeof createStore>) => store.set(writeColorSchemeAtom, 'dark'),
  },
  {
    name: 'window glass',
    write: (store: ReturnType<typeof createStore>) => store.set(writeWindowGlassAtom, 'clear'),
  },
])('says why a refused $name was not saved and shows what is on disk', async ({ write }) => {
  vi.mocked(toast.error).mockClear()
  const store = createStore()
  store.set(activeRemoteAtom, 'me/notes')
  store.set(vaultSettingsAtom, { remote: 'me/notes', settings: onDisk })
  await write(store)
  expect(toast.error).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({ description: REFUSAL }),
  )
  expect(store.get(vaultSettingsAtom)?.settings).toEqual(onDisk)
})
