import { atom } from 'jotai'
import { VAULT_SETTING_DEFAULTS } from '@holi/shared'
import type { ArcadeCastMember } from '@/state/plugin-types'
import { runningPluginsAtom } from './plugins'
import { vaultSettingsAtom } from './settings'
import { activeRemoteAtom } from './vaults'

export const gridArcadeAtom = atom((get): boolean => {
  const cached = get(vaultSettingsAtom)
  const remote = get(activeRemoteAtom)
  return cached !== null && cached.remote === remote
    ? cached.settings.gridArcade
    : VAULT_SETTING_DEFAULTS.gridArcade
})

export const arcadeCastAtom = atom((get): readonly ArcadeCastMember[] =>
  get(runningPluginsAtom).flatMap((plugin) =>
    plugin.arcadeCast === undefined ? [] : get(plugin.arcadeCast),
  ),
)
