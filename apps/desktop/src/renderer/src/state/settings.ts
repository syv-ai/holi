import { atom, useAtomValue, useSetAtom } from 'jotai'
import { useEffect, useRef } from 'react'
import { toast } from '@/lib/toast'
import {
  PLUGINS_FILE,
  PLUGINS_LOCAL_FILE,
  SETTINGS_FILE,
  SETTINGS_LOCAL_FILE,
  VAULT_SETTING_DEFAULTS,
  fileRefreshToken,
  pluginSettingValue,
  type PluginInfo,
  type ResolvedVaultSettings,
  type VaultSettingKey,
} from '@holi/shared'
import { trpc } from '@/lib/trpc'
import { activeRemoteAtom, snapshotAtom } from './vaults'

export const vaultSettingsAtom = atom<{
  remote: string
  settings: ResolvedVaultSettings
} | null>(null)
const settingsReadRevisionAtom = atom(0)
const inFlightSettingsReadAtom = atom<{
  remote: string
  revision: number
  promise: Promise<ResolvedVaultSettings>
} | null>(null)

export const loadVaultSettingsAtom = atom(
  null,
  async (
    get,
    set,
    opts?: {
      force?: boolean
      invalidatePluginValues?: { plugin: string; keys: readonly string[] }
    },
  ): Promise<ResolvedVaultSettings | null> => {
    const remote = get(activeRemoteAtom)
    if (remote === null) return null

    const cached = get(vaultSettingsAtom)
    const invalidate = opts?.invalidatePluginValues
    if (invalidate !== undefined && cached !== null && cached.remote === remote) {
      const values = { ...cached.settings.pluginValues[invalidate.plugin] }
      for (const key of invalidate.keys) delete values[key]
      set(vaultSettingsAtom, {
        remote,
        settings: {
          ...cached.settings,
          pluginValues: { ...cached.settings.pluginValues, [invalidate.plugin]: values },
        },
      })
    }
    if (
      opts?.force !== true &&
      invalidate === undefined &&
      cached !== null &&
      cached.remote === remote
    ) {
      return cached.settings
    }

    const revision = get(settingsReadRevisionAtom) + 1
    set(settingsReadRevisionAtom, revision)
    const promise = Promise.resolve().then(() => trpc.settings.read.query({ remote }))
    const read = { remote, revision, promise }
    set(inFlightSettingsReadAtom, read)
    try {
      const settings = await promise
      if (revision === get(settingsReadRevisionAtom) && get(activeRemoteAtom) === remote) {
        set(vaultSettingsAtom, { remote, settings })
      }
      let latest = get(inFlightSettingsReadAtom)
      while (latest?.remote === remote && latest.revision > revision) {
        await latest.promise
        if (latest.revision === get(settingsReadRevisionAtom)) break
        latest = get(inFlightSettingsReadAtom)
      }
      return settings
    } finally {
      if (get(inFlightSettingsReadAtom) === read) set(inFlightSettingsReadAtom, null)
    }
  },
)

const SETTINGS_FILES = new Set([
  SETTINGS_FILE,
  SETTINGS_LOCAL_FILE,
  PLUGINS_FILE,
  PLUGINS_LOCAL_FILE,
])

const settingsFilesAtom = atom((get): string =>
  get(snapshotAtom)
    .files.filter((f) => SETTINGS_FILES.has(f.path))
    .map((f) => `${f.path}@${fileRefreshToken(f)}`)
    .join('|'),
)

export function useSettingsFollowDisk(): void {
  const files = useAtomValue(settingsFilesAtom)
  const load = useSetAtom(loadVaultSettingsAtom)
  const first = useRef(true)
  useEffect(() => {
    if (first.current) {
      first.current = false
      return
    }
    load({ force: true }).catch((e: unknown) => console.warn('[settings] re-read failed:', e))
  }, [files, load])
}

export function reportSettingNotSaved(error: unknown): void {
  toast.error("Couldn't save the setting.", {
    description: error instanceof Error ? error.message : 'The settings file could not be written.',
  })
}

export const activeVaultSettingsAtom = atom((get): ResolvedVaultSettings | null => {
  const cached = get(vaultSettingsAtom)
  return cached !== null && cached.remote === get(activeRemoteAtom) ? cached.settings : null
})

export function usePluginSetting(info: PluginInfo, key: string): unknown {
  const settings = useAtomValue(activeVaultSettingsAtom)
  return pluginSettingValue(settings?.pluginValues ?? {}, info, key)
}

export function useAppSetting<K extends VaultSettingKey>(
  key: K,
): Omit<ResolvedVaultSettings, 'warnings'>[K] {
  const settings = useAtomValue(activeVaultSettingsAtom)
  return settings !== null ? settings[key] : VAULT_SETTING_DEFAULTS[key]
}

export const loadedAgentProviderAtom = atom(
  (get) => get(activeVaultSettingsAtom)?.agentProvider ?? null,
)

export const agentProviderSettingAtom = atom((get) =>
  get(activeVaultSettingsAtom)?.defaultAgentFault === undefined
    ? (get(loadedAgentProviderAtom) ?? VAULT_SETTING_DEFAULTS.agentProvider)
    : null,
)
