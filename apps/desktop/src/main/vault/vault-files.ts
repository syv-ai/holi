/** Disk plumbing for the working copy. Every write is tmp+rename in the same
 * directory so the agent's Read never sees a torn file; every path from disk
 * re-validates through vaultRelPath. */
import { randomBytes } from 'node:crypto'
import { mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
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

const TMP_MARKER = '.holi-tmp-'
/** The `.gitignore` line for those files, at any depth. One killed mid-write
 *  outlives its rename, and `git add -A` would publish it. */
export const TMP_IGNORE_LINE = `${TMP_MARKER}*`
const JUNK = new Set(OS_JUNK_FILES)

export function absPathFor(root: string, rel: VaultRelPath): string {
  return join(root, rel)
}

/** The key a file is locked by (`withFileLock`): its canonical path, the one
 *  `exactPath` gives every checked write, so two writers of one file wait on
 *  each other even when the vault is reached through a link; the lexical
 *  path for a name `exactPath` refuses. */
export async function lockPath(root: string, rel: VaultRelPath): Promise<string> {
  return (await exactPath(root, rel)) ?? absPathFor(root, rel)
}

/**
 * `withFileLock` over several files at once, for work that removes or moves
 * them together (a delete, a rename, a folder move): a writer that checks one
 * file before writing another beside it waits for the whole of it, never
 * slipping in between two of its files. The locks are taken in one order, so
 * two such callers over the same files cannot each hold what the other waits
 * for. `work` must not take any of these locks itself.
 */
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

/** abs → validated vault-relative ('/'-separated), or null when outside/unsafe. */
export function toVaultRel(root: string, absPath: string): VaultRelPath | null {
  const rel = relative(root, absPath)
  if (!rel || rel.startsWith('..') || rel === absPath) return null
  try {
    return vaultRelPath(rel.split(sep).join('/'))
  } catch {
    return null
  }
}

/** Git Bash's `/c/Users/…` as `C:/Users/…` on Windows, where an agent's shell
 *  spells a path that way; untouched elsewhere, where `/c/…` is a plain path. */
function drivePath(path: string, platform: NodeJS.Platform): string {
  return platform === 'win32'
    ? path.replace(/^\/([A-Za-z])(?=\/|$)/, (_, drive: string) => `${drive.toUpperCase()}:`)
    : path
}

/** `path` with `/` for the separator on Windows, and untouched elsewhere,
 *  where a backslash is a character in a name. */
function toSlashes(path: string, platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? path.replaceAll('\\', '/') : path
}

/**
 * `typed` with the vault at `root` cut off its front, written with `/`; `typed`
 * itself (also with `/`) when it does not start there. On Windows either
 * separator and either case match, as the file system reads them.
 */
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

/**
 * The vault path a typed path names, for `vaultRelPath` to validate: an
 * absolute path inside the vault at `root` becomes its vault-relative one
 * (an agent's tools print the absolute form), and a relative one only drops a
 * leading `./`. On Windows either separator is read and the result has `/`,
 * which is all `vaultRelPath` accepts; its `..` or drive-letter form for a
 * path outside the vault is for `vaultRelPath` to refuse.
 */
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

/**
 * Paths that are **never vault content at all** — directories we never walk
 * (`.git`, `node_modules`), tmp write-files, and OS junk. This is distinct from
 * *local-only* files (`*.local.*`): those ARE the user's content — the tree
 * shows them (under show-hidden) and the agent reads them — they just never get
 * committed (`.gitignore`). The vault store filters on THIS, so local files
 * reach the snapshot; git is what keeps them out of a commit.
 */
export function isNonContentPath(rel: string): boolean {
  const base = rel.slice(rel.lastIndexOf('/') + 1)
  if (isInIgnoredDir(rel)) return true
  return base.startsWith(TMP_MARKER) || JUNK.has(base)
}

/**
 * Non-content **plus** local-only: the base of what the watcher ignores
 * (`isWatchIgnoredPath`). A change to `.holi/state/context.local.json`
 * (rewritten every agent turn) must not storm the rescan loop. The snapshot uses `isNonContentPath` instead, so those files
 * still appear in the tree — refreshed on the periodic heal rather than live.
 * @public exported for its test
 */
export function isIgnoredPath(rel: string): boolean {
  return isNonContentPath(rel) || isLocalOnlyPath(rel)
}

/**
 * What the watcher ignores: `isIgnoredPath`, minus the local files that must
 * still reload live.
 *
 *  - **The personal theme.** It stays uncommitted and out of the snapshot's
 *    notes, but editing it has to restyle the app at once.
 *  - **The personal settings.** An edit there (the appearance, say) has to
 *    take effect the way the committed file's does.
 *  - **A personal app** (`Mine.local.app`) and everything in it. The watcher
 *    prunes an ignored directory's whole subtree, so without this the agent
 *    writes the app and nothing appears until the periodic heal. A bundle
 *    inside a local folder that is not itself a bundle (`x.local/Foo.app`) is
 *    pruned with that folder and still waits for the heal.
 *
 * Seeing them is watch-only: it puts nothing into a commit.
 */
export function isWatchIgnoredPath(rel: string): boolean {
  if (isNonContentPath(rel)) return true
  if (rel === THEME_LOCAL_FILE || rel === SETTINGS_LOCAL_FILE || rel === PLUGINS_LOCAL_FILE)
    return false
  // Only a bundle that is itself local: a `.local.` file inside a shared app
  // stays unwatched like any other.
  const bundle = isAppBundlePath(rel) ? rel : appBundleOf(rel)
  // An app's log is written as it runs; watching it would rescan the vault on
  // every line, in a personal app most of all.
  if (bundle !== null && rel.slice(bundle.length + 1).toLowerCase() === APP_LOG_FILE) return true
  if (bundle !== null && isLocalOnlyPath(bundle)) return false
  return isLocalOnlyPath(rel)
}

/** A fresh path for a file Holi writes and nobody else sees: the watcher, the
 *  scanner and the snapshot all skip the marker (`isNonContentPath`). */
export function tmpPathIn(dir: string): string {
  return join(dir, `${TMP_MARKER}${randomBytes(6).toString('hex')}`)
}

export async function writeAtomic(
  root: string,
  rel: VaultRelPath,
  data: string | Uint8Array,
  assertCurrent?: () => void | Promise<void>,
): Promise<void> {
  const abs = absPathFor(root, rel)
  const tmp = tmpPathIn(dirname(abs))
  await assertCurrent?.()
  await mkdir(dirname(abs), { recursive: true })
  let tempMayExist = false
  try {
    await assertCurrent?.()
    // A string still defaults to utf8; a Uint8Array/Buffer writes bytes verbatim —
    // the branded templates seed binary fonts + logo through this same writer.
    tempMayExist = true
    await writeFile(tmp, data)
    await assertCurrent?.()
    await rename(tmp, abs)
  } finally {
    // Cancellation may happen after the temporary file was created. This file
    // is ours, so removing it remains safe after the caller's authority expires.
    if (tempMayExist) await rm(tmp, { force: true }).catch(() => {})
  }
}

/** abs → the tail of the work queued on that file; gone once it drains. */
const fileQueues = new Map<string, Promise<void>>()

/**
 * Run `work` after every earlier `withFileLock` on the same file has settled,
 * so a check of a file and the write that depends on it are not split by
 * another caller doing the same (two app writes over one base). It orders
 * only the writers that take it: the editor's save does, a pull does not, so
 * it narrows the race with a pull rather than closing it.
 */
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

/**
 * What a folder's delete leaves once its documents are gone: `.gitkeep` files
 * (a folder's marker, never a document) and the directories that are then
 * empty, deepest first. Anything else stays, and so does every directory
 * above it: a machine-local file the delete's confirmation never listed is
 * not the delete's to take. Not a directory, or gone already: nothing.
 */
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

/**
 * Finish a folder move (`notes.move`): what the document moves did not carry
 * follows the folder to `to`, then the emptied source goes. That is its
 * `.gitkeep`s, its empty subfolders, and its machine-local and ignored files,
 * such as a deck's `node_modules`. A move takes the whole folder, as Finder
 * would, and loses nothing, so unlike a delete there is nothing to leave
 * behind. An entry whose destination is taken stays rather than clobber, and
 * keeps its folder with it.
 */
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
      const taken = await stat(join(dest, e.name)).catch(() => null)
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
  const dest = absPathFor(root, to)
  await mkdir(dirname(dest), { recursive: true })
  await rename(absPathFor(root, from), dest)
}

/**
 * All files under root as '/'-separated relative paths (recursive).
 *
 * Prunes ignored directories during the walk rather than filtering afterwards:
 * descending into `.git` on a real vault means walking the entire object store
 * to throw every result away.
 */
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
