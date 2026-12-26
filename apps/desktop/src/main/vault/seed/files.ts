import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  readlinkSync,
  realpathSync,
} from 'node:fs'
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
import { ignoredPaths, trackedPaths } from '../git-ignored'
import { toVaultRel, writeAtomic } from '../vault-files'
import { GITIGNORE } from './core'

const READ_ONLY = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)

export class SeedFileError extends Error {
  constructor(rel: string, reason: string) {
    super(`${rel} ${reason}`)
    this.name = 'SeedFileError'
  }
}

class SeedLinkError extends SeedFileError {}

export const isRefusedLink = (error: unknown): error is SeedLinkError =>
  error instanceof SeedLinkError

type GitAnswer = 'free' | 'ignored' | 'unknown'
export type AskGit = (target: string) => Promise<GitAnswer>

export function askGitOnce(root: string): AskGit {
  const answers = new Map<string, Promise<GitAnswer>>()
  let tracked: ReturnType<typeof trackedPaths> | undefined
  const ask = async (target: string): Promise<GitAnswer> => {
    let unanswered = false
    tracked ??= trackedPaths(root)
    const ignored = await ignoredPaths(root, [target], () => (unanswered = true), tracked)
    if (unanswered) return 'unknown'
    return ignored.length > 0 ? 'ignored' : 'free'
  }
  return (target) => {
    const answer = answers.get(target) ?? ask(target)
    answers.set(target, answer)
    return answer
  }
}

const isPrivate = (rel: string): boolean =>
  isLocalOnlyPath(rel) || isMachineStatePath(rel) || isInIgnoredDir(rel)

const PRIVATE = 'is a link to a place in the vault that is never committed'

const isLink = (abs: string): Promise<boolean> =>
  lstat(abs).then(
    (entry) => entry.isSymbolicLink(),
    () => false,
  )

async function whereItLeads(root: string, rel: string): Promise<{ abs: string; at: string }> {
  const top = await realpath(root)
  const abs = await resolveRelative(top, rel).catch((error: unknown) => {
    throw error instanceof PathSafetyError
      ? new SeedLinkError(rel, 'is a link that leads out of the vault')
      : error
  })
  if (abs === top) return { abs, at: '' }
  const at = toVaultRel(top, abs)
  if (at === null || (await exactPath(top, at)) === null)
    throw new SeedLinkError(rel, 'is a link that leads to nothing')
  return { abs, at }
}

const isOtherThanFolder = (abs: string): Promise<boolean> =>
  lstat(abs).then(
    (entry) => !entry.isDirectory(),
    (error: NodeJS.ErrnoException) => error.code !== 'ENOENT',
  )

