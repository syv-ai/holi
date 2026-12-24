import {
  ICONS_FILE,
  PLUGINS_FILE,
  PLUGINS_LOCAL_FILE,
  SETTINGS_FILE,
  SETTINGS_LOCAL_FILE,
  THEME_FILE,
  THEME_LOCAL_FILE,
  isSettingsTextReadable,
  isThemeTextReadable,
  vaultRelPath,
} from '@holi/shared'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { CapabilityError } from '../capabilities/error'
import { lockPath, withFileLock, writeAtomic } from './vault-files'

const READABLE = {
  [SETTINGS_FILE]: isSettingsTextReadable,
  [SETTINGS_LOCAL_FILE]: isSettingsTextReadable,
  [PLUGINS_FILE]: isSettingsTextReadable,
  [PLUGINS_LOCAL_FILE]: isSettingsTextReadable,
  [ICONS_FILE]: isSettingsTextReadable,
  [THEME_FILE]: isThemeTextReadable,
  [THEME_LOCAL_FILE]: isThemeTextReadable,
}

type SettingsFile = keyof typeof READABLE

type SettingsFileFault = 'unparseable' | 'unreadable'

const FAULT_MESSAGE: Record<SettingsFileFault, (file: SettingsFile) => string> = {
  unparseable: (file) =>
    `${file} has a mistake in it that Holi cannot read past, so nothing was saved and the file is as you left it. Correct it by hand, then try again.`,
  unreadable: (file) =>
    `Holi could not open ${file}, so nothing was saved and the file is as you left it. Check that you have permission to read it, then try again.`,
}

class SettingsFileFaultError extends CapabilityError {
  constructor(
    readonly file: SettingsFile,
    readonly reason: SettingsFileFault,
    cause?: unknown,
  ) {
    super('UNAVAILABLE', FAULT_MESSAGE[reason](file))
    this.name = 'SettingsFileFaultError'
    if (cause !== undefined) this.cause = cause
  }
}

function readForUpdate(root: string, file: SettingsFile): string | null {
  let text: string
  try {
    text = readFileSync(join(root, file), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw new SettingsFileFaultError(file, 'unreadable', error)
  }
  if (!READABLE[file](text)) throw new SettingsFileFaultError(file, 'unparseable')
  return text
}

class ChangedMeanwhileError extends Error {}

export async function updateSettingsFile(
  root: string,
  file: SettingsFile,
  change: (text: string | null) => string,
  beforeWrite?: () => void | Promise<void>,
): Promise<void> {
  const rel = vaultRelPath(file)
  const attempt = async (): Promise<boolean> => {
    await beforeWrite?.()
    const current = readForUpdate(root, file)
    try {
      await writeAtomic(root, rel, change(current), async () => {
        await beforeWrite?.()
        if (readForUpdate(root, file) !== current) throw new ChangedMeanwhileError()
      })
      return true
    } catch (error) {
      if (error instanceof ChangedMeanwhileError) return false
      throw error
    }
  }
  await withFileLock(await lockPath(root, rel), async () => {
    while (!(await attempt()));
  })
}

export async function allWritten(writes: readonly Promise<void>[]): Promise<void> {
  for (const result of await Promise.allSettled(writes)) {
    if (result.status === 'rejected') throw result.reason
  }
}
