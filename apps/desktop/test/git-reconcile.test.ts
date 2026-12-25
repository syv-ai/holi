import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { PullRefusedError, openRepo, tryGit } from '../src/main/git'
import {
  cleanupFixtures,
  commitFile,
  makeClone,
  makeRemote,
  plainGit,
  tmp,
} from './helpers/git-fixtures'

afterAll(cleanupFixtures)

const read = (root: string, path: string) => readFile(join(root, path), 'utf8')
const write = (root: string, path: string, text: string) => writeFile(join(root, path), text)

async function conflicted() {
  const remote = await makeRemote()
  const ours = await makeClone(remote)
  const theirs = await makeClone(remote, 'teammate')
  await mkdir(join(theirs, 'shared'))
  for (const path of ['plan.md', 'shared/list.md']) await commitFile(theirs, path, 'base\n')
  await commitFile(theirs, 'mine.md', 'base\n')
  await plainGit(theirs, ['push', 'origin', 'main'])
  await openRepo(ours).pull()
  await commitFile(theirs, 'README.md', '# Theirs\n')
  await commitFile(theirs, 'plan.md', 'theirs\n')
  await commitFile(theirs, 'shared/list.md', 'theirs\n')
  await commitFile(theirs, 'new.md', 'theirs\n')
  await plainGit(theirs, ['push', 'origin', 'main'])
  await commitFile(ours, 'README.md', '# Ours\n')
  return ours
}

const OPEN = { kind: 'conflict', paths: ['README.md'] }

async function gitThat(does: string) {
  const gitPath = join(await tmp('holi-git-that-'), 'git')
  await writeFile(gitPath, `#!/bin/sh\n${does}\nexec git "$@"\n`, { mode: 0o755 })
  return gitPath
}

describe('opening a merge in the tree', () => {
  it.skipIf(process.platform === 'win32')(
    'keeps every uncommitted edit when one of them is in its way',
    async () => {
      const ours = await conflicted()
      await write(ours, 'plan.md', 'not committed\n')
      const hook = `#!/bin/sh\necho 'typed meanwhile' > '${join(ours, 'mine.md')}'\n`
      await writeFile(join(ours, '.git', 'hooks', 'post-index-change'), hook, { mode: 0o755 })

      await openRepo(ours).remerge()

      expect(await read(ours, 'plan.md')).toBe('not committed\n')
    },
  )

  it.skipIf(process.platform === 'win32')(
    'opens nothing when an edit lands in its way at the last moment',
    async () => {
      const ours = await conflicted()
      const gitPath = await gitThat(
        `case " $* " in *" read-tree -m -u "*) [ -f typed ] || { touch typed; echo mine > plan.md; };; esac`,
      )

      expect(await openRepo(ours, { gitPath }).remerge()).toMatchObject({ overwrites: ['plan.md'] })

      expect(await read(ours, 'plan.md')).toBe('mine\n')
      expect(await read(ours, 'README.md')).toBe('# Ours\n')
      expect((await openRepo(ours).status()).merging).toBe(false)
    },
  )

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'takes back what it wrote when a file cannot be replaced',
    async () => {
      const ours = await conflicted()
      await chmod(join(ours, 'shared'), 0o555)
      const repo = openRepo(ours)
      try {
        await expect(repo.remerge()).rejects.toBeInstanceOf(PullRefusedError)
      } finally {
        await chmod(join(ours, 'shared'), 0o755)
      }

      expect(await read(ours, 'README.md')).toBe('# Ours\n')
      expect(await repo.status()).toMatchObject({ merging: false, dirtyPaths: [] })
    },
  )

  it('leaves a merge that a plain git commit finishes with both parents', async () => {
    const ours = await conflicted()
    const repo = openRepo(ours)
    expect(await repo.remerge()).toEqual(OPEN)
    expect(await plainGit(ours, ['diff', '--name-only', '--diff-filter=U'])).toBe('README.md')

    await write(ours, 'README.md', '# Both\n')
    await plainGit(ours, ['add', 'README.md'])
    await plainGit(ours, ['commit', '--no-edit'])

    expect(await repo.pull()).toEqual({ kind: 'up-to-date' })
    expect(await read(ours, 'new.md')).toBe('theirs\n')
    expect(await repo.openMerge()).toBeNull()
  })
})

describe('abandoning a merge', () => {
  async function opened() {
    const ours = await conflicted()
    const repo = openRepo(ours)
    expect(await repo.remerge()).toEqual(OPEN)
    return { ours, repo }
  }

  it('goes back to the files as they were', async () => {
    const { ours, repo } = await opened()

    expect(await repo.lostByAbort()).toEqual([])
    expect(await repo.abortMerge([])).toEqual({ kind: 'aborted' })

    expect(await repo.status()).toMatchObject({ merging: false, dirtyPaths: [] })
    expect(await read(ours, 'README.md')).toBe('# Ours\n')
    expect(await read(ours, 'plan.md')).toBe('base\n')
  })

  it('keeps edits to other files, staged or not', async () => {
    const { ours, repo } = await opened()
    await write(ours, 'mine.md', 'mine\n')
    await plainGit(ours, ['add', '-A', 'mine.md'])
    await write(ours, 'plan.md', 'theirs and mine\n')

    expect(await repo.abortMerge([])).toEqual({ kind: 'aborted' })

    expect(await read(ours, 'mine.md')).toBe('mine\n')
    expect(await read(ours, 'plan.md')).toBe('theirs and mine\n')
    expect((await repo.status()).merging).toBe(false)
  })

  it('throws away work on a conflicting file only when that was agreed', async () => {
    const { ours, repo } = await opened()
    await write(ours, 'README.md', '# Half way\n')
    await plainGit(ours, ['add', 'README.md'])

    const loses = { kind: 'loses', paths: ['README.md'] }
    expect(await repo.lostByAbort()).toEqual(loses.paths)
    expect(await repo.abortMerge([])).toEqual(loses)
    expect(await read(ours, 'README.md')).toBe('# Half way\n')

    expect(await repo.abortMerge(['README.md'])).toEqual({ kind: 'aborted' })
    expect(await read(ours, 'README.md')).toBe('# Ours\n')
  })

  it.skipIf(process.platform === 'win32')(
    'asks again when a conflicting file is written at the last moment',
    async () => {
      const { ours } = await opened()
      const gitPath = await gitThat(
        `case " $* " in *" read-tree -m -u "*) [ -f typed ] || { touch typed; echo mine > README.md; };; esac`,
      )

      const loses = { kind: 'loses', paths: ['README.md'] }
      expect(await openRepo(ours, { gitPath }).abortMerge([])).toEqual(loses)
      expect(await read(ours, 'README.md')).toBe('mine\n')
    },
  )

  it('leaves a merge somebody else started alone', async () => {
    const ours = await conflicted()
    await tryGit(ours, ['fetch', 'origin'])
    await tryGit(ours, ['merge', '--no-edit', 'origin/main'])
    const repo = openRepo(ours)

    expect(await repo.abortMerge([])).toEqual({ kind: 'no-merge' })
    expect((await repo.status()).merging).toBe(true)
  })
})
