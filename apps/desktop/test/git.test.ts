/**
 * The git engine, tested against real repositories.
 *
 * Nothing here mocks `execFile`, deliberately. The whole reason Holi shells out
 * to the system binary is that git's *refusal* to merge is load-bearing, the conflict
 * abort and the entire reconcile path rest on it — so a mock would test this file's
 * idea of git rather than git.
 *
 * Every test builds a bare repo in a tmpdir and clones it. That is a real remote
 * to a real git: fetch, merge, push and conflict all behave exactly as they will
 * against GitHub, with no network and no credentials. A second clone of the same
 * bare repo plays the teammate.
 */
import { execFile } from 'node:child_process'
import { commitChanges } from './commit-changes'
import { chmod, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, describe, expect, it, vi } from 'vitest'
import {
  cleanupFixtures,
  commitFile,
  makeClone,
  makeRemote,
  plainGit,
  tmp,
} from './helpers/git-fixtures'
import {
  GitError,
  GitMissingError,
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
    // `dirtyPaths` is empty exactly when `dirty` is false — the commit loop
    // reads one and builds the message from the other, so they must not be able
    // to disagree.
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
    // The porcelain-v2 `-z` trap. A rename is a `2 ` record whose path field is
    // followed by ANOTHER NUL-separated field holding the original path — so a
    // naive `split('\0')` walk reads that original path as an entry of its own
    // and emits a file that is not dirty at all. It costs nothing while `dirty`
    // is a boolean and produces a phantom the moment paths are collected.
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
    // Left mid-merge on purpose: `pull()` aborts, so the only way to observe an
    // unmerged (`u `) record is to run the merge raw. A reconcile runs the app
    // inside exactly this state.
    const remote = await makeRemote()
    const ours = await makeClone(remote)
    const theirs = await makeClone(remote, 'teammate')
    await commitFile(theirs, 'README.md', '# Theirs\n')
    await plainGit(theirs, ['push', 'origin', 'main'])
    await commitFile(ours, 'README.md', '# Ours\n')
    await plainGit(ours, ['fetch', 'origin'])
    await plainGit(ours, ['merge', 'origin/main']).catch(() => {}) // conflicts, by design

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
    // "New vault" creates an empty GitHub repo and walks straight into this.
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
    // Left mid-merge on purpose — this is the state a reconcile runs inside.
    await tryGit(dir, ['merge', '--no-edit', 'origin/main'])

    expect((await openRepo(dir).status()).merging).toBe(true)
  })
})

