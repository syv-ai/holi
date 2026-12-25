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
import { closeSync, fstatSync, lstatSync, openSync, readFileSync, realpathSync } from 'node:fs'
import { constants } from 'node:fs'
import { dirname, join } from 'node:path'
import { exactPathSync } from '@holi/shared/path-safety-node'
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

type SettingsFileFault = 'linked' | 'unparseable' | 'unreadable'

const deletingIt = (file: SettingsFile) =>
  isLocalOnlyPath(file)
    ? 'delete it, which resets everything it sets on this machine'
    : 'delete it, which resets everything it sets for everyone who uses this vault'

const FAULT_MESSAGE: Record<SettingsFileFault, (file: SettingsFile) => string> = {
  linked: (file) =>
    `${file} is a link or is in a linked folder, and Holi changes settings only in files that are in the vault themselves, so nothing was saved. Put a regular file or folder in place of the link and try again, or make the change by hand.`,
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

function readForUpdate(root: string, file: SettingsFile): { text: string; bytes: Buffer } | null {
  try {
    const canonicalRoot = realpathSync(root)
    const relParent = dirname(file)
    const canonicalParent = exactPathSync(root, relParent)
    if (canonicalParent !== join(canonicalRoot, relParent))
      throw new SettingsFileFaultError(file, 'linked')
    const abs = join(canonicalParent, file.slice(relParent.length + 1))
    try {
      const target = lstatSync(abs)
      if (target.isSymbolicLink()) throw new SettingsFileFaultError(file, 'linked')
      if (!target.isFile() || exactPathSync(root, file) !== abs) throw new Error('unsafe target')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    const fd = openSync(abs, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      if (!fstatSync(fd).isFile()) throw new Error('not a regular file')
      const bytes = readFileSync(fd)
      return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), bytes }
    } finally {
      closeSync(fd)
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    if (error instanceof SettingsFileFaultError) throw error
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
    const snapshot = readForUpdate(root, file)
    const current = snapshot?.text ?? null
    if (current !== null && !READABLE[file](current))
      throw new SettingsFileFaultError(file, 'unparseable')
    try {
      await writeAtomic(root, rel, change(current), beforeWrite, () => {
        const latest = readForUpdate(root, file)
        if (
          snapshot === null
            ? latest !== null
            : latest === null || !latest.bytes.equals(snapshot.bytes)
        )
          throw new ChangedMeanwhileError()
      })
      return true
    } catch (error) {
      if (error instanceof ChangedMeanwhileError) return false
      throw error
    }
  }
  await withFileLock(join(root, `${file}.settings-order`), async () => {
    await withFileLock(await lockPath(root, rel), async () => {
      while (!(await attempt()));
    })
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
