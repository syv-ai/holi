import { mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { cleanupFixtures, makeClone, makeRemote, plainGit } from './helpers/git-fixtures'
import { stagedChanges } from '../src/main/vault/hooks/staged'

let repo: string

beforeEach(async () => {
  repo = await makeClone(await makeRemote(), 'staged')
})

afterAll(cleanupFixtures)

async function stage(rel: string, text: string): Promise<void> {
  await mkdir(join(repo, rel, '..'), { recursive: true })
  await writeFile(join(repo, rel), text, 'utf8')
  await plainGit(repo, ['add', rel])
}

async function commit(rel: string, text: string): Promise<void> {
  await stage(rel, text)
  await plainGit(repo, ['commit', '-m', `add ${rel}`])
}

describe('stagedChanges', () => {
  it('sees a staged add', async () => {
    await stage('notes/new.md', '# new\n')
    expect(await stagedChanges(repo)).toEqual({
      added: ['notes/new.md'],
      modified: [],
      renamed: [],
      deleted: [],
    })
  })

  it('sees a staged edit', async () => {
    await commit('a.md', '# a\n')
    await stage('a.md', '# a, edited\n')
    expect(await stagedChanges(repo)).toEqual({
      added: [],
      modified: ['a.md'],
      renamed: [],
      deleted: [],
    })
  })

  it('sees a rename as ONE renamed entry, not an add plus a delete', async () => {
    await commit('a.md', '# a\n')
    await plainGit(repo, ['mv', 'a.md', 'b.md'])
    expect(await stagedChanges(repo)).toEqual({
      added: [],
      modified: [],
      renamed: [{ from: 'a.md', to: 'b.md' }],
      deleted: [],
    })
  })

  it('sees a rename into a subdirectory', async () => {
    await commit('a.md', '# a\n')
    await mkdir(join(repo, 'sub'), { recursive: true })
    await plainGit(repo, ['mv', 'a.md', 'sub/b.md'])
    expect((await stagedChanges(repo)).renamed).toEqual([{ from: 'a.md', to: 'sub/b.md' }])
  })

  it('still calls a rename-with-edits a rename', async () => {
    const body = Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n')
    await commit('a.md', `${body}\n`)
    await plainGit(repo, ['mv', 'a.md', 'b.md'])
    await writeFile(join(repo, 'b.md'), `${body}\nand one more line\n`, 'utf8')
    await plainGit(repo, ['add', 'b.md'])

    const staged = await stagedChanges(repo)
    expect(staged.renamed).toEqual([{ from: 'a.md', to: 'b.md' }])
    expect(staged.added).toEqual([])
  })

  it('ignores an unstaged change', async () => {
    await commit('a.md', '# a\n')
    await writeFile(join(repo, 'a.md'), '# not added\n', 'utf8')
    await writeFile(join(repo, 'untracked.md'), '# nor this\n', 'utf8')
    expect(await stagedChanges(repo)).toEqual({
      added: [],
      modified: [],
      renamed: [],
      deleted: [],
    })
  })

  it('survives a path with spaces and non-ASCII', async () => {
    await stage('nøter/æøå note.md', '# hej\n')
    expect((await stagedChanges(repo)).added).toEqual(['nøter/æøå note.md'])
  })

  it('renames a path with spaces without mangling either end', async () => {
    await commit('gamle nøter/æøå.md', '# hej\n')
    await mkdir(join(repo, 'nye nøter'), { recursive: true })
    await plainGit(repo, ['mv', 'gamle nøter/æøå.md', 'nye nøter/æøå.md'])
    expect((await stagedChanges(repo)).renamed).toEqual([
      { from: 'gamle nøter/æøå.md', to: 'nye nøter/æøå.md' },
    ])
  })

  it('includes a binary file — the transforms filter, this does not', async () => {
    await mkdir(join(repo, 'assets'), { recursive: true })
    await writeFile(join(repo, 'assets/logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]))
    await plainGit(repo, ['add', 'assets/logo.png'])
    expect((await stagedChanges(repo)).added).toEqual(['assets/logo.png'])
  })

  it('leaves out a link that was added or repointed, and keeps a rename of one', async () => {
    await symlink('one', join(repo, 'link.md'))
    await symlink('kept', join(repo, 'old.md'))
    await plainGit(repo, ['add', '-A'])
    expect((await stagedChanges(repo)).added).toEqual([])
    await plainGit(repo, ['commit', '-m', 'links'])

    await rm(join(repo, 'link.md'))
    await symlink('two', join(repo, 'link.md'))
    await plainGit(repo, ['mv', 'old.md', 'new.md'])
    await plainGit(repo, ['add', '-A'])
    expect(await stagedChanges(repo)).toEqual({
      added: [],
      modified: [],
      renamed: [{ from: 'old.md', to: 'new.md', linked: true }],
      deleted: [],
    })
  })

  it('reports a deletion on its own list', async () => {
    await commit('a.md', '# a\n')
    await rm(join(repo, 'a.md'))
    await plainGit(repo, ['add', '-A'])
    expect(await stagedChanges(repo)).toEqual({
      added: [],
      modified: [],
      renamed: [],
      deleted: ['a.md'],
    })
  })

  it('reports nothing in a clean repo', async () => {
    expect(await stagedChanges(repo)).toEqual({
      added: [],
      modified: [],
      renamed: [],
      deleted: [],
    })
  })
})
