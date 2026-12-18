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
