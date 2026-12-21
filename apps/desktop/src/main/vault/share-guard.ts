import { readdir, realpath } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { isLocalOnlyPath } from '@holi/shared'
import { resolveRelative } from '@holi/shared/path-safety-node'

export interface PathMove {
  from: string
  to: string
}

export class UnconfirmedShareError extends Error {
  constructor(
    readonly from: string,
    readonly to: string,
  ) {
    super(`moving ${from} to ${to} would share it: confirm first`)
    this.name = 'UnconfirmedShareError'
  }
}

async function filesUnder(dir: string, prefix = ''): Promise<string[]> {
  const out: string[] = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`
    if (entry.isDirectory()) out.push(...(await filesUnder(join(dir, entry.name), rel)))
    else out.push(rel)
  }
  return out
}

async function movesSharingOnDisk(
  root: string,
  moves: readonly PathMove[],
  folders: readonly PathMove[] = [],
): Promise<PathMove[]> {
  const canonicalRoot = await realpath(root)
  const onDisk = async (rel: string) =>
    relative(canonicalRoot, await resolveRelative(root, rel))
      .split(sep)
      .join('/')
  const sharing: PathMove[] = []
  const consider = (from: string, to: string) => {
    if (isLocalOnlyPath(from) && !isLocalOnlyPath(to)) sharing.push({ from, to })
  }
  for (const move of moves) consider(await onDisk(move.from), await onDisk(move.to))
  for (const folder of folders) {
    const from = await onDisk(folder.from)
    for (const rel of await filesUnder(join(canonicalRoot, from))) {
      consider(`${from}/${rel}`, `${folder.to}/${rel}`)
    }
  }
  return sharing
}

export async function refuseUnconfirmedShare(
  root: string,
  share: boolean,
  moves: readonly PathMove[],
  folders: readonly PathMove[] = [],
): Promise<void> {
  const canonicalMoves = await movesSharingOnDisk(root, moves, folders)
  if (!share && canonicalMoves[0] !== undefined)
    throw new UnconfirmedShareError(canonicalMoves[0].from, canonicalMoves[0].to)
}
