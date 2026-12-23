import { createHash } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { copyFile, lstat, mkdir, open, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { vaultRelPath } from '@holi/shared'
import { exactPath } from '@holi/shared/path-safety-node'
import { CapabilityError, writeAtomic } from '../../../main/plugin-api'

/** @public */
export const FILE_MAX = 256 * 1024

type HoliFileFaultKind = 'too-large' | 'unreadable' | 'full' | 'unwritable' | 'linked' | 'spelled'

const FAULTS: Record<HoliFileFaultKind, { says: string; next: string }> = {
  'too-large': {
    says: `is larger than ${FILE_MAX / 1024} KB`,
    next: 'these commands cannot shorten it; tell the person to shorten the file in the vault',
  },
  unreadable: {
    says: 'could not be read',
    next: 'tell the person that Holi cannot open this file; do not retry',
  },
  full: {
    says: `has no room for this: a file holds ${FILE_MAX / 1024} KB`,
    next: 'put it in another topic note, or tell the person to shorten the file in the vault',
  },
  unwritable: {
    says: 'could not be written',
    next: 'tell the person that Holi cannot write this file; do not retry',
  },
  linked: {
    says: 'is reached through a link',
    next: 'Holi follows no link in a Holi folder; tell the person to put a real file or folder there',
  },
  spelled: {
    says: 'has another spelling on disk',
    next: 'use the spelling on disk, or tell the person to rename it in the vault',
  },
}

export const shownFile = (file: string): string => file.split('/').map(encodeURIComponent).join('/')

export class HoliFileFault extends CapabilityError {
  constructor(
    readonly path: string,
    readonly kind: HoliFileFaultKind,
    readonly onDisk?: string,
  ) {
    const spelling = onDisk === undefined ? '' : `: ${shownFile(onDisk)}`
    super('UNAVAILABLE', `${shownFile(path)} ${FAULTS[kind].says}${spelling}.`, FAULTS[kind].next)
  }
}

export type HoliEntryKind = 'file' | 'folder' | 'link' | 'other'

const codeOf = (err: unknown): string => (err as NodeJS.ErrnoException).code ?? ''
const NO_FILE = new Set(['ENOENT', 'ENOTDIR'])
const READ_ONLY = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)

const kindOf = (entry: {
  isFile(): boolean
  isDirectory(): boolean
  isSymbolicLink(): boolean
}): HoliEntryKind =>
  entry.isSymbolicLink()
    ? 'link'
    : entry.isFile()
      ? 'file'
      : entry.isDirectory()
        ? 'folder'
        : 'other'

function validPath(path: string): string | null {
  try {
    return vaultRelPath(path)
  } catch {
    return null
  }
}

async function refusal(root: string, path: string): Promise<HoliFileFault> {
  const valid = validPath(path)
  let at = await realpath(root).catch(() => null)
  if (valid === null || at === null) return new HoliFileFault(path, 'unreadable')
  const parts = valid.split('/')
  for (const [n, part] of parts.entries()) {
    const next = join(at, part)
    const info = await lstat(next).catch(() => null)
    if (info === null || info.isSymbolicLink()) break
    const real = await realpath(next).catch(() => null)
    if (real === null) break
    if (basename(real) !== part) {
      const onDisk = [...parts.slice(0, n), basename(real), ...parts.slice(n + 1)]
      return new HoliFileFault(path, 'spelled', onDisk.join('/'))
    }
    at = next
  }
  return new HoliFileFault(path, 'linked')
}

async function holiPath(root: string, path: string): Promise<string> {
  const abs = await exactPath(root, path)
  if (abs === null) throw await refusal(root, path)
  return abs
}

async function entryPath(root: string, path: string): Promise<string> {
  const cut = path.lastIndexOf('/')
  return join(await holiPath(root, path.slice(0, cut)), path.slice(cut + 1))
}

const unless =
  (path: string, kind: HoliFileFaultKind) =>
  (err: unknown): never => {
    throw err instanceof HoliFileFault ? err : new HoliFileFault(path, kind)
  }