describe('commitAll', () => {
  it('commits a burst of changes as ONE commit', async () => {
    // A board drag across three lanes, or an agent turn touching ten
    // files, is one commit — not three, and not ten.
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
    // This is the invariant the whole auto-pull design rests on.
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
    await repo.commitAll('Update a.md', ['a.md']) // b.md deliberately held back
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
    // The idle timer fires on untouched vaults constantly, and an all-held-back
    // tree has nothing to stage. This is the normal path, not an error.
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
    // The path is in neither the tree nor the index, so naming it to `git add`
    // fails the whole add, and every autosave after it.
    const dir = await makeClone(await makeRemote())
    await plainGit(dir, ['rm', '-q', 'README.md'])
    await writeFile(join(dir, 'a.md'), 'a\n', 'utf8')
    const repo = openRepo(dir)
    const paths = (await repo.status()).dirtyPaths
    expect(await repo.commitAll('Update 2 files', paths)).not.toBeNull()
    expect((await repo.status()).dirty).toBe(false)
  })

  it('commits on a machine that has never configured a git identity', async () => {
    // A fresh laptop has no user.email, and git refuses to commit without one.
    // Holi must not require the user to have run `git config --global` first.
    const remote = await makeRemote()
    const base = await tmp('holi-git-noident-')
    const dir = join(base, 'clone')
    await exec('git', ['clone', remote, dir])
    await writeFile(join(dir, 'a.md'), 'a\n', 'utf8')

    const repo = openRepo(dir, {
      identity: { name: 'Holi', email: 'holi@localhost' },
      // An empty HOME hides any global config, so this is a real fresh machine.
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
    // A hook that refuses every commit — commitFileNoVerify must still land it.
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
    await exec('git', ['init', root])
    await writeFile(join(root, 'first[1].bin'), 'first')
    expect(await openRepo(root).commitFileNoVerify('first[1].bin')).toMatch(/^[0-9a-f]{40}$/)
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
    // Local-only: .git/info/exclude, never the shared .gitignore.
    expect(await readFile(join(dir, '.git', 'info', 'exclude'), 'utf8')).toContain(
      '/video\\[1\\].mov',
    )
  })
})

describe('pull', () => {
  /** Us and a teammate, both cloned from the same remote. */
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

  /** A task's frontmatter, with one field swapped. */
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
    // features/tasks.md: two people editing different fields of one
    // task both survive. True — with the caveat pinned by the next test.
    const { ours, theirs } = await pair()
    await publish(theirs, 'task.a.md', taskFile())
    await openRepo(ours).pull()

    await publish(theirs, 'task.a.md', taskFile({ priority: 'high' })) // line 6
    await commitFile(ours, 'task.a.md', taskFile({ due: '2026-09-09' })) // line 4

    expect((await openRepo(ours).pull()).kind).toBe('merged')
    const merged = await readFile(join(ours, 'task.a.md'), 'utf8')
    expect(merged).toContain('priority: high') // theirs
    expect(merged).toContain('due: 2026-09-09') // ours
  })

  it('CONFLICTS when the two changed lines are adjacent, even though the fields differ', async () => {
    // Not a bug — git's merge needs at least one unchanged line between two
    // changes to treat them as independent hunks. Adjacent edits overlap.
    //
    // This is the boundary features/tasks.md states: two people
    // editing different fields of one task both survive only when the changed
    // lines are not neighbours, and in a five-line frontmatter block neighbours
    // are the common case. `status` and `due` are adjacent in the task
    // frontmatter format, and are the two fields most likely to be edited at once.
    // Adjacent edits fall into the same Reconcile path as a same-field conflict.
    const { ours, theirs } = await pair()
    await publish(theirs, 'task.a.md', taskFile())
    await openRepo(ours).pull()

    await publish(theirs, 'task.a.md', taskFile({ status: 'doing' })) // line 3
    await commitFile(ours, 'task.a.md', taskFile({ due: '2026-09-09' })) // line 4

    expect(await openRepo(ours).pull()).toEqual({ kind: 'conflict', paths: ['task.a.md'] })
  })

  it('reports a conflict AND leaves the tree clean', async () => {
    // The most important assertion in this file. A conflicted tree
    // contains <<<<<<< markers, and autosave would happily commit them — so the
    // abort must have already run by the time this returns. Ignore the banner
    // and you keep working on an unbroken vault.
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

  it('merges rather than rebases, so local commits keep their identity', async () => {
    // A rebase would replay our commit onto theirs and give it a new
    // sha — and with dozens of autosave commits it would conflict repeatedly on
    // the same hunk. Merge resolves the divergence once.
    const { ours, theirs } = await pair()
    await publish(theirs, 'theirs.md', 'theirs\n')
    await commitFile(ours, 'ours.md', 'ours\n')
    const before = await plainGit(ours, ['rev-parse', 'HEAD'])

    await openRepo(ours).pull()

    // Our commit still exists, unrewritten, and is now an ancestor of HEAD.
    expect(await plainGit(ours, ['cat-file', '-t', before])).toBe('commit')
    expect(await plainGit(ours, ['merge-base', '--is-ancestor', before, 'HEAD'])).toBe('')
  })

  it('remerge() re-runs the merge and LEAVES the conflict in the tree', async () => {
    // The reconcile primitive. Unlike pull(), it does NOT abort — the agent
    // needs the <<<<<<< markers and MERGE_HEAD in place to resolve the merge.
    const { ours, theirs } = await pair()
    await publish(theirs, 'README.md', '# Theirs\n')
    await commitFile(ours, 'README.md', '# Ours\n')

    const repo = openRepo(ours)
    expect(await repo.remerge()).toEqual({ kind: 'conflict', paths: ['README.md'] })

    const after = await repo.status()
    expect(after.merging).toBe(true) // pull() would have left this false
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
    // A modify/delete never reaches the comments merge driver: the note was
    // deleted on one side and commented on on the other. The comment is kept.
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
    // The modify/delete has one answer: keeping the edit loses nothing.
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

  it('regenerates a conflicting memory index from the merged memories', async () => {
    // The index is generated, so the two sides' versions of it never need a
    // person: the memories both sides wrote are listed, in one index.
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

  it('does not index a held-back shared memory edit while settling an index conflict', async () => {
    const { ours, theirs } = await pair()
    const memory = (description: string) => `---\ntype: note\ndescription: ${description}\n---\n`
    for (const repo of [ours, theirs]) {
      await mkdir(join(repo, '.holi/memory'), { recursive: true })
    }
    await writeFile(join(ours, '.holi/memory/local.md'), memory('base'), 'utf8')
    await publish(theirs, '.holi/memory/index.md', '# Index\n\n- base\n')
    await openRepo(ours).pull()
    await writeFile(join(theirs, '.holi/memory/remote.md'), memory('remote'), 'utf8')
    await publish(theirs, '.holi/memory/index.md', '# Index\n\n- base\n- remote\n')
    await commitFile(ours, '.holi/memory/index.md', '# Index\n\n- base\n- local\n')
    await writeFile(join(ours, '.holi/memory/local.md'), memory('held back'), 'utf8')

    const result = await openRepo(ours).remerge()
    expect(result).toEqual({ kind: 'conflict', paths: ['.holi/memory/index.md'] })
    expect(await readFile(join(ours, '.holi/memory/local.md'), 'utf8')).toContain('held back')
    expect((await openRepo(ours).status()).dirtyPaths).toContain('.holi/memory/local.md')
  })

  it('leaves the memory index a conflict while a memory still holds markers', async () => {
    // The index is read from the tree, so rebuilding it now would list a
    // memory's conflict markers and mark the index resolved.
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

    const result = await openRepo(ours).remerge()
    expect(result).toEqual({
      kind: 'conflict',
      paths: ['.holi/memory/index.md', '.holi/memory/m.md'],
    })
  })
})

describe('push', () => {
  it('sends local commits to the default branch', async () => {
    const remote = await makeRemote()
    const dir = await makeClone(remote)
    await commitFile(dir, 'ours.md', 'ours\n')

    expect(await openRepo(dir).push()).toEqual({ kind: 'pushed', commits: 1, branch: 'main' })
    // The remote really moved: a fresh clone sees the file.
    const check = await makeClone(remote, 'check')
    expect(await readFile(join(check, 'ours.md'), 'utf8')).toBe('ours\n')
  })

  it('reports nothing to push when already in step', async () => {
    const dir = await makeClone(await makeRemote())
    expect(await openRepo(dir).push()).toEqual({ kind: 'nothing-to-push' })
  })

  it('pushes the whole history to an empty remote (a new vault), not nothing', async () => {
    // "New vault" makes an empty GitHub repo (auto_init:false), so there
    // is no `origin/main` to diff HEAD against. The entire local history is
    // waiting — the push must send it. Regression: `origin/main..HEAD` errored
    // on the missing ref and was swallowed as "nothing to push", leaving every
    // new vault silently local and unclonable.
    const base = await tmp('holi-git-emptyremote-')
    const bare = join(base, 'origin.git')
    await exec('git', ['init', '--bare', '-b', 'main', bare])
    const dir = await makeClone(bare)
    await commitFile(dir, 'seed.md', 'seed\n')

    expect(await openRepo(dir).push()).toEqual({ kind: 'pushed', commits: 1, branch: 'main' })
    // The remote really received it — a fresh clone sees the seed.
    const check = await makeClone(bare, 'check')
    expect(await readFile(join(check, 'seed.md'), 'utf8')).toBe('seed\n')
  })

  it('distinguishes a non-fast-forward rejection', async () => {
    // Sync hands this to the pull that was going to happen anyway, so it must
    // be told apart from a permission failure rather than lumped in with it.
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
      // A read-only local bare repo fails at the object-write layer ("unpacker
      // error"), which is NOT an auth failure — so it must not be reported as
      // one. Claiming "you lack permission" when the remote's disk is full is
      // exactly the misreporting this classification exists to prevent.
      const remote = await makeRemote()
      const dir = await makeClone(remote)
      await commitFile(dir, 'ours.md', 'ours\n')
      await exec('chmod', ['-R', 'a-w', remote])
      try {
        await expect(openRepo(dir).push()).rejects.toThrow(GitError)
      } finally {
        await exec('chmod', ['-R', 'u+w', remote]) // or afterAll cannot clean up
      }
    },
  )
})

describe('classifyPushFailure', () => {
  // The rejection reason cannot be provoked locally — a real permission failure
  // needs a real remote refusing a real token — so the classifier is pinned
  // against verbatim output instead. These strings are what git and GitHub
  // actually emit; the integration tests above cover the paths that CAN be
  // reproduced.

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
    // The whole point: silence beats a confident wrong answer, because the
    // caller renders this reason to the user verbatim.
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
    // A vault app may ask for one path's history; `memor?/x.md` must not
    // answer with `.holi/memory/x.md`'s.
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
    // History promises the open file's timeline survives a rename, and
    // a rename is how a note moves lanes.
    const dir = await makeClone(await makeRemote())
    await commitFile(dir, 'old.md', 'content\n')
    await plainGit(dir, ['mv', 'old.md', 'new.md'])
    await plainGit(dir, ['commit', '-m', 'rename old.md to new.md'])

    const history = await openRepo(dir).log({ path: 'new.md' })
    expect(history.map((c) => c.subject)).toEqual(['rename old.md to new.md', 'write old.md'])
  })

  it('starts a new file at its own first commit, not at a similar file it was taken for a copy of', async () => {
    // Every new task shares its frontmatter with every other, so git's
    // `--follow` called a new one a copy of an older task and handed it that
    // task's commits: a file made a second ago read "v.9".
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
    // A commit subject is user text and can contain anything. Splitting on a
    // character a human can type would corrupt the parse.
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
    // Which is the more useful number in a note's own history: the panel is
    // about that note, not about everything committed alongside it.
    const dir = await makeClone(await makeRemote())
    await writeFile(join(dir, 'mine.md'), 'x\n', 'utf8')
    await writeFile(join(dir, 'other.md'), 'y\ny\ny\ny\n', 'utf8')
    await plainGit(dir, ['add', '-A'])
    await plainGit(dir, ['commit', '-m', 'both'])

    const [head] = await openRepo(dir).log({ path: 'mine.md', limit: 1 })
    expect(head!.added).toBe(1)
  })

  it('counts a binary file as nothing, because it has no lines', async () => {
    // `--numstat` writes `-` for both, which must read as 0 rather than NaN.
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
    // The counts and the subject are on different lines — the subject is `%s`,
    // which is one line by definition — so a tab in a message cannot be read as
    // a numstat field. Worth pinning: this is the shape that breaks.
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

describe('abortMerge', () => {
  it('restores a clean tree from mid-merge', async () => {
    const remote = await makeRemote()
    const dir = await makeClone(remote)
    const teammate = await makeClone(remote, 'teammate')
    await commitFile(teammate, 'README.md', '# Theirs\n')
    await plainGit(teammate, ['push', 'origin', 'main'])
    await commitFile(dir, 'README.md', '# Ours\n')
    await runGit(dir, ['fetch', 'origin'])
    await tryGit(dir, ['merge', '--no-edit', 'origin/main'])

    const repo = openRepo(dir)
    expect((await repo.status()).merging).toBe(true)
    await repo.abortMerge()

    const after = await repo.status()
    expect(after.merging).toBe(false)
    expect(after.dirty).toBe(false)
    // The pre-merge state is a commit, so nothing was ever at risk.
    expect(await readFile(join(dir, 'README.md'), 'utf8')).toBe('# Ours\n')
  })

  it('is a no-op when no merge is in progress', async () => {
    // The control can be pressed twice without turning into an error.
    const repo = openRepo(await makeClone(await makeRemote()))
    await expect(repo.abortMerge()).resolves.toBeUndefined()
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

  // Git for Windows turns this on system-wide. A vault checked out with CRLF
  // has to be rewritten file by file before it can open.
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
    // Clobbering a directory that may hold unpublished commits is never
    // acceptable — the same rule vaults.remove and notes.create follow.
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
    // The token rides in via GIT_ASKPASS, so the URL must stay credential-free.
    // Callers passing `owner/repo` cannot accidentally embed one.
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
    // A sha that does not exist: git exits non-zero and explains itself on stderr.
    const err = await runGit(repo, ['cat-file', '-p', 'deadbeef']).catch((e) => e)
    expect(err).toBeInstanceOf(GitError)
    expect(err.code).toBeGreaterThan(0)
    expect(err.stderr).not.toBe('')
  })

  it('waits out an index.lock held by someone else instead of failing', async () => {
    // The clone is deliberately legible (`features/vaults-sync.md`) and the agent has
    // Bash, so a git command the user ran can hold the index while Holi's loop
    // wants it. Measured on an 800-file vault: `git status` neither takes the
    // lock nor fails on it, `git add`+`git commit` holds it ~215 ms, and a
    // command that arrives inside that window fails outright — git does not
    // retry. This is the direction we control, so this side waits.
    const repo = await makeClone(await makeRemote())
    await writeFile(join(repo, 'note.md'), 'text\n', 'utf8')
    const lock = join(repo, '.git', 'index.lock')
    await writeFile(lock, '', 'utf8')
    // Released while the retries are still going, the way a real one would be.
    setTimeout(() => void rm(lock).catch(() => {}), 120)

    expect(await openRepo(repo).commitAll('Update note.md', ['note.md'])).not.toBeNull()
  })

  it('gives up on a lock that is never released, rather than hanging', async () => {
    // A lock nobody drops is a stale one, and the loop must come back to report
    // that rather than block a quit behind it.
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
    // Every user is assumed to be a developer, so git is assumed present — but
    // the failure when it is not must be advice, not a stack trace.
    const repo = await makeClone(await makeRemote())
    const err = await runGit(repo, ['status'], { gitPath: 'definitely-not-git' }).catch((e) => e)
    expect(err).toBeInstanceOf(GitMissingError)
  })

  it('answers git’s credential prompt from the environment, never from argv', async () => {
    // The token must not reach a command line: argv is readable by other
    // processes, and a token baked into a remote URL outlives the session in
    // .git/config. So git asks, and this script answers from the environment.
    const script = await ensureAskpass()
    const answer = (prompt: string) =>
      exec(script, [prompt], { env: { ...process.env, HOLI_GIT_TOKEN: 'ghp_secret' } }).then((r) =>
        r.stdout.trim(),
      )

    expect(await answer("Password for 'https://github.com'")).toBe('ghp_secret')
    // GitHub takes the token as the password with any username, so this is a constant.
    expect(await answer("Username for 'https://github.com'")).toBe('x-access-token')
  })

  it('never lets git block on a credential prompt', async () => {
    // Without GIT_TERMINAL_PROMPT=0 an auth failure hangs forever on a prompt
    // nobody can answer, which turns a test failure into a stuck suite.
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

  it('completes more than 2000 modest revision path pairs', async () => {
    const dir = await makeClone(await makeRemote())
    const repo = openRepo(dir)
    const baseline = (await repo.head())!
    await mkdir(join(dir, 'scope'), { recursive: true })
    for (let i = 0; i < 2001; i++) {
      await writeFile(join(dir, 'scope', `file-${i}.md`), 'content\n', 'utf8')
    }
    await plainGit(dir, ['add', '-A'])
    await plainGit(dir, ['commit', '-m', 'many paths'])
    const tip = (await repo.head())!
    const result = await repo.revisionChanges(baseline, tip, 'scope')
    expect(result.complete).toBe(true)
    expect(result.changes).toHaveLength(2001)
    expect(result.changes).toContainEqual({ sha: tip, path: 'scope/file-2000.md' })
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
    // The first read starts the 5-second budget; the next command sees its
    // deadline already elapsed. This exercises the real git adapter without
    // relying on machine speed or sleeping.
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
