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
import { basename, dirname, join } from 'node:path'
import { MEMORY_MAX_LINES } from '@holi/shared'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { jsonFileStore } from '../../../main/plugin-api'
import { FILE_MAX, holiFiles, nodeDisk, type HoliDisk } from '../main/files'
import { createHolis, parseHolisFile, type Holis } from '../main/holis'
import { holiMemory } from '../main/memory'

type Step = 'look' | 'list' | 'open' | 'replace' | 'create' | 'copy' | 'makeFolder' | 'remove'
type At = Step | `${Step}:done` | 'replace:checked'
type Before = (step: At, path: string) => void
const seam: { before: Before | null; disk: Partial<HoliDisk> } = { before: null, disk: {} }

const real = (): HoliDisk => ({ ...nodeDisk, ...seam.disk })

function watched<R>(step: Step, path: string, work: () => Promise<R>): Promise<R> {
  seam.before?.(step, path)
  return work().finally(() => seam.before?.(`${step}:done`, path))
}

const disk: HoliDisk = {
  exact: (root, path) => real().exact(root, path),
  resolve: (path) => real().resolve(path),
  identity: (path) => real().identity(path),
  bytes: (path, file) => real().bytes(path, file),
  look: (path) => watched('look', path, () => real().look(path)),
  list: (path) => watched('list', path, () => real().list(path)),
  open: (path) => watched('open', path, () => real().open(path)),
  create: (path) => watched('create', path, () => real().create(path)),
  copy: (from, to) => watched('copy', to, () => real().copy(from, to)),
  makeFolder: (path) => watched('makeFolder', path, () => real().makeFolder(path)),
  unlink: nodeDisk.unlink,
  rmdir: nodeDisk.rmdir,
  remove: (path) => watched('remove', path, () => real().remove(path)),
  replace: (folder, name, text, check) =>
    watched('replace', join(folder, name), () =>
      real().replace(folder, name, text, async () => {
        await check()
        seam.before?.('replace:checked', join(folder, name))
      }),
    ),
}

const files = holiFiles(disk)
const { readFiles, recall, remember } = holiMemory(files)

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

type When = (step: At, path: string) => boolean

function once(when: When, act: () => void) {
  let done = false
  seam.before = (step, path) => {
    if (done || !when(step, path)) return
    done = true
    act()
  }
  return () => done
}

const swapWhen = (at: string, target: string, when: When) =>
  once(when, () => {
    renameSync(join(root, at), join(root, `${at}.real`))
    symlinkSync(target, join(root, at))
  })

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
    signApproval: (remote, path, digest) => JSON.stringify([remote, path, digest]),
    stopRuns: async () => ({ stopped: [], gone: [], failed: [] }),
    store: jsonFileStore(join(top, 'holis.json'), parseHolisFile),
    files,
    provider: async () => 'claude',
    vaultRun: async () => ({ holiCommands: true, beyondRules: 'asks', reports: 'command' }),
    launch: async () => ({ ok: true, sessionId: 'job1' }),
    emit: () => {},
    now: () => today,
  })
})

afterEach(async () => {
  seam.before = null
  seam.disk = {}
  await holis.stop()
  rmSync(join(root, '..'), { recursive: true, force: true })
})

