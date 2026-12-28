import { execFile } from 'node:child_process'
import { commitChanges } from './commit-changes'
import {
  chmod,
  mkdir,
  readFile,
  readdir,
  readlink,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, describe, expect, it, vi } from 'vitest'
import {
  cleanupFixtures,
  commitFile,
  makeClone,
  makeEmptyRemote,
  makeRemote,
  plainGit,
  tmp,
} from './helpers/git-fixtures'
import {
  GitError,
  GitMissingError,
  PullRefusedError,
  classifyPushFailure,
  cloneRepo,
  ensureAskpass,
  openRepo,
  remoteUrl,
  runGit,
  tryGit,
} from '../src/main/git'

const exec = promisify(execFile)

afterAll(cleanupFixtures)

describe('status', () => {
  it('reports a fresh clone as clean, in step, on the default branch', async () => {
    const repo = openRepo(await makeClone(await makeRemote()))
    expect(await repo.status()).toEqual({
      branch: 'main',
      defaultBranch: 'main',
      ahead: 0,
      behind: 0,
      dirty: false,
      dirtyPaths: [],
      merging: false,
      detached: false,
      unborn: false,
    })
  })

  it('reports an edited file as dirty', async () => {
    const dir = await makeClone(await makeRemote())
    await writeFile(join(dir, 'README.md'), '# Changed\n', 'utf8')
    expect((await openRepo(dir).status()).dirty).toBe(true)
  })

  it('reports an untracked file as dirty — a new note must reach the commit', async () => {
    const dir = await makeClone(await makeRemote())
    await writeFile(join(dir, 'new-note.md'), 'hi\n', 'utf8')
    expect((await openRepo(dir).status()).dirty).toBe(true)
  })

  it('names nothing dirty in a clean tree', async () => {
    const status = await openRepo(await makeClone(await makeRemote())).status()
    expect(status.dirty).toBe(false)
    expect(status.dirtyPaths).toEqual([])
  })

  it('names a modified tracked file', async () => {
    const dir = await makeClone(await makeRemote())
    await writeFile(join(dir, 'README.md'), '# Changed\n', 'utf8')
    expect((await openRepo(dir).status()).dirtyPaths).toEqual(['README.md'])
  })

  it('names an untracked file — the new note is the common case', async () => {
    const dir = await makeClone(await makeRemote())
    await writeFile(join(dir, 'new-note.md'), 'hi\n', 'utf8')
    expect((await openRepo(dir).status()).dirtyPaths).toEqual(['new-note.md'])
  })

  it('names a file inside a new directory', async () => {
    const dir = await makeClone(await makeRemote())
    await mkdir(join(dir, 'projects', 'q2'), { recursive: true })
    await writeFile(join(dir, 'projects/q2/roadmap.md'), 'plans\n', 'utf8')
    expect((await openRepo(dir).status()).dirtyPaths).toEqual(['projects/q2/roadmap.md'])
  })

  it('names a renamed file ONCE, not twice', async () => {
    const dir = await makeClone(await makeRemote())
    await plainGit(dir, ['mv', 'README.md', 'GUIDE.md'])
    expect((await openRepo(dir).status()).dirtyPaths).toEqual(['GUIDE.md'])
  })

  it('names a path containing a space', async () => {
    const dir = await makeClone(await makeRemote())
    await writeFile(join(dir, 'my notes.md'), 'hi\n', 'utf8')
    expect((await openRepo(dir).status()).dirtyPaths).toEqual(['my notes.md'])
  })

  it('names an unmerged file once', async () => {
    const remote = await makeRemote()
    const ours = await makeClone(remote)
    const theirs = await makeClone(remote, 'teammate')
    await commitFile(theirs, 'README.md', '# Theirs\n')
    await plainGit(theirs, ['push', 'origin', 'main'])
    await commitFile(ours, 'README.md', '# Ours\n')
    await plainGit(ours, ['fetch', 'origin'])
    await plainGit(ours, ['merge', 'origin/main']).catch(() => {})

    const status = await openRepo(ours).status()
    expect(status.merging).toBe(true)
    expect(status.dirtyPaths).toEqual(['README.md'])
  })

  it('counts commits waiting to publish', async () => {
    const dir = await makeClone(await makeRemote())
    await commitFile(dir, 'a.md', 'a\n')
    await commitFile(dir, 'b.md', 'b\n')
    const status = await openRepo(dir).status()
    expect(status.ahead).toBe(2)
    expect(status.behind).toBe(0)
  })

  it('counts commits waiting to arrive', async () => {
    const remote = await makeRemote()
    const dir = await makeClone(remote)
    const teammate = await makeClone(remote, 'teammate')
    await commitFile(teammate, 'theirs.md', 'theirs\n')
    await plainGit(teammate, ['push', 'origin', 'main'])

    await runGit(dir, ['fetch', 'origin'])
    expect((await openRepo(dir).status()).behind).toBe(1)
  })

  it('survives a repo with no commits at all', async () => {
    const base = await tmp('holi-git-unborn-')
    const dir = join(base, 'fresh')
    await exec('git', ['init', '-b', 'main', dir])
    const status = await openRepo(dir).status()
    expect(status.unborn).toBe(true)
    expect(status.branch).toBe('main')
  })

  it('reports a detached HEAD, which sync refuses', async () => {
    const dir = await makeClone(await makeRemote())
    await plainGit(dir, ['checkout', '--detach', 'HEAD'])
    expect((await openRepo(dir).status()).detached).toBe(true)
  })

  it('reports a merge in progress', async () => {
    const remote = await makeRemote()
    const dir = await makeClone(remote)
    const teammate = await makeClone(remote, 'teammate')
    await commitFile(teammate, 'README.md', '# Theirs\n')
    await plainGit(teammate, ['push', 'origin', 'main'])
    await commitFile(dir, 'README.md', '# Ours\n')
    await runGit(dir, ['fetch', 'origin'])
    await tryGit(dir, ['merge', '--no-edit', 'origin/main'])

    expect((await openRepo(dir).status()).merging).toBe(true)
  })
})

describe('commitAll', () => {
  it('commits a burst of changes as ONE commit', async () => {
    const dir = await makeClone(await makeRemote())
    const before = await plainGit(dir, ['rev-list', '--count', 'HEAD'])
    for (const name of ['a.md', 'b.md', 'c.md']) {
      await writeFile(join(dir, name), `${name}\n`, 'utf8')
    }

    const sha = await openRepo(dir).commitAll('Update 3 files', ['a.md', 'b.md', 'c.md'])
    expect(sha).toMatch(/^[0-9a-f]{40}$/)
    expect(Number(await plainGit(dir, ['rev-list', '--count', 'HEAD']))).toBe(Number(before) + 1)
  })

  it('leaves the tree clean, which is what lets a pull always merge', async () => {
    const dir = await makeClone(await makeRemote())
    await writeFile(join(dir, 'a.md'), 'a\n', 'utf8')
    const repo = openRepo(dir)
    await repo.commitAll('Update a.md', ['a.md'])
    expect((await repo.status()).dirty).toBe(false)
  })

  it('stages only the named paths, leaving the rest dirty (the large-file hold-back)', async () => {
    const dir = await makeClone(await makeRemote())
    await writeFile(join(dir, 'a.md'), 'a\n', 'utf8')
    await writeFile(join(dir, 'b.md'), 'b\n', 'utf8')
    const repo = openRepo(dir)
    await repo.commitAll('Update a.md', ['a.md'])
    expect((await repo.status()).dirtyPaths).toEqual(['b.md'])
  })

  it('records only the exact managed invocation commit from its reflog action', async () => {
    const dir = await makeClone(await makeRemote())
    const records: Array<{ root: string; oid: string | null }> = []
    const repo = openRepo(dir, {
      commitProvenance: {
        begin: () => ({ accountId: 7, generation: 2 }),
        record: async (_ticket, root, oid) => {
          records.push({ root, oid })
        },
      },
    })
    await writeFile(join(dir, 'managed.md'), 'managed\n')
    const sha = await repo.commitAll('Update managed.md', ['managed.md'])
    expect(sha).toMatch(/^[0-9a-f]{40}$/)
    expect(records).toEqual([{ root: dir, oid: sha }])

    await writeFile(join(dir, 'held.bin'), 'held\n')
    const noVerifySha = await repo.commitFileNoVerify('held.bin')
    expect(records[1]).toEqual({ root: dir, oid: noVerifySha })
  })

  it('leaves provenance unknown when marker-inheriting hook commits exceed the reflog window', async () => {
    const dir = await makeClone(await makeRemote())
    const records: Array<string | null> = []
    const repo = openRepo(dir, {
      commitProvenance: {
        begin: () => ({ accountId: 7, generation: 2 }),
        record: async (_ticket, _root, oid) => {
          records.push(oid)
        },
      },
    })
    const hooks = join(dir, '.git', 'hooks')
    await mkdir(hooks, { recursive: true })
    const hook = join(hooks, 'post-commit')
    await writeFile(
      hook,
      '#!/bin/sh\nif [ ! -f .git/hook-fired ]; then touch .git/hook-fired; for i in $(seq 1 40); do git -c core.hooksPath=/dev/null -c user.name=hook -c user.email=hook@localhost commit --allow-empty -m hook-$i || exit 1; done; fi\n',
    )
    const { chmod } = await import('node:fs/promises')
    await chmod(hook, 0o755)
    await writeFile(join(dir, 'managed.md'), 'managed\n')
    await repo.commitAll('Update managed.md', ['managed.md'])
    expect(records).toEqual([null])
  })

  it('returns null when the pathspec is empty', async () => {
    const repo = openRepo(await makeClone(await makeRemote()))
    expect(await repo.commitAll('Update nothing', [])).toBeNull()
  })

  it('commits a deletion, not just a change', async () => {
    const dir = await makeClone(await makeRemote())
    await rm(join(dir, 'README.md'))
    expect(await openRepo(dir).commitAll('Delete README.md', ['README.md'])).not.toBeNull()
    expect((await openRepo(dir).status()).dirty).toBe(false)
  })

  it('commits a deletion someone already staged with git rm', async () => {
    const dir = await makeClone(await makeRemote())
    await plainGit(dir, ['rm', '-q', 'README.md'])
    await writeFile(join(dir, 'a.md'), 'a\n', 'utf8')
    const repo = openRepo(dir)
    const paths = (await repo.status()).dirtyPaths
    expect(await repo.commitAll('Update 2 files', paths)).not.toBeNull()
    expect((await repo.status()).dirty).toBe(false)
  })

  it('commits on a machine that has never configured a git identity', async () => {
    const remote = await makeRemote()
    const base = await tmp('holi-git-noident-')
    const dir = join(base, 'clone')
    await exec('git', ['clone', remote, dir])
    await writeFile(join(dir, 'a.md'), 'a\n', 'utf8')

    const repo = openRepo(dir, {
      identity: { name: 'Holi', email: 'holi@localhost' },
      env: { HOME: base, USERPROFILE: base, GIT_CONFIG_GLOBAL: join(base, 'nonexistent') },
    })
    expect(await repo.commitAll('Update a.md', ['a.md'])).not.toBeNull()
  })
})

