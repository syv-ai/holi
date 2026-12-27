import {
  chmod,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  jsonFileStore,
  JsonFileUnreadableError,
  JsonFileUpdateCancelledError,
} from '../src/main/json-file-store'

const readBarrier = vi.hoisted(() => ({
  path: null as string | null,
  entered: null as (() => void) | null,
  wait: null as Promise<void> | null,
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    open: vi.fn(actual.open),
    rename: vi.fn(actual.rename),
    readFile: async (...args: Parameters<typeof actual.readFile>) => {
      if (String(args[0]) === readBarrier.path) {
        readBarrier.path = null
        const result = await actual.readFile(...args)
        readBarrier.entered?.()
        await readBarrier.wait
        return result
      }
      return actual.readFile(...args)
    },
  }
})

let dir: string
let path: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'holi-json-store-'))
  path = join(dir, 'nested', 'prefs.json')
})
afterEach(async () => {
  readBarrier.path = null
  readBarrier.entered = null
  readBarrier.wait = null
  await rm(dir, { recursive: true, force: true })
})

const record = (raw: unknown): Record<string, number> =>
  raw !== null && typeof raw === 'object' && !Array.isArray(raw)
    ? Object.fromEntries(
        Object.entries(raw).filter((e): e is [string, number] => typeof e[1] === 'number'),
      )
    : {}

