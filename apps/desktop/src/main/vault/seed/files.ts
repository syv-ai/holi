import { constants } from 'node:fs'
import { lstat, open, readlink, realpath, stat, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import {
  isInIgnoredDir,
  isLocalOnlyPath,
  isMachineStatePath,
  PathSafetyError,
  vaultRelPath,
} from '@holi/shared'
import { exactPath, resolveRelative } from '@holi/shared/path-safety-node'
import { ignoredPaths } from '../git-ignored'
import { toVaultRel, writeAtomic } from '../vault-files'

const READ_ONLY = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)

class SeedLinkError extends Error {
  constructor(
    rel: string,
    readonly leads: 'away' | 'nowhere',
  ) {
    super(
      leads === 'away'
        ? `${rel} is reached through a link that leads out of the vault or to a private file`
        : `${rel} is reached through a link to nothing`,
    )
    this.name = 'SeedLinkError'
  }
}

export const leadsAway = (error: unknown): boolean =>
  error instanceof SeedLinkError && error.leads === 'away'

const isPrivate = (rel: string): boolean =>
  isLocalOnlyPath(rel) || isMachineStatePath(rel) || isInIgnoredDir(rel)

async function brokenLinkLeads(top: string, at: string): Promise<'away' | 'nowhere'> {
  let abs = top
  for (const part of at.split('/')) {
    abs = join(abs, part)
    const link = await readlink(abs).catch(() => null)
    if (link === null) continue
    const target = toVaultRel(top, resolve(dirname(abs), link))
    return target === null || isPrivate(target) ? 'away' : 'nowhere'
  }
  return 'nowhere'
}

async function placeOf(root: string, rel: string): Promise<string> {
  const top = await realpath(root)
  const abs = await resolveRelative(top, rel).catch((error: unknown) => {
    throw error instanceof PathSafetyError ? new SeedLinkError(rel, 'away') : error
  })
  if (abs === top) return abs
  const at = toVaultRel(top, abs)
  if (at === null) throw new SeedLinkError(rel, 'away')
  if ((await exactPath(top, at)) === null)
    throw new SeedLinkError(rel, await brokenLinkLeads(top, at))
  if (at.toLowerCase() !== rel.toLowerCase() && isPrivate(at)) throw new SeedLinkError(rel, 'away')
  return abs
}

async function entryOf(root: string, rel: string): Promise<string> {
  const folder = dirname(rel)
  return join(folder === '.' ? await realpath(root) : await placeOf(root, folder), basename(rel))
}

async function readablePlace(root: string, rel: string): Promise<string> {
  const abs = await placeOf(root, rel)
  if (abs === (await entryOf(root, rel))) return abs
  const target = toVaultRel(await realpath(root), abs)
  if (target !== null && (await ignoredPaths(root, [target])).length > 0)
    throw new SeedLinkError(rel, 'away')
  return abs
}

export async function readSeedFile(root: string, rel: string): Promise<Buffer | null> {
  const abs = await readablePlace(root, rel)
  const file = await open(abs, READ_ONLY).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (file === null) return null
  try {
    if ((await placeOf(root, rel)) !== abs) throw new Error(`${rel} moved while it was read`)
    if (!(await file.stat()).isFile()) throw new Error(`${rel} is not a regular file`)
    return await file.readFile()
  } finally {
    await file.close()
  }
}

export async function seedEntryExists(root: string, rel: string): Promise<boolean> {
  return lstat(await entryOf(root, rel)).then(
    () => true,
    (error: NodeJS.ErrnoException) => error.code !== 'ENOENT' && error.code !== 'ENOTDIR',
  )
}

export const leadsToFile = (root: string, rel: string): Promise<boolean> =>
  stat(join(root, rel)).then(
    (entry) => entry.isFile(),
    () => false,
  )

export async function writeSeedFile(
  root: string,
  rel: string,
  data: string | Uint8Array,
): Promise<void> {
  const entry = await entryOf(root, rel)
  await writeAtomic(dirname(entry), vaultRelPath(basename(entry)), data, async () => {
    if ((await entryOf(root, rel)) !== entry) throw new Error(`${rel} moved while it was written`)
  })
}

export async function createSeedFile(
  root: string,
  rel: string,
  data: string | Uint8Array,
): Promise<boolean> {
  return writeFile(await entryOf(root, rel), data, { flag: 'wx' }).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'EEXIST') return false
      throw error
    },
  )
}

export async function removeSeedFile(root: string, rel: string): Promise<void> {
  await unlink(await entryOf(root, rel)).catch(() => undefined)
}

export async function skipLinked(job: () => Promise<void>): Promise<boolean> {
  try {
    await job()
    return true
  } catch (error) {
    if (!(error instanceof SeedLinkError)) throw error
    console.error(`[seed] ${error.message}, so nothing was written there`)
    return false
  }
}

export const logReplacedLink = (rel: string): void =>
  console.error(
    `[seed] ${rel} was a link out of the vault or to a private file. It is now a file with Holi's own text, and what it led to was not read or changed`,
  )
