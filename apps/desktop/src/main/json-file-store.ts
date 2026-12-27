import { randomUUID } from 'node:crypto'
import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises'
import { renameSync } from 'node:fs'
import { basename, dirname, resolve } from 'node:path'

export class JsonFileUpdateCancelledError extends Error {
  constructor() {
    super('JSON file update publication was cancelled')
    this.name = 'JsonFileUpdateCancelledError'
  }
}

export class JsonFileUnreadableError extends Error {
  constructor(
    readonly reason: 'damaged' | 'newer' | 'stuck' = 'damaged',
    message = 'JSON file is unreadable',
  ) {
    super(message)
    this.name = 'JsonFileUnreadableError'
  }
}

interface JsonFileGuard {
  version: number
  holds: 'object' | 'list'
  onSetAside(aside: string): void
}

const isObject = (raw: unknown): raw is Record<string, unknown> =>
  raw !== null && typeof raw === 'object' && !Array.isArray(raw)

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
  update(
    change: (current: T) => T | Promise<T>,
    stillOwned?: () => boolean | Promise<boolean>,
    publishOwned?: () => boolean,
  ): Promise<T>
}

interface ReplaceableJsonFileStore<T> extends JsonFileStore<T> {
  replace(value: T): Promise<void>
}

export function jsonFileStore<T>(
  path: string,
  parse: (raw: unknown, text: string | null) => T,
  options: {
    orderedReads?: boolean
    skipUnchanged?: boolean
    cache?: boolean
    mode?: number
    guard?: Partial<JsonFileGuard> | false
  } = {},
): ReplaceableJsonFileStore<T> {
  const filename = resolve(path)
  const state = stateFor(filename)
  const guard: JsonFileGuard | null =
    options.guard === false
      ? null
      : {
          version: 1,
          holds: 'object',
          onSetAside: (aside) =>
            console.warn(
              `[storage] ${basename(filename)} could not be read and was set aside. Holi starts without it.\n${aside}`,
            ),
          ...options.guard,
        }
  let cached: { value: T; writes: number } | null = null

  const enqueue = <R>(run: () => Promise<R>): Promise<R> => {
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
  }

  const decode = (text: string | null): T => {
    let raw: unknown = null
    if (text !== null) {
      try {
        raw = JSON.parse(guard === null ? text : text.replace(/^\uFEFF/, ''))
      } catch {
        raw = null
      }
    }
    if (guard !== null && text !== null) {
      if (isObject(raw) && typeof raw.version === 'number' && raw.version > guard.version)
        throw new JsonFileUnreadableError(
          'newer',
          `${basename(filename)} was written by a newer Holi and is left as it is`,
        )
      if (!(guard.holds === 'list' ? Array.isArray(raw) : isObject(raw)))
        throw new JsonFileUnreadableError()
    }
    return parse(raw, text)
  }

  const setAside = async (onSetAside: (aside: string) => void): Promise<void> => {
    const aside = `${filename}.unreadable-${Date.now()}-${randomUUID()}`
    try {
      await rename(filename, aside)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      throw new JsonFileUnreadableError(
        'stuck',
        `${basename(filename)} cannot be read and could not be set aside`,
      )
    }
    onSetAside(aside)
  }

  const readText = (): Promise<string | null> =>
    readFile(filename, 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null
      throw error
    })

  const load = async (queued: boolean): Promise<T> => {
    const text = await readText()
    try {
      return decode(text)
    } catch (error) {
      const damaged = error instanceof JsonFileUnreadableError && error.reason === 'damaged'
      if (guard === null || !damaged) throw error
      if (!queued) return enqueue(() => load(true))
      if (text !== null) await setAside(guard.onSetAside)
      return decode(await readText())
    }
  }

  const read = async (queued = false): Promise<T> => {
    if (cached !== null && cached.writes === state.writes) return cached.value
    cached = null
    const began = state.writes
    const value = await load(queued)
    if (options.cache === true && state.writes === began) cached = { value, writes: began }
    return value
  }

  const write = async (
    value: T,
    stillOwned?: () => boolean | Promise<boolean>,
    publishOwned?: () => boolean,
  ): Promise<void> => {
    await mkdir(dirname(filename), { recursive: true })
    const temporary = resolve(
      dirname(filename),
      `.${basename(filename).slice(0, 48)}.${randomUUID()}.tmp`,
    )
    const handle = await open(temporary, 'wx', options.mode)
    try {
      try {
        await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`, 'utf8')
        if (options.mode !== undefined) await handle.chmod(options.mode)
        await handle.sync()
      } finally {
        await handle.close()
      }
      if (stillOwned === undefined && publishOwned === undefined) await rename(temporary, filename)
      else {
        if (stillOwned !== undefined && !(await stillOwned()))
          throw new JsonFileUpdateCancelledError()
        if (publishOwned !== undefined && !publishOwned()) throw new JsonFileUpdateCancelledError()
        renameSync(temporary, filename)
      }
    } catch (error) {
      await unlink(temporary).catch(() => undefined)
      throw error
    }
    state.writes += 1
    if (options.cache === true) cached = { value, writes: state.writes }
  }

  return {
    read: () => (options.orderedReads ? enqueue(() => read(true)) : read()),
    update: (change, stillOwned, publishOwned) =>
      enqueue(async () => {
        const current = await read(true)
        const next = await change(current)
        if (options.skipUnchanged && next === current) return current
        await write(next, stillOwned, publishOwned)
        return next
      }),
    replace: (value) => enqueue(() => write(value)),
  }
}
