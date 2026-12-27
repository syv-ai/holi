import { access, constants, lstat, readdir, realpath } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { quoteIdentifier, SCHEDULES_DIR, scheduleFileNameError } from '@holi/shared'
import { exactPath } from '@holi/shared/path-safety-node'
import { CapabilityError } from '../../../main/plugin-api'

export type SchedulePathFault = 'linked' | 'spelled' | 'unreadable'

type SchedulePath = { abs: string } | { fault: SchedulePathFault; message: string; onDisk?: string }

export class SchedulesFolderFault extends CapabilityError {
  constructor(
    readonly fault: SchedulePathFault,
    message: string,
  ) {
    super('UNAVAILABLE', message)
  }
}

async function refusal(root: string, path: string): Promise<SchedulePath> {
  const shown = quoteIdentifier(path)
  let at = await realpath(root).catch(() => null)
  const nameError = scheduleFileNameError(path)
  if (at === null || nameError !== null) {
    const why = nameError ?? 'the vault folder cannot be read'
    return { fault: 'unreadable', message: `${shown} cannot be used: ${why}.` }
  }
  const onDisk = path.split('/')
  for (const [n, part] of onDisk.entries()) {
    const next = join(at, part)
    const info = await lstat(next).catch(() => null)
    if (info === null || info.isSymbolicLink()) break
    const real = await realpath(next).catch(() => null)
    if (real === null) break
    onDisk[n] = basename(real)
    at = real
  }
  const spelled = onDisk.join('/')
  return spelled === path
    ? {
        fault: 'linked',
        message: `${shown} is reached through a link. An automation is a plain file in a plain folder of the vault.`,
      }
    : {
        fault: 'spelled',
        onDisk: spelled,
        message:
          spelled.normalize() === path.normalize()
            ? shown +
              ' uses a different Unicode normalization on disk. Rename it using the exact spelling.'
            : `${shown} is stored as ${quoteIdentifier(spelled)} in this vault. Holi uses the exact spelling only: rename what is stored.`,
      }
}

export async function schedulePath(root: string, path: string): Promise<SchedulePath> {
  const abs = await exactPath(root, path)
  if (abs === null) return refusal(root, path)
  if (path !== SCHEDULES_DIR) {
    const info = await lstat(abs).catch(() => null)
    if (info?.isFile() && info.nlink !== 1)
      return {
        fault: 'linked',
        message: quoteIdentifier(path) + ' has another link. Use a separate file.',
      }
  }
  return { abs }
}

const UNLISTED: Readonly<Record<string, string>> = {
  EACCES: 'Holi has no permission to open it',
  EPERM: 'Holi has no permission to open it',
  ENOTDIR: 'a file is where the folder should be',
}

export async function listSchedulesFolder(
  root: string,
): Promise<{ abs: string; names: string[] } | SchedulesFolderFault> {
  const folder = await schedulePath(root, SCHEDULES_DIR)
  if ('fault' in folder) return new SchedulesFolderFault(folder.fault, folder.message)
  try {
    const names = await readdir(folder.abs)
    await access(folder.abs, constants.X_OK)
    return { abs: folder.abs, names }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? 'unknown error'
    if (code === 'ENOENT') return { abs: folder.abs, names: [] }
    return new SchedulesFolderFault(
      'unreadable',
      `${quoteIdentifier(SCHEDULES_DIR)} cannot be read: ${UNLISTED[code] ?? code}.`,
    )
  }
}
