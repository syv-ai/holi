import { lstat, mkdir, mkdtemp, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readSeedFile, updateSeedFile, writeSeedFile } from '../src/main/vault/seed/files'
import { runMerges } from '../src/main/vault/seed/seed'
import { updateShipped } from '../src/main/vault/seed/update'

const swap = vi.hoisted(() => ({
  before: null as null | 'open' | 'mkdir',
  path: '',
  run: async (): Promise<void> => {},
  undo: async (): Promise<void> => {},
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  const swapping = async (call: 'open' | 'mkdir', path: unknown) => {
    if (swap.before !== call || !String(path).endsWith(swap.path)) return
    swap.before = null
    await swap.run()
  }
  return {
    ...real,
    open: async (...args: Parameters<typeof real.open>) => {
      await swapping('open', args[0])
      return real.open(...args).finally(swap.undo)
    },
    mkdir: async (...args: Parameters<typeof real.mkdir>) => {
      await swapping('mkdir', args[0])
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
    swap.path = ''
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

  describe('and holds the same text', () => {
    const linkToSameText = async () => {
      await writeFile(join(root, 'own.local.txt'), 'inside\n')
      await rm(join(root, 'tools', 'a.txt'))
      await symlink('../own.local.txt', join(root, 'tools', 'a.txt'))
    }
    const staysALink = async () =>
      expect((await lstat(join(root, 'tools', 'a.txt'))).isSymbolicLink()).toBe(true)

    it('is not updated', async () => {
      swap.run = linkToSameText
      swap.before = 'mkdir'
      await expect(
        updateSeedFile(
          root,
          'tools/a.txt',
          () => 'next\n',
          () => true,
        ),
      ).rejects.toThrow()
      await staysALink()
    })

    it('is not merged into, and the other files are', async () => {
      const log = vi.spyOn(console, 'error').mockImplementation(() => {})
      const written = await runMerges(root, [
        {
          id: 'test',
          once: {},
          shipped: {},
          merge: {
            'tools/a.txt': async () => {
              await linkToSameText()
              return 'next\n'
            },
            'tools/b.txt': async () => 'text\n',
          },
        },
      ])
      log.mockRestore()
      expect(written).toEqual(['tools/b.txt'])
      await staysALink()
    })

    it('is left out of an update of shipped files, and named', async () => {
      const log = vi.spyOn(console, 'error').mockImplementation(() => {})
      swap.run = linkToSameText
      swap.path = 'a.txt'
      swap.before = 'open'
      const shipped = { 'tools/a.txt': 'new\n', 'tools/b.txt': 'text\n' }
      const report = await updateShipped(root, [{ id: 'test', once: {}, shipped }])
      log.mockRestore()
      expect(swap.before).toBeNull()
      expect(report).toMatchObject({ added: ['tools/b.txt'], linked: ['tools/a.txt'] })
      await staysALink()
    })

    it('is not replaced by a write that began before it was a link', async () => {
      swap.run = linkToSameText
      swap.before = 'mkdir'
      await expect(writeSeedFile(root, 'tools/a.txt', 'next\n')).rejects.toThrow()
      await staysALink()
    })
  })
})
