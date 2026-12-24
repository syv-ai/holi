import { mkdir, mkdtemp, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readSeedFile, writeSeedFile } from '../src/main/vault/seed/files'

const swap = vi.hoisted(() => ({
  before: null as null | 'open' | 'mkdir',
  run: async (): Promise<void> => {},
  undo: async (): Promise<void> => {},
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  const swapping = async (call: 'open' | 'mkdir') => {
    if (swap.before !== call) return
    swap.before = null
    await swap.run()
  }
  return {
    ...real,
    open: async (...args: Parameters<typeof real.open>) => {
      await swapping('open')
      return real.open(...args).finally(swap.undo)
    },
    mkdir: async (...args: Parameters<typeof real.mkdir>) => {
      await swapping('mkdir')
      return real.mkdir(...args)
    },
  }
})

describe.skipIf(process.platform === 'win32')('a seed path that becomes a link in use', () => {
  let root: string
  let outside: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'holi-swap-'))
    outside = await mkdtemp(join(tmpdir(), 'holi-swap-outside-'))
    await mkdir(join(root, 'tools'))
    await writeFile(join(root, 'tools', 'a.txt'), 'inside\n')
    await writeFile(join(outside, 'a.txt'), 'outside\n')
  })

  afterEach(async () => {
    swap.before = null
    swap.undo = async () => {}
    for (const dir of [root, outside]) await rm(dir, { recursive: true, force: true })
  })

  const folder = async () => {
    await rename(join(root, 'tools'), join(root, 'was'))
    await symlink(outside, join(root, 'tools'))
  }
  const file = async () => {
    await rm(join(root, 'tools', 'a.txt'))
    await symlink(join(outside, 'a.txt'), join(root, 'tools', 'a.txt'))
  }

  it.each([
    ['folder', folder],
    ['file', file],
  ])('is not read when the %s is swapped before the open', async (_, run) => {
    swap.run = run
    swap.before = 'open'
    await expect(readSeedFile(root, 'tools/a.txt')).rejects.toThrow()
    expect(swap.before).toBeNull()
  })

  it('is not read through a link that is gone again after the open', async () => {
    swap.run = async () => {
      await rename(join(root, 'tools', 'a.txt'), join(root, 'was'))
      await symlink(join(outside, 'a.txt'), join(root, 'tools', 'a.txt'))
    }
    swap.undo = () => rename(join(root, 'was'), join(root, 'tools', 'a.txt'))
    swap.before = 'open'
    await expect(readSeedFile(root, 'tools/a.txt')).rejects.toMatchObject({ code: 'ELOOP' })
  })

  it('is not written when the folder is swapped before the write', async () => {
    swap.run = folder
    swap.before = 'mkdir'
    await expect(writeSeedFile(root, 'tools/b.txt', 'text\n')).rejects.toThrow()
    expect(swap.before).toBeNull()
    expect(await readdir(outside)).toEqual(['a.txt'])
  })
})