describe('commitFileNoVerify (large-file "commit anyway")', () => {
  it('commits literally only the selected file and preserves unrelated index blobs', async () => {
    const dir = await makeClone(await makeRemote())
    await writeFile(join(dir, 'commit[1].bin'), 'selected\n')
    await writeFile(join(dir, 'commit1.bin'), 'lookalike\n')
    await writeFile(join(dir, 'staged.bin'), 'staged blob\n')
    await plainGit(dir, ['add', 'staged.bin'])
    const repo = openRepo(dir)
    const sha = await repo.commitFileNoVerify('commit[1].bin')
    expect(sha).not.toBeNull()
    expect(await plainGit(dir, ['diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD'])).toBe(
      'commit[1].bin',
    )
    expect(await plainGit(dir, ['show', ':staged.bin'])).toBe('staged blob')
    expect((await repo.status()).dirtyPaths).toContain('commit1.bin')
  })

  it('commits a single file, leaving other dirty files untouched', async () => {
    const dir = await makeClone(await makeRemote())
    await writeFile(join(dir, 'keep.bin'), 'x'.repeat(50), 'utf8')
    await writeFile(join(dir, 'other.md'), 'other\n', 'utf8')
    const repo = openRepo(dir)

    expect(await repo.commitFileNoVerify('keep.bin')).toMatch(/^[0-9a-f]{40}$/)
    expect((await repo.status()).dirtyPaths).toEqual(['other.md'])
  })

  it('bypasses a pre-commit hook (the one deliberate override)', async () => {
    const dir = await makeClone(await makeRemote())
    const hook = join(dir, '.git', 'hooks', 'pre-commit')
    await writeFile(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 })
    await writeFile(join(dir, 'big.bin'), 'x'.repeat(50), 'utf8')

    expect(await openRepo(dir).commitFileNoVerify('big.bin')).not.toBeNull()
  })

  it('returns null for a clean selected file without committing unrelated staged work', async () => {
    const dir = await makeClone(await makeRemote())
    await writeFile(join(dir, 'staged.bin'), 'staged')
    await plainGit(dir, ['add', 'staged.bin'])
    const repo = openRepo(dir)
    expect(await repo.commitFileNoVerify('README.md')).toBeNull()
    expect(await plainGit(dir, ['diff', '--cached', '--name-only'])).toBe('staged.bin')
  })

  it('commits a selected file on an unborn repository', async () => {
    const root = await tmp('holi-git-unborn-')
    await exec('git', ['init', '-b', 'main', root])
    await plainGit(root, ['remote', 'add', 'origin', await makeEmptyRemote()])
    const repo = openRepo(root, { resolveDefaultBranch: async () => 'main' })
    expect(await repo.prepareDefaultBranch()).toEqual({ kind: 'ready', branch: 'main' })
    await writeFile(join(root, 'first[1].bin'), 'first')
    expect(await repo.commitFileNoVerify('first[1].bin')).toMatch(/^[0-9a-f]{40}$/)
    expect(await plainGit(root, ['show', '--format=', '--name-only', 'HEAD'])).toBe('first[1].bin')
  })

  it('returns null when the path is not dirty (nothing to stage)', async () => {
    const repo = openRepo(await makeClone(await makeRemote()))
    expect(await repo.commitFileNoVerify('README.md')).toBeNull()
  })
})

describe('excludeLocally (large-file "keep local")', () => {
  it('refuses tracked files instead of implying their changes are private', async () => {
    const dir = await makeClone(await makeRemote())
    await writeFile(join(dir, 'README.md'), 'modified\\n')
    await expect(openRepo(dir).excludeLocally('README.md')).rejects.toThrow(/tracked file/)
    expect((await openRepo(dir).status()).dirtyPaths).toContain('README.md')
  })

  it('stops an untracked file showing as dirty, escaping literal glob characters', async () => {
    const dir = await makeClone(await makeRemote())
    await writeFile(join(dir, 'video[1].mov'), 'x'.repeat(50), 'utf8')
    await writeFile(join(dir, 'video1.mov'), 'lookalike', 'utf8')
    const repo = openRepo(dir)
    expect((await repo.status()).dirtyPaths.sort()).toEqual(['video1.mov', 'video[1].mov'])

    await repo.excludeLocally('video[1].mov')
    expect((await repo.status()).dirtyPaths).toEqual(['video1.mov'])
    expect(await readFile(join(dir, '.git', 'info', 'exclude'), 'utf8')).toContain(
      '/video\\[1\\].mov',
    )
  })
})

