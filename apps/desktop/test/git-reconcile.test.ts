import { chmod, cp, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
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
  await commitFile(theirs, 'Case.md', 'base\n')
  await plainGit(theirs, ['push', 'origin', 'main'])
  await openRepo(ours).pull()
  await commitFile(theirs, 'README.md', '# Theirs\n')
  await commitFile(theirs, 'plan.md', 'theirs\n')
  await commitFile(theirs, 'shared/list.md', 'theirs\n')
  await commitFile(theirs, 'new.md', 'theirs\n')
  await plainGit(theirs, ['mv', 'Case.md', 'case.md'])
  await plainGit(theirs, ['commit', '-m', 'only the case'])
  await plainGit(theirs, ['push', 'origin', 'main'])
  await commitFile(ours, 'README.md', '# Ours\n')
  return ours
}

const OPEN = { kind: 'conflict', paths: ['README.md'] }
const PUT_BACK = { kind: 'aborted', restored: ['plan.md'] }

async function gitThat(does: string) {
  const gitPath = join(await tmp('holi-git-that-'), 'git')
  await writeFile(gitPath, `#!/bin/sh\n${does}\nexec git "$@"\n`, { mode: 0o755 })
  return gitPath
}

const STEPS = 16

async function stoppedAtEachStep(
  from: string,
  work: (repo: ReturnType<typeof openRepo>) => Promise<unknown>,
) {
  const stopped = await Promise.all(
    Array.from({ length: STEPS }, async (_, step) => {
      const base = await tmp('holi-stopped-')
      const dir = join(base, 'clone')
      const steps = join(base, 'steps')
      await cp(from, dir, { recursive: true })
      const gitPath = await gitThat(
        [
          `for word; do case "$word" in commit-tree|read-tree|update-index|update-ref|merge) echo >> '${steps}'; break;; esac; done`,
          `[ ! -f '${steps}' ] || [ $(wc -l < '${steps}') -le ${step} ] || exit 128`,
        ].join('\n'),
      )
      await work(openRepo(dir, { gitPath })).catch(() => {})
      const taken = (await readFile(steps, 'utf8')).length
      await expectWholeOrGone(dir)
      return taken > step
    }),
  )
  expect(stopped[0]).toBe(true)
  expect(stopped[STEPS - 1]).toBe(false)
}

async function expectAsBefore(ours: string) {
  expect(await read(ours, 'README.md')).toBe('# Ours\n')
  expect(await read(ours, 'plan.md')).toBe('base\n')
  const names = await readdir(ours)
  expect(names).toContain('Case.md')
  expect(names).not.toContain('new.md')
  const status = await openRepo(ours).status()
  expect(status).toMatchObject({ merging: false, dirtyPaths: [] })
  expect(status.ownMerge).toBeUndefined()
}

async function expectWholeOrGone(ours: string) {
  const repo = openRepo(ours)
  const { merging, ownMerge } = await repo.status()
  expect(ownMerge?.inPlace ?? false).toBe(merging)
  if (merging) {
    expect(await read(ours, 'README.md')).toContain('<<<<<<<')
    expect(await read(ours, 'plan.md')).toBe('theirs\n')
    expect(await read(ours, 'new.md')).toBe('theirs\n')
    expect(await plainGit(ours, ['diff', '--name-only', '--diff-filter=U'])).toBe('README.md')
  } else if (ownMerge !== undefined) {
    await expect(repo.commitAll('autosave', ['README.md'])).rejects.toThrow()
  }
  expect(await repo.abortMerge([])).toEqual({
    kind: ownMerge === undefined ? 'no-merge' : 'aborted',
  })
  await expectAsBefore(ours)
}

const COMMITS_MEANWHILE = `case " $* " in *" read-tree -m -u "*) git commit -q --allow-empty -m meanwhile;; esac`

async function filterOnPlan(ours: string, smudge: 'cat' | 'false') {
  await writeFile(join(ours, '.git', 'info', 'attributes'), 'plan.md filter=big\n')
  for (const [key, value] of Object.entries({ required: 'true', clean: 'cat', smudge }))
    await plainGit(ours, ['config', `filter.big.${key}`, value])
}

const JUST_BEFORE_THE_MOVE = (edit: string) =>
  `case " $* " in *" read-tree -m -u "*) [ -f .git/typed ] || { touch .git/typed; ${edit}; };; esac`

const STOPS_WHILE_WRITING = (leaves: string) =>
  `case " $* " in *" read-tree -m -u "*) printf '${leaves}' > plan.md; exit 128;; esac`

