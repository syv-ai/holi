import { constants } from 'node:fs'
import { lstat, open, realpath, stat, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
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
import { GITIGNORE } from './core'

const READ_ONLY = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)

export const LINK_NOT_FOLLOWED =
  'a link out of the vault, to a private or ignored file, or to nothing'

class SeedLinkError extends Error {
  constructor(readonly link: string) {
    super(`${link} is ${LINK_NOT_FOLLOWED}`)
    this.name = 'SeedLinkError'
  }
}

export const isRefusedLink = (error: unknown): error is SeedLinkError =>
  error instanceof SeedLinkError

const isPrivate = (rel: string): boolean =>
  isLocalOnlyPath(rel) || isMachineStatePath(rel) || isInIgnoredDir(rel)

const isLink = (abs: string): Promise<boolean> =>
  lstat(abs).then(
    (entry) => entry.isSymbolicLink(),
    () => false,
  )

async function whereItLeads(root: string, rel: string): Promise<{ abs: string; at: string }> {
  const top = await realpath(root)
  const abs = await resolveRelative(top, rel).catch((error: unknown) => {
    throw error instanceof PathSafetyError ? new SeedLinkError(rel) : error
  })
  if (abs === top) return { abs, at: '' }
  const at = toVaultRel(top, abs)
  if (at === null || (await exactPath(top, at)) === null) throw new SeedLinkError(rel)
  return { abs, at }
}

async function folderPlace(root: string, folder: string): Promise<string> {
  if (folder === '.') return realpath(root)
  try {
    const { abs, at } = await whereItLeads(root, folder)
    if (at.toLowerCase() !== folder.toLowerCase() && isPrivate(at)) throw new SeedLinkError(folder)
    return abs
  } catch (error) {
    if (isRefusedLink(error)) await folderPlace(root, dirname(folder))
    throw error
  }
}

const entryOf = async (root: string, rel: string): Promise<string> =>
  join(await folderPlace(root, dirname(rel)), basename(rel))

async function rootIgnoreFileWorks(root: string): Promise<boolean> {
  const abs = join(root, GITIGNORE)
  if (await isLink(abs)) return false
  try {
    const file = await open(abs, READ_ONLY)
    try {
      return (await file.stat()).isFile()
    } finally {
      await file.close()
    }
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
  }
}

async function mayBeIgnored(root: string, rel: string, target: string): Promise<boolean> {
  if (rel !== GITIGNORE && !(await rootIgnoreFileWorks(root))) return true
  let unanswered = false
  const ignored = await ignoredPaths(root, [target], () => (unanswered = true))
  return unanswered || ignored.length > 0
}

async function placeOf(root: string, rel: string): Promise<string> {
  const entry = await entryOf(root, rel)
  if (!(await isLink(entry))) return entry
  const { abs, at } = await whereItLeads(root, rel)
  if (isPrivate(at) || (await mayBeIgnored(root, rel, at))) throw new SeedLinkError(rel)
  return abs
}

export const isBehindRefusedLink = (root: string, rel: string): Promise<boolean> =>
  placeOf(root, rel).then(() => false, isRefusedLink)

export async function readSeedFile(root: string, rel: string): Promise<Buffer | null> {
  const abs = await placeOf(root, rel)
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
  await entryOf(root, rel)
    .then(unlink)
    .catch(() => undefined)
}

const said = new Set<string>()

export function sayLinkOnce(root: string, error: SeedLinkError): void {
  const key = `${root}\0${error.link}`
  if (said.has(key)) return
  said.add(key)
  console.error(`[seed] ${error.message}. Holi leaves it as it is and does not use it`)
}

export async function skipLinked(root: string, job: () => Promise<void>): Promise<boolean> {
  try {
    await job()
    return true
  } catch (error) {
    if (!isRefusedLink(error)) throw error
    sayLinkOnce(root, error)
    return false
  }
}