describe('pull', () => {
  async function pair() {
    const remote = await makeRemote()
    return { ours: await makeClone(remote), theirs: await makeClone(remote, 'teammate') }
  }

  async function publish(repo: string, rel: string, text: string) {
    await commitFile(repo, rel, text)
    await plainGit(repo, ['push', 'origin', 'main'])
  }

  it('is up-to-date when the remote has not moved', async () => {
    const { ours } = await pair()
    expect(await openRepo(ours).pull()).toEqual({ kind: 'up-to-date' })
  })

  it('brings a teammate’s work in without anyone remembering anything', async () => {
    const { ours, theirs } = await pair()
    await publish(theirs, 'theirs.md', 'their note\n')

    expect(await openRepo(ours).pull()).toMatchObject({ kind: 'merged', commits: 1 })
    expect(await readFile(join(ours, 'theirs.md'), 'utf8')).toBe('their note\n')
  })

  it('merges when both sides changed different files', async () => {
    const { ours, theirs } = await pair()
    await publish(theirs, 'theirs.md', 'theirs\n')
    await commitFile(ours, 'ours.md', 'ours\n')

    expect((await openRepo(ours).pull()).kind).toBe('merged')
    expect(await readFile(join(ours, 'theirs.md'), 'utf8')).toBe('theirs\n')
    expect(await readFile(join(ours, 'ours.md'), 'utf8')).toBe('ours\n')
  })

  const taskFile = (over: Partial<Record<string, string>> = {}) => {
    const f = {
      title: 'A',
      status: 'todo',
      due: '2026-08-01',
      tags: '[x]',
      priority: 'low',
      ...over,
    }
    return `---\ntitle: ${f.title}\nstatus: ${f.status}\ndue: ${f.due}\ntags: ${f.tags}\npriority: ${f.priority}\n---\n`
  }

  it('merges two edits to the same file when the changed lines are apart', async () => {
    const { ours, theirs } = await pair()
    await publish(theirs, 'task.a.md', taskFile())
    await openRepo(ours).pull()

    await publish(theirs, 'task.a.md', taskFile({ priority: 'high' }))
    await commitFile(ours, 'task.a.md', taskFile({ due: '2026-09-09' }))

    expect((await openRepo(ours).pull()).kind).toBe('merged')
    const merged = await readFile(join(ours, 'task.a.md'), 'utf8')
    expect(merged).toContain('priority: high')
    expect(merged).toContain('due: 2026-09-09')
  })

  it('CONFLICTS when the two changed lines are adjacent, even though the fields differ', async () => {
    const { ours, theirs } = await pair()
    await publish(theirs, 'task.a.md', taskFile())
    await openRepo(ours).pull()

    await publish(theirs, 'task.a.md', taskFile({ status: 'doing' }))
    await commitFile(ours, 'task.a.md', taskFile({ due: '2026-09-09' }))

    expect(await openRepo(ours).pull()).toEqual({ kind: 'conflict', paths: ['task.a.md'] })
  })

  it('reports a conflict AND leaves the tree clean', async () => {
    const { ours, theirs } = await pair()
    await publish(theirs, 'README.md', '# Theirs\n')
    await commitFile(ours, 'README.md', '# Ours\n')

    const repo = openRepo(ours)
    expect(await repo.pull()).toEqual({ kind: 'conflict', paths: ['README.md'] })

    const after = await repo.status()
    expect(after.dirty).toBe(false)
    expect(after.merging).toBe(false)
    expect(await readFile(join(ours, 'README.md'), 'utf8')).toBe('# Ours\n')
  })

  it.skipIf(process.platform === 'win32')(
    'reports a merge git does not understand as a failure, not as a conflict',
    async () => {
      const { ours, theirs } = await pair()
      await publish(theirs, 'theirs.md', 'theirs\n')
      const gitPath = join(ours, '.git', 'older-git')
      const script = '#!/bin/sh\ncase " $* " in *" merge "*) exit 129;; esac\nexec git "$@"\n'
      await writeFile(gitPath, script, { mode: 0o755 })

      await expect(openRepo(ours, { gitPath }).pull()).rejects.toMatchObject({ code: 129 })
    },
  )

  it('refuses rather than stashing an edit git was configured to stash', async () => {
    const { ours, theirs } = await pair()
    await plainGit(ours, ['config', 'merge.autoStash', 'true'])
    await publish(theirs, 'README.md', '# Theirs\n')
    await writeFile(join(ours, 'README.md'), '# Unsaved\n')

    expect(await openRepo(ours).pull()).toMatchObject({
      kind: 'conflict',
      overwrites: ['README.md'],
    })
    expect(await readFile(join(ours, 'README.md'), 'utf8')).toBe('# Unsaved\n')
    expect(await plainGit(ours, ['stash', 'list'])).toBe('')
  })

  it('opens no merge while .gitignore is unusable', async () => {
    const { ours, theirs } = await pair()
    await publish(theirs, 'README.md', '# Theirs\n')
    await commitFile(ours, 'README.md', '# Ours\n')
    await mkdir(join(ours, '.gitignore'))
    const repo = openRepo(ours)

    await expect(repo.remerge()).rejects.toBeInstanceOf(PullRefusedError)
    expect((await repo.status()).merging).toBe(false)
    expect(await readFile(join(ours, 'README.md'), 'utf8')).toBe('# Ours\n')
  })

  async function gitThat(does: string) {
    const gitPath = join(await tmp('holi-git-that-'), 'git')
    await writeFile(gitPath, `#!/bin/sh\n${does}\nexec git "$@"\n`, { mode: 0o755 })
    return gitPath
  }

  it('merges both sides while .gitignore is unusable', async () => {
    const { ours, theirs } = await pair()
    await publish(theirs, 'theirs.md', 'theirs\n')
    await commitFile(ours, 'mine.md', 'mine\n')
    await mkdir(join(ours, '.gitignore'))
    await writeFile(join(ours, '.gitignore', 'notes.md'), 'in the folder\n')
    await writeFile(join(ours, 'README.md'), '# Unsaved\n')

    expect((await openRepo(ours).pull()).kind).toBe('merged')
    expect(await readFile(join(ours, 'theirs.md'), 'utf8')).toBe('theirs\n')
    expect(await readFile(join(ours, '.gitignore', 'notes.md'), 'utf8')).toBe('in the folder\n')
    expect(await readFile(join(ours, 'README.md'), 'utf8')).toBe('# Unsaved\n')
  })

  describe('with edits written while it merges', () => {
    async function writesDuringMerge() {
      const { ours, theirs } = await pair()
      for (const rel of ['record.txt', 'shared.md', 'edited.md', 'open.md'])
        await publish(theirs, rel, 'base\n')
      await openRepo(ours).pull()
      const driver = join(await tmp('holi-driver-'), 'driver.sh')
      await writeFile(driver, `echo during > '${join(ours, 'open.md')}'\nexit 0\n`)
      await plainGit(ours, ['config', 'merge.writes.driver', `sh "${driver}"`])
      await writeFile(join(ours, '.git', 'info', 'attributes'), 'record.txt merge=writes\n')
      await publish(theirs, 'record.txt', 'theirs\n')
      await commitFile(ours, 'record.txt', 'ours\n')
      await writeFile(join(ours, 'open.md'), 'before\n')
      return { ours, theirs }
    }

    it('keeps them when a pull is refused', async () => {
      const { ours, theirs } = await writesDuringMerge()
      await publish(theirs, 'edited.md', 'theirs\n')
      await writeFile(join(ours, 'edited.md'), 'mine\n')

      expect(await openRepo(ours).pull()).toMatchObject({
        kind: 'conflict',
        paths: [],
        overwrites: ['edited.md'],
      })
      expect(await readFile(join(ours, 'edited.md'), 'utf8')).toBe('mine\n')
      expect(await readFile(join(ours, 'open.md'), 'utf8')).toBe('during\n')
    })

    it('keeps them when the pull merges', async () => {
      const { ours, theirs } = await writesDuringMerge()
      await publish(theirs, 'shared.md', 'theirs\n')

      expect((await openRepo(ours).pull()).kind).toBe('merged')
      expect(await readFile(join(ours, 'shared.md'), 'utf8')).toBe('theirs\n')
      expect(await readFile(join(ours, 'open.md'), 'utf8')).toBe('during\n')
    })
  })

  it.skipIf(process.platform === 'win32')(
    'merges nothing when the remote branch moves while it computes',
    async () => {
      const { ours, theirs } = await pair()
      await publish(theirs, 'first.md', 'first\n')
      await commitFile(ours, 'ours.md', 'ours\n')
      const gitPath = await gitThat(
        `[ "$1" = merge-tree ] && git fetch -q '${theirs}' +main:refs/remotes/origin/main`,
      )
      await plainGit(ours, ['fetch', 'origin'])
      await commitFile(theirs, 'second.md', 'second\n')
      const repo = openRepo(ours, { gitPath })
      const head = await repo.head()

      expect(await repo.pull()).toMatchObject({ kind: 'conflict', paths: [] })
      expect(await repo.head()).toBe(head)
      expect((await repo.status()).dirty).toBe(false)
    },
  )

  it.skipIf(process.platform === 'win32')(
    'reports no conflict that a commit made while it computed may have settled',
    async () => {
      const { ours, theirs } = await pair()
      await publish(theirs, 'README.md', '# Theirs\n')
      await commitFile(ours, 'README.md', '# Ours\n')
      const gitPath = await gitThat(
        '[ "$1" = merge-tree ] && git commit -q --allow-empty -m meanwhile',
      )

      expect(await openRepo(ours, { gitPath }).pull()).toEqual({ kind: 'conflict', paths: [] })
    },
  )

  it.skipIf(process.platform === 'win32')(
    'merges nothing when computing the merge fails after it answered',
    async () => {
      const { ours, theirs } = await pair()
      await publish(theirs, 'theirs.md', 'theirs\n')
      await commitFile(ours, 'ours.md', 'ours\n')
      const gitPath = await gitThat('[ "$1" = merge-tree ] && { git "$@"; exit 2; }')
      const repo = openRepo(ours, { gitPath })
      const head = await repo.head()

      await expect(repo.pull()).rejects.toThrow(PullRefusedError)
      expect(await repo.head()).toBe(head)
    },
  )

  it('signs its merge when git is configured to sign commits', async () => {
    const { ours, theirs } = await pair()
    await publish(theirs, 'theirs.md', 'theirs\n')
    await commitFile(ours, 'ours.md', 'ours\n')
    const signer = join(await tmp('holi-signer-'), 'sign.sh')
    await writeFile(signer, '#!/bin/sh\ncat >/dev/null\nexit 1\n', { mode: 0o755 })
    await plainGit(ours, ['config', 'commit.gpgSign', 'true'])
    await plainGit(ours, ['config', 'gpg.program', signer])
    const head = await plainGit(ours, ['rev-parse', 'HEAD'])

    await expect(openRepo(ours).pull()).rejects.toThrow()
    expect(await plainGit(ours, ['rev-parse', 'HEAD'])).toBe(head)
  })

  it('keeps an ignored file until it is moved out of a pull path', async () => {
    const { ours, theirs } = await pair()
    await writeFile(join(ours, '.git', 'info', 'exclude'), 'own.txt\n')
    await writeFile(join(ours, 'own.txt'), 'mine\n')
    await publish(theirs, 'own.txt', 'theirs\n')

    const repo = openRepo(ours)
    expect(await repo.pull()).toMatchObject({ kind: 'conflict', localOnly: ['own.txt'] })
    expect(await readFile(join(ours, 'own.txt'), 'utf8')).toBe('mine\n')

    await rename(join(ours, 'own.txt'), join(ours, 'own.local.txt'))
    expect((await repo.pull()).kind).toBe('merged')
    expect(await readFile(join(ours, 'own.txt'), 'utf8')).toBe('theirs\n')
    expect(await readFile(join(ours, 'own.local.txt'), 'utf8')).toBe('mine\n')
  })

  it.skipIf(process.platform === 'win32')(
    'protects an ignored name starting with a colon',
    async () => {
      const { ours, theirs } = await pair()
      await writeFile(join(ours, '.gitignore'), ':draft.txt\n')
      await writeFile(join(ours, ':draft.txt'), 'mine\n')
      await publish(theirs, ':draft.txt', 'theirs\n')

      expect(await openRepo(ours).pull()).toMatchObject({
        kind: 'conflict',
        localOnly: [':draft.txt'],
      })
      expect(await readFile(join(ours, ':draft.txt'), 'utf8')).toBe('mine\n')
    },
  )

  it.skipIf(process.platform === 'win32')(
    'keeps the draft when the ignore check is interrupted',
    async () => {
      const { ours, theirs } = await pair()
      await writeFile(join(ours, '.git', 'info', 'exclude'), 'draft.txt\n')
      await writeFile(join(ours, 'draft.txt'), 'mine\n')
      await publish(theirs, 'draft.txt', 'theirs\n')
      const gitPath = await gitThat('[ "$1" = check-ignore ] && kill -TERM $$')

      await expect(openRepo(ours, { gitPath }).pull()).rejects.toThrow(PullRefusedError)
      expect(await readFile(join(ours, 'draft.txt'), 'utf8')).toBe('mine\n')
    },
  )

  it('does not overwrite an ignored file while .gitignore is unusable', async () => {
    const { ours, theirs } = await pair()
    await writeFile(join(ours, '.git', 'info', 'exclude'), 'own.txt\n')
    await writeFile(join(ours, 'own.txt'), 'mine\n')
    await mkdir(join(ours, '.gitignore'))
    await publish(theirs, 'own.txt', 'theirs\n')

    expect(await openRepo(ours).pull()).toMatchObject({ kind: 'conflict', paths: [] })
    expect(await readFile(join(ours, 'own.txt'), 'utf8')).toBe('mine\n')
  })

  it('keeps ignored file-folder collisions out of a conflicted reconcile', async () => {
    const { ours, theirs } = await pair()
    await writeFile(join(ours, '.git', 'info', 'exclude'), 'collision\n')
    await commitFile(ours, 'README.md', '# Ours\n')
    await writeFile(join(ours, 'collision'), 'mine\n')
    await publish(theirs, 'README.md', '# Theirs\n')
    await mkdir(join(theirs, 'collision'))
    await publish(theirs, 'collision/child.txt', 'theirs\n')

    const repo = openRepo(ours)
    expect(await repo.remerge()).toMatchObject({ kind: 'conflict', localOnly: ['collision'] })
    expect((await repo.status()).merging).toBe(false)
    expect(await readFile(join(ours, 'collision'), 'utf8')).toBe('mine\n')
  })

  it('lets the system files of a folder go with it', async () => {
    const { ours, theirs } = await pair()
    await mkdir(join(theirs, 'sub'))
    await publish(theirs, 'sub/note.md', 'note\n')
    await openRepo(ours).pull()
    await writeFile(join(ours, '.git', 'info', 'exclude'), '.DS_Store\n')
    await writeFile(join(ours, 'sub', '.DS_Store'), 'mine\n')
    await rm(join(theirs, 'sub'), { recursive: true })
    await publish(theirs, 'sub', 'theirs\n')

    expect((await openRepo(ours).pull()).kind).toBe('merged')
    expect(await readFile(join(ours, 'sub'), 'utf8')).toBe('theirs\n')
  })

  it.skipIf(process.platform === 'win32')(
    'does not overwrite an ignored file made while the pull runs',
    async () => {
      const { ours, theirs } = await pair()
      await writeFile(join(ours, '.git', 'info', 'exclude'), '.env\n')
      await publish(theirs, '.env', 'theirs\n')
      const gitPath = await gitThat('case " $* " in *" merge --ff-only "*) echo mine > .env;; esac')

      expect(await openRepo(ours, { gitPath }).pull()).toMatchObject({ kind: 'conflict' })
      expect(await readFile(join(ours, '.env'), 'utf8')).toBe('mine\n')
    },
  )

  describe.skipIf(process.platform === 'win32')('when git cannot finish the move', () => {
    async function moveIntoReadOnlyFolder() {
      const { ours, theirs } = await pair()
      const lines = 'one\ntwo\nthree\nfour\nfive\nsix\nseven\n'
      await mkdir(join(theirs, 'shut'))
      await commitFile(theirs, 'shut/other.md', 'other\n')
      await commitFile(theirs, 'gone.md', 'gone\n')
      await publish(theirs, 'a.md', lines)
      await openRepo(ours).pull()
      await commitFile(ours, 'a.md', lines.replace('one', 'ours'))
      await plainGit(theirs, ['rm', 'gone.md'])
      await plainGit(theirs, ['mv', 'a.md', 'shut/a.md'])
      await publish(theirs, 'shut/a.md', lines.replace('seven', 'theirs'))
      await chmod(join(ours, 'shut'), 0o555)
      return { ours, theirs, merged: lines.replace('one', 'ours').replace('seven', 'theirs') }
    }

    async function autosave(repo: ReturnType<typeof openRepo>) {
      await repo.commitAll('Update files', (await repo.status()).dirtyPaths)
    }

    it('does not undo a later deletion after Git finished the move before restart', async () => {
      const { ours, theirs } = await pair()
      await publish(theirs, 'README.md', 'incoming')
      const snapshot = await tmp('holi-finished-')
      const gitPath = await gitThat(
        `case " $* " in *" merge --ff-only "*) git "$@" && cp -R . "${snapshot}/"; exit $?;; esac`,
      )
      expect((await openRepo(ours, { gitPath }).pull()).kind).toBe('merged')
      await rm(join(snapshot, 'README.md'))
      const reopened = openRepo(snapshot)
      await autosave(reopened)
      expect((await reopened.status()).dirtyPaths).toEqual([])
      await expect(readFile(join(snapshot, 'README.md'))).rejects.toMatchObject({ code: 'ENOENT' })
    })

    it.each([
      ['before the index changes', ''],
      ['after the index changes', 'for target do :; done; git read-tree -m -u HEAD "$target"'],
    ])('protects an unpushed edit on restart during a rename %s', async (_, interrupt) => {
      const { ours, theirs, merged } = await moveIntoReadOnlyFolder()
      await chmod(join(ours, 'shut'), 0o755)
      await rm(join(ours, 'gone.md'))
      const snapshot = await tmp('holi-interrupted-')
      const gitPath = await gitThat(
        `case " $* " in *" merge --ff-only "*) ${interrupt || ':'} && cp -R . "${snapshot}/"; exit 1;; esac`,
      )
      await openRepo(ours, { gitPath }).pull()
      if (!interrupt) {
        await openRepo(snapshot).status()
        await rm(join(snapshot, 'a.md'))
      }
      const reopened = openRepo(snapshot)
      expect((await reopened.status()).commitBlockedReason).toContain('a.md')
      await expect(autosave(reopened)).rejects.toThrow()
      expect((await reopened.pull()).kind).toBe('merged')
      await reopened.push()
      await plainGit(theirs, ['pull'])
      expect(await readFile(join(theirs, 'shut/a.md'), 'utf8')).toBe(merged)
      await expect(readFile(join(snapshot, 'gone.md'))).rejects.toMatchObject({ code: 'ENOENT' })
    })

    it('gives back what it took away, so both edits reach the remote', async () => {
      const { ours, theirs, merged } = await moveIntoReadOnlyFolder()
      const repo = openRepo(ours)

      expect(await repo.pull()).toMatchObject({ kind: 'conflict', paths: [] })
      await autosave(repo)
      await chmod(join(ours, 'shut'), 0o755)
      expect((await repo.pull()).kind).toBe('merged')
      await repo.push()

      await plainGit(theirs, ['pull'])
      expect(await readFile(join(theirs, 'shut/a.md'), 'utf8')).toBe(merged)
    })

    it('leaves a file deleted here before the pull deleted', async () => {
      const { ours } = await moveIntoReadOnlyFolder()
      await rm(join(ours, 'gone.md'))

      await openRepo(ours).pull()

      await expect(readFile(join(ours, 'gone.md'))).rejects.toMatchObject({ code: 'ENOENT' })
      await chmod(join(ours, 'shut'), 0o755)
    })

    it('does not replace a file written while it gives one back', async () => {
      const { ours } = await moveIntoReadOnlyFolder()
      const gitPath = await gitThat('[ "$1" = checkout-index ] && echo newer > a.md')

      await openRepo(ours, { gitPath }).pull()

      expect(await readFile(join(ours, 'a.md'), 'utf8')).toBe('newer\n')
      await chmod(join(ours, 'shut'), 0o755)
    })

    it('writes nothing through a link that arrived in the place of a folder', async () => {
      const { ours, theirs } = await moveIntoReadOnlyFolder()
      const outside = await tmp('holi-outside-')
      await mkdir(join(theirs, 'notes'))
      await chmod(join(ours, 'shut'), 0o755)
      await publish(theirs, 'notes/n.md', 'n\n')
      await openRepo(ours).pull()
      await commitFile(ours, 'shut/late.md', 'late\n')
      await rm(join(theirs, 'notes'), { recursive: true })
      await symlink(outside, join(theirs, 'notes'))
      await plainGit(theirs, ['add', '-A'])
      await publish(theirs, 'shut/new.md', 'new\n')
      await chmod(join(ours, 'shut'), 0o555)

      await expect(openRepo(ours).pull()).rejects.toThrow(PullRefusedError)

      expect(await readdir(outside)).toEqual([])
      await chmod(join(ours, 'shut'), 0o755)
    })

    it('commits nothing until it could give everything back', async () => {
      const { ours } = await moveIntoReadOnlyFolder()
      const gitPath = await gitThat('[ "$1" = checkout-index ] && [ -e .git/full ] && exit 1')
      await writeFile(join(ours, '.git', 'full'), '')
      const repo = openRepo(ours, { gitPath })
      const head = await repo.head()

      await expect(repo.pull()).rejects.toThrow(PullRefusedError)
      expect((await repo.status()).commitBlockedReason).toContain('a.md')
      await expect(autosave(repo)).rejects.toThrow()
      expect(await repo.head()).toBe(head)

      await rm(join(ours, '.git', 'full'))
      await repo.pull()
      expect(await readFile(join(ours, 'a.md'), 'utf8')).toContain('ours')
      expect((await repo.status()).commitBlockedReason).toBeUndefined()
      await chmod(join(ours, 'shut'), 0o755)
    })

    async function stoppedWithoutRoom() {
      const { ours } = await moveIntoReadOnlyFolder()
      const gitPath = await gitThat('[ "$1" = checkout-index ] && [ -e .git/full ] && exit 1')
      await writeFile(join(ours, '.git', 'full'), '')
      const repo = openRepo(ours, { gitPath })
      await expect(repo.pull()).rejects.toThrow(PullRefusedError)
      await chmod(join(ours, 'shut'), 0o755)
      return { ours, repo }
    }

    it('still gives a file back once somebody staged that it is gone', async () => {
      const { ours, repo } = await stoppedWithoutRoom()
      const head = await repo.head()
      await plainGit(ours, ['add', '-A'])

      await expect(repo.pull()).rejects.toThrow(PullRefusedError)
      await expect(autosave(repo)).rejects.toThrow()
      expect(await repo.head()).toBe(head)

      await rm(join(ours, '.git', 'full'))
      expect((await repo.pull()).kind).toBe('merged')
      expect(await readFile(join(ours, 'shut/a.md'), 'utf8')).toContain('ours')
    })

    it('leaves a merge somebody opened meanwhile as it is', async () => {
      const { ours, repo } = await stoppedWithoutRoom()
      await rm(join(ours, '.git', 'full'))
      await plainGit(ours, ['merge', '--no-commit', '--no-ff', 'origin/main'])
      const staged = await plainGit(ours, ['ls-files', '-s'])

      await expect(repo.pull()).rejects.toThrow()

      expect(await plainGit(ours, ['ls-files', '-s'])).toBe(staged)
      await expect(readFile(join(ours, 'a.md'))).rejects.toMatchObject({ code: 'ENOENT' })
    })

    it('refuses to commit even one named file until it could give everything back', async () => {
      const { ours, repo } = await stoppedWithoutRoom()
      await writeFile(join(ours, 'named.md'), 'named\n')

      await expect(repo.commitFileNoVerify('named.md')).rejects.toThrow()
    })

    it.each([
      ['', async () => {}],
      [
        ' and the list of files is damaged',
        async (ours: string) => {
          const lists = (await readdir(join(ours, '.git'))).filter((name) => /^holi-/.test(name))
          expect(lists).toHaveLength(1)
          await writeFile(join(ours, '.git', lists[0]!), '["a.m')
        },
      ],
    ])('gives everything back after a restart%s', async (_, meanwhile) => {
      const { ours } = await stoppedWithoutRoom()
      await meanwhile(ours)

      const reopened = openRepo(ours)
      expect((await reopened.status()).commitBlockedReason).toContain('a.md')
      await expect(autosave(reopened)).rejects.toThrow()

      expect((await reopened.pull()).kind).toBe('merged')
      expect(await readFile(join(ours, 'shut/a.md'), 'utf8')).toContain('ours')
      expect((await openRepo(ours).status()).commitBlockedReason).toBeUndefined()
    })

    it('copies nothing that git could not write out whole', async () => {
      const { ours } = await moveIntoReadOnlyFolder()
      const gitPath = await gitThat('[ "$1" = checkout-index ] && { git "$@"; exit 1; }')

      await expect(openRepo(ours, { gitPath }).pull()).rejects.toThrow(PullRefusedError)

      await expect(readFile(join(ours, 'a.md'))).rejects.toMatchObject({ code: 'ENOENT' })
      await chmod(join(ours, 'shut'), 0o755)
    })

    it('gives a relative link back as it was', async () => {
      const { ours, theirs } = await pair()
      await mkdir(join(theirs, 'shut'))
      await symlink('README.md', join(theirs, 'link.md'))
      await plainGit(theirs, ['add', 'link.md'])
      await publish(theirs, 'shut/other.md', 'other\n')
      await openRepo(ours).pull()
      await plainGit(theirs, ['rm', 'link.md'])
      await publish(theirs, 'shut/new.md', 'new\n')
      await chmod(join(ours, 'shut'), 0o555)

      await openRepo(ours).pull()

      expect(await readlink(join(ours, 'link.md'))).toBe('README.md')
      await chmod(join(ours, 'shut'), 0o755)
    })

    describe('and something took the place of a file', () => {
      async function folderBecameFile() {
        const { ours, theirs } = await pair()
        await mkdir(join(theirs, 'shut'))
        await mkdir(join(theirs, 'notes'))
        await commitFile(theirs, 'shut/other.md', 'other\n')
        await publish(theirs, 'notes/n.md', 'n\n')
        const repo = openRepo(ours)
        await repo.pull()
        await rm(join(theirs, 'notes'), { recursive: true })
        await writeFile(join(theirs, 'notes'), 'a file now\n')
        await publish(theirs, 'shut/new.md', 'new\n')
        await chmod(join(ours, 'shut'), 0o555)
        await expect(repo.pull()).rejects.toThrow(PullRefusedError)
        await chmod(join(ours, 'shut'), 0o755)
        return { ours, repo }
      }

      it('names what is in the way, and goes on once that is moved away', async () => {
        const { ours, repo } = await folderBecameFile()
        const reason = (await repo.status()).commitBlockedReason
        expect(reason).toMatch(/notes(?!\/)/)
        await rm(join(ours, 'notes'))

        expect((await repo.pull()).kind).toBe('merged')
        expect(await readFile(join(ours, 'notes'), 'utf8')).toBe('a file now\n')
      })

      it('goes on by itself past an empty folder', async () => {
        const { ours, repo } = await stoppedWithoutRoom()
        await rm(join(ours, '.git', 'full'))
        await mkdir(join(ours, 'a.md'))

        expect((await repo.pull()).kind).toBe('merged')
      })
    })
  })

  it('names the uncommitted files in the way of a reconcile with the conflict', async () => {
    const { ours, theirs } = await pair()
    await publish(theirs, 'large.md', 'large\n')
    await openRepo(ours).pull()
    await publish(theirs, 'large.md', 'theirs\n')
    await publish(theirs, 'README.md', '# Theirs\n')
    await commitFile(ours, 'README.md', '# Ours\n')
    await writeFile(join(ours, 'large.md'), 'unsaved\n')

    expect(await openRepo(ours).pull()).toMatchObject({
      kind: 'conflict',
      paths: ['README.md'],
      overwrites: ['large.md'],
    })
  })

  it('merges a local file a teammate added to a folder renamed here', async () => {
    const { ours, theirs } = await pair()
    await mkdir(join(theirs, 'team'))
    await publish(theirs, 'team/plan.md', 'plan\n')
    const repo = openRepo(ours)
    await repo.pull()
    await plainGit(ours, ['mv', 'team', 'crew'])
    await plainGit(ours, ['commit', '-m', 'rename'])
    await publish(theirs, 'team/own.local.md', 'theirs\n')

    expect((await repo.pull()).kind).toBe('merged')
  })

  it('merges with a driver that prints', async () => {
    const { ours, theirs } = await pair()
    await publish(theirs, 'note.txt', '1\n2\n3\n4\n5\n6\n7\n')
    await openRepo(ours).pull()
    await plainGit(ours, [
      'config',
      'merge.prints.driver',
      `printf 'merging %P\\0'; git merge-file %A %O %B`,
    ])
    await writeFile(join(ours, '.git', 'info', 'attributes'), 'note.txt merge=prints\n')
    await publish(theirs, 'note.txt', 'theirs\n2\n3\n4\n5\n6\n7\n')
    await commitFile(ours, 'note.txt', '1\n2\n3\n4\n5\n6\nours\n')

    expect((await openRepo(ours).pull()).kind).toBe('merged')
    expect(await readFile(join(ours, 'note.txt'), 'utf8')).toBe('theirs\n2\n3\n4\n5\n6\nours\n')
  })

  it('refuses a remote whose history was started over', async () => {
    const { ours, theirs } = await pair()
    await commitFile(ours, 'ours.md', 'ours\n')
    await plainGit(theirs, ['checkout', '-q', '--orphan', 'again'])
    await plainGit(theirs, ['commit', '-qm', 'again'])
    await plainGit(theirs, ['push', '-f', 'origin', 'again:main'])

    await expect(openRepo(ours).pull()).rejects.toBeInstanceOf(PullRefusedError)
  })

  it('replaces no system file while .gitignore is unusable', async () => {
    const { ours, theirs } = await pair()
    await writeFile(join(ours, '.git', 'info', 'exclude'), '.DS_Store\n')
    await writeFile(join(ours, '.DS_Store'), 'mine\n')
    await mkdir(join(ours, '.gitignore'))
    await publish(theirs, '.DS_Store', 'theirs\n')

    expect(await openRepo(ours).pull()).toMatchObject({ kind: 'conflict', paths: [] })
    expect(await readFile(join(ours, '.DS_Store'), 'utf8')).toBe('mine\n')
  })

  it.skipIf(process.platform === 'win32')(
    'names no reason when git was only busy, and pulls the next time',
    async () => {
      const { ours, theirs } = await pair()
      await publish(theirs, 'theirs.md', 'theirs\n')
      const gitPath = await gitThat(
        'case " $* " in *" merge --ff-only "*) echo "fatal: Unable to create index.lock" >&2; exit 128;; esac',
      )

      expect(await openRepo(ours, { gitPath }).pull()).toEqual({ kind: 'conflict', paths: [] })
      expect((await openRepo(ours).pull()).kind).toBe('merged')
    },
  )

  it('counts a tracked local file as tracked when only the case of its name changed', async () => {
    const { ours, theirs } = await pair()
    await writeFile(join(theirs, 'x.local.md'), 'base\n')
    await plainGit(theirs, ['add', '-f', 'x.local.md'])
    await publish(theirs, 'first.md', 'first\n')
    await openRepo(ours).pull()
    await plainGit(theirs, ['mv', 'x.local.md', 'moving.local.md'])
    await plainGit(theirs, ['mv', 'moving.local.md', 'X.local.md'])
    await plainGit(theirs, ['commit', '-m', 'rename'])
    await plainGit(theirs, ['push', 'origin', 'main'])

    expect((await openRepo(ours).pull()).kind).toBe('merged')
  })

  describe('with local files that already have the content that arrives', () => {
    async function sameLocalFiles() {
      const { ours, theirs } = await pair()
      await writeFile(join(ours, '.git', 'info', 'exclude'), '*.local.*\n')
      await writeFile(join(theirs, 'x.local.md'), 'base\n')
      await plainGit(theirs, ['add', '-f', 'x.local.md'])
      await publish(theirs, 'first.md', 'first\n')
      await openRepo(ours).pull()
      for (const file of ['x.local.md', 'new.local.md']) {
        await writeFile(join(theirs, file), 'theirs\n')
        await plainGit(theirs, ['add', '-f', file])
      }
      await publish(theirs, 'theirs.md', 'theirs\n')
      await commitFile(ours, 'ours.md', 'ours\n')
      await writeFile(join(ours, 'x.local.md'), 'theirs\n')
      await writeFile(join(ours, 'new.local.md'), 'theirs\n')
      return ours
    }

    it('pulls past them', async () => {
      const repo = openRepo(await sameLocalFiles())
      expect((await repo.pull()).kind).toBe('merged')
      expect((await repo.status()).dirtyPaths).toEqual([])
    })

    it.each([
      ['x.local.md', 'overwrites'],
      ['new.local.md', 'localOnly'],
    ])(
      'keeps %s and names it when its content is another, and pulls once it is gone',
      async (file, named) => {
        const ours = await sameLocalFiles()
        const repo = openRepo(ours)
        await writeFile(join(ours, file), 'mine\n')

        expect(await repo.pull()).toMatchObject({ kind: 'conflict', [named]: [file] })
        expect(await readFile(join(ours, file), 'utf8')).toBe('mine\n')

        await rm(join(ours, file))
        expect((await repo.pull()).kind).toBe('merged')
      },
    )

    it.each(['mine\n', 'theirs\n'])(
      'lets a reconcile start once a local file is moved away, and brings the other one (%j)',
      async (content) => {
        const ours = await sameLocalFiles()
        await rm(join(ours, 'new.local.md'))
        await plainGit(ours, ['checkout', '--', 'x.local.md'])
        await commitFile(ours, 'theirs.md', 'ours\n')
        await writeFile(join(ours, 'x.local.md'), content)
        const repo = openRepo(ours)
        expect(await repo.pull()).toMatchObject({
          paths: ['theirs.md'],
          overwrites: ['x.local.md'],
        })

        await rm(join(ours, 'x.local.md'))

        const conflict = { kind: 'conflict', paths: ['theirs.md'] }
        expect(await repo.pull()).toEqual(conflict)
        expect(await repo.remerge()).toEqual(conflict)
        expect((await repo.status()).merging).toBe(true)
        expect(await readFile(join(ours, 'x.local.md'), 'utf8')).toBe('theirs\n')
      },
    )

    it('commits and pulls again after one was left staged, with no remote too', async () => {
      const ours = await sameLocalFiles()
      const repo = openRepo(ours)
      await plainGit(ours, ['add', '-f', 'x.local.md', 'new.local.md'])
      const remote = (await plainGit(ours, ['remote', 'get-url', 'origin'])).trim()
      await plainGit(ours, ['remote', 'set-url', 'origin', `${remote}-gone`])
      await writeFile(join(ours, 'more.md'), 'more\n')

      await expect(repo.pull()).rejects.toThrow()
      expect(await repo.commitAll('Update more.md', ['more.md'])).not.toBeNull()

      await plainGit(ours, ['remote', 'set-url', 'origin', remote])
      expect((await repo.pull()).kind).toBe('merged')
      expect(await readFile(join(ours, 'new.local.md'), 'utf8')).toBe('theirs\n')
    })

    it('leaves it staged that one is no longer tracked', async () => {
      const ours = await sameLocalFiles()
      await plainGit(ours, ['rm', '-q', '--cached', 'x.local.md'])
      await plainGit(ours, ['remote', 'set-url', 'origin', join(ours, 'nowhere')])

      await expect(openRepo(ours).pull()).rejects.toThrow()

      expect(await plainGit(ours, ['ls-files', 'x.local.md'])).toBe('')
    })

    it('leaves what an open merge staged', async () => {
      const ours = await sameLocalFiles()
      for (const file of ['x.local.md', 'new.local.md']) await rm(join(ours, file))
      await plainGit(ours, ['fetch', 'origin'])
      await plainGit(ours, ['merge', '--no-commit', 'origin/main'])

      await expect(openRepo(ours).pull()).rejects.toThrow()

      expect(await plainGit(ours, ['diff', '--cached', '--name-only'])).toContain('new.local.md')
    })

    it.skipIf(process.platform === 'win32')(
      'leaves none of them staged when git refuses the move',
      async () => {
        const ours = await sameLocalFiles()
        const gitPath = await gitThat('case " $* " in *" merge --ff-only "*) exit 1;; esac')
        expect(await openRepo(ours, { gitPath }).pull()).toEqual({
          kind: 'conflict',
          paths: [],
          overwrites: [],
        })
        expect(await plainGit(ours, ['diff', '--cached', '--name-only'])).toBe('')
        expect(await readFile(join(ours, 'new.local.md'), 'utf8')).toBe('theirs\n')
      },
    )
  })

  it('merges into no other branch checked out while it computes', async () => {
    const { ours, theirs } = await pair()
    await publish(theirs, 'theirs.md', 'theirs\n')
    await commitFile(ours, 'ours.md', 'ours\n')
    const gitPath = await gitThat('[ "$1" = merge-tree ] && git checkout -q -b feature')
    const repo = openRepo(ours, { gitPath })
    const head = await repo.head()

    expect(await repo.pull()).toMatchObject({ kind: 'conflict', paths: [] })
    expect(await repo.head()).toBe(head)
  })

  describe.each([
    ['only they have commits', false],
    ['both sides have commits', true],
  ])('with files here that no commit holds, when %s', (_, diverged) => {
    async function pulling(change: (theirs: string) => Promise<void>) {
      const { ours, theirs } = await pair()
      await writeFile(join(ours, '.git', 'info', 'exclude'), '*.local.*\n.env\n.DS_Store\n')
      await mkdir(join(theirs, 'team'))
      await publish(theirs, 'team/plan.md', 'plan\n')
      const repo = openRepo(ours)
      await repo.pull()
      if (diverged) await commitFile(ours, 'mine.md', 'mine\n')
      await change(theirs)
      await plainGit(theirs, ['add', '-A', '-f'])
      await plainGit(theirs, ['commit', '-m', 'their change'])
      await plainGit(theirs, ['push', 'origin', 'main'])
      return { ours, repo, head: await repo.head() }
    }

    it.each<[string, string, (theirs: string) => Promise<void>]>([
      [
        'a private filename starting with a space',
        ' private.local.md',
        (theirs) => writeFile(join(theirs, ' private.local.md'), 'theirs\n'),
      ],
      [
        'a file of the same name',
        'team/own.local.md',
        (theirs) => writeFile(join(theirs, 'team', 'own.local.md'), 'theirs\n'),
      ],
      [
        'a file where its folder is',
        'team/.env',
        async (theirs) => {
          await rm(join(theirs, 'team'), { recursive: true })
          await writeFile(join(theirs, 'team'), 'theirs\n')
        },
      ],
      [
        'a folder where it is',
        'own.local.md',
        async (theirs) => {
          await mkdir(join(theirs, 'own.local.md'))
          await writeFile(join(theirs, 'own.local.md', 'a.txt'), 'theirs\n')
        },
      ],
    ])('refuses %s, and names the local one', async (_, own, change) => {
      const { ours, repo, head } = await pulling(change)
      await writeFile(join(ours, own), 'own\n')

      expect(await repo.pull()).toMatchObject({ kind: 'conflict', paths: [], localOnly: [own] })
      expect(await readFile(join(ours, own), 'utf8')).toBe('own\n')
      expect(await repo.head()).toBe(head)
    })

    it('still pulls past a file the system makes in every folder', async () => {
      const { ours, repo } = await pulling((theirs) =>
        writeFile(join(theirs, '.DS_Store'), 'theirs\n'),
      )
      await writeFile(join(ours, '.DS_Store'), 'own\n')

      expect((await repo.pull()).kind).toBe('merged')
    })

    if (diverged) return

    it('refuses an edit to a note deleted here, and the note stays deleted', async () => {
      const { ours, repo, head } = await pulling((theirs) =>
        writeFile(join(theirs, 'team', 'plan.md'), 'changed\n'),
      )
      await rm(join(ours, 'team'), { recursive: true })

      expect(await repo.pull()).toMatchObject({
        kind: 'conflict',
        paths: [],
        deletedHere: ['team/plan.md'],
      })
      await expect(readFile(join(ours, 'team', 'plan.md'))).rejects.toMatchObject({
        code: 'ENOENT',
      })
      expect(await repo.head()).toBe(head)
    })
  })

  it('merges rather than rebases, so local commits keep their identity', async () => {
    const { ours, theirs } = await pair()
    await publish(theirs, 'theirs.md', 'theirs\n')
    await commitFile(ours, 'ours.md', 'ours\n')
    const before = await plainGit(ours, ['rev-parse', 'HEAD'])

    await openRepo(ours).pull()

    expect(await plainGit(ours, ['cat-file', '-t', before])).toBe('commit')
    expect(await plainGit(ours, ['merge-base', '--is-ancestor', before, 'HEAD'])).toBe('')
  })

  it('remerge() re-runs the merge and LEAVES the conflict in the tree', async () => {
    const { ours, theirs } = await pair()
    await publish(theirs, 'README.md', '# Theirs\n')
    await commitFile(ours, 'README.md', '# Ours\n')

    const repo = openRepo(ours)
    expect(await repo.remerge()).toEqual({ kind: 'conflict', paths: ['README.md'] })

    const after = await repo.status()
    expect(after.merging).toBe(true)
    expect(await readFile(join(ours, 'README.md'), 'utf8')).toContain('<<<<<<<')
  })

  it('remerge() merges cleanly when the sides do not conflict', async () => {
    const { ours, theirs } = await pair()
    await publish(theirs, 'theirs.md', 'theirs\n')
    await commitFile(ours, 'ours.md', 'ours\n')

    expect((await openRepo(ours).remerge()).kind).toBe('merged')
    expect((await openRepo(ours).status()).merging).toBe(false)
  })

  it('keeps a comment sidecar one side changed and the other deleted, and merges', async () => {
    const { ours, theirs } = await pair()
    const sidecar = '.holi/comments/a.md.json'
    for (const repo of [ours, theirs]) {
      await mkdir(join(repo, '.holi/comments'), { recursive: true })
    }
    await publish(theirs, sidecar, '{"threads":{}}\n')
    await openRepo(ours).pull()

    await plainGit(theirs, ['rm', '-q', sidecar])
    await plainGit(theirs, ['commit', '-qm', 'delete'])
    await plainGit(theirs, ['push', 'origin', 'main'])
    await commitFile(ours, sidecar, '{"threads":{"t":{}}}\n')

    const repo = openRepo(ours)
    expect((await repo.pull()).kind).toBe('merged')
    expect((await repo.status()).merging).toBe(false)
    expect(await readFile(join(ours, sidecar), 'utf8')).toBe('{"threads":{"t":{}}}\n')
  })

  it('keeps a note deleted here and edited by a teammate, and merges', async () => {
    const { ours, theirs } = await pair()
    await publish(theirs, 'note.md', 'one\n')
    await openRepo(ours).pull()
    await publish(theirs, 'note.md', 'two\n')
    await plainGit(ours, ['rm', '-q', 'note.md'])
    await plainGit(ours, ['commit', '-qm', 'delete'])

    const repo = openRepo(ours)
    expect((await repo.pull()).kind).toBe('merged')
    expect((await repo.status()).dirty).toBe(false)
    expect(await readFile(join(ours, 'note.md'), 'utf8')).toBe('two\n')
  })

  it('leaves a submodule one side moved and the other removed a conflict', async () => {
    const { ours, theirs } = await pair()
    const point = async (dir: string, digit: string) => {
      const entry = `160000,${digit.repeat(40)},mod`
      await plainGit(dir, ['update-index', '--add', '--cacheinfo', entry])
      await plainGit(dir, ['commit', '-m', 'move mod'])
    }
    await point(theirs, '1')
    await plainGit(theirs, ['push', 'origin', 'main'])
    await openRepo(ours).pull()
    await point(ours, '2')
    await plainGit(theirs, ['rm', '-q', '--cached', 'mod'])
    await plainGit(theirs, ['commit', '-m', 'remove mod'])
    await plainGit(theirs, ['push', 'origin', 'main'])

    expect(await openRepo(ours).pull()).toEqual({ kind: 'conflict', paths: ['mod'] })
  })

  it('regenerates a conflicting memory index from the merged memories', async () => {
    const { ours, theirs } = await pair()
    const memory = (title: string) => `---\ntype: note\ndescription: ${title}\n---\n\nFact.\n`
    for (const repo of [ours, theirs]) {
      await mkdir(join(repo, '.holi/memory'), { recursive: true })
    }
    await publish(theirs, '.holi/memory/index.md', '# Index\n\n- a\n')
    await openRepo(ours).pull()
    await writeFile(join(theirs, '.holi/memory/theirs.md'), memory('Theirs'), 'utf8')
    await publish(theirs, '.holi/memory/index.md', '# Index\n\n- a\n- theirs\n')
    await writeFile(join(ours, '.holi/memory/ours.md'), memory('Ours'), 'utf8')
    await commitFile(ours, '.holi/memory/index.md', '# Index\n\n- a\n- ours\n')

    const repo = openRepo(ours)
    expect((await repo.pull()).kind).toBe('merged')
    expect((await repo.status()).dirty).toBe(false)
    const index = await readFile(join(ours, '.holi/memory/index.md'), 'utf8')
    expect(index).toContain('[[.holi/memory/ours.md|')
    expect(index).toContain('[[.holi/memory/theirs.md|')
    expect(index).not.toContain('<<<<<<<')
  })

  it.each(['pull', 'remerge'] as const)(
    'settles the memory index from what is merged, not from the disk: %s',
    async (run) => {
      const { ours, theirs } = await pair()
      const memory = (description: string) => `---\ntype: note\ndescription: ${description}\n---\n`
      for (const repo of [ours, theirs])
        await mkdir(join(repo, '.holi/memory'), { recursive: true })
      await publish(theirs, '.holi/memory/index.md', '# Index\n\n- base\n')
      await openRepo(ours).pull()
      await writeFile(join(theirs, '.holi/memory/remote.md'), memory('remote'))
      await publish(theirs, '.holi/memory/index.md', '# Index\n\n- remote\n')
      await writeFile(join(ours, '.holi/memory/local.md'), memory('base'))
      await commitFile(ours, '.holi/memory/index.md', '# Index\n\n- local\n')
      await writeFile(join(ours, '.holi/memory/local.md'), memory('held back'))

      expect((await openRepo(ours)[run]()).kind).toBe('merged')
      const index = await readFile(join(ours, '.holi/memory/index.md'), 'utf8')
      expect(index).toContain('[[.holi/memory/remote.md|')
      expect(index).not.toContain('held back')
      expect((await openRepo(ours).status()).dirtyPaths).toEqual(['.holi/memory/local.md'])
    },
  )

  it.each(['pull', 'remerge'] as const)(
    'leaves the memory index a conflict while a memory still conflicts: %s',
    async (run) => {
      const { ours, theirs } = await pair()
      const memory = (description: string) => `---\ntype: note\ndescription: ${description}\n---\n`
      for (const repo of [ours, theirs]) {
        await mkdir(join(repo, '.holi/memory'), { recursive: true })
      }
      await writeFile(join(theirs, '.holi/memory/m.md'), memory('base'), 'utf8')
      await publish(theirs, '.holi/memory/index.md', '# Index\n\n- base\n')
      await openRepo(ours).pull()
      await writeFile(join(theirs, '.holi/memory/m.md'), memory('theirs'), 'utf8')
      await publish(theirs, '.holi/memory/index.md', '# Index\n\n- theirs\n')
      await writeFile(join(ours, '.holi/memory/m.md'), memory('ours'), 'utf8')
      await commitFile(ours, '.holi/memory/index.md', '# Index\n\n- ours\n')

      const result = await openRepo(ours)[run]()
      expect(result).toEqual({
        kind: 'conflict',
        paths: ['.holi/memory/index.md', '.holi/memory/m.md'],
      })
    },
  )
})

