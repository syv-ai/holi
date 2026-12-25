import { execFile } from 'node:child_process'
import {
  chmod,
  lstat,
  mkdir,
  readFile,
  readdir,
  readlink,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { openRepo } from '../src/main/git'
import { openActiveVault, type ActiveVault } from '../src/main/vault/active-vault'
import { installGitHook } from '../src/main/vault/large-files'
import { cleanupFixtures, makeClone, makeRemote, plainGit, tmp } from './helpers/git-fixtures'

const exec = promisify(execFile)
const LIMIT = 1024
const FIRST_HOLI_HOOK = `#!/bin/sh
# Holi large-file guard (auto-generated; set maxCommittedFileBytes in .holi/settings.json).
limit=10
offenders=$(git diff --cached --name-only --diff-filter=AM)
if [ -n "$offenders" ]; then
  exit 1
fi
`

let open: ActiveVault | null = null
afterEach(async () => {
  await open?.close()
  open = null
  await cleanupFixtures()
})

async function repo(): Promise<string> {
  const dir = await tmp('holi-person-hook-')
  await exec('git', ['init', '-q', '-b', 'main', dir])
  await exec('git', ['-C', dir, 'config', 'user.email', 'ada@syv.ai'])
  await exec('git', ['-C', dir, 'config', 'user.name', 'Ada Holm'])
  await mkdir(join(dir, '.git/hooks'), { recursive: true })
  return dir
}

const hookPath = (dir: string, name = 'pre-commit') => join(dir, '.git/hooks', name)

async function writeHook(dir: string, text: string | Buffer, mode = 0o755): Promise<void> {
  await rm(hookPath(dir), { force: true })
  await writeFile(hookPath(dir), text)
  await chmod(hookPath(dir), mode)
}

async function commit(dir: string, name: string, bytes = 5): Promise<boolean> {
  await writeFile(join(dir, name), 'x'.repeat(bytes))
  await exec('git', ['-C', dir, 'add', name])
  return exec('git', ['-C', dir, 'commit', '-m', name]).then(
    () => true,
    () => false,
  )
}

async function hooks(dir: string): Promise<Record<string, string>> {
  const names = (await readdir(join(dir, '.git/hooks'))).filter((n) => !n.endsWith('.sample'))
  return Object.fromEntries(
    await Promise.all(
      names.sort().map(async (name) => {
        const { mode } = await lstat(hookPath(dir, name))
        return [name, `${mode & 0o777}:${await readFile(hookPath(dir, name), 'latin1')}`] as const
      }),
    ),
  )
}

const saying = (word: string, code = 0) =>
  `#!/bin/sh\necho ${word} >> "$(git rev-parse --git-dir)/said"\nexit ${code}\n`
const said = (dir: string) =>
  readFile(join(dir, '.git/said'), 'utf8').then(
    (text) => text.trim().split('\n'),
    () => [],
  )

describe("a person's own pre-commit hook", () => {
  it('runs first, and Holi still checks the commit after it', async () => {
    const dir = await repo()
    await writeHook(dir, saying('mine'))
    await installGitHook(dir, LIMIT)

    expect(await commit(dir, 'small.md')).toBe(true)
    expect(await commit(dir, 'big.bin', LIMIT + 1)).toBe(false)
    expect(await said(dir)).toEqual(['mine', 'mine'])
  })

  it('refuses the commit with its own exit code', async () => {
    const dir = await repo()
    await writeHook(dir, saying('no', 7))
    await installGitHook(dir, LIMIT)

    expect(await commit(dir, 'a.md')).toBe(false)
    await expect(exec('git', ['-C', dir, 'hook', 'run', 'pre-commit'])).rejects.toMatchObject({
      code: 7,
    })
  })

  it('sees what git itself would have given it', async () => {
    const dir = await repo()
    const report = join(dir, '.git/report')
    await writeHook(
      dir,
      `#!/bin/sh\n{ echo "$#"; pwd; cat; env | grep -E '^(GIT_|HOLI)' | grep -v '^GIT_AUTHOR_DATE' | sort; } > "${report}"\nexit 1\n`,
    )
    await commit(dir, 'a.md')
    const direct = await readFile(report, 'utf8')
    await rm(report)

    await installGitHook(dir, LIMIT)
    await commit(dir, 'a.md')
    expect(await readFile(report, 'utf8')).toBe(direct)
    await exec('git', ['-C', dir, 'hook', 'run', 'pre-commit', '--', 'one', 'two words']).catch(
      () => {},
    )
    expect((await readFile(report, 'utf8')).split('\n')[0]).toBe('2')
  })

  it('has what it stages committed, and checked by Holi', async () => {
    const dir = await repo()
    await writeHook(dir, '#!/bin/sh\ncp source made\ngit add made\n')
    await installGitHook(dir, LIMIT)

    await writeFile(join(dir, 'source'), 'small')
    expect(await commit(dir, 'a.md')).toBe(true)
    expect(await plainGit(dir, ['show', 'HEAD:made'])).toBe('small')

    await writeFile(join(dir, 'source'), 'x'.repeat(LIMIT + 1))
    expect(await commit(dir, 'b.md')).toBe(false)
  })

  it('runs without a first line naming its interpreter, as under git', async () => {
    const dir = await repo()
    await writeHook(dir, saying('plain').replace('#!/bin/sh\n', ''))
    await installGitHook(dir, LIMIT)
    expect(await commit(dir, 'a.md')).toBe(true)
    expect(await said(dir)).toEqual(['plain'])
  })

  it('stays a link when it is one, and the linked script is not changed', async () => {
    const dir = await repo()
    await writeFile(join(dir, 'check.sh'), saying('linked'), { mode: 0o755 })
    await symlink('../../check.sh', hookPath(dir))
    await installGitHook(dir, LIMIT)

    expect(await commit(dir, 'a.md')).toBe(true)
    expect(await said(dir)).toEqual(['linked'])
    expect(await readFile(join(dir, 'check.sh'), 'utf8')).toBe(saying('linked'))
    expect(await readlink(hookPath(dir, 'pre-commit-before-holi'))).toBe('../../check.sh')
  })

  it('is kept but not run when git would have ignored it', async () => {
    const dir = await repo()
    await writeHook(dir, saying('ignored', 1), 0o644)
    await installGitHook(dir, LIMIT)

    expect(await commit(dir, 'a.md')).toBe(true)
    expect(await commit(dir, 'big.bin', LIMIT + 1)).toBe(false)
    expect(await said(dir)).toEqual([])
    expect(Object.values(await hooks(dir))).toContain(`${0o644}:${saying('ignored', 1)}`)
  })

  it('stops an autosave it refuses, and the edit stays on disk', async () => {
    const dir = await makeClone(await makeRemote())
    await writeHook(dir, saying('no', 1))
    const git = openRepo(dir, { identity: { name: 'Ada Holm', email: 'ada@syv.ai' } })
    await git.prepareDefaultBranch()
    const before = await plainGit(dir, ['rev-parse', 'HEAD'])
    open = await openActiveVault({
      claims: async () => [],
      remote: 'syv-ai/notes',
      repo: git,
      onSnapshot: () => {},
      onSyncState: () => {},
      timings: { commitQuietMs: 60_000, healIntervalMs: 60_000, pullIntervalMs: 60_000 },
    })
    await writeFile(join(dir, 'note.md'), 'mine\n')

    expect(await open.commitNow()).toBeNull()
    expect(await said(dir)).toContain('no')
    expect(await plainGit(dir, ['rev-parse', 'HEAD'])).toBe(before)
    expect(await readFile(join(dir, 'note.md'), 'utf8')).toBe('mine\n')
  })
})

describe('opening the vault again', () => {
  it('changes nothing', async () => {
    const dir = await repo()
    await writeHook(dir, saying('mine'))
    await installGitHook(dir, LIMIT)
    const first = await hooks(dir)
    await installGitHook(dir, LIMIT)
    expect(await hooks(dir)).toEqual(first)
  })

  it('keeps running their hook when the size limit changes', async () => {
    const dir = await repo()
    await writeHook(dir, saying('mine'))
    await installGitHook(dir, LIMIT)
    await installGitHook(dir, LIMIT * 4)
    expect(await commit(dir, 'a.bin', LIMIT * 2)).toBe(true)
    expect(await said(dir)).toEqual(['mine'])
  })

  it('takes a hook the person put in later, and keeps the earlier one without running it', async () => {
    const dir = await repo()
    await writeHook(dir, saying('first'))
    await installGitHook(dir, LIMIT)
    await writeHook(dir, saying('second'))
    await installGitHook(dir, LIMIT)

    expect(await commit(dir, 'a.md')).toBe(true)
    expect(await said(dir)).toEqual(['second'])
    const texts = Object.values(await hooks(dir))
    expect(texts).toContain(`${0o755}:${saying('first')}`)
    expect(texts).toContain(`${0o755}:${saying('second')}`)
  })

  it('goes on after the person deletes the kept hook', async () => {
    const dir = await repo()
    await writeHook(dir, saying('mine', 1))
    await installGitHook(dir, LIMIT)
    await rm(hookPath(dir, 'pre-commit-before-holi'))

    expect(await commit(dir, 'a.md')).toBe(true)
    await installGitHook(dir, LIMIT)
    expect(await commit(dir, 'b.md')).toBe(true)
    expect(await commit(dir, 'big.bin', LIMIT + 1)).toBe(false)
  })

  it('finishes an install that stopped halfway, with their hook in place meanwhile', async () => {
    const dir = await repo()
    await writeHook(dir, saying('mine'))
    await mkdir(hookPath(dir, 'pre-commit.holi-tmp/in-the-way'), { recursive: true })
    await installGitHook(dir, LIMIT).catch(() => {})
    expect(await commit(dir, 'a.md')).toBe(true)
    expect(await said(dir)).toEqual(['mine'])

    await rm(hookPath(dir, 'pre-commit.holi-tmp'), { recursive: true })
    await installGitHook(dir, LIMIT)
    expect(await commit(dir, 'b.md')).toBe(true)
    expect(await commit(dir, 'big.bin', LIMIT + 1)).toBe(false)
    expect(await said(dir)).toEqual(['mine', 'mine', 'mine'])
    expect(Object.keys(await hooks(dir))).toEqual(['pre-commit', 'pre-commit-before-holi'])
  })
})

describe("telling Holi's hook from a person's", () => {
  it('replaces the hook an older Holi wrote, and never runs it', async () => {
    const dir = await repo()
    await writeHook(dir, FIRST_HOLI_HOOK)
    await installGitHook(dir, LIMIT)
    expect(await commit(dir, 'a.md', 20)).toBe(true)
    expect(Object.keys(await hooks(dir))).toEqual(['pre-commit'])
  })

  it('never runs or replaces a file that already has the name', async () => {
    const dir = await repo()
    const name = hookPath(dir, 'pre-commit-before-holi')
    await writeFile(name, saying('stranger', 1), { mode: 0o755 })
    await installGitHook(dir, LIMIT)
    expect(await commit(dir, 'a.md')).toBe(true)

    await writeHook(dir, saying('mine'))
    await installGitHook(dir, LIMIT)
    expect(await commit(dir, 'b.md')).toBe(true)
    expect(await said(dir)).toEqual(['mine'])
    expect(await readFile(name, 'utf8')).toBe(saying('stranger', 1))
  })
})

describe('a hook Holi cannot simply call', () => {
  const cases: [string, string | Buffer, string][] = [
    ['looks at its own path', '#!/bin/sh\ncd "$(dirname "$0")"\n', 'own-path'],
    ['asks bash for its own path', '#!/bin/bash\n. "${BASH_SOURCE[0]}.d"\n', 'own-path'],
    ['is a python script that does', '#!/usr/bin/env python3\nprint(__file__)\n', 'own-path'],
    ['is put back by lefthook', '#!/bin/sh\ncall_lefthook run "pre-commit" "$@"\n', 'managed'],
    ['is a program', Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0, 1]), 'unreadable'],
    ['already has the Holi hook in it', `#!/bin/bash\ntrue\n${FIRST_HOLI_HOOK}`, 'combined'],
    [
      'calls the kept hook itself',
      '#!/bin/sh\n.git/hooks/pre-commit-before-holi || exit 1\n',
      'combined',
    ],
  ]
  it.each(cases)('is left as it is when it %s', async (_, text, reason) => {
    const dir = await repo()
    await writeHook(dir, text)
    const before = await hooks(dir)
    expect(await installGitHook(dir, LIMIT)).toEqual({ kind: 'left-alone', reason })
    expect(await hooks(dir)).toEqual(before)
  })

  it("keeps a person's changes to the hook Holi wrote", async () => {
    const dir = await repo()
    await installGitHook(dir, LIMIT)
    const text = (await readFile(hookPath(dir), 'utf8')).replace(/exit 0\n$/, 'exit 3\n')
    await writeHook(dir, text)
    expect(await installGitHook(dir, LIMIT)).toEqual({ kind: 'left-alone', reason: 'edited' })
    expect(await readFile(hookPath(dir), 'utf8')).toBe(text)
  })

  it('leaves both folders alone when git looks for hooks elsewhere', async () => {
    const dir = await repo()
    await writeHook(dir, saying('unused'))
    await mkdir(join(dir, '.husky'))
    await writeFile(join(dir, '.husky/pre-commit'), saying('used'), { mode: 0o755 })
    await exec('git', ['-C', dir, 'config', 'core.hooksPath', '.husky'])
    const before = await hooks(dir)

    expect(await installGitHook(dir, LIMIT)).toEqual({ kind: 'left-alone', reason: 'elsewhere' })
    expect(await hooks(dir)).toEqual(before)
    expect(await commit(dir, 'a.md')).toBe(true)
    expect(await said(dir)).toEqual(['used'])
  })

  it('leaves a hooks folder that is a link alone', async () => {
    const dir = await repo()
    await rm(join(dir, '.git/hooks'), { recursive: true })
    await mkdir(join(dir, 'team-hooks'))
    await symlink('../team-hooks', join(dir, '.git/hooks'))
    expect(await installGitHook(dir, LIMIT)).toEqual({ kind: 'left-alone', reason: 'elsewhere' })
    expect(await readdir(join(dir, 'team-hooks'))).toEqual([])
  })

  it('leaves the hooks alone that Git for Windows would run and Holi could not', async () => {
    const bare = await repo()
    await writeHook(bare, 'exit 0\n')
    expect(await installGitHook(bare, LIMIT, 'win32')).toMatchObject({ kind: 'left-alone' })

    const program = await repo()
    await writeFile(hookPath(program, 'pre-commit.exe'), 'MZ')
    expect(await installGitHook(program, LIMIT, 'win32')).toMatchObject({ kind: 'left-alone' })
    expect(Object.keys(await hooks(program))).toEqual(['pre-commit.exe'])
  })
})
