import { appendFile, mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  cleanupFixtures,
  makeClone,
  makeEmptyRemote,
  makeRemote,
  plainGit,
} from './helpers/git-fixtures'
import { openRepo } from '../src/main/git'

afterAll(cleanupFixtures)

describe('default branch preparation', () => {
  it('moves a clean off-default checkout while retaining its branch tip', async () => {
    const root = await makeClone(await makeRemote())
    await plainGit(root, ['switch', '-c', 'work'])
    const oldTip = await plainGit(root, ['rev-parse', 'HEAD'])
    const repo = openRepo(root, { resolveDefaultBranch: async () => 'main' })

    expect(await repo.prepareDefaultBranch()).toEqual({ kind: 'ready', branch: 'main' })
    expect(await plainGit(root, ['branch', '--show-current'])).toBe('main')
    expect(await plainGit(root, ['rev-parse', 'refs/heads/work'])).toBe(oldTip)
  })

  it('blocks migration with local changes without changing the branch', async () => {
    const root = await makeClone(await makeRemote())
    await plainGit(root, ['switch', '-c', 'work'])
    await writeFile(join(root, 'local.md'), 'keep me')
    const repo = openRepo(root, { resolveDefaultBranch: async () => 'main' })
    const result = await repo.prepareDefaultBranch()

    expect(result.kind).toBe('blocked')
    expect(await plainGit(root, ['branch', '--show-current'])).toBe('work')
  })

  it('refreshes a changed remote default before adopting it', async () => {
    const remote = await makeRemote()
    const root = await makeClone(remote)
    await plainGit(root, ['switch', '-c', 'work'])
    await plainGit(remote, ['symbolic-ref', 'HEAD', 'refs/heads/next'])
    await plainGit(remote, ['branch', 'next', 'main'])
    const repo = openRepo(root, { resolveDefaultBranch: async () => 'next' })

    expect(await repo.prepareDefaultBranch()).toEqual({ kind: 'ready', branch: 'next' })
    expect(await plainGit(root, ['branch', '--show-current'])).toBe('next')
    expect(await plainGit(root, ['rev-parse', 'refs/remotes/origin/next'])).toBe(
      await plainGit(remote, ['rev-parse', 'refs/heads/next']),
    )
  })

  it('retains the cached default for offline local admission but clears it on authoritative absence', async () => {
    const root = await makeClone(await makeRemote())
    const offline = openRepo(root, {
      resolveDefaultBranch: async () => {
        throw new Error('offline')
      },
    })
    expect(await offline.prepareDefaultBranch()).toEqual({ kind: 'ready', branch: 'main' })
    const absent = openRepo(root, { resolveDefaultBranch: async () => null })
    expect((await absent.prepareDefaultBranch()).kind).toBe('blocked')
    expect((await absent.status()).defaultBranch).toBeNull()
  })

  it('changes an empty remote checkout symbolic HEAD to its advertised default', async () => {
    const remote = await makeEmptyRemote()
    const root = await mkdtemp(join(tmpdir(), 'holi-wrong-unborn-'))
    await mkdir(root, { recursive: true })
    await plainGit(root, ['init', '-b', 'machine-default'])
    await plainGit(root, ['remote', 'add', 'origin', remote])
    const repo = openRepo(root, { resolveDefaultBranch: async () => 'main' })

    expect(await repo.prepareDefaultBranch()).toEqual({ kind: 'ready', branch: 'main' })
    expect(await plainGit(root, ['symbolic-ref', '--short', 'HEAD'])).toBe('main')
  })

  it('preserves and refuses unmerged feature history', async () => {
    const root = await makeClone(await makeRemote())
    await plainGit(root, ['switch', '-c', 'work'])
    await plainGit(root, ['commit', '--allow-empty', '-m', 'feature'])
    const tip = await plainGit(root, ['rev-parse', 'HEAD'])
    const repo = openRepo(root, { resolveDefaultBranch: async () => 'main' })

    expect((await repo.prepareDefaultBranch()).kind).toBe('blocked')
    expect(await plainGit(root, ['branch', '--show-current'])).toBe('work')
    expect(await plainGit(root, ['rev-parse', 'HEAD'])).toBe(tip)
  })

  it('refuses feature history even after it has been published to its own branch', async () => {
    const remote = await makeRemote()
    const root = await makeClone(remote)
    await plainGit(root, ['switch', '-c', 'work'])
    await plainGit(root, ['commit', '--allow-empty', '-m', 'feature'])
    await plainGit(root, ['push', '-u', 'origin', 'work'])
    const tip = await plainGit(root, ['rev-parse', 'HEAD'])
    const repo = openRepo(root, { resolveDefaultBranch: async () => 'main' })

    expect((await repo.prepareDefaultBranch()).kind).toBe('blocked')
    expect(await plainGit(root, ['branch', '--show-current'])).toBe('work')
    expect(await plainGit(root, ['rev-parse', 'HEAD'])).toBe(tip)
  })

  it('refuses to replace a divergent local destination branch', async () => {
    const root = await makeClone(await makeRemote())
    await plainGit(root, ['commit', '--allow-empty', '-m', 'local default'])
    await plainGit(root, ['switch', '-c', 'work', 'origin/main'])
    const destination = await plainGit(root, ['rev-parse', 'refs/heads/main'])
    const repo = openRepo(root, { resolveDefaultBranch: async () => 'main' })

    expect((await repo.prepareDefaultBranch()).kind).toBe('blocked')
    expect(await plainGit(root, ['rev-parse', 'refs/heads/main'])).toBe(destination)
    expect(await plainGit(root, ['branch', '--show-current'])).toBe('work')
  })

  it('refuses an ignored file that collides with newly fetched default content', async () => {
    const remote = await makeRemote()
    const root = await makeClone(remote)
    await plainGit(root, ['switch', '-c', 'work'])
    const publisher = await makeClone(remote, 'publisher')
    await writeFile(join(publisher, 'incoming.md'), 'remote version')
    await plainGit(publisher, ['add', 'incoming.md'])
    await plainGit(publisher, ['commit', '-m', 'incoming'])
    await plainGit(publisher, ['push', 'origin', 'main'])
    await writeFile(join(root, 'incoming.md'), 'local ignored version')
    await appendFile(join(root, '.git', 'info', 'exclude'), '\nincoming.md\n')
    const repo = openRepo(root, { resolveDefaultBranch: async () => 'main' })

    expect((await repo.prepareDefaultBranch()).kind).toBe('blocked')
    expect(await plainGit(root, ['branch', '--show-current'])).toBe('work')
    expect(
      await import('node:fs/promises').then(({ readFile }) =>
        readFile(join(root, 'incoming.md'), 'utf8'),
      ),
    ).toBe('local ignored version')
  })

  it('refuses detached checkouts and publication after an awaited branch change', async () => {
    const detachedRoot = await makeClone(await makeRemote())
    await plainGit(detachedRoot, ['checkout', '--detach'])
    const detached = openRepo(detachedRoot, { resolveDefaultBranch: async () => 'main' })
    expect((await detached.prepareDefaultBranch()).kind).toBe('blocked')

    const root = await makeClone(await makeRemote())
    const repo = openRepo(root, {
      resolveDefaultBranch: async () => {
        await plainGit(root, ['switch', '-c', 'work'])
        return 'main'
      },
    })
    await expect(repo.push()).rejects.toThrow()
    expect(await plainGit(root, ['branch', '--show-current'])).toBe('work')
  })

  it('refuses staged and untracked changes without changing their bytes', async () => {
    const root = await makeClone(await makeRemote())
    await plainGit(root, ['switch', '-c', 'work'])
    await writeFile(join(root, 'staged.md'), 'staged')
    await plainGit(root, ['add', 'staged.md'])
    await writeFile(join(root, 'untracked.md'), 'untracked')
    const repo = openRepo(root, { resolveDefaultBranch: async () => 'main' })

    expect((await repo.prepareDefaultBranch()).kind).toBe('blocked')
    expect(await plainGit(root, ['show', ':staged.md'])).toBe('staged')
    expect(
      await import('node:fs/promises').then(({ readFile }) =>
        readFile(join(root, 'untracked.md'), 'utf8'),
      ),
    ).toBe('untracked')
  })

  it('refuses preparation when the branch changes while default metadata resolves', async () => {
    const root = await makeClone(await makeRemote())
    const repo = openRepo(root, {
      resolveDefaultBranch: async () => {
        await plainGit(root, ['switch', '-c', 'work'])
        return 'main'
      },
    })

    expect((await repo.prepareDefaultBranch()).kind).toBe('blocked')
    expect(await plainGit(root, ['branch', '--show-current'])).toBe('work')
  })

  it('reports cached default authority without resolving metadata in status', async () => {
    const root = await makeClone(await makeRemote())
    let resolutions = 0
    const repo = openRepo(root, {
      resolveDefaultBranch: async () => {
        resolutions++
        throw new Error('offline')
      },
    })

    const status = await repo.status()
    expect(status.defaultBranch).toBe('main')
    expect(resolutions).toBe(0)
  })
})