describe('push', () => {
  it('sends local commits to the default branch', async () => {
    const remote = await makeRemote()
    const dir = await makeClone(remote)
    await commitFile(dir, 'ours.md', 'ours\n')

    expect(await openRepo(dir).push()).toEqual({ kind: 'pushed', commits: 1, branch: 'main' })
    const check = await makeClone(remote, 'check')
    expect(await readFile(join(check, 'ours.md'), 'utf8')).toBe('ours\n')
  })

  it('reports nothing to push when already in step', async () => {
    const dir = await makeClone(await makeRemote())
    expect(await openRepo(dir).push()).toEqual({ kind: 'nothing-to-push' })
  })

  it('pushes the whole history to an empty remote (a new vault), not nothing', async () => {
    const base = await tmp('holi-git-emptyremote-')
    const bare = join(base, 'origin.git')
    await exec('git', ['init', '--bare', '-b', 'main', bare])
    const dir = await makeClone(bare)
    const repo = openRepo(dir, { resolveDefaultBranch: async () => 'main' })
    expect((await repo.prepareDefaultBranch()).kind).toBe('ready')
    await commitFile(dir, 'seed.md', 'seed\n')

    expect(await repo.push()).toEqual({ kind: 'pushed', commits: 1, branch: 'main' })
    const check = await makeClone(bare, 'check')
    expect(await readFile(join(check, 'seed.md'), 'utf8')).toBe('seed\n')
  })

  it('distinguishes a non-fast-forward rejection', async () => {
    const remote = await makeRemote()
    const dir = await makeClone(remote)
    const teammate = await makeClone(remote, 'teammate')
    await commitFile(teammate, 'theirs.md', 'theirs\n')
    await plainGit(teammate, ['push', 'origin', 'main'])
    await commitFile(dir, 'ours.md', 'ours\n')

    expect(await openRepo(dir).push()).toEqual({ kind: 'rejected', reason: 'non-fast-forward' })
  })

  it.skipIf(process.platform === 'win32')(
    'fails honestly against an unwritable remote rather than guessing why',
    async () => {
      const remote = await makeRemote()
      const dir = await makeClone(remote)
      await commitFile(dir, 'ours.md', 'ours\n')
      await exec('chmod', ['-R', 'a-w', remote])
      try {
        await expect(openRepo(dir).push()).rejects.toThrow(GitError)
      } finally {
        await exec('chmod', ['-R', 'u+w', remote])
      }
    },
  )
})

