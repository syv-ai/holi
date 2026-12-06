import { useAtomValue, useSetAtom } from 'jotai'
import { useCallback, useContext, useEffect } from 'react'
import { toast } from 'sonner'
import {
  VAULT_SETTING_DESCRIPTORS,
  resolveAppSettings,
  type ResolvedVaultSettings,
  type SettingTarget,
  type VaultSettingKey,
} from '@holi/shared'

import { trpc } from '@/lib/trpc'
import { activeVaultSettingsAtom, loadVaultSettingsAtom } from '@/state/settings'
import { activeRemoteAtom } from '@/state/vaults'
import { SettingsLayerContext } from './settings-layer-context'

/** Write one setting to its own file, or to `target` for a setting either
 *  file answers apart (a front page: yours, or the vault's). */
export type SettingsWrite = (
  key: VaultSettingKey | 'plugins',
  value: unknown,
  target?: SettingTarget,
) => Promise<void>

export function useVaultSettings(): {
  /** `null` until the open vault's settings are read, never another vault's. */
  resolved: ResolvedVaultSettings | null
  write: SettingsWrite
} {
  const remote = useAtomValue(activeRemoteAtom)
  const resolved = useAtomValue(activeVaultSettingsAtom)
  const load = useSetAtom(loadVaultSettingsAtom)

  useEffect(() => {
    load().catch((error: unknown) => console.warn('[settings] read failed:', error))
  }, [load, remote])

  const target = useContext(SettingsLayerContext)
  const write = useSettingsWrite()
  const layers = resolved?.appSettingsLayers
  const selected =
    resolved === null || target === null || layers === undefined
      ? resolved
      : {
          ...resolved,
          ...(target === 'local'
            ? resolved
            : resolveAppSettings(JSON.stringify(layers.committed), null)),
          frontPage: resolved.frontPage,
          warnings: resolved.warnings,
        }
  return {
    resolved: selected,
    write: useCallback<SettingsWrite>(
      (key, value, to) =>
        write(key, value, to ?? (key === 'plugins' ? undefined : (target ?? undefined))),
      [write, target],
    ),
  }
}

/** The write alone, for a control outside the settings pages (the document
 *  header's properties toggle): it reads nothing, and does nothing until the
 *  open vault's settings have been read. */
export function useSettingsWrite(): SettingsWrite {
  const remote = useAtomValue(activeRemoteAtom)
  const resolved = useAtomValue(activeVaultSettingsAtom)
  const load = useSetAtom(loadVaultSettingsAtom)

  return useCallback<SettingsWrite>(
    async (key, value, to) => {
      if (remote === null || resolved === null) return
      const descriptor = VAULT_SETTING_DESCRIPTORS.find((d) => d.key === key)
      const target = to ?? descriptor?.target ?? 'committed'
      const patch = JSON.stringify({ [key]: value })
      try {
        const result = await trpc.settings.write.mutate({
          remote,
          ...(target === 'committed' ? { committedJson: patch } : { localJson: patch }),
        })
        if (result.warnings.length > 0) {
          toast.error('That setting did not stick.', {
            description: result.warnings.join(' '),
          })
        }
      } catch (error) {
        toast.error("Couldn't save the setting.", {
          description:
            error instanceof Error ? error.message : 'The settings file could not be written.',
        })
      }
      await load({ force: true }).catch(() => undefined)
    },
    [remote, resolved, load],
  )
}