describe('jsonFileStore', () => {
  it('gives a parser that does without the guard null for a missing or corrupt file', async () => {
    const store = jsonFileStore(path, record, { guard: false })
    expect(await store.read()).toEqual({})
    await store.update((c) => ({ ...c, a: 1 }))
    await writeFile(path, '{ not json')
    expect(await store.read()).toEqual({})
    expect(await readFile(path, 'utf8')).toBe('{ not json')
    expect(await readdir(dirname(path))).toEqual(['prefs.json'])
  })

  it('does not overwrite a file it cannot read', async () => {
    await mkdir(path, { recursive: true })
    const store = jsonFileStore(path, record)
    await expect(store.read()).rejects.toMatchObject({ code: 'EISDIR' })
    await expect(store.update(() => ({ a: 1 }))).rejects.toMatchObject({ code: 'EISDIR' })
    await expect(readFile(path, 'utf8')).rejects.toMatchObject({ code: 'EISDIR' })
    await rm(path, { recursive: true })
    await store.update(() => ({ recovered: 1 }))
    expect(await store.read()).toEqual({ recovered: 1 })
  })

  it('writes readable JSON with a trailing newline', async () => {
    await jsonFileStore(path, record).update(() => ({ a: 1 }))
    expect(await readFile(path, 'utf8')).toBe('{\n  "a": 1\n}\n')
  })

  it('applies concurrent updates one after another, losing none', async () => {
    const store = jsonFileStore(path, record)
    await Promise.all(
      Array.from({ length: 20 }, (_, i) => store.update((c) => ({ ...c, [`k${i}`]: i }))),
    )
    expect(Object.keys(await store.read())).toHaveLength(20)
  })

  it('distinguishes publication cancellation from write failures without replacing prior data', async () => {
    const store = jsonFileStore(path, record)
    await store.update(() => ({ saved: 1 }))
    const original = await readFile(path, 'utf8')

    await expect(
      store.update(
        () => ({ never: 2 }),
        undefined,
        () => false,
      ),
    ).rejects.toBeInstanceOf(JsonFileUpdateCancelledError)
    vi.mocked(rename).mockRejectedValueOnce(new Error('publication failed'))
    await expect(store.update(() => ({ failed: 3 }))).rejects.toThrow('publication failed')
    expect(await readFile(path, 'utf8')).toBe(original)
    expect(await readdir(dirname(path))).toEqual(['prefs.json'])
  })

  it('keeps the previous data and removes staging when the file flush fails', async () => {
    const store = jsonFileStore(path, record, { cache: true })
    await store.replace({ saved: 1 })
    const real = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    vi.mocked(open).mockImplementationOnce(async (...args) => {
      const handle = await real.open(...args)
      vi.spyOn(handle, 'sync').mockRejectedValueOnce(new Error('flush failed'))
      return handle
    })
    await expect(store.replace({ saved: 2 })).rejects.toThrow('flush failed')
    expect(await store.read()).toEqual({ saved: 1 })
    expect(await jsonFileStore(path, record).read()).toEqual({ saved: 1 })
    expect(await readdir(dirname(path))).toEqual(['prefs.json'])
  })

  it('leaves an existing legacy staging file untouched', async () => {
    const store = jsonFileStore(path, record)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(`${path}.tmp`, 'unowned staging data')
    await store.update(() => ({ saved: 1 }))
    expect(await readFile(`${path}.tmp`, 'utf8')).toBe('unowned staging data')
    expect(await store.read()).toEqual({ saved: 1 })
  })

  it('keeps going after a change or write throws', async () => {
    const store = jsonFileStore(path, record)
    await expect(
      store.update(() => {
        throw new Error('no')
      }),
    ).rejects.toThrow('no')
    await expect(
      store.update(() => {
        const circular: Record<string, unknown> = {}
        circular.self = circular
        return circular as Record<string, number>
      }),
    ).rejects.toThrow()
    await store.update((c) => ({ ...c, a: 1 }))
    expect(await store.read()).toEqual({ a: 1 })
  })

  it('sees a hand edit, unless it caches', async () => {
    const live = jsonFileStore(path, record)
    const cached = jsonFileStore(path, record, { cache: true })
    await live.update(() => ({ a: 1 }))
    expect(await cached.read()).toEqual({ a: 1 })
    await writeFile(path, '{"a": 2}')
    expect(await live.read()).toEqual({ a: 2 })
    expect(await cached.read()).toEqual({ a: 1 })
  })

  it('orders updates from separate handles and preserves both entries', async () => {
    const left = jsonFileStore(path, record)
    const right = jsonFileStore(path, record)
    let release!: () => void
    let entered!: () => void
    const enteredFirst = new Promise<void>((resolve) => (entered = resolve))
    const blocked = new Promise<void>((resolve) => (release = resolve))
    const first = left.update(async (current) => {
      entered()
      await blocked
      return { ...current, first: 1 }
    })
    await enteredFirst
    let secondEntered = false
    const second = right.update((current) => {
      secondEntered = true
      return { ...current, second: 2 }
    })
    await Promise.resolve()
    expect(secondEntered).toBe(false)
    release()
    await Promise.all([first, second])
    expect(await readFile(path, 'utf8')).toContain('"first": 1')
    expect(await readFile(path, 'utf8')).toContain('"second": 2')
  })

  it('coordinates normalized aliases and invalidates another handle cache', async () => {
    const cached = jsonFileStore(path, record, { cache: true })
    const alias = jsonFileStore(`${dir}/nested/./prefs.json`, record)
    await cached.update(() => ({ initial: 0 }))
    expect(await cached.read()).toEqual({ initial: 0 })
    await alias.update((current) => ({ ...current, remote: 1 }))
    expect(await cached.read()).toEqual({ initial: 0, remote: 1 })
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ initial: 0, remote: 1 })
  })

  it('keeps parsed caches local to each handle', async () => {
    await mkdir(join(dir, 'nested'), { recursive: true })
    await writeFile(path, '{"value": 3}')
    const numberValue = jsonFileStore(path, (raw) => (raw as { value: number }).value, {
      cache: true,
    })
    const stringValue = jsonFileStore(path, (raw) => String((raw as { value: number }).value), {
      cache: true,
    })
    expect(await numberValue.read()).toBe(3)
    expect(await stringValue.read()).toBe('3')
    expect(await stringValue.read()).toBe('3')
  })

  it('does not cache a slow read that overlaps a completed write', async () => {
    const cached = jsonFileStore(path, record, { cache: true })
    const writer = jsonFileStore(path, record)
    await mkdir(join(dir, 'nested'), { recursive: true })
    await writeFile(path, '{"before": 1}')
    let release!: () => void
    let entered!: () => void
    const enteredRead = new Promise<void>((resolve) => (entered = resolve))
    readBarrier.path = path
    readBarrier.entered = entered
    readBarrier.wait = new Promise<void>((resolve) => (release = resolve))
    const slowRead = cached.read()
    await enteredRead
    await writer.update((current) => ({ ...current, after: 2 }))
    release()
    expect(await slowRead).toEqual({ before: 1 })
    expect(await cached.read()).toEqual({ before: 1, after: 2 })
    readBarrier.entered = null
    readBarrier.wait = null
  })

  it('keeps different files independent while one change is blocked', async () => {
    const otherPath = join(dir, 'other.json')
    const blockedStore = jsonFileStore(path, record)
    const independent = jsonFileStore(otherPath, record)
    let release!: () => void
    let entered!: () => void
    const enteredChange = new Promise<void>((resolve) => (entered = resolve))
    const blocked = new Promise<void>((resolve) => (release = resolve))
    const pending = blockedStore.update(async () => {
      entered()
      await blocked
      return { blocked: 1 }
    })
    await enteredChange
    await expect(independent.update(() => ({ independent: 1 }))).resolves.toEqual({
      independent: 1,
    })
    expect(JSON.parse(await readFile(otherPath, 'utf8'))).toEqual({ independent: 1 })
    release()
    await pending
  })
})