describe('classifyPushFailure', () => {
  it('reads GitHub’s permission refusal as permission', () => {
    expect(
      classifyPushFailure(
        '',
        'remote: Permission to syv-ai/1brain.git denied to someone.\n' +
          "fatal: unable to access 'https://github.com/syv-ai/1brain.git/': The requested URL returned error: 403\n",
      ),
    ).toBe('permission')
  })

  it('reads a revoked or expired token as permission, not as a network failure', () => {
    expect(
      classifyPushFailure(
        '',
        "remote: Invalid username or token.\nfatal: Authentication failed for 'https://github.com/syv-ai/1brain.git/'\n",
      ),
    ).toBe('permission')
  })

  it('reads a stale ref as non-fast-forward', () => {
    expect(
      classifyPushFailure(
        'To github.com:syv-ai/1brain.git\n!\trefs/heads/main:refs/heads/main\t[rejected] (fetch first)\nDone\n',
        'error: failed to push some refs\n',
      ),
    ).toBe('non-fast-forward')
  })

  it('refuses to classify anything else — an unknown failure is not a permission failure', () => {
    expect(
      classifyPushFailure(
        'To /tmp/o.git\n!\tHEAD:refs/heads/main\t[remote rejected] (unpacker error)\n',
        'error: remote unpack failed: unable to create temporary object directory\n',
      ),
    ).toBeNull()
    expect(
      classifyPushFailure('', 'fatal: unable to access: Could not resolve host: github.com\n'),
    ).toBeNull()
  })
})