describe.skipIf(process.platform === 'win32')('a link that appears while Holi works', () => {
  const holisSwapped = (when: When) => swapWhen(HOLIS, join(out, 'holis'), when)
  const memorySwapped = (when: When) => swapWhen(`${dir}/memory`, join(out, 'memory'), when)

  it('lists no Holi from a Holis folder that became a link under the listing', async () => {
    const swapped = holisSwapped((step, path) => step === 'list' && path.endsWith(HOLIS))
    await expect(holis.list(vault())).rejects.toMatchObject(linked(HOLIS))
    expect(swapped()).toBe(true)
  })

  it('removes nothing when the Holis folder became a link while the Holis were read', async () => {
    const before = tree(out)
    const swapped = holisSwapped((step, path) => step === 'open' && path.endsWith('SOUL.md'))
    await expect(holis.remove(vault(), 'proposal', false)).rejects.toMatchObject(linked(HOLIS))
    expect(swapped()).toBe(true)
    expect(tree(out)).toEqual(before)
  })

  it('writes no definition when the Holis folder became a link after the first check of the write', async () => {
    const before = tree(out)
    const swapped = holisSwapped(
      (step, path) => step === 'replace:checked' && path.endsWith('flat.yaml'),
    )
    await expect(holis.update(vault(), 'flat', { description: 'Changed' })).rejects.toMatchObject(
      linked(`${HOLIS}/flat.yaml`),
    )
    expect(swapped()).toBe(true)
    expect(tree(out)).toEqual(before)
  })

  it('creates no Holi when the Holis folder became a link before its folder was looked for', async () => {
    const before = tree(out)
    const made = `${HOLIS}/ada-holm`
    const swapped = holisSwapped((step, path) => step === 'look' && path.endsWith(made))
    await expect(holis.create(vault(), { name: 'Ada Holm' })).rejects.toMatchObject(linked(made))
    expect(swapped()).toBe(true)
    expect(tree(out)).toEqual(before)
  })

  it('refuses a note whose folder became a link before the open', async () => {
    const swapped = memorySwapped((step, path) => step === 'open' && path.endsWith('prices.md'))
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
      (step, path) => step === 'open' && path.endsWith('prices.md'),
    )
    await expect(recall(root, dir, 'prices')).rejects.toMatchObject(linked(note))
    expect(swapped()).toBe(true)
  })

  it('lists no note of a folder that became a link under the listing', async () => {
    const swapped = memorySwapped((step, path) => step === 'list' && path.endsWith('/memory'))
    await expect(readFiles(root, dir)).resolves.toMatchObject({
      topics: [],
      topicsIssue: expect.objectContaining({
        path: `${dir}/memory`,
        message: expect.stringContaining('is reached through a link'),
      }),
    })
    expect(swapped()).toBe(true)
  })

  it('writes no note when its folder became a link after the first check of the write, and says it is a link', async () => {
    const before = tree(out)
    const swapped = memorySwapped(
      (step, path) => step === 'replace:checked' && path.endsWith('note.md'),
    )
    await expect(
      remember(root, dir, { fact: 'Nordlys pays in EUR', topic: 'note' }, today),
    ).rejects.toMatchObject(linked(`${dir}/memory/note.md`))
    expect(swapped()).toBe(true)
    expect(tree(out)).toEqual(before)
  })

  it('copies no full archive when the memory folder became a link before the dated name was looked for', async () => {
    writeFileSync(join(root, dir, 'memory', 'archive.md'), 'x'.repeat(FILE_MAX + 1))
    writeFileSync(join(root, dir, 'MEMORY.md'), crowded(MEMORY_MAX_LINES * 2))
    const before = tree(out)
    const swapped = memorySwapped(
      (step, path) => step === 'look' && path.endsWith(`archive-${DATE}.md`),
    )
    await expect(remember(root, dir, { fact: 'Nordlys pays in EUR' }, today)).rejects.toMatchObject(
      linked(`${dir}/memory/archive.md`),
    )
    expect(swapped()).toBe(true)
    expect(tree(out)).toEqual(before)
  })

  it('creates no dated archive when the memory folder became a link after the full archive was copied', async () => {
    const filler = '- 2026-01-02 · filler\n'
    const count = Math.floor((0.8 * FILE_MAX) / Buffer.byteLength(crowded(1)))
    writeFileSync(
      join(root, dir, 'memory', 'archive.md'),
      filler.repeat((FILE_MAX - 64) / Buffer.byteLength(filler)),
    )
    writeFileSync(join(root, dir, 'MEMORY.md'), crowded(count))
    const before = tree(out)
    const swapped = memorySwapped((step) => step === 'copy:done')
    await expect(remember(root, dir, { fact: 'Nordlys pays in EUR' }, today)).rejects.toMatchObject(
      { code: 'UNAVAILABLE', kind: 'linked' },
    )
    expect(swapped()).toBe(true)
    expect(tree(out)).toEqual(before)
  })
})

