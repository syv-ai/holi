import { lstat, realpath } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { quoteIdentifier, scheduleFileNameError } from '@holi/shared'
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
        message: `${shown} is stored as ${quoteIdentifier(spelled)} in this vault. Holi uses the exact spelling only: rename what is stored.`,
      }
}

export async function schedulePath(root: string, path: string): Promise<SchedulePath> {
  const abs = await exactPath(root, path)
  return abs === null ? refusal(root, path) : { abs }
}