async function expectHalfwayOverPlan(ours: string) {
  const repo = openRepo(ours)
  expect((await repo.status()).ownMerge).toMatchObject({ inPlace: false })
  expect(await repo.lostByAbort()).toEqual([])
  await expect(repo.commitAll('autosave', ['plan.md'])).rejects.toThrow()
}

describe('opening a merge in the tree', () => {
  it('stays halfway over a file git could not write, and is out once it can', async () => {
    const ours = await conflicted()
    const repo = openRepo(ours)
    await filterOnPlan(ours, 'false')

    await expect(repo.remerge()).rejects.toThrow('plan.md')
    await expectHalfwayOverPlan(ours)
    await expect(repo.abortMerge([])).rejects.toThrow('plan.md')

    await filterOnPlan(ours, 'cat')
    expect(await repo.abortMerge([])).toEqual(PUT_BACK)
    await expectAsBefore(ours)
  })

  it.skipIf(process.platform === 'win32')(
    'is whole or can be taken out, whichever step it stops at',
    async () => {
      const ours = await conflicted()
      await stoppedAtEachStep(ours, (repo) => repo.remerge())
    },
    60_000,
  )

  it.skipIf(process.platform === 'win32')('lets nobody commit while files move', async () => {
    const ours = await conflicted()
    const before = await plainGit(ours, ['rev-parse', 'HEAD'])

    await openRepo(ours, { gitPath: await gitThat(COMMITS_MEANWHILE) }).remerge()

    expect(await plainGit(ours, ['rev-parse', 'HEAD'])).toBe(before)
  })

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

  it.skipIf(process.platform === 'win32').each(['', 'ba'])(
    'opens nothing over a file somebody cut to %j at the last moment',
    async (cut) => {
      const ours = await conflicted()
      const gitPath = await gitThat(JUST_BEFORE_THE_MOVE(`printf '${cut}' > plan.md`))

      expect(await openRepo(ours, { gitPath }).remerge()).toMatchObject({ overwrites: ['plan.md'] })

      expect(await read(ours, 'plan.md')).toBe(cut)
      expect((await openRepo(ours).status()).ownMerge).toBeUndefined()
    },
  )

  async function renamedHere() {
    const text = 'one\ntwo\nthree\nfour\nfive\nsix\n'
    const remote = await makeRemote()
    const theirs = await makeClone(remote, 'teammate')
    await commitFile(theirs, 'old.md', text)
    await plainGit(theirs, ['push', 'origin', 'main'])
    const ours = await makeClone(remote)
    await commitFile(theirs, 'old.md', `${text}seven\n`)
    await commitFile(theirs, 'README.md', '# Theirs\n')
    await plainGit(theirs, ['push', 'origin', 'main'])
    await plainGit(ours, ['mv', 'old.md', 'new.md'])
    await commitFile(ours, 'README.md', '# Ours\n')
    return ours
  }

  it.each(['', 'one\n'])('opens nothing over a renamed file somebody cut to %j', async (cut) => {
    const ours = await renamedHere()
    await write(ours, 'new.md', cut)

    await expect(openRepo(ours).remerge()).rejects.toThrow('new.md')

    expect(await read(ours, 'new.md')).toBe(cut)
    expect((await openRepo(ours).status()).ownMerge).toBeUndefined()
  })

  it('opens nothing over a renamed file somebody deleted', async () => {
    const ours = await renamedHere()
    await rm(join(ours, 'new.md'))

    expect(await openRepo(ours).remerge()).toMatchObject({ deletedHere: ['new.md'] })

    expect(await readdir(ours)).not.toContain('new.md')
    expect((await openRepo(ours).status()).ownMerge).toBeUndefined()
  })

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

  it('publishes ordinary note overlaps and a corrected merge without approval', async () => {
    const ours = await conflicted()
    const repo = openRepo(ours)
    expect(await repo.remerge()).toEqual(OPEN)
    await plainGit(ours, ['commit', '-am', 'unfinished'])
    await commitFile(ours, 'README.md', 'Resolved')
    await commitFile(
      ours,
      'draft.md',
      ['<<<<<<< local', 'mine', '=======', 'theirs', '>>>>>>> incoming'].join('\n'),
    )
    expect(await repo.push()).toMatchObject({ kind: 'pushed' })
  })

  it('names the current path when a marked file moves before publication', async () => {
    const ours = await conflicted()
    const repo = openRepo(ours)
    expect(await repo.remerge()).toEqual(OPEN)
    await plainGit(ours, ['commit', '-am', 'unfinished'])
    await plainGit(ours, ['mv', 'README.md', 'Moved note.md'])
    await plainGit(ours, ['commit', '-m', 'rename'])
    expect(await repo.push()).toMatchObject({ kind: 'markers', paths: ['Moved note.md'] })
  })

  it('allows editor overlaps carried through a clean merge of the same note', async () => {
    const ours = await makeClone(await makeRemote())
    const base = 'first\nsecond\nthird\nlast\n'
    await commitFile(ours, 'draft.md', base)
    await plainGit(ours, ['branch', 'side'])
    await commitFile(
      ours,
      'draft.md',
      base.replace('first', '<<<<<<< local\nmine\n=======\ntheirs\n>>>>>>> incoming'),
    )
    await plainGit(ours, ['checkout', 'side'])
    await commitFile(ours, 'draft.md', base.replace('last', 'final'))
    await plainGit(ours, ['checkout', 'main'])
    await plainGit(ours, ['merge', '--no-edit', 'side'])
    expect(await openRepo(ours).push()).toMatchObject({ kind: 'pushed' })
  })

  it('holds publication when a committed resolution still has conflict markers', async () => {
    const ours = await conflicted()
    const repo = openRepo(ours)
    expect(await repo.remerge()).toEqual(OPEN)
    await plainGit(ours, ['commit', '-am', 'keep markers'])
    const oid = await plainGit(ours, ['rev-parse', 'HEAD'])
    await write(ours, 'README.md', 'fixed on disk only')
    expect(await openRepo(ours).push()).toEqual({ kind: 'markers', oid, paths: ['README.md'] })
    expect(await repo.push(oid)).toMatchObject({ kind: 'pushed' })
  })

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
    expect((await repo.status()).ownMerge).toBeUndefined()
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

    await expectAsBefore(ours)
  })

  it.skipIf(process.platform === 'win32')(
    'is whole or can be taken out, whichever step it stops at',
    async () => {
      const { ours } = await opened()
      await stoppedAtEachStep(ours, (repo) => repo.abortMerge([]))
    },
    60_000,
  )

  it('stays halfway over a file git could not put back, and is out once it can', async () => {
    const { ours, repo } = await opened()
    await write(ours, 'new.md', 'theirs and mine\n')
    await filterOnPlan(ours, 'false')

    await expect(repo.abortMerge([])).rejects.toThrow('plan.md')
    await expectHalfwayOverPlan(ours)

    await filterOnPlan(ours, 'cat')
    expect(await repo.abortMerge([])).toEqual(PUT_BACK)
    expect(await read(ours, 'plan.md')).toBe('base\n')
    expect(await read(ours, 'new.md')).toBe('theirs and mine\n')
  })

  it.skipIf(process.platform === 'win32').each(['', 'ba'])(
    'puts back a file git left as %j, but keeps what somebody cut or wrote',
    async (leaves) => {
      const { ours, repo } = await opened()
      await write(ours, 'shared/list.md', '')
      const gitPath = await gitThat(STOPS_WHILE_WRITING(leaves))

      await expect(openRepo(ours, { gitPath }).abortMerge([])).rejects.toThrow('plan.md')
      expect(await read(ours, 'plan.md')).toBe(leaves)
      await expectHalfwayOverPlan(ours)
      await write(ours, 'new.md', 'written since\n')

      expect(await repo.abortMerge([])).toEqual(PUT_BACK)
      expect(await read(ours, 'plan.md')).toBe('base\n')
      expect(await read(ours, 'shared/list.md')).toBe('')
      expect(await read(ours, 'new.md')).toBe('written since\n')
    },
  )

  it.skipIf(process.platform === 'win32').each(['', 'the'])(
    'keeps files somebody cut to %j at the last moment, and asks for one in conflict',
    async (cut) => {
      const { ours, repo } = await opened()
      const edit = `printf '${cut}' > plan.md; printf '${cut}' > README.md`
      const gitPath = await gitThat(JUST_BEFORE_THE_MOVE(edit))

      const loses = { kind: 'loses', paths: ['README.md'] }
      expect(await openRepo(ours, { gitPath }).abortMerge([])).toEqual(loses)
      expect(await read(ours, 'README.md')).toBe(cut)

      expect(await repo.abortMerge(['README.md'])).toEqual({ kind: 'aborted' })
      expect(await read(ours, 'README.md')).toBe('# Ours\n')
      expect(await read(ours, 'plan.md')).toBe(cut)
    },
  )

  it.skipIf(process.platform === 'win32')(
    'still puts back what git broke when a later try is refused',
    async () => {
      const { ours, repo } = await opened()
      const breaks = await gitThat(STOPS_WHILE_WRITING('ba'))
      await expect(openRepo(ours, { gitPath: breaks }).abortMerge([])).rejects.toThrow('plan.md')
      const edit = JUST_BEFORE_THE_MOVE('printf the > shared/list.md')

      expect(await openRepo(ours, { gitPath: await gitThat(edit) }).abortMerge([])).toEqual(
        PUT_BACK,
      )

      expect(await read(ours, 'plan.md')).toBe('base\n')
      expect(await read(ours, 'shared/list.md')).toBe('the')
      expect((await repo.status()).ownMerge).toBeUndefined()
    },
  )

  it.skipIf(process.platform === 'win32')(
    'puts back a file git cut short when it writes other line ends',
    async () => {
      const ours = await conflicted()
      await writeFile(join(ours, '.git', 'info', 'attributes'), '*.md text eol=crlf\n')
      const repo = openRepo(ours)
      expect(await repo.remerge()).toEqual(OPEN)
      const gitPath = await gitThat(STOPS_WHILE_WRITING('base\\r'))

      await expect(openRepo(ours, { gitPath }).abortMerge([])).rejects.toThrow('plan.md')

      expect(await repo.abortMerge([])).toEqual(PUT_BACK)
      expect(await read(ours, 'plan.md')).toBe('base\r\n')
    },
  )

  it.skipIf(process.platform === 'win32')(
    'says that git failed when no broken file can be told',
    async () => {
      const { ours } = await conflictOn(
        'list.md',
        { base: 'base\n', ours: 'ours\n', theirs: 'theirs\n' },
        { 'README.md': '# Theirs\n' },
      )
      const gitPath = await gitThat(
        `case " $* " in *" read-tree -m -u "*) git "$@"; echo 'some other text' > README.md; exit 128;; esac`,
      )
      await expect(openRepo(ours, { gitPath }).abortMerge([])).rejects.toThrow(/put back \w/)
    },
  )

  it('keeps a file somebody cut short after dropping the merge', async () => {
    const { ours, repo } = await opened()
    await plainGit(ours, ['reset', '-q'])
    await write(ours, 'plan.md', 'the')

    expect(await repo.abortMerge([])).toEqual({ kind: 'aborted' })
    expect(await read(ours, 'plan.md')).toBe('the')
  })

  it('still holds a dropped merge while a file has its markers', async () => {
    const { ours, repo } = await conflictOn('list.md', {
      base: 'base\n',
      ours: 'ours\n',
      theirs: 'theirs\n',
    })
    const text = await read(ours, 'list.md')
    await plainGit(ours, ['reset', '-q', '--hard'])
    await write(ours, 'list.md', `${text}\nmine\n`)

    await repo.forgetDroppedMerge()
    expect((await repo.status()).ownMerge).toBeDefined()

    await write(ours, 'list.md', text.replace(/^<<<<<<< .*$/m, ''))
    await repo.forgetDroppedMerge()
    expect((await repo.status()).ownMerge).toBeDefined()

    await write(ours, 'list.md', 'both\n')
    await repo.forgetDroppedMerge()
    expect((await repo.status()).ownMerge).toBeUndefined()
    expect(await read(ours, 'list.md')).toBe('both\n')
  })

  it('names what is in the way of a file that has to come back', async () => {
    const remote = await makeRemote()
    const theirs = await makeClone(remote, 'teammate')
    await commitFile(theirs, 'box', 'base\n')
    await plainGit(theirs, ['push', 'origin', 'main'])
    const ours = await makeClone(remote)
    await plainGit(theirs, ['rm', 'box'])
    await mkdir(join(theirs, 'box'))
    await commitFile(theirs, 'box/a.md', 'theirs\n')
    await commitFile(theirs, 'README.md', '# Theirs\n')
    await plainGit(theirs, ['push', 'origin', 'main'])
    await commitFile(ours, 'README.md', '# Ours\n')
    const repo = openRepo(ours)
    expect(await repo.remerge()).toEqual(OPEN)
    await write(ours, 'box/mine.md', 'mine\n')

    await expect(repo.abortMerge([])).rejects.toThrow(/box\/(?!a\.md)/)
    expect(await read(ours, 'box/mine.md')).toBe('mine\n')

    await rename(join(ours, 'box'), join(ours, 'moved'))
    expect(await repo.abortMerge([])).toEqual({ kind: 'aborted' })
    expect(await read(ours, 'box')).toBe('base\n')
    expect(await read(ours, 'moved/mine.md')).toBe('mine\n')
  })

  it('names a lock that git left behind', async () => {
    const { ours, repo } = await opened()
    await write(ours, '.git/HEAD.lock', '')

    const refused = await repo.abortMerge([])
    expect(refused.kind === 'busy' && refused.locked).toContain('HEAD.lock')
    expect((await repo.status()).merging).toBe(true)

    await rm(join(ours, '.git', 'HEAD.lock'))
    expect(await repo.abortMerge([])).toEqual({ kind: 'aborted' })
  })

  it.skipIf(process.platform === 'win32')('lets nobody commit while files move', async () => {
    const { ours } = await opened()
    const before = await plainGit(ours, ['rev-parse', 'HEAD'])

    await openRepo(ours, { gitPath: await gitThat(COMMITS_MEANWHILE) }).abortMerge([])

    expect(await plainGit(ours, ['rev-parse', 'HEAD'])).toBe(before)
    await expectAsBefore(ours)
  })

  async function conflictOn(
    path: string,
    change: { base: string; ours: string; theirs: string | null },
    also: Record<string, string> = {},
  ) {
    const remote = await makeRemote()
    const theirs = await makeClone(remote, 'teammate')
    await commitFile(theirs, path, change.base)
    await plainGit(theirs, ['push', 'origin', 'main'])
    const ours = await makeClone(remote)
    if (change.theirs === null) await plainGit(theirs, ['rm', path])
    else await write(theirs, path, change.theirs)
    for (const [name, text] of Object.entries(also)) await write(theirs, name, text)
    await plainGit(theirs, ['add', '-A'])
    await plainGit(theirs, ['commit', '-m', 'theirs'])
    await plainGit(theirs, ['push', 'origin', 'main'])
    await commitFile(ours, path, change.ours)
    const repo = openRepo(ours)
    expect(await repo.remerge()).toEqual({ kind: 'conflict', paths: [path] })
    return { ours, repo }
  }

  it('takes out the merge it opened, also when git would now merge otherwise', async () => {
    const { ours, repo } = await conflictOn(
      'l.csv',
      { base: 'a\n', ours: 'ours\n', theirs: 'theirs\n' },
      { '.gitattributes': '*.csv merge=union\n' },
    )

    expect((await repo.status()).ownMerge?.paths).toEqual(['l.csv'])
    expect(await repo.abortMerge([])).toEqual({ kind: 'aborted' })
    expect(await read(ours, 'l.csv')).toBe('ours\n')
  })

  it.each([
    ['a picture', 'p.png', '\0theirs'],
    ['a deleted app record', 'Board.app/data/cards/a.json', null],
  ])('names %s settled for the teammate, and brings ours back', async (_, path, theirs) => {
    const text = (who: string) => (theirs === null ? `{"t":"${who}"}\n` : `\0${who}`)
    const { ours, repo } = await conflictOn(path, {
      base: text('base'),
      ours: text('ours'),
      theirs,
    })
    if (theirs === null) await rm(join(ours, path))
    else await write(ours, path, theirs)
    await plainGit(ours, ['add', '-A'])

    expect(await repo.abortMerge([])).toEqual({ kind: 'loses', paths: [path] })
    expect(await repo.abortMerge([path])).toEqual({ kind: 'aborted' })
    expect(await read(ours, path)).toBe(text('ours'))
  })

  it('keeps edits to other files, staged or not', async () => {
    const { ours, repo } = await opened()
    await write(ours, 'mine.md', 'mine\n')
    await plainGit(ours, ['add', '-A', 'mine.md'])
    await write(ours, 'mine.md', 'a newer edit\n')
    await write(ours, 'plan.md', 'theirs and mine\n')

    expect(await repo.abortMerge([])).toEqual({ kind: 'aborted' })

    expect(await read(ours, 'mine.md')).toBe('a newer edit\n')
    expect((await plainGit(ours, ['show', ':mine.md'])).trim()).toBe('mine')
    expect(await read(ours, 'plan.md')).toBe('theirs and mine\n')
    expect((await repo.status()).merging).toBe(false)
  })

  it('refuses to discard a resolution that exists only in the index', async () => {
    const { ours, repo } = await opened()
    await write(ours, 'README.md', 'first resolution\n')
    await plainGit(ours, ['add', 'README.md'])
    await write(ours, 'README.md', 'new version\n')
    await expect(repo.abortMerge(['README.md'])).rejects.toThrow(/staged version of README.md/)
    expect((await plainGit(ours, ['show', ':README.md'])).trim()).toBe('first resolution')
    expect(await read(ours, 'README.md')).toBe('new version\n')
    expect((await repo.status()).merging).toBe(true)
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
