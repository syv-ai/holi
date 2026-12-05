/**
 * The active vault's resolved settings, read once per vault.
 *
 * `.holi/settings/app.yaml` under its per-key `.holi/settings/app.local.yaml`
 * override, resolved in main (`vault/settings.ts`) and handed over whole. The
 * renderer never parses either file, so every value crossed
 * `resolveVaultSettings`.
 *
 * **Cached, and keyed by remote.** The launch sequence asks twice in quick
 * succession (the vault's opening and the sweep both need `dailyNotes`). Keying on the
 * remote is the whole invalidation rule.
 *
 * A settings file edited on disk while the app runs (by the agent, by hand, or
 * by a pull) is re-read through `useSettingsFollowDisk`, so the Home tab and
 * the live settings follow it.
 */
import { atom, useAtomValue, useSetAtom } from 'jotai'
import { useEffect, useRef } from 'react'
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

/** The cache. Holds the remote it was read for, so a stale vault's answer can
 *  never be served. */
export const vaultSettingsAtom = atom<{
  remote: string
  settings: ResolvedVaultSettings
} | null>(null)
const settingsReadRevisionAtom = atom(0)

/**
 * The active vault's settings, from the cache or from main.
 *
 * Returns `null` only when there is no active vault. `force` re-reads even on a
 * cache hit, for a caller that has just written the file and needs to see its
 * own write. `invalidatePluginValues` drops only those keys before re-reading:
 * permission values must fail closed during a read and after a failed read,
 * without resetting unrelated settings or restarting enabled plugins.
 */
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
    const settings = await trpc.settings.read.query({ remote })
    if (revision === get(settingsReadRevisionAtom) && get(activeRemoteAtom) === remote) {
      set(vaultSettingsAtom, { remote, settings })
    }
    return settings
  },
)

const SETTINGS_FILES = new Set([
  SETTINGS_FILE,
  SETTINGS_LOCAL_FILE,
  PLUGINS_FILE,
  PLUGINS_LOCAL_FILE,
])

/** The four settings files as the snapshot last saw them. */
const settingsFilesAtom = atom((get): string =>
  get(snapshotAtom)
    .files.filter((f) => SETTINGS_FILES.has(f.path))
    .map((f) => `${f.path}@${fileRefreshToken(f)}`)
    .join('|'),
)

/** Re-read the settings when any of the files changes on disk. Mounted once, in the app shell. */
export function useSettingsFollowDisk(): void {
  const files = useAtomValue(settingsFilesAtom)
  const load = useSetAtom(loadVaultSettingsAtom)
  const first = useRef(true)
  useEffect(() => {
    // The vault's open reads them; this answers only a later change.
    if (first.current) {
      first.current = false
      return
    }
    load({ force: true }).catch((e: unknown) => console.warn('[settings] re-read failed:', e))
  }, [files, load])
}

/** The open vault's settings, or `null` until they are read: never another
 *  vault's, whose answer may still sit in the cache. */
export const activeVaultSettingsAtom = atom((get): ResolvedVaultSettings | null => {
  const cached = get(vaultSettingsAtom)
  return cached !== null && cached.remote === get(activeRemoteAtom) ? cached.settings : null
})

/** A plugin's own setting in the open vault (`PluginInfo.settings`): its
 *  default until the vault's settings are read. */
export function usePluginSetting(info: PluginInfo, key: string): unknown {
  const settings = useAtomValue(activeVaultSettingsAtom)
  return pluginSettingValue(settings?.pluginValues ?? {}, info, key)
}

/** One of core's settings in the open vault (`VAULT_SETTINGS`): its default
 *  until the vault's settings are read. */
export function useAppSetting<K extends VaultSettingKey>(
  key: K,
): Omit<ResolvedVaultSettings, 'warnings'>[K] {
  const settings = useAtomValue(activeVaultSettingsAtom)
  return settings !== null ? settings[key] : VAULT_SETTING_DEFAULTS[key]
}

/** This machine's `agentProvider`, or null until the vault's settings are
 *  read: for a run that must not start on the default by mistake. */
export const loadedAgentProviderAtom = atom(
  (get) => get(activeVaultSettingsAtom)?.agentProvider ?? null,
)

/** The agent a new session runs on this machine (`agentProvider`): its
 *  default until the vault's settings are read. */
export const agentProviderSettingAtom = atom(
  (get) => get(loadedAgentProviderAtom) ?? VAULT_SETTING_DEFAULTS.agentProvider,
)
