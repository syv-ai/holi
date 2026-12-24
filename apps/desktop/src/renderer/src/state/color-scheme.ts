import { atom, useAtomValue, useSetAtom } from 'jotai'
import { MonitorIcon, MoonIcon, SunIcon, type LucideIcon } from 'lucide-react'
import { useEffect } from 'react'
import { VAULT_SETTING_DEFAULTS, resolveColorMode, type ColorScheme } from '@holi/shared'
import { trpc } from '@/lib/trpc'
import { loadVaultSettingsAtom, reportSettingNotSaved, vaultSettingsAtom } from './settings'
import { activeRemoteAtom } from './vaults'

export const COLOR_SCHEMES: readonly { value: ColorScheme; label: string; icon: LucideIcon }[] = [
  { value: 'light', label: 'Light', icon: SunIcon },
  { value: 'dark', label: 'Dark', icon: MoonIcon },
  { value: 'system', label: 'System', icon: MonitorIcon },
]

export const colorSchemeAtom = atom<ColorScheme>(VAULT_SETTING_DEFAULTS.colorScheme)

const systemPrefersDarkAtom = atom(true)

export const activeModeAtom = atom((get) =>
  resolveColorMode(get(colorSchemeAtom), get(systemPrefersDarkAtom)),
)

const DARK_QUERY = '(prefers-color-scheme: dark)'

export function useColorScheme(): void {
  const cached = useAtomValue(vaultSettingsAtom)
  const setScheme = useSetAtom(colorSchemeAtom)
  const setSystemPrefersDark = useSetAtom(systemPrefersDarkAtom)
  const mode = useAtomValue(activeModeAtom)

  useEffect(() => {
    setScheme(cached?.settings.colorScheme ?? VAULT_SETTING_DEFAULTS.colorScheme)
  }, [cached, setScheme])

  useEffect(() => {
    const query = window.matchMedia(DARK_QUERY)
    setSystemPrefersDark(query.matches)
    const onChange = (event: MediaQueryListEvent) => setSystemPrefersDark(event.matches)
    query.addEventListener('change', onChange)
    return () => query.removeEventListener('change', onChange)
  }, [setSystemPrefersDark])

  useEffect(() => {
    document.documentElement.dataset.theme = mode
  }, [mode])

  const scheme = useAtomValue(colorSchemeAtom)
  useEffect(() => {
    window.holi?.setAppearance(scheme)
  }, [scheme])
}

export const writeColorSchemeAtom = atom(null, async (get, set, scheme: ColorScheme) => {
  const remote = get(activeRemoteAtom)
  set(colorSchemeAtom, scheme)
  if (remote === null) return
  const cached = get(vaultSettingsAtom)
  if (cached !== null && cached.remote === remote) {
    set(vaultSettingsAtom, { remote, settings: { ...cached.settings, colorScheme: scheme } })
  }
  await trpc.settings.write
    .mutate({ remote, localJson: JSON.stringify({ colorScheme: scheme }) })
    .catch(reportSettingNotSaved)
  await set(loadVaultSettingsAtom, { force: true })
})