describe('commit lookup', () => {
  it('resolves full and unambiguous abbreviated commit ids, but not other objects', async () => {
    const dir = await makeClone(await makeRemote())
    await commitFile(dir, 'a.md', 'first\n')
    const target = (await plainGit(dir, ['rev-parse', 'HEAD'])).trim()
    const repo = openRepo(dir)

    expect((await repo.commit(target))?.sha).toBe(target)
    expect((await repo.commit(target.slice(0, 12)))?.sha).toBe(target)
    expect(await repo.commit('f'.repeat(12))).toBeNull()
    await expect(repo.commit('--help')).rejects.toThrow(/Invalid commit SHA/)

    const blob = (await plainGit(dir, ['rev-parse', 'HEAD:a.md'])).trim()
    expect(await repo.commit(blob)).toBeNull()
  })
})

describe('commitFiles', () => {
  it("lists each commit's paths, newest first, a quote or a space kept as is", async () => {
    const dir = await makeClone(await makeRemote())
    await commitFile(dir, 'a b.md', 'a\n')
    await commitFile(dir, 'we"ird.md', 'q\n')

    const [latest, previous] = await openRepo(dir).commitFiles(2)
    expect(latest!.files).toEqual(['we"ird.md'])
    expect(previous!.files).toEqual(['a b.md'])
    expect(latest!.sha).toMatch(/^[0-9a-f]{40}$/)
  })
})

describe('log', () => {
  it('reads a path as a name, never a glob', async () => {
    const dir = await makeClone(await makeRemote())
    await commitFile(dir, 'secret.md', 's\n')
    expect(await openRepo(dir).log({ path: '*ecret.md' })).toEqual([])
    expect(await openRepo(dir).log({ path: 'secre?.md' })).toEqual([])
    expect(await openRepo(dir).log({ path: 'secret.md' })).toHaveLength(1)
  })

  it('returns commits newest first, with sha, subject, date and author', async () => {
    const dir = await makeClone(await makeRemote())
    await commitFile(dir, 'a.md', 'a\n')

    const [head, ...rest] = await openRepo(dir).log()
    expect(head!.subject).toBe('write a.md')
    expect(head!.sha).toMatch(/^[0-9a-f]{40}$/)
    expect(head!.author).toBe('Holi Test')
    expect(head!.date).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect(rest[0]!.subject).toBe('seed')
  })

  it('follows a file through a rename', async () => {
    const dir = await makeClone(await makeRemote())
    await commitFile(dir, 'old.md', 'content\n')
    await plainGit(dir, ['mv', 'old.md', 'new.md'])
    await plainGit(dir, ['commit', '-m', 'rename old.md to new.md'])

    const history = await openRepo(dir).log({ path: 'new.md' })
    expect(history.map((c) => c.subject)).toEqual(['rename old.md to new.md', 'write old.md'])
  })

  it('starts a new file at its own first commit, not at a similar file it was taken for a copy of', async () => {
    const dir = await makeClone(await makeRemote())
    const task = (title: string) => `---\nstatus: todo\n---\n\n# ${title}\n`
    await commitFile(dir, 'task.hi.md', task('Hi'))
    await commitFile(dir, 'task.hi.md', `${task('Hi')}more\n`)
    await commitFile(dir, 'task.buy-milk.md', task('buy milk'))

    const history = await openRepo(dir).log({ path: 'task.buy-milk.md' })
    expect(history.map((c) => c.subject)).toEqual(['write task.buy-milk.md'])
  })

  it('respects the limit', async () => {
    const dir = await makeClone(await makeRemote())
    await commitFile(dir, 'a.md', 'a\n')
    await commitFile(dir, 'b.md', 'b\n')
    expect(await openRepo(dir).log({ limit: 1 })).toHaveLength(1)
  })

  it('handles a subject containing the separator it is delimited with', async () => {
    const dir = await makeClone(await makeRemote())
    await writeFile(join(dir, 'a.md'), 'a\n', 'utf8')
    await plainGit(dir, ['add', '-A'])
    await plainGit(dir, ['commit', '-m', 'Update a.md\twith\ttabs and | pipes'])

    expect((await openRepo(dir).log({ limit: 1 }))[0]!.subject).toBe(
      'Update a.md\twith\ttabs and | pipes',
    )
  })

  it('counts the lines a commit added and removed', async () => {
    const dir = await makeClone(await makeRemote())
    await commitFile(dir, 'a.md', 'one\ntwo\nthree\n')
    await commitFile(dir, 'a.md', 'one\nCHANGED\nthree\nfour\n')

    const [head] = await openRepo(dir).log({ limit: 1 })
    expect(head!.added).toBe(2)
    expect(head!.removed).toBe(1)
  })

  it('sums across every file in the commit', async () => {
    const dir = await makeClone(await makeRemote())
    await writeFile(join(dir, 'a.md'), 'a\na\n', 'utf8')
    await writeFile(join(dir, 'b.md'), 'b\n', 'utf8')
    await plainGit(dir, ['add', '-A'])
    await plainGit(dir, ['commit', '-m', 'two files'])

    const [head] = await openRepo(dir).log({ limit: 1 })
    expect(head!.added).toBe(3)
    expect(head!.removed).toBe(0)
  })

  it('counts only the ONE file when given a path', async () => {
    const dir = await makeClone(await makeRemote())
    await writeFile(join(dir, 'mine.md'), 'x\n', 'utf8')
    await writeFile(join(dir, 'other.md'), 'y\ny\ny\ny\n', 'utf8')
    await plainGit(dir, ['add', '-A'])
    await plainGit(dir, ['commit', '-m', 'both'])

    const [head] = await openRepo(dir).log({ path: 'mine.md', limit: 1 })
    expect(head!.added).toBe(1)
  })

  it('counts a binary file as nothing, because it has no lines', async () => {
    const dir = await makeClone(await makeRemote())
    await writeFile(join(dir, 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]))
    await plainGit(dir, ['add', '-A'])
    await plainGit(dir, ['commit', '-m', 'add a binary'])

    const [head] = await openRepo(dir).log({ limit: 1 })
    expect(head!.added).toBe(0)
    expect(head!.removed).toBe(0)
    expect(Number.isNaN(head!.added)).toBe(false)
  })

  it('still parses a subject full of tabs, now that numstat is tab-separated', async () => {
    const dir = await makeClone(await makeRemote())
    await writeFile(join(dir, 'a.md'), 'one\ntwo\n', 'utf8')
    await plainGit(dir, ['add', '-A'])
    await plainGit(dir, ['commit', '-m', '9\t9\tnot-a-path.md\tand more'])

    const [head] = await openRepo(dir).log({ limit: 1 })
    expect(head!.subject).toBe('9\t9\tnot-a-path.md\tand more')
    expect(head!.added).toBe(2)
  })

  it('reports no churn for a merge, which has no diff of its own', async () => {
    const dir = await makeClone(await makeRemote())
    await commitFile(dir, 'base.md', 'base\n')
    await plainGit(dir, ['checkout', '-b', 'side'])
    await commitFile(dir, 'side.md', 'side\n')
    await plainGit(dir, ['checkout', 'main'])
    await commitFile(dir, 'main.md', 'main\n')
    await plainGit(dir, ['merge', '--no-ff', '--no-edit', 'side'])

    const [head] = await openRepo(dir).log({ limit: 1 })
    expect(head!.subject).toMatch(/^Merge/)
    expect(head!.added).toBe(0)
    expect(head!.removed).toBe(0)
  })

  it('returns an empty list for a repo with no commits, rather than throwing', async () => {
    const base = await tmp('holi-git-nolog-')
    const dir = join(base, 'fresh')
    await exec('git', ['init', '-b', 'main', dir])
    expect(await openRepo(dir).log()).toEqual([])
  })
})

