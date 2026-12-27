import {
  applyThemePatch,
  SCRATCHPAD_PATH,
  MEMORY_INDEX,
  MEMORY_INDEX_EMPTY,
  seedSettings,
  seedSettingsText,
  writePluginSettingsText,
  PLUGINS_FILE,
  PLUGINS_LOCAL_FILE,
  SETTINGS_FILE,
  SETTINGS_LOCAL_FILE,
  THEME_FILE,
  THEME_LOCAL_FILE,
  type PluginInfo,
} from '@holi/shared'
import { vaultGitignore } from './gitignore'
import { seedFolder } from './folder'
import type { SeedContribution } from './types'

const folder = seedFolder(
  import.meta.glob(['./vault/**', '!**/.DS_Store'], {
    query: '?raw',
    import: 'default',
    eager: true,
    exhaustive: true,
  }),
)

export const HOLI_THEME_TEXT = folder.once[THEME_FILE] as string

const THEME_LOCAL_SEED = applyThemePatch(null, {})

/** @public */
export const GITIGNORE = '.gitignore'

export const coreSeed = (known: readonly PluginInfo[]): SeedContribution => ({
  id: 'core',
  once: {
    ...folder.once,
    [SETTINGS_FILE]: seedSettingsText(seedSettings('committed'), 'committed', known),
    [SETTINGS_LOCAL_FILE]: seedSettingsText(seedSettings('local'), 'local', known),
    [PLUGINS_FILE]: writePluginSettingsText({}, 'committed', known),
    [PLUGINS_LOCAL_FILE]: writePluginSettingsText({}, 'local', known),
    [THEME_LOCAL_FILE]: THEME_LOCAL_SEED,
    [MEMORY_INDEX]: MEMORY_INDEX_EMPTY,
    [SCRATCHPAD_PATH]: folder.once[SCRATCHPAD_PATH] as string,
  },
  shipped: folder.shipped,
  merge: {
    [GITIGNORE]: async (existing, fragments) =>
      vaultGitignore(existing, (fragments as string[][]).flat()),
  },
})
