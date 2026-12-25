import {
  applyThemePatch,
  LOCAL_ONLY_IGNORE_LINES,
  OS_JUNK_FILES,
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
import { TMP_IGNORE_LINE } from '../vault-files'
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

const LOCAL_ONLY_HEADER = '# Machine-local, never committed. Managed by Holi.'
const OS_JUNK_HEADER = '# OS junk, never committed. Managed by Holi.'

export function gitignoreWith(
  existing: string | null,
  lines: readonly string[],
  header: string = LOCAL_ONLY_HEADER,
): string | null {
  const present = new Set((existing ?? '').split('\n').map((l) => l.trim()))
  const missing = [...new Set(lines)].filter((line) => !present.has(line))
  if (missing.length === 0) return null

  if (existing === null || existing.trim() === '') {
    return `${header}\n${missing.join('\n')}\n`
  }
  const base = existing.endsWith('\n') ? existing : `${existing}\n`
  return `${base}\n${header}\n${missing.join('\n')}\n`
}

export function vaultGitignore(
  existing: string | null,
  fragments: readonly string[] = [],
): string | null {
  const local = gitignoreWith(existing, [...LOCAL_ONLY_IGNORE_LINES, TMP_IGNORE_LINE, ...fragments])
  return gitignoreWith(local ?? existing, OS_JUNK_FILES, OS_JUNK_HEADER) ?? local
}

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
