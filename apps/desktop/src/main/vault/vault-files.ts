import { randomBytes } from 'node:crypto'
import { constants, lstatSync, renameSync } from 'node:fs'
import {
  chmod,
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { dirname, join, posix, relative, sep, win32 } from 'node:path'
import {
  GITKEEP,
  APP_LOG_FILE,
  SETTINGS_LOCAL_FILE,
  PLUGINS_LOCAL_FILE,
  THEME_LOCAL_FILE,
  IGNORED_DIRS,
  appBundleOf,
  isAppBundlePath,
  isInIgnoredDir,
  isLocalOnlyPath,
  OS_JUNK_FILES,
  vaultRelPath,
  type VaultRelPath,
} from '@holi/shared'
import { exactPath } from '@holi/shared/path-safety-node'
import { CapabilityError } from '../capabilities/error'

const TMP_MARKER = '.holi-tmp-'
export const TMP_IGNORE_LINE = `${TMP_MARKER}*`
const JUNK = new Set(OS_JUNK_FILES)

export function absPathFor(root: string, rel: VaultRelPath): string {
  return join(root, rel)
}

export async function readIfPresent(root: string, rel: VaultRelPath): Promise<Buffer | null> {
  const abs = absPathFor(root, rel)
  let at = root
  for (const part of rel.split('/')) {
    at = join(at, part)
    const entry = await lstat(at).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (entry === null) return null
    if (entry.isSymbolicLink()) throw new Error(`Cannot read ${rel} through a link`)
    if (at === abs && !entry.isFile()) throw new Error(`${rel} is not a regular file`)
  }
  return readFile(at)
}

export async function lockPath(root: string, rel: VaultRelPath): Promise<string> {
  return (await exactPath(root, rel)) ?? absPathFor(root, rel)
}

export async function linkOnTheWay(root: string, rel: VaultRelPath): Promise<string | null> {
  let path = ''
  for (const segment of rel.split('/')) {
    path = path === '' ? segment : `${path}/${segment}`
    const info = await lstat(join(root, path)).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (info === null) return null
    if (info.isSymbolicLink()) return path
  }
  return null
}

export async function isLinked(root: string, rel: VaultRelPath): Promise<boolean> {
  return (await linkOnTheWay(root, rel)) !== null
}

export function isLinkedSync(root: string, rel: VaultRelPath): boolean {
  let path = root
  for (const segment of rel.split('/')) {
    path = join(path, segment)
    try {
      if (lstatSync(path).isSymbolicLink()) return true
    } catch (error) {
      return (error as NodeJS.ErrnoException).code !== 'ENOENT'
    }
  }
  return false
}

export async function refuseLinked(root: string, rel: VaultRelPath): Promise<void> {
  if (await isLinked(root, rel)) {
    throw new CapabilityError(
      'FORBIDDEN',
      `${rel} is a link, or is in a linked folder, so Holi left it as it is.`,
    )
  }
}

const READ_UNLINKED = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)

export async function readForChange(root: string, rel: VaultRelPath): Promise<Buffer> {
  await refuseLinked(root, rel)
  const handle = await open(absPathFor(root, rel), READ_UNLINKED)
  try {
    await refuseLinked(root, rel)
    return await handle.readFile()
  } finally {
    await handle.close()
  }
}

export async function withFileLocks<T>(
  root: string,
  rels: readonly VaultRelPath[],
  work: () => Promise<T>,
): Promise<T> {
  const keys = [...new Set(await Promise.all(rels.map((rel) => lockPath(root, rel))))].sort()
  const take = (i: number): Promise<T> =>
    i === keys.length ? work() : withFileLock(keys[i]!, () => take(i + 1))
  return take(0)
}

export function toVaultRel(root: string, absPath: string): VaultRelPath | null {
  const rel = relative(root, absPath)
  if (!rel || rel.startsWith('..') || rel === absPath) return null
  try {
    return vaultRelPath(rel.split(sep).join('/'))
  } catch {
    return null
  }
}

function drivePath(path: string, platform: NodeJS.Platform): string {
  return platform === 'win32'
    ? path.replace(/^\/([A-Za-z])(?=\/|$)/, (_, drive: string) => `${drive.toUpperCase()}:`)
    : path
}

function toSlashes(path: string, platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? path.replaceAll('\\', '/') : path
}

export function pathUnderRoot(
  root: string,
  typed: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const path = toSlashes(drivePath(typed, platform), platform)
  const top = `${toSlashes(root, platform).replace(/\/+$/, '')}/`
  const fold = (text: string) => (platform === 'win32' ? text.toLowerCase() : text)
  return fold(path).startsWith(fold(top)) ? path.slice(top.length) : path
}

