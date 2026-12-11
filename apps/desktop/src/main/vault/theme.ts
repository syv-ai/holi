import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  THEME_FILE,
  THEME_LOCAL_FILE,
  applyThemePatch,
  parseVaultTheme,
  replaceThemeMode,
  resolveTheme,
  type ResolvedTheme,
  type ThemeMode,
  type ThemePatch,
} from '@holi/shared'
import { HOLI_THEME_TEXT } from './seed/core'

/** @public */
export { THEME_FILE, THEME_LOCAL_FILE }

async function readOrNull(abs: string): Promise<string | null> {
  try {
    return await readFile(abs, 'utf8')
  } catch {
    return null
  }
}

export async function readVaultTheme(root: string): Promise<ResolvedTheme> {
  const [committed, local] = await Promise.all([
    readOrNull(join(root, THEME_FILE)),
    readOrNull(join(root, THEME_LOCAL_FILE)),
  ])
  return resolveTheme(committed, local)
}

export function holiTheme(): { light: Record<string, string>; dark: Record<string, string> } {
  const parsed = parseVaultTheme(HOLI_THEME_TEXT)
  return { light: parsed?.light ?? {}, dark: parsed?.dark ?? {} }
}

export async function resetVaultTheme(root: string, mode: ThemeMode): Promise<void> {
  const holi = holiTheme()[mode]
  await Promise.all([
    writeThemeFile(join(root, THEME_FILE), (text) => replaceThemeMode(text, mode, holi)),
    writeThemeFile(join(root, THEME_LOCAL_FILE), (text) => replaceThemeMode(text, mode, {})),
  ])
}

async function writeThemeFile(abs: string, next: (text: string | null) => string): Promise<void> {
  const text = next(await readOrNull(abs))
  await mkdir(dirname(abs), { recursive: true })
  const tmp = `${abs}.tmp`
  await writeFile(tmp, text, 'utf8')
  await rename(tmp, abs)
}

export type ThemeLayer = 'committed' | 'local'

export async function writeVaultTheme(
  root: string,
  layer: ThemeLayer,
  patch: ThemePatch,
): Promise<void> {
  if (patch.light === undefined && patch.dark === undefined) return
  const abs = join(root, layer === 'committed' ? THEME_FILE : THEME_LOCAL_FILE)
  await writeThemeFile(abs, (text) => applyThemePatch(text, patch))
}
