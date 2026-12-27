import { createHash } from 'node:crypto'
import { constants, type Stats } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import {
  copyFile,
  lstat,
  mkdir,
  open,
  readdir,
  realpath,
  rm,
  rmdir,
  unlink,
} from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import {
  HOLIS_DIR,
  MEMORY_ARCHIVE,
  MEMORY_FILE,
  MEMORY_TOPICS_DIR,
  vaultRelPath,
} from '@holi/shared'
import { exactPath } from '@holi/shared/path-safety-node'
import { CapabilityError, withFileLock, writeAtomic } from '../../../main/plugin-api'

export const FILE_MAX = 256 * 1024

type HoliFileFaultKind = 'too-large' | 'unreadable' | 'full' | 'unwritable' | 'linked' | 'spelled'

const SHORTEN = 'tell the person to shorten the file in the vault'

function roomFor(path: string): string {
  const [first, note] = path.split('/').slice(HOLIS_DIR.split('/').length + 1)
  if (note === undefined && first === MEMORY_FILE) {
    return `put the detail in a topic note with --topic, or ${SHORTEN}`
  }
  if (first === MEMORY_TOPICS_DIR && note !== undefined && note !== `${MEMORY_ARCHIVE}.md`) {
    return `put it in another topic note, or ${SHORTEN}`
  }
  return `write less, or ${SHORTEN}`
}

const FAULTS: Record<
  HoliFileFaultKind,
  { says: string; next: string | ((path: string) => string) }
> = {
  'too-large': {
    says: `is larger than ${FILE_MAX / 1024} KB`,
    next: `these commands cannot shorten it; ${SHORTEN}`,
  },
  unreadable: {
    says: 'could not be read',
    next: 'tell the person that Holi cannot open this file; do not retry',
  },
  full: {
    says: `has no room for this: a file holds ${FILE_MAX / 1024} KB`,
    next: roomFor,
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
    next: 'Holi reads it under the first name only; tell the person to rename it in the vault',
  },
}

export const shownFile = (file: string): string => file.split('/').map(encodeURIComponent).join('/')

export class HoliFileFault extends CapabilityError {
  constructor(
    readonly path: string,
    readonly kind: HoliFileFaultKind,
    readonly onDisk?: string,
  ) {
    const { says, next } = FAULTS[kind]
    const spelling = onDisk === undefined ? '' : `: ${shownFile(onDisk)}`
    super(
      'UNAVAILABLE',
      `${shownFile(path)} ${says}${spelling}.`,
      typeof next === 'string' ? next : next(path),
    )
  }
}

type HoliEntryKind = 'file' | 'folder' | 'link' | 'other'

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

interface HoliEntry {
  name: string
  kind: HoliEntryKind
}

export interface HoliDisk {
  exact(root: string, path: string): Promise<string | null>
  resolve(path: string): Promise<string>
  look(path: string): Promise<HoliEntryKind | null>
  list(path: string): Promise<HoliEntry[]>
  identity(path: string): Promise<Pick<Stats, 'isFile' | 'dev' | 'ino'>>
  open(path: string): Promise<Pick<FileHandle, 'stat' | 'read' | 'close' | 'createReadStream'>>
  bytes(path: string, file: Pick<FileHandle, 'createReadStream'>): AsyncIterable<Uint8Array>
  replace(folder: string, name: string, text: string, check: () => Promise<void>): Promise<void>
  create(path: string): Promise<Pick<FileHandle, 'writeFile' | 'stat' | 'close'>>
  copy(from: string, to: string): Promise<void>
  makeFolder(path: string): Promise<void>
  remove(path: string): Promise<void>
  unlink(path: string): Promise<void>
  rmdir(path: string): Promise<void>
}

/** @public */
export const nodeDisk: HoliDisk = {
  exact: exactPath,
  resolve: (path) => realpath(path),
  look: (path) =>
    lstat(path).then(
      (info) => kindOf(info),
      () => null,
    ),
  list: async (path) =>
    (await readdir(path, { withFileTypes: true })).map((entry) => ({
      name: entry.name,
      kind: kindOf(entry),
    })),
  identity: (path) => lstat(path),
  open: (path) => open(path, READ_ONLY),
  bytes: (_path, file) => file.createReadStream({ autoClose: false }),
  replace: (folder, name, text, check) => writeAtomic(folder, vaultRelPath(name), text, check),
  create: (path) => open(path, 'wx'),
  copy: (from, to) => copyFile(from, to, constants.COPYFILE_EXCL),
  makeFolder: async (path) => {
    await mkdir(dirname(path), { recursive: true })
    await mkdir(path)
  },
  unlink,
  rmdir,
  remove: (path) => rm(path, { recursive: true, force: true }),
}

export function assertRoom(path: string, text: string): void {
  if (Buffer.byteLength(text) > FILE_MAX) throw new HoliFileFault(path, 'full')
}

const unless =
  (path: string, kind: HoliFileFaultKind) =>
  (err: unknown): never => {
    throw err instanceof HoliFileFault ? err : new HoliFileFault(path, kind)
  }

export type HoliFileAccess = ReturnType<typeof holiFiles>