export async function entryKind(root: string, path: string): Promise<HoliEntryKind | null> {
  const info = await lstat(await entryPath(root, path)).catch(() => null)
  return info === null ? null : kindOf(info)
}

export async function listEntries(
  root: string,
  path: string,
): Promise<{ name: string; kind: HoliEntryKind }[]> {
  const abs = await holiPath(root, path)
  const entries = await readdir(abs, { withFileTypes: true }).catch(() => [])
  await holiPath(root, path)
  return entries
    .filter((entry) => validPath(`${path}/${entry.name}`) !== null)
    .map((entry) => ({ name: entry.name, kind: kindOf(entry) }))
}

async function head(root: string, path: string): Promise<{ text: string; over: boolean } | null> {
  const abs = await holiPath(root, path)
  const file = await open(abs, READ_ONLY).catch((err: unknown) => {
    if (NO_FILE.has(codeOf(err))) return null
    throw new HoliFileFault(path, codeOf(err) === 'ELOOP' ? 'linked' : 'unreadable')
  })
  if (file === null) return null
  try {
    await holiPath(root, path)
    const info = await file.stat()
    if (!info.isFile()) throw new HoliFileFault(path, 'unreadable')
    const buffer = Buffer.alloc(Math.min(info.size, FILE_MAX) + 1)
    let held = 0
    for (let read = -1; read !== 0 && held < buffer.length; held += read) {
      read = (await file.read(buffer, held, buffer.length - held, held)).bytesRead
    }
    return { text: buffer.toString('utf8', 0, Math.min(held, FILE_MAX)), over: held > FILE_MAX }
  } catch (err) {
    return unless(path, 'unreadable')(err)
  } finally {
    await file.close()
  }
}

export async function readHead(
  root: string,
  path: string,
): Promise<{ text: string; over: boolean }> {
  return (await head(root, path)) ?? { text: '', over: false }
}

export async function readFound(root: string, path: string): Promise<string | null> {
  const found = await head(root, path)
  if (found?.over === true) throw new HoliFileFault(path, 'too-large')
  return found?.text ?? null
}

export async function readText(root: string, path: string): Promise<string> {
  return (await readFound(root, path)) ?? ''
}

export async function digestOf(root: string, path: string): Promise<string | null> {
  const abs = await holiPath(root, path)
  try {
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(abs)) hash.update(chunk as Buffer)
    return hash.digest('hex')
  } catch (err) {
    if (codeOf(err) === 'ENOENT') return null
    return unless(path, 'unreadable')(err)
  }
}

export async function writeText(root: string, path: string, text: string): Promise<void> {
  if (Buffer.byteLength(text) > FILE_MAX) throw new HoliFileFault(path, 'full')
  const abs = await holiPath(root, path)
  await writeAtomic(dirname(abs), vaultRelPath(basename(abs)), text, async () => {
    await holiPath(root, path)
  }).catch(unless(path, 'unwritable'))
}

export async function createText(root: string, path: string, text: string): Promise<boolean> {
  const abs = await entryPath(root, path)
  return writeFile(abs, text, { flag: 'wx' }).then(
    () => true,
    (err: unknown) => codeOf(err) !== 'EEXIST' && unless(path, 'unwritable')(err),
  )
}

export async function copyExclusive(root: string, from: string, to: string): Promise<boolean> {
  const source = await holiPath(root, from)
  const abs = await entryPath(root, to)
  return copyFile(source, abs, constants.COPYFILE_EXCL).then(
    () => true,
    (err: unknown) => codeOf(err) !== 'EEXIST' && unless(to, 'unwritable')(err),
  )
}

export async function makeFolder(root: string, path: string): Promise<void> {
  const abs = await holiPath(root, path)
  await mkdir(abs, { recursive: true }).catch(unless(path, 'unwritable'))
  await holiPath(root, path)
}

export async function removeTree(root: string, path: string): Promise<void> {
  const abs = await holiPath(root, path)
  await rm(abs, { recursive: true, force: true }).catch(unless(path, 'unwritable'))
}
