import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MEMORY_MAX_LINES } from '@holi/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { jsonFileStore } from '../../../main/plugin-api'
import { FILE_MAX } from '../main/files'
import { createHolis, parseHolisFile, type Holis } from '../main/holis'
import { readFiles, recall, remember } from '../main/memory'

type Before = (call: string, path: string) => void
const seam = vi.hoisted(() => ({ before: null as Before | null }))

vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>()
  const watched = ['open', 'readdir', 'mkdir', 'writeFile', 'copyFile', 'realpath', 'lstat', 'rm']
  const wrapped = Object.fromEntries(
    Object.entries(real).map(([name, fn]) => [
      name,
      watched.includes(name)
        ? async (...args: unknown[]) => {
            const path = String(args[name === 'copyFile' ? 1 : 0])
            seam.before?.(name, path)
            try {
              return await (fn as (...a: unknown[]) => unknown)(...args)
            } finally {
              seam.before?.(`${name}:done`, path)
            }
          }
        : fn,
    ]),
  )
  return { ...wrapped, default: wrapped }
})

const REMOTE = 'syv-ai/notes'
const HOLIS = '.holi/holis'
const dir = `${HOLIS}/proposal`
const DATE = '2026-10-20'
const today = new Date(2026, 9, 20, 10, 0)
const INSIDE = '- 2026-10-01 · Prices in DKK\n'
const OUTSIDE = '- 2026-10-01 · Kept outside the vault\n'
const crowded = (count: number) =>
  Array.from({ length: count }, (_, n) => `- 2026-09-01 · fact ${n}\n`).join('')
const linked = (path: string) => ({ code: 'UNAVAILABLE', kind: 'linked', path })

let root: string
let out: string
let holis: Holis
const vault = () => ({ remote: REMOTE, root })

function tree(top: string): string[] {
  return (readdirSync(top, { recursive: true, withFileTypes: true }) as import('node:fs').Dirent[])
    .map((entry) => {
      const path = join(entry.parentPath, entry.name)
      return entry.isFile() ? `${path}: ${readFileSync(path, 'utf8').length}` : path
    })
    .sort()
}

function swapWhen(at: string, target: string, when: (call: string, path: string) => boolean) {
  let done = false
  seam.before = (call, path) => {
    if (done || !when(call, path)) return
    done = true
    renameSync(join(root, at), join(root, `${at}.real`))
    symlinkSync(target, join(root, at))
  }
  return () => done
}

beforeEach(async () => {
  const top = mkdtempSync(join(tmpdir(), 'holi-swaps-'))
  root = join(top, 'vault')
  out = join(top, 'outside')
  mkdirSync(join(root, dir, 'memory'), { recursive: true })
  writeFileSync(join(root, dir, 'holi.yaml'), 'name: Proposal\n')
  writeFileSync(join(root, dir, 'SOUL.md'), '# Soul\n')
  writeFileSync(join(root, dir, 'MEMORY.md'), INSIDE)
  writeFileSync(join(root, dir, 'memory', 'prices.md'), INSIDE)
  writeFileSync(join(root, HOLIS, 'flat.yaml'), 'name: Flat\ninstructions: Answer briefly.\n')
  mkdirSync(join(out, 'holis', 'proposal'), { recursive: true })
  writeFileSync(join(out, 'holis', 'proposal', 'holi.yaml'), 'name: Proposal\n')
  writeFileSync(join(out, 'holis', 'proposal', 'SOUL.md'), '# Soul\n')
  writeFileSync(join(out, 'holis', 'proposal', 'kept.txt'), OUTSIDE)
  writeFileSync(join(out, 'holis', 'flat.yaml'), 'name: Flat\ninstructions: Answer briefly.\n')
  mkdirSync(join(out, 'memory'))
  writeFileSync(join(out, 'memory', 'prices.md'), OUTSIDE)
  holis = createHolis({
    store: jsonFileStore(join(top, 'holis.json'), parseHolisFile),
    provider: async () => 'claude',
    launch: async () => ({ ok: true, sessionId: 'job1' }),
    emit: () => {},
    now: () => today,
  })
})

afterEach(async () => {
  seam.before = null
  await holis.stop()
  rmSync(join(root, '..'), { recursive: true, force: true })
})

