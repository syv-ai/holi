import { lstat, open, realpath, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import {
  isInIgnoredDir,
  isLocalOnlyPath,
  isMachineStatePath,
  PathSafetyError,
  SCRATCHPAD_PATH,
  type VaultRelPath,
} from '@holi/shared'
import { exactPath, resolveRelative } from '@holi/shared/path-safety-node'
import { CapabilityError } from '../capabilities/error'
import {
  absPathFor,
  linkOnTheWay,
  lockPath,
  READ_UNLINKED,
  toVaultRel,
  withFileLock,
  writeAtomic,
} from './vault-files'

const refused = (link: string, reason: string): CapabilityError =>
  new CapabilityError(
    'FORBIDDEN',
    `${link} is a link that leads ${reason}. Holi does not open or save files through it.`,
  )

function isPrivate(rel: string): boolean {
  const folded = rel.toLowerCase()
  return isLocalOnlyPath(folded) || isMachineStatePath(folded) || isInIgnoredDir(folded)
}

const isLink = (root: string, rel: VaultRelPath): Promise<boolean> =>
  lstat(absPathFor(root, rel)).then(
    (entry) => entry.isSymbolicLink(),
    () => false,
  )

const isFolder = (root: string, rel: VaultRelPath): Promise<boolean> =>
  stat(absPathFor(root, rel)).then(
    (entry) => entry.isDirectory(),
    () => false,
  )

export async function placeInVault(root: string, rel: VaultRelPath): Promise<VaultRelPath> {
  const link = await linkOnTheWay(root, rel)
  if (link === null) return rel
  const top = await realpath(root)
  const abs = await resolveRelative(top, rel).catch((error: unknown) => {
    throw error instanceof PathSafetyError ? refused(link, 'out of the vault') : error
  })
  if (abs === top) throw refused(link, 'to the whole vault')
  const place = toVaultRel(top, abs)
  if (place === null || (await exactPath(top, place)) === null) throw refused(link, 'to nothing')
  if (isPrivate((await isLink(root, rel)) ? place : dirname(place)))
    throw refused(link, 'to a place in the vault that is never shared')
  return place
}

async function documentPlace(root: string, rel: VaultRelPath): Promise<VaultRelPath> {
  if (rel.toLowerCase() === SCRATCHPAD_PATH.toLowerCase() && (await isLink(root, rel)))
    throw new CapabilityError('FORBIDDEN', 'scratchpad path cannot be a symlink')
  const place = await placeInVault(root, rel)
  if (place !== rel && (await isFolder(root, place))) {
    throw refused((await linkOnTheWay(root, rel)) ?? rel, 'to a folder')
  }
  return place
}

async function assertStillAt(root: string, rel: VaultRelPath, place: VaultRelPath): Promise<void> {
  if ((await documentPlace(root, rel)) !== place)
    throw new CapabilityError('CONFLICT', `${rel} was replaced while Holi used it. Try again.`)
}

export async function readDocument(root: string, rel: VaultRelPath): Promise<Buffer> {
  const place = await documentPlace(root, rel)
  const file = await open(absPathFor(root, place), READ_UNLINKED)
  try {
    await assertStillAt(root, rel, place)
    return await file.readFile()
  } finally {
    await file.close()
  }
}

export async function writeDocument(
  root: string,
  rel: VaultRelPath,
  data: string | Uint8Array,
  assertCurrent?: (place: VaultRelPath) => void | Promise<void>,
): Promise<void> {
  const place = await documentPlace(root, rel)
  await withFileLock(await lockPath(root, place), () =>
    writeAtomic(root, place, data, async () => {
      await assertStillAt(root, rel, place)
      await assertCurrent?.(place)
    }),
  )
}