describe('a guarded jsonFileStore', () => {
  const VERSION = 3
  let setAside: string[]
  const guarded = () =>
    jsonFileStore(path, record, {
      guard: { version: VERSION, onSetAside: (aside) => setAside.push(aside) },
    })
  const asides = async (): Promise<string[]> =>
    (await readdir(dirname(path)))
      .filter((name) => name !== 'prefs.json')
      .map((name) => join(dirname(path), name))

  beforeEach(async () => {
    setAside = []
    await mkdir(dirname(path), { recursive: true })
  })

  it.each(['{ "kept": 1', '', '[1]', 'null', '"text"', '7'])(
    'sets a file it cannot read aside before it writes: %s',
    async (damaged) => {
      await writeFile(path, damaged)
      const store = guarded()

      expect(await store.update((current) => ({ ...current, added: 2 }))).toEqual({ added: 2 })

      expect(await asides()).toEqual(setAside)
      expect(setAside).toHaveLength(1)
      expect(await readFile(setAside[0]!, 'utf8')).toBe(damaged)
      expect(await store.read()).toEqual({ added: 2 })
    },
  )

  it('sets aside a file its parser refuses', async () => {
    await writeFile(path, '{"shape":"other"}')
    const store = jsonFileStore(
      path,
      (raw) => {
        if (raw !== null && 'shape' in (raw as object)) throw new JsonFileUnreadableError()
        return record(raw)
      },
      { guard: { version: VERSION, onSetAside: (aside) => setAside.push(aside) } },
    )

    expect(await store.read()).toEqual({})
    expect(await asides()).toEqual(setAside)
    expect(setAside).toHaveLength(1)
  })

  it('guards a store that asks for nothing, and logs where the file went', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      await writeFile(path, '{ "kept": 1')

      await jsonFileStore(path, record).update((current) => ({ ...current, added: 2 }))

      const [aside] = await asides()
      expect(await readFile(aside!, 'utf8')).toBe('{ "kept": 1')
      expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(aside!))
    } finally {
      warn.mockRestore()
    }
  })

  it('leaves a good file it may not read where it is, and refuses to write over it', async () => {
    await writeFile(path, '{"kept":1}')
    await chmod(path, 0o000)
    const store = guarded()
    try {
      await expect(store.read()).rejects.toMatchObject({ code: 'EACCES' })
      await expect(store.update(() => ({ added: 2 }))).rejects.toMatchObject({ code: 'EACCES' })
    } finally {
      await chmod(path, 0o600)
    }

    expect(await store.read()).toEqual({ kept: 1 })
    expect(await asides()).toEqual([])
    expect(setAside).toEqual([])
  })

  describe('that holds a list', () => {
    const list = () =>
      jsonFileStore(path, (raw) => (Array.isArray(raw) ? (raw as number[]) : []), {
        guard: { version: 1, holds: 'list', onSetAside: (aside) => setAside.push(aside) },
      })

    it('reads a list as it is', async () => {
      await writeFile(path, '[1]')
      expect(await list().update((current) => [...current, 2])).toEqual([1, 2])
      expect(setAside).toEqual([])
    })

    it.each(['[1', 'null', '{"kept":1}', '{"version":1}'])(
      'sets a file that is not one aside before it writes: %s',
      async (damaged) => {
        await writeFile(path, damaged)

        expect(await list().update((current) => [...current, 2])).toEqual([2])

        expect(setAside).toHaveLength(1)
        expect(await readFile(setAside[0]!, 'utf8')).toBe(damaged)
      },
    )

    it('leaves a newer file alone when the newer format is an object', async () => {
      const newer = JSON.stringify({ version: 2, items: [1] })
      await writeFile(path, newer)

      await expect(list().update(() => [2])).rejects.toMatchObject({ reason: 'newer' })

      expect(await readFile(path, 'utf8')).toBe(newer)
      expect(setAside).toEqual([])
    })
  })

  it('reads a missing file as empty and a file of its own version as it is', async () => {
    const store = guarded()
    expect(await store.read()).toEqual({})
    await writeFile(path, JSON.stringify({ version: VERSION, kept: 1 }))
    expect(await store.read()).toEqual({ version: VERSION, kept: 1 })
    await writeFile(path, JSON.stringify({ kept: 1 }))
    expect(await store.read()).toEqual({ kept: 1 })
    expect(setAside).toEqual([])
  })

  it('reads a version that is not a number as the parser reads it', async () => {
    await writeFile(path, JSON.stringify({ version: String(VERSION + 1), kept: 1 }))
    expect(await guarded().read()).toEqual({ kept: 1 })
    expect(setAside).toEqual([])
  })

  it('reads a file saved with a byte order mark', async () => {
    await writeFile(path, `\uFEFF${JSON.stringify({ kept: 1 })}`)
    expect(await guarded().read()).toEqual({ kept: 1 })
    expect(setAside).toEqual([])
  })

  it('leaves a file from a newer version alone and refuses to write over it', async () => {
    const newer = JSON.stringify({ version: VERSION + 1, kept: 1 })
    await writeFile(path, newer)
    const store = guarded()

    await expect(store.read()).rejects.toMatchObject({ reason: 'newer' })
    await expect(store.update(() => ({ added: 2 }))).rejects.toMatchObject({ reason: 'newer' })

    expect(await readFile(path, 'utf8')).toBe(newer)
    expect(await asides()).toEqual([])
    expect(setAside).toEqual([])
  })

  it('sets one damaged file aside once, whoever reads it', async () => {
    await writeFile(path, '{')
    const stores = [guarded(), guarded(), guarded()]

    await Promise.all([
      ...stores.map((store) => store.read()),
      stores[0]!.update((current) => ({ ...current, added: 2 })),
    ])

    expect(await asides()).toHaveLength(1)
    expect(setAside).toHaveLength(1)
    expect(await stores[1]!.read()).toEqual({ added: 2 })
  })

  it('keeps every file it sets aside, even two in the same millisecond', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000)
    try {
      const store = guarded()
      await writeFile(path, 'first')
      await store.read()
      await writeFile(path, 'second')
      await store.read()
    } finally {
      vi.restoreAllMocks()
    }

    expect((await Promise.all(setAside.map((aside) => readFile(aside, 'utf8')))).sort()).toEqual([
      'first',
      'second',
    ])
  })

  it('refuses to read or write when a damaged file cannot be set aside', async () => {
    await writeFile(path, '{')
    const store = guarded()
    await chmod(dirname(path), 0o555)
    try {
      await expect(store.read()).rejects.toMatchObject({ reason: 'stuck' })
      await expect(store.update(() => ({ added: 2 }))).rejects.toMatchObject({ reason: 'stuck' })
      expect(await readFile(path, 'utf8')).toBe('{')
      expect(setAside).toEqual([])
    } finally {
      await chmod(dirname(path), 0o755)
    }
  })

  it('does not move away a good file written while a reader held the damaged one', async () => {
    await writeFile(path, '{')
    let release!: () => void
    const entered = new Promise<void>((resolve) => (readBarrier.entered = resolve))
    readBarrier.wait = new Promise<void>((resolve) => (release = resolve))
    readBarrier.path = path
    const reading = guarded().read()
    await entered

    await guarded().update((current) => ({ ...current, added: 2 }))
    release()

    expect(await reading).toEqual({ added: 2 })
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ added: 2 })
    expect(await asides()).toHaveLength(1)
    expect(setAside).toHaveLength(1)
  })

  it('reads a damaged file that vanished before it could be set aside as missing', async () => {
    await writeFile(path, '{')
    let release!: () => void
    const entered = new Promise<void>((resolve) => (readBarrier.entered = resolve))
    readBarrier.wait = new Promise<void>((resolve) => (release = resolve))
    readBarrier.path = path
    const updating = guarded().update((current) => ({ ...current, added: 2 }))
    await entered
    await rm(path)
    release()

    expect(await updating).toEqual({ added: 2 })
    expect(await asides()).toEqual([])
    expect(setAside).toEqual([])
  })

  it('reads after an update already queued for the same file', async () => {
    const store = jsonFileStore(path, record)
    let release!: () => void
    const waiting = new Promise<void>((resolve) => (release = resolve))
    let entered!: () => void
    const began = new Promise<void>((resolve) => (entered = resolve))
    const updating = store.update(async (current) => {
      entered()
      await waiting
      return { ...current, saved: 1 }
    })
    await began
    const reading = store.read()
    let readFinished = false
    void reading.then(() => {
      readFinished = true
    })
    await Promise.resolve()
    expect(readFinished).toBe(false)
    release()
    await updating
    expect(await reading).toEqual({ saved: 1 })
  })

  it('gives up after one try when its parser refuses a missing file', async () => {
    const store = jsonFileStore<Record<string, number>>(
      path,
      () => {
        throw new JsonFileUnreadableError()
      },
      { guard: { version: VERSION, onSetAside: (aside) => setAside.push(aside) } },
    )

    await expect(store.read()).rejects.toBeInstanceOf(JsonFileUnreadableError)
    await writeFile(path, '{}')
    await expect(store.read()).rejects.toBeInstanceOf(JsonFileUnreadableError)
    expect(setAside).toHaveLength(1)
  })
})
