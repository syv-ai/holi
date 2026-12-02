/**
 * A small JSON file in `userData` that main reads and rewrites: the vault
 * registry, Google's per-vault accounts and calendar and image choices, app
 * approvals.
 *
 * Two things every one of them needs and each used to get half of:
 *
 * - **Written aside and renamed.** A crash mid-write must not leave a
 *   truncated file, which a read would discard along with every entry in it.
 * - **One change at a time.** An update reads the file, changes it and writes
 *   it back; two at once would each read the same file, and the second rename
 *   would drop the first's change. Updates from every handle in this main
 *   process queue, and each sees the file as the one before it left it. Paths
 *   are matched lexically; symlinks and other processes do not share ordering.
 *
 * `parse` validates what is on disk and is handed `null` for a file that is
 * missing or not JSON, so each store decides what its empty state is and what
 * a hand edit gone wrong costs. Its second argument is the file's text (null
 * when there is no file), for a store that tells a broken file from none.
 *
 * Read from disk every time unless `cache` is set: these are files a developer
 * may open and fix, and a read that ignores the fix is a confusing bug. Main is
 * the only writer, so handles invalidate each other's caches after completed
 * writes. A cache is safe where reads are hot (the registry is read by every
 * path-taking procedure).
 */
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { renameSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

export class JsonFileUpdateCancelledError extends Error {
  constructor() {
    super('JSON file update publication was cancelled')
    this.name = 'JsonFileUpdateCancelledError'
  }
}

interface FileState {
  tail: Promise<void>
  pending: number
  writes: number
}

const fileStates = new Map<string, FileState>()

function stateFor(path: string): FileState {
  let state = fileStates.get(path)
  if (state === undefined) {
    state = { tail: Promise.resolve(), pending: 0, writes: 0 }
    fileStates.set(path, state)
  }
  return state
}

export interface JsonFileStore<T> {
  read(): Promise<T>
  /** Replace contents via a queued change; a false ownership guard cancels publication.
   *  The async guard checks after preparation; the sync guard checks immediately
   *  before rename without yielding. `change` returns a new value rather than editing
   *  `current`, which may be the cached one. */
  update(
    change: (current: T) => T | Promise<T>,
    stillOwned?: () => boolean | Promise<boolean>,
    publishOwned?: () => boolean,
  ): Promise<T>
}

export function jsonFileStore<T>(
  path: string,
  parse: (raw: unknown, text: string | null) => T,
  options: { cache?: boolean; mode?: number } = {},
): JsonFileStore<T> {
  const filename = resolve(path)
  const state = stateFor(filename)
  let cached: { value: T; writes: number } | null = null

  const read = async (): Promise<T> => {
    if (cached !== null && cached.writes === state.writes) return cached.value
    cached = null
    const began = state.writes
    const text = await readFile(filename, 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    let raw: unknown = null
    if (text !== null) {
      try {
        raw = JSON.parse(text)
      } catch {
        raw = null
      }
    }
    const value = parse(raw, text)
    if (options.cache === true && state.writes === began) cached = { value, writes: began }
    return value
  }

  const write = async (
    value: T,
    stillOwned?: () => boolean | Promise<boolean>,
    publishOwned?: () => boolean,
  ): Promise<void> => {
    await mkdir(dirname(filename), { recursive: true })
    const temporary = `${filename}.tmp`
    try {
      await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, {
        encoding: 'utf8',
        ...(options.mode === undefined ? {} : { mode: options.mode }),
      })
      if (options.mode !== undefined) await chmod(temporary, options.mode)
      if (stillOwned === undefined && publishOwned === undefined) await rename(temporary, filename)
      else {
        if (stillOwned !== undefined && !(await stillOwned()))
          throw new JsonFileUpdateCancelledError()
        if (publishOwned !== undefined && !publishOwned()) throw new JsonFileUpdateCancelledError()
        renameSync(temporary, filename)
      }
    } finally {
      await rm(temporary, { force: true }).catch(() => undefined)
    }
    state.writes += 1
    if (options.cache === true) cached = { value, writes: state.writes }
  }

  return {
    read,
    update(change, stillOwned, publishOwned) {
      const run = async (): Promise<T> => {
        const next = await change(await read())
        await write(next, stillOwned, publishOwned)
        return next
      }
      const done = state.tail.then(run, run)
      state.pending += 1
      const tail = done.then(
        () => undefined,
        () => undefined,
      )
      state.tail = tail
      void tail.then(() => {
        state.pending -= 1
        if (state.pending === 0 && state.tail === tail) state.tail = Promise.resolve()
      })
      return done
    },
  }
}
