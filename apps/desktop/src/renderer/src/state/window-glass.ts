import { atom, useAtomValue, useSetAtom } from 'jotai'
import { useEffect } from 'react'
import { VAULT_SETTING_DEFAULTS, type WindowGlass } from '@holi/shared'
import { trpc } from '@/lib/trpc'
import { loadVaultSettingsAtom, reportSettingNotSaved, vaultSettingsAtom } from './settings'
import { activeRemoteAtom } from './vaults'

export const windowGlassAtom = atom<WindowGlass>(VAULT_SETTING_DEFAULTS.windowGlass)

export function useWindowGlass(): void {
  const cached = useAtomValue(vaultSettingsAtom)
  const setGlass = useSetAtom(windowGlassAtom)
  const glass = useAtomValue(windowGlassAtom)

  useEffect(() => {
    setGlass(cached?.settings.windowGlass ?? VAULT_SETTING_DEFAULTS.windowGlass)
  }, [cached, setGlass])

  useEffect(() => {
    document.documentElement.dataset.glass = glass
  }, [glass])
}

export const writeWindowGlassAtom = atom(null, async (get, set, glass: WindowGlass) => {
  const remote = get(activeRemoteAtom)
  set(windowGlassAtom, glass)
  if (remote === null) return
  const cached = get(vaultSettingsAtom)
  if (cached !== null && cached.remote === remote) {
    set(vaultSettingsAtom, { remote, settings: { ...cached.settings, windowGlass: glass } })
  }
  await trpc.settings.write
    .mutate({ remote, localJson: JSON.stringify({ windowGlass: glass }) })
    .catch(reportSettingNotSaved)
  await set(loadVaultSettingsAtom, { force: true })
})
