import { VAULT_SETTING_DEFAULTS, type SnapshotClaim } from '@holi/shared'
import { readVaultSettings } from '../settings'
import { memoryIndex } from './memory-index'
import { normalizeMd } from './normalize-md'
import { relink } from './relink'
import { shrinkImages } from './shrink-images'
import type { HookSettings, Transform } from './runner'

export function vaultTransforms(
  claims: readonly SnapshotClaim[],
  plugins: readonly Transform[],
): Transform[] {
  return [
    { name: 'relink', run: relink },
    ...plugins,
    { name: 'normalize-md', run: (root, staged) => normalizeMd(root, staged, claims) },
    { name: 'shrink-images', run: shrinkImages },
    { name: 'memory-index', run: memoryIndex },
  ]
}

/** @public */
export const DEFAULT_HOOKS: HookSettings = { ...VAULT_SETTING_DEFAULTS.hooks }

export async function readHookSettings(root: string): Promise<HookSettings> {
  return (await readVaultSettings(root)).hooks
}