export function typedVaultPath(
  root: string,
  typed: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const api = platform === 'win32' ? win32 : posix
  const spelled = drivePath(typed, platform)
  const rel = api.isAbsolute(spelled) ? api.relative(root, spelled) : spelled
  return toSlashes(rel, platform).replace(/^\.\//, '')
}

export function isNonContentPath(rel: string): boolean {
  const base = rel.slice(rel.lastIndexOf('/') + 1)
  if (isInIgnoredDir(rel)) return true
  return base.startsWith(TMP_MARKER) || JUNK.has(base)
}

/** @public */
export function isIgnoredPath(rel: string): boolean {
  return isNonContentPath(rel) || isLocalOnlyPath(rel)
}

export function isWatchIgnoredPath(rel: string): boolean {
  if (isNonContentPath(rel)) return true
  if (rel === THEME_LOCAL_FILE || rel === SETTINGS_LOCAL_FILE || rel === PLUGINS_LOCAL_FILE)
    return false
  const bundle = isAppBundlePath(rel) ? rel : appBundleOf(rel)
  if (bundle !== null && rel.slice(bundle.length + 1).toLowerCase() === APP_LOG_FILE) return true
  if (bundle !== null && isLocalOnlyPath(bundle)) return false
  return isLocalOnlyPath(rel)
}

export function tmpPathIn(dir: string): string {
  return join(dir, `${TMP_MARKER}${randomBytes(6).toString('hex')}`)
}

export async function writeAtomic(
  root: string,
  rel: VaultRelPath,
  data: string | Uint8Array,
  assertCurrent?: () => void | Promise<void>,
  assertUnchanged?: () => void,
  requestedMode?: number,
  onRenamed?: (kind: 'added' | 'changed', updatedAt: string) => void,
): Promise<void> {
  const abs = absPathFor(root, rel)
  const tmp = tmpPathIn(dirname(abs))
  await assertCurrent?.()
  await mkdir(dirname(abs), { recursive: true })
  let tempMayExist = false
  try {
    await assertCurrent?.()
    let kind: 'added' | 'changed' = 'changed'
    const mode =
      requestedMode ??
      (await lstat(abs).then(
        (replaced) => (replaced.isFile() ? replaced.mode & 0o777 : undefined),
        (error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') kind = 'added'
          return undefined
        },
      ))
    tempMayExist = true
    await writeFile(tmp, data, { mode })
    if (mode !== undefined) await chmod(tmp, mode).catch(() => {})
    const updatedAt = onRenamed === undefined ? undefined : (await stat(tmp)).mtime.toISOString()
    await assertCurrent?.()
    if (assertUnchanged === undefined) await rename(tmp, abs)
    else {
      assertUnchanged()
      renameSync(tmp, abs)
    }
    if (updatedAt !== undefined) onRenamed?.(kind, updatedAt)
  } finally {
    if (tempMayExist) await rm(tmp, { force: true }).catch(() => {})
  }
}

const fileQueues = new Map<string, Promise<void>>()

export function withFileLock<T>(abs: string, work: () => Promise<T>): Promise<T> {
  const run = (fileQueues.get(abs) ?? Promise.resolve()).then(work)
  const tail = run.then(
    () => {},
    () => {},
  )
  fileQueues.set(abs, tail)
  void tail.then(() => {
    if (fileQueues.get(abs) === tail) fileQueues.delete(abs)
  })
  return run
}

export async function removeDocFile(root: string, rel: VaultRelPath): Promise<void> {
  await rm(absPathFor(root, rel), { force: true })
}

export async function pruneEmptiedFolder(root: string, rel: VaultRelPath): Promise<void> {
  const prune = async (dir: string): Promise<boolean> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => null)
    if (entries === null) return false
    let empty = true
    for (const e of entries) {
      const path = join(dir, e.name)
      if (e.isDirectory()) empty = (await prune(path)) && empty
      else if (e.name === GITKEEP) await rm(path, { force: true })
      else empty = false
    }
    if (empty) await rm(dir, { recursive: true, force: true })
    return empty
  }
  await prune(absPathFor(root, rel))
}

export async function carryFolder(
  root: string,
  from: VaultRelPath,
  to: VaultRelPath,
): Promise<void> {
  if (to === from || to.startsWith(`${from}/`)) return
  const carry = async (src: string, dest: string): Promise<void> => {
    const entries = await readdir(src, { withFileTypes: true }).catch(() => null)
    if (entries === null) return
    await mkdir(dest, { recursive: true })
    for (const e of entries) {
      const taken = await lstat(join(dest, e.name)).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null
        throw error
      })
      if (taken === null) await rename(join(src, e.name), join(dest, e.name))
      else if (e.isDirectory() && taken.isDirectory())
        await carry(join(src, e.name), join(dest, e.name))
    }
  }
  await carry(absPathFor(root, from), absPathFor(root, to))
  await pruneEmptiedFolder(root, from)
}

export async function moveDocFile(
  root: string,
  from: VaultRelPath,
  to: VaultRelPath,
): Promise<void> {
  await refuseLinked(root, to)
  const dest = absPathFor(root, to)
  await mkdir(dirname(dest), { recursive: true })
  await refuseLinked(root, from)
  await refuseLinked(root, to)
  await rename(absPathFor(root, from), dest)
}

export async function listFiles(
  root: string,
  prefix = '',
  onIncomplete?: () => void,
): Promise<string[]> {
  const out: string[] = []
  const entries = await readdir(join(root, prefix), { withFileTypes: true }).catch(() => {
    onIncomplete?.()
    return []
  })
  for (const e of entries) {
    const rel = prefix ? `${prefix}/${e.name}` : e.name
    if (IGNORED_DIRS.has(e.name)) continue
    if (e.isDirectory()) out.push(...(await listFiles(root, rel, onIncomplete)))
    else if (e.isFile()) out.push(rel)
  }
  return out
}
