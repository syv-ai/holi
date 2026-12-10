/**
 * Whether the destinations (front page, apps, profile) sit in a rail beside
 * the sidebar rather than at its foot: the vault's machine-local
 * `navigationRail` (`.holi/settings/app.local.yaml`), read off the settings
 * cache the way `grid-arcade.ts` reads `gridArcade`.
 */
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

/** The rail's arrangement on this machine, by destination key
 *  (`features/sidebar/rail-order.ts`): one for every vault, as the rail's
 *  look is the machine's. Empty until a person moves something. */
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
