import { appendFile, chmod, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  cleanupFixtures,
  makeClone,
  makeEmptyRemote,
  makeRemote,
  plainGit,
  tmp,
} from './helpers/git-fixtures'
import { BranchRefusedError, openRepo } from '../src/main/git'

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

  it('replaces cached authority before a failed fetch of a confirmed new default', async () => {
    const remote = await makeRemote()
    const root = await makeClone(remote)
    const publisher = await makeClone(remote, 'new-default')
    await plainGit(publisher, ['switch', '-c', 'next'])
    await plainGit(publisher, ['commit', '--allow-empty', '-m', 'new default'])
    const oid = await plainGit(publisher, ['rev-parse', 'HEAD'])
    await plainGit(publisher, ['push', 'origin', 'next'])
    await plainGit(remote, ['symbolic-ref', 'HEAD', 'refs/heads/next'])
    const objectPath = join(remote, 'objects', oid.slice(0, 2), oid.slice(2))
    await chmod(objectPath, 0o644)
    await writeFile(objectPath, 'corrupt')
    const repo = openRepo(root, { resolveDefaultBranch: async () => 'next' })

    expect((await repo.prepareDefaultBranch()).kind).toBe('blocked')
    expect((await repo.status()).defaultBranch).toBe('next')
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

  it('creates and publishes the first commit to an empty verified default', async () => {
    const remote = await makeEmptyRemote()
    const root = await tmp('holi-empty-default-')
    await mkdir(root, { recursive: true })
    await plainGit(root, ['init', '-b', 'machine-default'])
    await plainGit(root, ['remote', 'add', 'origin', remote])
    const repo = openRepo(root, { resolveDefaultBranch: async () => 'main' })

    expect((await repo.prepareDefaultBranch()).kind).toBe('ready')
    await writeFile(join(root, 'first.md'), 'first note')
    expect(await repo.commitAll('First note', ['first.md'])).not.toBeNull()
    expect(await repo.push()).toEqual({ kind: 'pushed', commits: 1, branch: 'main' })
    expect(await plainGit(remote, ['rev-parse', 'refs/heads/main'])).toBe(await repo.head())
  })

  it('keeps an authorized empty remote bootstrap across multiple commits and reopen', async () => {
    const remote = await makeEmptyRemote()
    const root = await tmp('holi-empty-multiple-')
    await mkdir(root, { recursive: true })
    await plainGit(root, ['init', '-b', 'main'])
    await plainGit(root, ['remote', 'add', 'origin', remote])
    const repo = openRepo(root, { resolveDefaultBranch: async () => 'main' })
    expect(await repo.prepareDefaultBranch()).toEqual({ kind: 'ready', branch: 'main' })
    await writeFile(join(root, 'first.md'), 'first')
    await repo.commitAll('First', ['first.md'])
    await writeFile(join(root, 'second.md'), 'second')
    await repo.commitAll('Second', ['second.md'])
    const reopened = openRepo(root, { resolveDefaultBranch: async () => 'main' })
    expect(await reopened.push()).toEqual({ kind: 'pushed', commits: 2, branch: 'main' })
    expect(await plainGit(remote, ['rev-parse', 'refs/heads/main'])).toBe(await reopened.head())
  })

  it('refuses to recreate a deleted default after one local root commit', async () => {
    const remote = await makeRemote()
    const root = await makeClone(remote)
    await plainGit(remote, ['update-ref', '-d', 'refs/heads/main'])
    const repo = openRepo(root, { resolveDefaultBranch: async () => 'main' })
    await expect(repo.push()).rejects.toThrow()
    expect(await plainGit(remote, ['for-each-ref', '--format=%(refname)', 'refs/heads'])).toBe('')
    expect(await repo.head()).toBe(await plainGit(root, ['rev-parse', 'HEAD']))
  })

  it('fences cached authority when valid metadata changes but remote confirmation fails', async () => {
    const remote = await makeRemote()
    const root = await makeClone(remote)
    const publisher = await makeClone(remote, 'new-default')
    await plainGit(publisher, ['switch', '-c', 'next'])
    await plainGit(publisher, ['push', 'origin', 'next'])
    await plainGit(remote, ['symbolic-ref', 'HEAD', 'refs/heads/next'])
    const repo = openRepo(root, { resolveDefaultBranch: async () => 'next' })
    await plainGit(root, ['remote', 'set-url', 'origin', join(root, 'missing-origin')])
    await repo.refreshDefaultBranch()
    await writeFile(join(root, 'managed.md'), 'managed')
    await expect(repo.commitAll('Managed', ['managed.md'])).rejects.toThrow()
    expect(await plainGit(root, ['status', '--porcelain'])).toContain('?? managed.md')
  })

  it('changes an empty remote checkout symbolic HEAD to its advertised default', async () => {
    const remote = await makeEmptyRemote()
    const root = await tmp('holi-wrong-unborn-')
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

  it('does not guess a matching branch from another remote during migration', async () => {
    const origin = await makeRemote()
    const root = await makeClone(origin)
    const other = await makeClone(await makeRemote(), 'other')
    await plainGit(other, ['commit', '--allow-empty', '-m', 'other remote history'])
    await plainGit(other, ['push', 'origin', 'main:main'])
    await plainGit(root, ['remote', 'add', 'other', other])
    await plainGit(root, ['fetch', 'other'])
    await plainGit(root, ['config', 'checkout.defaultRemote', 'other'])
    await plainGit(root, ['switch', '-c', 'work', 'origin/main'])
    const repo = openRepo(root, { resolveDefaultBranch: async () => 'main' })

    expect(await repo.prepareDefaultBranch()).toEqual({ kind: 'ready', branch: 'main' })
    expect(await plainGit(root, ['rev-parse', 'HEAD'])).toBe(
      await plainGit(root, ['rev-parse', 'refs/remotes/origin/main']),
    )
    expect(await plainGit(root, ['rev-parse', 'HEAD'])).not.toBe(
      await plainGit(root, ['rev-parse', 'refs/remotes/other/main']),
    )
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

  it('pushes a pending managed commit to the verified remote default', async () => {
    const remote = await makeRemote()
    const root = await makeClone(remote)
    const repo = openRepo(root)
    await writeFile(join(root, 'pending.md'), 'pending')
    await repo.commitAll('Pending', ['pending.md'])

    expect(await repo.push()).toEqual({ kind: 'pushed', commits: 1, branch: 'main' })
    expect(await plainGit(remote, ['show', 'refs/heads/main:pending.md'])).toBe('pending')
    await plainGit(remote, ['update-ref', '-d', 'refs/heads/main'])
    await writeFile(join(root, 'later.md'), 'later')
    await repo.commitAll('Later', ['later.md'])
    await expect(repo.push()).rejects.toThrow()
    expect(await plainGit(remote, ['for-each-ref', '--format=%(refname)', 'refs/heads'])).toBe('')
  })

  it('filters local and secret paths and refuses an unsafe staged full-index commit', async () => {
    const root = await makeClone(await makeRemote())
    const repo = openRepo(root)
    await writeFile(join(root, 'ordinary.md'), 'ordinary')
    await writeFile(join(root, 'note.local.md'), 'private local bytes')
    await writeFile(join(root, '.env'), 'private secret bytes')
    expect(
      await repo.commitAll('Ordinary', ['ordinary.md', 'note.local.md', '.env']),
    ).not.toBeNull()
    expect(await plainGit(root, ['show', 'HEAD:ordinary.md'])).toBe('ordinary')
    await expect(plainGit(root, ['show', 'HEAD:note.local.md'])).rejects.toThrow()
    await expect(plainGit(root, ['show', 'HEAD:.env'])).rejects.toThrow()

    await plainGit(root, ['add', 'note.local.md'])
    await writeFile(join(root, 'next.md'), 'safe')
    await expect(repo.commitAll('Refuse private staged', ['next.md'])).rejects.toThrow()
    expect(await plainGit(root, ['show', ':note.local.md'])).toBe('private local bytes')
    expect(await plainGit(root, ['status', '--porcelain'])).toContain('A  note.local.md')
  })

  it.skipIf(process.platform === 'win32').each<[string, (file: string) => Promise<void>]>([
    [
      'has no read permission',
      async (file) => {
        await writeFile(file, 'private/\n')
        await chmod(file, 0o000)
      },
    ],
    ['is a folder', async (file) => void (await mkdir(file))],
    ['is a link to nothing', (file) => symlink('nowhere', file)],
    ['is a link that works', (file) => symlink('README.md', file)],
  ])('commits nothing while .gitignore %s', async (_, make) => {
    const root = await makeClone(await makeRemote())
    const repo = openRepo(root)
    await make(join(root, '.gitignore'))
    await writeFile(join(root, 'ordinary.md'), 'ordinary')
    const before = await repo.head()

    expect((await repo.status()).commitBlockedReason).toBeDefined()
    await expect(repo.commitAll('Ordinary', ['ordinary.md'])).rejects.toThrow(BranchRefusedError)
    expect(await repo.head()).toBe(before)

    await rm(join(root, '.gitignore'), { recursive: true })
    expect((await repo.status()).commitBlockedReason).toBeUndefined()
    expect(await repo.commitAll('Ordinary', ['ordinary.md'])).not.toBeNull()
  })

  it('treats managed commit paths literally without staging local files', async () => {
    const root = await makeClone(await makeRemote())
    const repo = openRepo(root)
    await writeFile(join(root, '*.md'), 'literal note')
    await writeFile(join(root, 'private.local.md'), 'private local bytes')

    expect(await repo.commitAll('Literal note', ['*.md'])).not.toBeNull()
    expect(await plainGit(root, ['show', 'HEAD:*.md'])).toBe('literal note')
    await expect(plainGit(root, ['show', 'HEAD:private.local.md'])).rejects.toThrow()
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