describe('cloneRepo', () => {
  it('clones a remote into the given directory and returns a usable repo', async () => {
    const remote = await makeRemote()
    const base = await tmp('holi-git-clonedest-')
    const dest = join(base, 'owner', 'repo')

    const repo = await cloneRepo({ url: remote, dest })
    expect(repo.root).toBe(dest)
    expect(await readFile(join(dest, 'README.md'), 'utf8')).toBe('# Vault\n')

    const status = await repo.status()
    expect(status.dirty).toBe(false)
    expect(status.defaultBranch).toBe('main')
  })

  it('checks out LF where the user config converts line endings', async () => {
    const remote = await makeRemote()
    const base = await tmp('holi-git-clonecrlf-')
    const config = join(base, 'gitconfig')
    await writeFile(config, '[core]\n\tautocrlf = true\n', 'utf8')
    const dest = join(base, 'repo')

    await cloneRepo({ url: remote, dest }, { env: { GIT_CONFIG_GLOBAL: config } })

    expect(await readFile(join(dest, 'README.md'), 'utf8')).toBe('# Vault\n')
    expect(await plainGit(dest, ['config', '--local', 'core.autocrlf'])).toContain('false')
  })

  it('creates parent directories on the way', async () => {
    const remote = await makeRemote()
    const base = await tmp('holi-git-clonedeep-')
    const dest = join(base, 'a', 'b', 'c', 'repo')
    await expect(cloneRepo({ url: remote, dest })).resolves.toBeTruthy()
  })

  it('refuses a destination that already holds something', async () => {
    const remote = await makeRemote()
    const base = await tmp('holi-git-clonebusy-')
    const dest = join(base, 'repo')
    await mkdir(dest, { recursive: true })
    await writeFile(join(dest, 'mine.md'), 'unpublished work\n', 'utf8')

    await expect(cloneRepo({ url: remote, dest })).rejects.toThrow(/not empty/i)
    expect(await readFile(join(dest, 'mine.md'), 'utf8')).toBe('unpublished work\n')
  })

  it('clones into an existing but empty directory', async () => {
    const remote = await makeRemote()
    const base = await tmp('holi-git-cloneempty-')
    const dest = join(base, 'repo')
    await mkdir(dest, { recursive: true })
    await expect(cloneRepo({ url: remote, dest })).resolves.toBeTruthy()
  })

  it('surfaces a clone failure as GitError with stderr intact', async () => {
    const base = await tmp('holi-git-clonefail-')
    const err = await cloneRepo({
      url: join(base, 'no-such-repo.git'),
      dest: join(base, 'dest'),
    }).catch((e) => e)
    expect(err).toBeInstanceOf(GitError)
    expect(err.stderr).not.toBe('')
  })

  it('builds an https URL from owner/repo so no caller hand-rolls one', () => {
    expect(remoteUrl('syv-ai/1brain')).toBe('https://github.com/syv-ai/1brain.git')
  })
})

describe('runGit', () => {
  it('runs a command in the given repo and returns its stdout', async () => {
    const repo = await makeClone(await makeRemote())
    expect(await runGit(repo, ['rev-parse', '--is-inside-work-tree'])).toBe('true')
  })

  it('throws GitError carrying the exit code and stderr', async () => {
    const repo = await makeClone(await makeRemote())
    const err = await runGit(repo, ['cat-file', '-p', 'deadbeef']).catch((e) => e)
    expect(err).toBeInstanceOf(GitError)
    expect(err.code).toBeGreaterThan(0)
    expect(err.stderr).not.toBe('')
  })

  it('waits out an index.lock held by someone else instead of failing', async () => {
    const repo = await makeClone(await makeRemote())
    await writeFile(join(repo, 'note.md'), 'text\n', 'utf8')
    const lock = join(repo, '.git', 'index.lock')
    await writeFile(lock, '', 'utf8')
    setTimeout(() => void rm(lock).catch(() => {}), 120)

    expect(await openRepo(repo).commitAll('Update note.md', ['note.md'])).not.toBeNull()
  })

  it('gives up on a lock that is never released, rather than hanging', async () => {
    const repo = await makeClone(await makeRemote())
    await writeFile(join(repo, 'note.md'), 'text\n', 'utf8')
    await writeFile(join(repo, '.git', 'index.lock'), '', 'utf8')

    const err = await openRepo(repo)
      .commitAll('Update note.md', ['note.md'])
      .catch((e) => e)
    expect(err).toBeInstanceOf(GitError)
    expect(err.stderr).toMatch(/index\.lock/)
  })

  it('reports a missing binary as GitMissingError, not as a failed command', async () => {
    const repo = await makeClone(await makeRemote())
    const err = await runGit(repo, ['status'], { gitPath: 'definitely-not-git' }).catch((e) => e)
    expect(err).toBeInstanceOf(GitMissingError)
  })

  it('answers git’s credential prompt from the environment, never from argv', async () => {
    const script = await ensureAskpass()
    const answer = (prompt: string) =>
      exec(script, [prompt], { env: { ...process.env, HOLI_GIT_TOKEN: 'ghp_secret' } }).then((r) =>
        r.stdout.trim(),
      )

    expect(await answer("Password for 'https://github.com'")).toBe('ghp_secret')
    expect(await answer("Username for 'https://github.com'")).toBe('x-access-token')
  })

  it('never lets git block on a credential prompt', async () => {
    const repo = await makeClone(await makeRemote())
    const err = await runGit(repo, ['ls-remote', 'https://127.0.0.1:1/nope.git']).catch((e) => e)
    expect(err).toBeInstanceOf(GitError)
  }, 20_000)
})

describe('show', () => {
  it("reads a file's content at a past commit", async () => {
    const dir = await makeClone(await makeRemote())
    const repo = openRepo(dir)
    await commitFile(dir, 'note.md', 'v1\n')
    const [{ sha: v1 }] = await repo.log({ path: 'note.md', limit: 1 })
    await commitFile(dir, 'note.md', 'v2\n')
    const [{ sha: head }] = await repo.log({ path: 'note.md', limit: 1 })
    expect(await repo.show(v1, 'note.md')).toBe('v1\n')
    expect(await repo.show(head, 'note.md')).toBe('v2\n')
  })

  it('rejects for a path absent at that commit', async () => {
    const dir = await makeClone(await makeRemote())
    const repo = openRepo(dir)
    await commitFile(dir, 'note.md', 'hi\n')
    const [{ sha }] = await repo.log({ limit: 1 })
    await expect(repo.show(sha, 'no-such-file.md')).rejects.toThrow()
  })
})

