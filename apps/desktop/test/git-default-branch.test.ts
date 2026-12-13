import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { cleanupFixtures, makeClone, makeRemote, plainGit } from './helpers/git-fixtures'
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