describe('a Holi that changes while Holi works', () => {
  it('writes no definition for a Holi removed after it was listed', async () => {
    const gone = once(
      (step, path) => step === 'open:done' && path.endsWith('SOUL.md'),
      () => rmSync(join(root, dir), { recursive: true }),
    )
    await expect(
      holis.update(vault(), 'proposal', { description: 'Changed' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
    expect(gone()).toBe(true)
    expect(readdirSync(join(root, HOLIS))).toEqual(['flat.yaml'])
  })

  it('keeps a pulled definition that arrived while an update was being written', async () => {
    const path = join(root, dir, 'holi.yaml')
    const pulled = 'name: Pulled\n'
    const changed = once(
      (step, file) => step === 'replace' && file.endsWith('holi.yaml'),
      () => writeFileSync(path, pulled),
    )
    await expect(
      holis.update(vault(), 'proposal', { description: 'Changed' }),
    ).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(changed()).toBe(true)
    expect(readFileSync(path, 'utf8')).toBe(pulled)
  })

  it.each([false, true])(
    'cleans an incomplete write without removing a replacement: %s',
    async (replaced) => {
      const folder = join(root, HOLIS, 'partial')
      const path = join(folder, 'holi.yaml')
      seam.disk.create = async (file) => {
        const handle = await nodeDisk.create(file)
        if (!file.endsWith('holi.yaml')) return handle
        return {
          close: () => handle.close(),
          stat: handle.stat.bind(handle),
          writeFile: async () => {
            await handle.writeFile('name: Par')
            if (replaced) {
              renameSync(path, join(out, 'incomplete'))
              writeFileSync(path, 'name: Other')
            }
            throw new Error('disk full')
          },
        }
      }
      await expect(holis.create(vault(), { name: 'Partial' })).rejects.toMatchObject({
        kind: 'unwritable',
      })
      if (replaced) expect(readFileSync(path, 'utf8')).toBe('name: Other')
      else expect(readdirSync(join(root, HOLIS))).not.toContain('partial')
    },
  )

  it('refuses a create whose file appeared after its folder was made', async () => {
    const theirs = 'name: Theirs\n'
    const made = join(root, HOLIS, 'ada-holm', 'holi.yaml')
    const appeared = once(
      (step, path) => step === 'create' && path.endsWith(join('ada-holm', 'holi.yaml')),
      () => writeFileSync(made, theirs),
    )
    await expect(holis.create(vault(), { name: 'Ada Holm' })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    })
    expect(appeared()).toBe(true)
    expect(readFileSync(made, 'utf8')).toBe(theirs)
    expect(readdirSync(dirname(made))).toEqual(['holi.yaml'])
  })
})

describe('a name the disk holds differently', () => {
  const respelled = (path: string) =>
    path.replace('/proposal/memory', '/proposal/Memory').replace('prices.md', 'Prices.md')
  const asKept = (path: string) =>
    path.replace('/proposal/Memory', '/proposal/memory').replace('Prices.md', 'prices.md')

  it('names every segment the disk spells otherwise, whatever the disk', async () => {
    const note = `${dir}/memory/prices.md`
    seam.disk = {
      exact: async () => null,
      look: (path) => nodeDisk.look(asKept(path)),
      resolve: async (path) => respelled(await nodeDisk.resolve(asKept(path))),
    }
    await expect(files.readText(root, note)).rejects.toMatchObject({
      code: 'UNAVAILABLE',
      kind: 'spelled',
      path: note,
      onDisk: `${dir}/Memory/Prices.md`,
    })
    seam.disk = {}
    expect(await files.readText(root, note)).toBe(INSIDE)
  })

  it('takes none of several notes that match a topic without case', async () => {
    renameSync(join(root, dir, 'memory', 'prices.md'), join(root, dir, 'memory', 'Prices.md'))
    seam.disk = {
      list: async (path) => {
        const entries = await nodeDisk.list(path)
        return basename(path) === 'memory'
          ? [...entries, { name: 'prices.md', kind: 'file' }]
          : entries
      },
    }
    const read = await recall(root, dir, 'PRICES').catch(() => 'refused')
    expect(read).not.toContain('Prices in DKK')
  })
})

describe('memory topic names', () => {
  it('reserves archive regardless of case and answers with the normalized topic', async () => {
    writeFileSync(join(root, dir, 'memory', 'Archive.md'), '- 2026-10-01 · Old archive\n')
    expect((await readFiles(root, dir)).topics).toEqual(['prices'])
    const result = await remember(
      root,
      dir,
      { fact: 'The label is stable', topic: ' prices ' },
      today,
    )
    expect(result.said).toContain('in prices')
  })
})

describe('a dated archive name that cannot be read', () => {
  it('counts as taken, and the archive is set aside under the next name', async () => {
    const taken = join(root, dir, 'memory', `archive-${DATE}.md`)
    writeFileSync(taken, '- 2026-01-01 · Kept from an earlier day\n')
    writeFileSync(join(root, dir, 'memory', 'archive.md'), 'x'.repeat(FILE_MAX + 1))
    writeFileSync(join(root, dir, 'MEMORY.md'), crowded(MEMORY_MAX_LINES * 2))
    seam.disk = {
      bytes: (path, file) => {
        if (basename(path) === basename(taken)) throw new Error('EIO')
        return nodeDisk.bytes(path, file)
      },
    }
    await remember(root, dir, { fact: 'Nordlys pays in EUR' }, today)
    expect(readdirSync(join(root, dir, 'memory')).sort()).toEqual([
      `archive-${DATE}-2.md`,
      `archive-${DATE}.md`,
      'archive.md',
      'prices.md',
    ])
  })
})