describe('changedFiles', () => {
  it('lists every path a commit changed', async () => {
    const dir = await makeClone(await makeRemote())
    const repo = openRepo(dir)
    await writeFile(join(dir, 'a.md'), 'A\n', 'utf8')
    await writeFile(join(dir, 'b.md'), 'B\n', 'utf8')
    await plainGit(dir, ['add', '-A'])
    await plainGit(dir, ['commit', '-m', 'two files'])
    const [{ sha }] = await repo.log({ limit: 1 })
    expect((await repo.changedFiles(sha)).sort()).toEqual(['a.md', 'b.md'])
  })

  it('returns exact names for quoted paths and folder filtering', async () => {
    const dir = await makeClone(await makeRemote())
    const repo = openRepo(dir)
    const paths = ['Demo.app/æ.js', 'Demo.app/ leading and trailing ', 'Demo.app/tab\tname.js']
    for (const path of paths) {
      await mkdir(join(dir, path, '..'), { recursive: true })
      await writeFile(join(dir, path), 'content\n', 'utf8')
    }
    await plainGit(dir, ['add', '-A'])
    await plainGit(dir, ['commit', '-m', 'unicode app paths'])
    const [{ sha }] = await repo.log({ limit: 1 })
    const changed = await repo.changedFiles(sha)
    expect(changed.filter((path) => path.startsWith('Demo.app/')).sort()).toEqual(paths.sort())
  })

  it('lists the files of the very first (root) commit', async () => {
    const dir = await makeClone(await makeRemote())
    const repo = openRepo(dir)
    const commits = await repo.log({})
    const root = commits[commits.length - 1]!
    expect((await repo.changedFiles(root.sha)).length).toBeGreaterThan(0)
  })

  it('returns every reachable per-revision path change between exact endpoints', async () => {
    const dir = await makeClone(await makeRemote())
    const repo = openRepo(dir)
    const baseline = await repo.head()
    await commitChanges(dir, 'scope/a.md', 1)
    const first = await repo.head()
    await commitChanges(dir, 'scope/a.md', 2)
    const tip = await repo.head()
    expect(await repo.revisionChanges(baseline!, tip!, 'scope')).toEqual({
      complete: true,
      reason: 'ok',
      changes: [
        { sha: tip, path: 'scope/a.md' },
        { sha: first, path: 'scope/a.md' },
      ],
    })
    expect(await repo.revisionChanges(baseline!, tip!, 'scope/a.md')).toMatchObject({
      complete: true,
    })
  })

  it('keeps early unread edits across long global and relevant histories', async () => {
    const dir = await makeClone(await makeRemote())
    const repo = openRepo(dir)
    const baseline = (await repo.head())!
    await commitChanges(dir, 'scope/early.md', 1)
    const early = (await repo.head())!
    await commitChanges(dir, 'outside.md', 1100)
    await commitChanges(dir, 'scope/reviewed.md', 380)
    const checkpoint = (await repo.head())!
    const result = await repo.revisionChanges(baseline, checkpoint, 'scope')
    expect(result.complete).toBe(true)
    expect(result.changes).toHaveLength(381)
    expect(result.changes).toContainEqual({ sha: early, path: 'scope/early.md' })
    await commitChanges(dir, 'scope/reviewed.md', 3)
    const tip = (await repo.head())!
    const later = await repo.revisionChanges(
      baseline,
      tip,
      'scope',
      new Map([['scope/reviewed.md', checkpoint]]),
    )
    expect(later.complete).toBe(true)
    expect(later.changes).toHaveLength(4)
    expect(later.changes).toContainEqual({ sha: early, path: 'scope/early.md' })
    expect(later.changes).toContainEqual({ sha: tip, path: 'scope/reviewed.md' })
  })

  it('suppresses only changes to paths whose checkpoint contains their commit', async () => {
    const dir = await makeClone(await makeRemote())
    const repo = openRepo(dir)
    const baseline = await repo.head()
    await mkdir(join(dir, 'scope'), { recursive: true })
    await writeFile(join(dir, 'scope/a.md'), 'a\n', 'utf8')
    await writeFile(join(dir, 'scope/b.md'), 'b\n', 'utf8')
    await plainGit(dir, ['add', '-A'])
    await plainGit(dir, ['commit', '-m', 'add both paths'])
    const checkpoint = await repo.head()
    await writeFile(join(dir, 'scope/a.md'), 'a2\n', 'utf8')
    await writeFile(join(dir, 'scope/b.md'), 'b2\n', 'utf8')
    await plainGit(dir, ['add', '-A'])
    await plainGit(dir, ['commit', '-m', 'change both paths'])
    const tip = await repo.head()

    const result = await repo.revisionChanges(
      baseline!,
      tip!,
      'scope',
      new Map([['scope/a.md', checkpoint!]]),
    )
    expect(result).toEqual({
      complete: true,
      reason: 'ok',
      changes: [
        { sha: tip, path: 'scope/a.md' },
        { sha: tip, path: 'scope/b.md' },
        { sha: checkpoint, path: 'scope/b.md' },
      ],
    })
  })

  it('handles many acknowledged paths together and ignores unrelated unavailable checkpoints', async () => {
    const dir = await makeClone(await makeRemote())
    const repo = openRepo(dir)
    const baseline = (await repo.head())!
    const paths = Array.from({ length: 12 }, (_, i) => 'reviewed-' + i + '.md')
    for (const path of paths) await writeFile(join(dir, path), 'reviewed\n')
    await plainGit(dir, ['add', '-A'])
    await plainGit(dir, ['commit', '-m', 'many paths'])
    const tip = (await repo.head())!
    const seen = new Map(paths.map((path) => [path, tip]))
    seen.set('unrelated.md', 'f'.repeat(40))
    expect(await repo.revisionChanges(baseline, tip, '', seen)).toEqual({
      complete: true,
      reason: 'ok',
      changes: [],
    })
  })

  it('reports incomplete history for absent or divergent seen checkpoints', async () => {
    const dir = await makeClone(await makeRemote())
    const repo = openRepo(dir)
    const baseline = await repo.head()
    await commitFile(dir, 'scope/a.md', 'a\n')
    const checkpoint = await repo.head()
    await plainGit(dir, ['checkout', '-b', 'divergent'])
    await commitFile(dir, 'other.md', 'other\n')
    const divergent = await repo.head()
    await plainGit(dir, ['checkout', 'main'])
    await commitFile(dir, 'scope/a.md', 'b\n')
    const tip = await repo.head()

    for (const seen of ['f'.repeat(40), divergent!]) {
      expect(
        await repo.revisionChanges(baseline!, tip!, 'scope', new Map([['scope/a.md', seen]])),
      ).toMatchObject({ complete: false, reason: 'history-unavailable', changes: [] })
    }
    expect(checkpoint).toBeTruthy()
  })

  it('does not acknowledge incomparable sibling edits at a merged checkpoint', async () => {
    const dir = await makeClone(await makeRemote())
    const repo = openRepo(dir)
    const baseline = (await repo.head())!
    await commitFile(dir, 'scope/note.md', 'main\n')
    const main = (await repo.head())!
    await plainGit(dir, ['checkout', '-b', 'sibling', baseline])
    await commitFile(dir, 'scope/note.md', 'side\n')
    const checkpoint = (await repo.head())!
    await plainGit(dir, ['checkout', 'main'])
    await plainGit(dir, ['merge', '-s', 'ours', '--no-edit', 'sibling'])
    const tip = (await repo.head())!
    expect(
      await repo.revisionChanges(baseline, tip, 'scope', new Map([['scope/note.md', checkpoint]])),
    ).toEqual({
      complete: true,
      reason: 'ok',
      changes: [
        { sha: tip, path: 'scope/note.md' },
        { sha: main, path: 'scope/note.md' },
      ],
    })
    expect(
      await repo.revisionChanges(main, tip, 'scope', new Map([['scope/note.md', baseline]])),
    ).toMatchObject({
      complete: true,
      changes: expect.arrayContaining([
        { sha: checkpoint, path: 'scope/note.md' },
        { sha: tip, path: 'scope/note.md' },
      ]),
    })
  })

  it('frames literal newline and object-id paths without reading gitlinks', async () => {
    const dir = await makeClone(await makeRemote())
    const repo = openRepo(dir)
    const baseline = (await repo.head())!
    const paths = ['scope/line\nbreak.md', 'scope/tab\tname.md', baseline, 'scope/:raw*.md']
    for (const path of paths) await commitFile(dir, path, 'text\n')
    await plainGit(dir, ['update-index', '--add', '--cacheinfo', `160000,${baseline},scope/link`])
    await plainGit(dir, ['commit', '-m', 'gitlink'])
    const tip = (await repo.head())!
    const result = await repo.revisionChanges(baseline, tip, '')
    expect(result.complete).toBe(true)
    expect(result.changes.map((change) => change.path).sort()).toEqual(paths.sort())
  })

  it('omits symlinks from history after they are deleted', async () => {
    const dir = await makeClone(await makeRemote())
    const repo = openRepo(dir)
    const baseline = await repo.head()
    await mkdir(join(dir, 'scope'), { recursive: true })
    await symlink('../outside.md', join(dir, 'scope', 'unsafe.md'))
    await plainGit(dir, ['add', '-A'])
    await plainGit(dir, ['commit', '-m', 'add symlink'])
    await rm(join(dir, 'scope', 'unsafe.md'))
    await plainGit(dir, ['add', '-A'])
    await plainGit(dir, ['commit', '-m', 'delete symlink'])
    const deleted = await repo.head()

    expect(await repo.revisionChanges(baseline!, deleted!, 'scope')).toEqual({
      complete: true,
      reason: 'ok',
      changes: [],
    })
  })

  it('omits a symlink-to-file replacement record from history', async () => {
    const dir = await makeClone(await makeRemote())
    const repo = openRepo(dir)
    const baseline = await repo.head()
    await mkdir(join(dir, 'scope'), { recursive: true })
    await symlink('../outside.md', join(dir, 'scope', 'unsafe.md'))
    await plainGit(dir, ['add', '-A'])
    await plainGit(dir, ['commit', '-m', 'add symlink'])
    await rm(join(dir, 'scope', 'unsafe.md'))
    await writeFile(join(dir, 'scope', 'unsafe.md'), 'regular file\n', 'utf8')
    await plainGit(dir, ['add', '-A'])
    await plainGit(dir, ['commit', '-m', 'replace symlink'])
    const replaced = await repo.head()

    expect(await repo.revisionChanges(baseline!, replaced!, 'scope')).toEqual({
      complete: true,
      reason: 'ok',
      changes: [],
    })
  })

  it('treats an empty scope as the whole root tree', async () => {
    const dir = await makeClone(await makeRemote())
    const repo = openRepo(dir)
    const baseline = await repo.head()
    await commitFile(dir, 'at-root.md', 'root\n')
    const tip = await repo.head()

    expect(await repo.revisionChanges(baseline!, tip!, '')).toMatchObject({
      complete: true,
      changes: [{ sha: tip, path: 'at-root.md' }],
    })
  })

  it('keeps reverted changes, merge-parent changes, and both sides of renames', async () => {
    const dir = await makeClone(await makeRemote())
    const repo = openRepo(dir)
    const baseline = await repo.head()
    await commitFile(dir, 'scope/reverted.md', 'one\n')
    const added = await repo.head()
    await commitFile(dir, 'scope/reverted.md', 'two\n')
    const changed = await repo.head()
    await commitFile(dir, 'scope/reverted.md', 'one\n')
    const reverted = await repo.head()
    await plainGit(dir, ['checkout', '-b', 'history-side'])
    await commitFile(dir, 'scope/side.md', 'side\n')
    await plainGit(dir, ['checkout', 'main'])
    await plainGit(dir, ['mv', 'scope/reverted.md', 'scope/renamed.md'])
    await plainGit(dir, ['commit', '-m', 'rename'])
    const renamed = await repo.head()
    await plainGit(dir, ['merge', '--no-ff', '--no-edit', 'history-side'])
    const merged = await repo.head()

    const result = await repo.revisionChanges(baseline!, merged!, 'scope')
    expect(result.complete).toBe(true)
    expect(result.changes).toEqual(
      expect.arrayContaining([
        { sha: added, path: 'scope/reverted.md' },
        { sha: changed, path: 'scope/reverted.md' },
        { sha: reverted, path: 'scope/reverted.md' },
        { sha: renamed, path: 'scope/reverted.md' },
        { sha: renamed, path: 'scope/renamed.md' },
        { sha: merged, path: 'scope/side.md' },
        { sha: merged, path: 'scope/reverted.md' },
        { sha: merged, path: 'scope/renamed.md' },
      ]),
    )
    expect(result.changes.filter((change) => change.sha === merged)).toHaveLength(3)
  })

  it('does not report unavailable endpoints as an empty complete history', async () => {
    const repo = openRepo(await makeClone(await makeRemote()))
    expect(await repo.revisionChanges('0'.repeat(40), 'f'.repeat(40), 'note.md')).toEqual({
      complete: false,
      reason: 'history-unavailable',
      changes: [],
    })
  })

  it('treats metacharacters in a file scope literally', async () => {
    const dir = await makeClone(await makeRemote())
    const repo = openRepo(dir)
    const baseline = await repo.head()
    await mkdir(join(dir, 'scope'), { recursive: true })
    await writeFile(join(dir, 'scope', 'star*.md'), 'literal\n', 'utf8')
    await writeFile(join(dir, 'scope', 'starX.md'), 'glob match\n', 'utf8')
    await plainGit(dir, ['add', '-A'])
    await plainGit(dir, ['commit', '-m', 'literal path'])
    const tip = await repo.head()

    expect(await repo.revisionChanges(baseline!, tip!, 'scope/star*.md')).toMatchObject({
      complete: true,
      changes: [{ sha: tip, path: 'scope/star*.md' }],
    })
  })

  it('returns an explicit limit when a git traversal exceeds its output budget', async () => {
    const dir = await makeClone(await makeRemote())
    const baseline = await openRepo(dir).head()
    await commitFile(dir, 'scope/one.md', 'one\n')
    const tip = await openRepo(dir).head()
    const actualGit = (await exec('which', ['git'])).stdout.trim()
    const wrapper = join(await tmp('holi-git-output-cap-'), 'git-wrapper')
    await writeFile(
      wrapper,
      [
        '#!/bin/sh',
        'for arg do',
        '  if [ "$arg" = diff-tree ]; then',
        '    head -c 9000000 /dev/zero',
        '    exit 0',
        '  fi',
        'done',
        `exec ${actualGit} "$@"`,
        '',
      ].join('\n'),
      'utf8',
    )
    await chmod(wrapper, 0o755)
    const repo = openRepo(dir, { gitPath: wrapper })

    expect(await repo.revisionChanges(baseline!, tip!, 'scope')).toEqual({
      complete: false,
      reason: 'limit',
      changes: [],
    })
  })

  it('returns an explicit limit when the traversal time budget is exhausted', async () => {
    const dir = await makeClone(await makeRemote())
    const repo = openRepo(dir)
    const baseline = await repo.head()
    await commitFile(dir, 'scope/one.md', 'one\n')
    const tip = await repo.head()
    const clock = vi.spyOn(Date, 'now').mockReturnValueOnce(1000).mockReturnValue(6000)
    try {
      expect(await repo.revisionChanges(baseline!, tip!, 'scope')).toEqual({
        complete: false,
        reason: 'limit',
        changes: [],
      })
    } finally {
      clock.mockRestore()
    }
  })

  it('refuses history with a shallow boundary or a missing intermediate commit', async () => {
    const dir = await makeClone(await makeRemote())
    const repo = openRepo(dir)
    const baseline = await repo.head()
    await commitFile(dir, 'scope/one.md', 'one\n')
    const middle = await repo.head()
    await commitFile(dir, 'scope/two.md', 'two\n')
    const tip = await repo.head()

    await writeFile(join(dir, '.git', 'shallow'), `${tip}\n`, 'utf8')
    expect(await repo.revisionChanges(baseline!, tip!, 'scope')).toMatchObject({
      complete: false,
      reason: 'history-unavailable',
    })
    await rm(join(dir, '.git', 'shallow'))

    const objectPath = join(dir, '.git', 'objects', middle!.slice(0, 2), middle!.slice(2))
    await rm(objectPath)
    expect(await repo.revisionChanges(baseline!, tip!, 'scope')).toMatchObject({
      complete: false,
      reason: 'history-unavailable',
    })
  })

  it('ignores replacement refs when reading historical revisions', async () => {
    const dir = await makeClone(await makeRemote())
    const repo = openRepo(dir)
    const baseline = await repo.head()
    await commitFile(dir, 'scope/original.md', 'original\n')
    const tip = await repo.head()
    await commitFile(dir, 'scope/replacement.md', 'replacement\n')
    const replacement = await repo.head()
    await plainGit(dir, ['replace', tip!, replacement!])

    expect(await repo.revisionChanges(baseline!, tip!, 'scope')).toMatchObject({
      complete: true,
      changes: [{ sha: tip, path: 'scope/original.md' }],
    })
  })

  it('looks up exact commit metadata outside the recent history window', async () => {
    const dir = await makeClone(await makeRemote())
    const repo = openRepo(dir)
    await mkdir(join(dir, 'Demo.app'), { recursive: true })
    await writeFile(join(dir, 'Demo.app', 'index.html'), 'app\n', 'utf8')
    await plainGit(dir, ['add', '-A'])
    await plainGit(dir, ['commit', '-m', 'create demo app'])
    const [target] = await repo.log({ path: 'Demo.app', folder: true, limit: 1 })
    await commitChanges(dir, 'Demo.app/data.json', 201)
    expect(
      (await repo.log({ path: 'Demo.app', folder: true, limit: 200 })).some(
        (c) => c.sha === target!.sha,
      ),
    ).toBe(false)
    expect(await repo.commit(target!.sha)).toMatchObject({
      sha: target!.sha,
      subject: 'create demo app',
      added: 1,
      removed: 0,
    })
  })
})
