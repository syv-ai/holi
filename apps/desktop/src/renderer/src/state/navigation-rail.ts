import { atom } from 'jotai'
import { atomWithStorage } from 'jotai/utils'
import { VAULT_SETTING_DEFAULTS } from '@holi/shared'
import { vaultSettingsAtom } from './settings'
import { activeRemoteAtom } from './vaults'

export const navigationRailAtom = atom((get): boolean => {
  const cached = get(vaultSettingsAtom)
  const remote = get(activeRemoteAtom)
  return cached !== null && cached.remote === remote
    ? cached.settings.navigationRail
    : VAULT_SETTING_DEFAULTS.navigationRail
})

export const boardDestinationVisibleAtom = atomWithStorage<boolean>(
  'holi:boardDestinationVisible',
  true,
)

export const appsDestinationVisibleAtom = atomWithStorage<boolean>(
  'holi:appsDestinationVisible',
  true,
)

export const railOrderAtom = atomWithStorage<string[]>(
  'holi:navigationRailOrder',
  [],
  {
    getItem(key) {
      try {
        const value: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
        return Array.isArray(value) && value.every((k) => typeof k === 'string') ? value : []
      } catch {
        return []
      }
    },
    setItem(key, value) {
      localStorage.setItem(key, JSON.stringify(value))
    },
    removeItem(key) {
      localStorage.removeItem(key)
    },
  },
  { getOnInit: true },
)
