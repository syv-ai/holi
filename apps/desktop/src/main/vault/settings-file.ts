import {
  ICONS_FILE,
  PLUGINS_FILE,
  PLUGINS_LOCAL_FILE,
  SETTINGS_FILE,
  SETTINGS_LOCAL_FILE,
  THEME_FILE,
  THEME_LOCAL_FILE,
  isLocalOnlyPath,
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

const deletingIt = (file: SettingsFile) =>
  isLocalOnlyPath(file)
    ? 'delete it, which resets everything it sets on this machine'
    : 'delete it, which resets everything it sets for everyone who uses this vault'

const FAULT_MESSAGE: Record<SettingsFileFault, (file: SettingsFile) => string> = {
  unparseable: (file) =>
    `${file} has a mistake in it that Holi cannot read past, so nothing was saved and the file is as you left it. Correct it by hand, or ${deletingIt(file)}. Then try again.`,
  unreadable: (file) =>
    `Holi could not open ${file}, so nothing was saved and the file is as you left it. Check that you have permission to read it, or ${deletingIt(file)}. Then try again.`,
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
  try {
    return readFileSync(join(root, file), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw new SettingsFileFaultError(file, 'unreadable', error)
  }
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
    if (current !== null && !READABLE[file](current))
      throw new SettingsFileFaultError(file, 'unparseable')
    try {
      await writeAtomic(root, rel, change(current), beforeWrite, () => {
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
  const failures: unknown[] = (await Promise.allSettled(writes)).flatMap((result) =>
    result.status === 'rejected' ? [result.reason] : [],
  )
  const refusals = failures.filter((failure) => failure instanceof SettingsFileFaultError)
  if (refusals.length > 1)
    throw new CapabilityError('UNAVAILABLE', refusals.map(({ message }) => message).join(' '))
  if (failures.length > 0) throw failures[0]
}