async function folderPlace(root: string, folder: string): Promise<string> {
  if (folder === '.') return realpath(root)
  try {
    const { abs, at } = await whereItLeads(root, folder)
    if (at.toLowerCase() === folder.toLowerCase()) return abs
    if (isPrivate(at)) throw new SeedLinkError(folder, PRIVATE)
    if (await isOtherThanFolder(abs))
      throw new SeedLinkError(folder, 'is a link that does not lead to a folder')
    return abs
  } catch (error) {
    await folderPlace(root, dirname(folder))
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

async function placeOf(root: string, rel: string, askGit: AskGit): Promise<string> {
  const entry = await entryOf(root, rel)
  if (!(await isLink(entry))) return entry
  if (rel === GITIGNORE) throw new SeedLinkError(rel, 'is a link, which git does not follow')
  const { abs, at } = await whereItLeads(root, rel)
  if (!(await leadsToFile(root, rel)))
    throw new SeedLinkError(rel, 'is a link that does not lead to a file')
  if (isPrivate(at)) throw new SeedLinkError(rel, PRIVATE)
  if (!(await rootIgnoreFileWorks(root)))
    throw new SeedLinkError(rel, `is a link, and git cannot use ${GITIGNORE} to check its target`)
  const answer = await askGit(at)
  if (answer === 'ignored') throw new SeedLinkError(rel, 'is a link to a file git ignores')
  if (answer === 'unknown')
    throw new SeedLinkError(rel, 'is a link, and git did not answer whether it ignores its target')
  return abs
}

export const isBehindRefusedLink = (
  root: string,
  rel: string,
  askGit: AskGit = askGitOnce(root),
): Promise<boolean> =>
  placeOf(root, rel, askGit).then(
    () => false,
    (error: unknown) => {
      if (!isRefusedLink(error)) return false
      sayOnce(root, error)
      return true
    },
  )

interface SeedRead {
  bytes: Buffer
  real: string
}

async function readGuarded(root: string, rel: string, askGit: AskGit): Promise<SeedRead | null> {
  const abs = await placeOf(root, rel, askGit)
  const file = await open(abs, READ_ONLY).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (file === null) return null
  try {
    const real = await realpath(abs)
    if ((await placeOf(root, rel, askGit)) !== abs)
      throw new Error(`${rel} moved while it was read`)
    if (!(await file.stat()).isFile()) throw new Error(`${rel} is not a regular file`)
    return { bytes: await file.readFile(), real }
  } finally {
    await file.close()
  }
}

export const readSeedFile = (
  root: string,
  rel: string,
  askGit: AskGit = askGitOnce(root),
): Promise<Buffer | null> => readGuarded(root, rel, askGit).then((read) => read?.bytes ?? null)

function isAsRead(entry: string, read: SeedRead | null): boolean {
  if (read === null) return lstatSync(entry, { throwIfNoEntry: false }) === undefined
  try {
    if (realpathSync.native(entry) !== read.real) return false
    const file = openSync(read.real, READ_ONLY)
    try {
      return fstatSync(file).isFile() && readFileSync(file).equals(read.bytes)
    } finally {
      closeSync(file)
    }
  } catch {
    return false
  }
}

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

export async function readSeedText(
  root: string,
  rel: string,
  askGit?: AskGit,
): Promise<string | null> {
  const bytes = await readSeedFile(root, rel, askGit)
  return bytes === null ? null : utf8.decode(bytes)
}

export async function readSeedToChange(
  root: string,
  rel: string,
  askGit: AskGit = askGitOnce(root),
): Promise<{ text: string | null; isUnchanged: (entry: string) => boolean }> {
  const read = await readGuarded(root, rel, askGit)
  return {
    text: read === null ? null : utf8.decode(read.bytes),
    isUnchanged: (entry) => isAsRead(entry, read),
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

function linkAt(entry: string): string | null {
  return lstatSync(entry, { throwIfNoEntry: false })?.isSymbolicLink() ? readlinkSync(entry) : null
}

export async function writeSeedFile(
  root: string,
  rel: string,
  data: string | Uint8Array,
  assertUnchanged?: (entry: string) => void,
): Promise<void> {
  const entry = await entryOf(root, rel)
  const link = linkAt(entry)
  await writeAtomic(
    dirname(entry),
    vaultRelPath(basename(entry)),
    data,
    async () => {
      if ((await entryOf(root, rel)) !== entry) throw new Error(`${rel} moved while it was written`)
    },
    () => {
      assertUnchanged?.(entry)
      if (linkAt(entry) !== link) throw new SeedFileError(rel, 'became a link while it was written')
    },
  )
}

export async function updateSeedFile(
  root: string,
  rel: string,
  change: (text: string) => string | null,
  active: () => boolean,
): Promise<void> {
  await leaveRefused(root, async () => {
    const { text, isUnchanged } = await readSeedToChange(root, rel).catch((error: unknown) => {
      if (isRefusedLink(error)) throw error
      const { code, message } = error as NodeJS.ErrnoException
      throw new SeedFileError(rel, `could not be read (${code ?? message})`)
    })
    if (text === null) return
    const next = change(text)
    if (next === null || !active()) return
    await writeSeedFile(root, rel, next, (entry) => {
      if (!active() || !isUnchanged(entry)) throw new Error(`${rel} changed while it was updated`)
    })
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

function sayOnce(root: string, error: SeedFileError): void {
  const key = `${root}\0${error.message}`
  if (said.has(key)) return
  said.add(key)
  console.error(`[seed] ${error.message}. Holi leaves it as it is and does not use it`)
}

export async function leaveRefused(root: string, job: () => Promise<void>): Promise<boolean> {
  try {
    await job()
    return true
  } catch (error) {
    if (!(error instanceof SeedFileError)) throw error
    sayOnce(root, error)
    return false
  }
}