/** @public */
export function holiFiles(disk: HoliDisk = nodeDisk) {
  async function refusal(root: string, path: string): Promise<HoliFileFault> {
    const valid = validPath(path)
    let at = await disk.resolve(root).catch(() => null)
    if (valid === null || at === null) return new HoliFileFault(path, 'unreadable')
    const onDisk = valid.split('/')
    for (const [n, part] of onDisk.entries()) {
      const next = join(at, part)
      const kind = await disk.look(next)
      if (kind === null || kind === 'link') break
      const real = await disk.resolve(next).catch(() => null)
      if (real === null) break
      onDisk[n] = basename(real)
      at = real
    }
    const spelled = onDisk.join('/')
    return spelled === valid
      ? new HoliFileFault(path, 'linked')
      : new HoliFileFault(path, 'spelled', spelled)
  }

  async function holiPath(root: string, path: string): Promise<string> {
    const abs = await disk.exact(root, path)
    if (abs === null) throw await refusal(root, path)
    return abs
  }

  async function entryPath(root: string, path: string): Promise<string> {
    const cut = path.lastIndexOf('/')
    return join(await holiPath(root, path.slice(0, cut)), path.slice(cut + 1))
  }

  async function entryKind(root: string, path: string): Promise<HoliEntryKind | null> {
    return disk.look(await entryPath(root, path))
  }

  async function listEntries(root: string, path: string): Promise<HoliEntry[]> {
    const abs = await holiPath(root, path)
    const entries = await disk.list(abs).catch(() => [])
    await holiPath(root, path)
    return entries.filter((entry) => validPath(`${path}/${entry.name}`) !== null)
  }

  async function head(root: string, path: string): Promise<{ text: string; over: boolean } | null> {
    const abs = await holiPath(root, path)
    const file = await disk.open(abs).catch((err: unknown) => {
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

  async function readHead(root: string, path: string): Promise<{ text: string; over: boolean }> {
    return (await head(root, path)) ?? { text: '', over: false }
  }

  async function readFound(root: string, path: string): Promise<string | null> {
    const found = await head(root, path)
    if (found?.over === true) throw new HoliFileFault(path, 'too-large')
    return found?.text ?? null
  }

  async function readText(root: string, path: string): Promise<string> {
    return (await readFound(root, path)) ?? ''
  }

  async function digestOf(
    root: string,
    path: string,
  ): Promise<{ digest: string; dev: number; ino: number } | 'occupied' | null> {
    const abs = await holiPath(root, path)
    try {
      const entry = await disk.identity(abs)
      if (!entry.isFile()) return 'occupied'
      const file = await disk.open(abs)
      try {
        await holiPath(root, path)
        const info = await file.stat()
        if (!info.isFile() || info.dev !== entry.dev || info.ino !== entry.ino) return 'occupied'
        const hash = createHash('sha256')
        for await (const chunk of disk.bytes(abs, file)) hash.update(chunk)
        return { digest: hash.digest('hex'), dev: info.dev, ino: info.ino }
      } finally {
        await file.close()
      }
    } catch (err) {
      if (codeOf(err) === 'ENOENT') return null
      if (codeOf(err) === 'ELOOP') return 'occupied'
      return unless(path, 'unreadable')(err)
    }
  }

  async function writeText(
    root: string,
    path: string,
    text: string,
    expected?: string,
  ): Promise<void> {
    assertRoom(path, text)
    const abs = await holiPath(root, path)
    await disk
      .replace(dirname(abs), basename(abs), text, async () => {
        await holiPath(root, path)
        if (expected !== undefined && (await readFound(root, path)) !== expected)
          throw new CapabilityError(
            'CONFLICT',
            'The definition changed. Read it again before updating.',
          )
      })
      .catch((err: unknown) => {
        if (err instanceof CapabilityError) throw err
        return unless(path, 'unwritable')(err)
      })
  }

  async function locked<T>(root: string, path: string, work: () => Promise<T>): Promise<T> {
    return withFileLock(await holiPath(root, path), work)
  }

  async function createText(
    root: string,
    path: string,
    text: string,
    rollback?: Array<() => Promise<void>>,
  ): Promise<boolean> {
    assertRoom(path, text)
    const abs = await entryPath(root, path)
    const handle = await disk
      .create(abs)
      .catch((err: unknown) => (codeOf(err) === 'EEXIST' ? null : unless(path, 'unwritable')(err)))
    if (!handle) return false
    try {
      const created = await handle.stat()
      const removeOwned = async () => {
        const current = await disk.identity(await holiPath(root, path))
        if (current.isFile() && current.ino === created.ino && current.dev === created.dev)
          await disk.unlink(abs)
      }
      try {
        await handle.writeFile(text)
      } catch (error) {
        await removeOwned().catch(() => {})
        throw error
      }
      rollback?.push(async () => {
        if ((await readFound(root, path)) === text) await removeOwned()
      })
      return true
    } catch (error) {
      return unless(path, 'unwritable')(error)
    } finally {
      await handle.close()
    }
  }

  async function copyExclusive(root: string, from: string, to: string): Promise<boolean> {
    const source = await holiPath(root, from)
    const abs = await entryPath(root, to)
    return disk.copy(source, abs).then(
      () => true,
      (err: unknown) => codeOf(err) !== 'EEXIST' && unless(to, 'unwritable')(err),
    )
  }

  async function makeFolder(root: string, path: string): Promise<void> {
    const abs = await holiPath(root, path)
    await disk.makeFolder(abs).catch(unless(path, 'unwritable'))
    await holiPath(root, path)
  }

  async function undoCreation(
    root: string,
    dir: string,
    created: Array<() => Promise<void>>,
  ): Promise<void> {
    for (const undo of created.reverse()) await undo().catch(() => {})
    await disk.rmdir(await holiPath(root, dir))
  }

  async function removeTree(root: string, path: string): Promise<void> {
    const abs = await entryPath(root, path)
    await disk.remove(abs).catch(unless(path, 'unwritable'))
  }

  return {
    entryKind,
    listEntries,
    readHead,
    readFound,
    readText,
    digestOf,
    writeText,
    createText,
    copyExclusive,
    makeFolder,
    locked,
    undoCreation,
    removeTree,
  }
}

export const diskFiles = holiFiles()