describe.skipIf(process.platform === 'win32')('a link that appears while Holi works', () => {
  const holisSwapped = (when: (call: string, path: string) => boolean) =>
    swapWhen(HOLIS, join(out, 'holis'), when)
  const memorySwapped = (when: (call: string, path: string) => boolean) =>
    swapWhen(`${dir}/memory`, join(out, 'memory'), when)

  it('lists no Holi from a Holis folder that became a link under the listing', async () => {
    const swapped = holisSwapped((call, path) => call === 'readdir' && path.endsWith(HOLIS))
    await expect(holis.list(vault())).rejects.toMatchObject(linked(HOLIS))
    expect(swapped()).toBe(true)
  })

  it('removes nothing where a link leads', async () => {
    const before = tree(out)
    const swapped = holisSwapped((call, path) => call === 'open' && path.endsWith('SOUL.md'))
    await expect(holis.remove(vault(), 'proposal')).rejects.toMatchObject(linked(dir))
    expect(swapped()).toBe(true)
    expect(tree(out)).toEqual(before)
  })

  it('writes no definition where a link leads', async () => {
    const before = tree(out)
    const swapped = holisSwapped((call, path) => call === 'mkdir' && path.endsWith(HOLIS))
    await expect(holis.update(vault(), 'flat', { description: 'Changed' })).rejects.toMatchObject(
      linked(`${HOLIS}/flat.yaml`),
    )
    expect(swapped()).toBe(true)
    expect(tree(out)).toEqual(before)
  })

  it('creates no Holi where a link leads', async () => {
    const before = tree(out)
    const made = `${HOLIS}/ada-holm`
    const swapped = holisSwapped((call, path) => call === 'lstat' && path.endsWith(made))
    await expect(holis.create(vault(), { name: 'Ada Holm' })).rejects.toMatchObject(linked(made))
    expect(swapped()).toBe(true)
    expect(tree(out)).toEqual(before)
  })

  it('refuses a note whose folder became a link before the open', async () => {
    const swapped = memorySwapped((call, path) => call === 'open' && path.endsWith('prices.md'))
    await expect(recall(root, dir, 'prices')).rejects.toMatchObject(
      linked(`${dir}/memory/prices.md`),
    )
    expect(swapped()).toBe(true)
  })

  it('names a note that became a link before the open as a link', async () => {
    const note = `${dir}/memory/prices.md`
    const swapped = swapWhen(
      note,
      join(out, 'memory', 'prices.md'),
      (call, path) => call === 'open' && path.endsWith('prices.md'),
    )
    await expect(recall(root, dir, 'prices')).rejects.toMatchObject(linked(note))
    expect(swapped()).toBe(true)
  })

  it('lists no note of a folder that became a link under the listing', async () => {
    const swapped = memorySwapped((call, path) => call === 'readdir' && path.endsWith('/memory'))
    await expect(readFiles(root, dir)).rejects.toMatchObject(linked(`${dir}/memory`))
    expect(swapped()).toBe(true)
  })

  it('writes no note where a link leads, and says it is a link', async () => {
    const before = tree(out)
    const swapped = memorySwapped((call, path) => call === 'mkdir' && path.endsWith('/memory'))
    await expect(
      remember(root, dir, { fact: 'Nordlys pays in EUR', topic: 'note' }, today),
    ).rejects.toMatchObject(linked(`${dir}/memory/note.md`))
    expect(swapped()).toBe(true)
    expect(tree(out)).toEqual(before)
  })

  it('copies no full archive where a link leads', async () => {
    writeFileSync(join(root, dir, 'memory', 'archive.md'), 'x'.repeat(FILE_MAX + 1))
    writeFileSync(join(root, dir, 'MEMORY.md'), crowded(MEMORY_MAX_LINES * 2))
    const before = tree(out)
    const swapped = memorySwapped(
      (call, path) => call === 'lstat' && path.endsWith(`archive-${DATE}.md`),
    )
    await expect(remember(root, dir, { fact: 'Nordlys pays in EUR' }, today)).rejects.toMatchObject(
      linked(`${dir}/memory/archive.md`),
    )
    expect(swapped()).toBe(true)
    expect(tree(out)).toEqual(before)
  })

  it('creates no dated archive where a link leads', async () => {
    const filler = '- 2026-01-02 · filler\n'
    const count = Math.floor((0.8 * FILE_MAX) / Buffer.byteLength(crowded(1)))
    writeFileSync(
      join(root, dir, 'memory', 'archive.md'),
      filler.repeat((FILE_MAX - 64) / Buffer.byteLength(filler)),
    )
    writeFileSync(join(root, dir, 'MEMORY.md'), crowded(count))
    const before = tree(out)
    const swapped = memorySwapped((call) => call === 'copyFile:done')
    await expect(remember(root, dir, { fact: 'Nordlys pays in EUR' }, today)).rejects.toMatchObject(
      { code: 'UNAVAILABLE', kind: 'linked' },
    )
    expect(swapped()).toBe(true)
    expect(tree(out)).toEqual(before)
  })
})
