/**
 * The activity feed's read of `git log`, against real repositories: the parse
 * is only as good as its agreement with what git actually prints.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'

import { cleanupFixtures, plainGit, tmp } from './helpers/git-fixtures'
import { feedEntries, readActivityLog, type LoggedCommit } from '../src/main/vault/activity-feed'

afterAll(cleanupFixtures)

async function repo(): Promise<string> {
  const root = await tmp('holi-activity-')
  await plainGit(root, ['init', '-q', '-b', 'main'])
  return root
}

async function commit(root: string, message: string): Promise<void> {
  await plainGit(root, ['add', '-A'])
  await plainGit(root, ['commit', '-q', '-m', message])
}

describe('readActivityLog', () => {
  it('reads the author and every co-author trailer, whatever its case', async () => {
    const root = await repo()
    await writeFile(join(root, 'note.md'), 'one\ntwo\n')
    await commit(
      root,
      'Write the note\n\nCo-authored-by: Bo Lind <12+bolind@users.noreply.github.com>\nCo-Authored-By: Claude <noreply@anthropic.com>',
    )

    const [logged] = await readActivityLog(root, 10)
    expect(logged?.subject).toBe('Write the note')
    expect(logged?.people).toEqual([
      { name: 'Holi Test', email: 'test@holi.invalid' },
      { name: 'Bo Lind', email: '12+bolind@users.noreply.github.com' },
      { name: 'Claude', email: 'noreply@anthropic.com' },
    ])
    expect(logged?.files).toEqual([{ path: 'note.md', added: 2, removed: 0 }])
  })

  it('names a rename by its new path, and counts a binary file as no lines', async () => {
    const root = await repo()
    await mkdir(join(root, 'notes'))
    await writeFile(join(root, 'notes', 'a.md'), 'alpha\nbeta\ngamma\ndelta\n')
    await writeFile(join(root, 'logo.png'), Buffer.from([0, 1, 2, 3]))
    await commit(root, 'Start')
    await plainGit(root, ['mv', 'notes/a.md', 'notes/b\tc.md'])
    await writeFile(join(root, 'notes', 'b\tc.md'), 'alpha\nbeta\ngamma\ndelta\nepsilon\n')
    await writeFile(join(root, 'logo.png'), Buffer.from([0, 9, 9, 9]))
    await commit(root, 'Rename and redraw')

    const [latest, first] = await readActivityLog(root, 10)
    expect(latest?.files).toEqual(
      expect.arrayContaining([
        { path: 'notes/b\tc.md', added: 1, removed: 0 },
        { path: 'logo.png', added: 0, removed: 0 },
      ]),
    )
    expect(latest?.files).toHaveLength(2)
    expect(first?.files.map((f) => f.path).sort()).toEqual(['logo.png', 'notes/a.md'])
  })

  it('is empty for a repository with no commits', async () => {
    expect(await readActivityLog(await repo(), 10)).toEqual([])
  })

  it('propagates failures reading a repository instead of reporting empty history', async () => {
    const root = await tmp('holi-not-a-repository-')
    await expect(readActivityLog(root, 10)).rejects.toThrow(/git rev-parse failed/)
  })
})

describe('feedEntries', () => {
  const ada = { name: 'Ada Holm', email: 'ada@syv.ai' }
  const at = (minutes: number) => new Date(Date.UTC(2026, 0, 1, 12, minutes)).toISOString()
  const logged = (
    sha: string,
    subject: string,
    minutes: number,
    path: string,
    people = [ada],
  ): LoggedCommit => ({
    sha,
    date: at(minutes),
    subject,
    people,
    files: [{ path, added: 1, removed: 0 }],
  })

  it('reads a run of one person’s autosaves as one edit, and a worded commit on its own', () => {
    const entries = feedEntries(
      [
        logged('c', 'Update b.md', 20, 'b.md'),
        logged('b', 'Update a.md', 10, 'a.md'),
        logged('a', 'Write the plan', 5, 'a.md'),
      ],
      () => null,
      () => true,
    )
    expect(entries.map((e) => [e.sha, e.commits, e.files.map((f) => f.path)])).toEqual([
      ['c', 2, ['b.md', 'a.md']],
      ['a', 1, ['a.md']],
    ])
    expect(entries[0]).toMatchObject({ autosave: true, added: 2, removed: 0 })
  })

  it('keeps autosaves apart across a long pause or another person', () => {
    const bo = { name: 'Bo Lind', email: 'bo@syv.ai' }
    const entries = feedEntries(
      [
        logged('c', 'Update a.md', 50, 'a.md'),
        logged('b', 'Update a.md', 10, 'a.md'),
        logged('a', 'Update a.md', 5, 'a.md', [bo]),
      ],
      () => null,
      () => true,
    )
    expect(entries.map((e) => e.sha)).toEqual(['c', 'b', 'a'])
  })

  it('puts the known account on each person, and marks files no longer there', () => {
    const [entry] = feedEntries(
      [logged('a', 'Write the plan', 5, 'gone.md')],
      (_sha, email) => (email === ada.email ? { login: 'adaholm', avatarUrl: null } : null),
      () => false,
    )
    expect(entry?.people).toEqual([{ ...ada, login: 'adaholm', avatarUrl: null }])
    expect(entry?.files).toEqual([{ path: 'gone.md', added: 1, removed: 0, exists: false }])
  })
})
