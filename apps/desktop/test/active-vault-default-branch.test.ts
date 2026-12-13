import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { createVaultHost } from '../src/main/vault/active-vault'
import { VaultRegistry } from '../src/main/vault/registry'
import { cleanupFixtures, makeClone, makeRemote, plainGit, tmp } from './helpers/git-fixtures'

const hosts: ReturnType<typeof createVaultHost>[] = []
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.closeAll().catch(() => {})
  await cleanupFixtures()
})

async function setup(prepareClone: (root: string) => Promise<void> = async () => {}) {
  const base = await tmp('holi-host-admission-')
  const remotePath = await makeRemote()
  const clone = await makeClone(remotePath)
  const registry = new VaultRegistry(join(base, 'vaults.json'))
  const host = createVaultHost({
    registry,
    claims: async () => [],
    onSnapshot: () => {},
    onSyncState: () => {},
    resolveDefaultBranch: async () => 'main',
    prepareClone: () => prepareClone(clone),
    timings: { pullIntervalMs: 60_000, healIntervalMs: 60_000 },
  })
  hosts.push(host)
  return { base, clone, registry, host, remotePath }
}

it('acquires an unregistered clone before registry lookup and applies common seeding once', async () => {
  let commonSeeds = 0
  const { clone, registry, host } = await setup(async (root) => {
    commonSeeds++
    await writeFile(join(root, '.holi', 'common-seed'), 'yes\n')
  })
  const vault = await host.open('owner/repo', async (coldStart) => {
    expect(coldStart).toBe(true)
    await registry.add({ remote: 'owner/repo', path: clone, name: 'repo', lastOpenedAt: '' })
  })
  expect(vault.root).toBe(clone)
  expect(commonSeeds).toBe(1)
  expect(await readFile(join(clone, '.holi', 'common-seed'), 'utf8')).toBe('yes\n')
  await host.closeAll()
})

it('keeps an off-default checkout and its files untouched through admission', async () => {
  const { clone, registry, host } = await setup()
  await plainGit(clone, ['switch', '-c', 'feature'])
  await writeFile(join(clone, 'work.md'), 'local work\n')
  await registry.add({ remote: 'owner/repo', path: clone, name: 'repo', lastOpenedAt: '' })
  const head = await plainGit(clone, ['rev-parse', 'HEAD'])
  const refs = await plainGit(clone, ['show-ref', '--heads'])
  let seeds = 0
  const prepareClone = async () => {
    seeds++
    await writeFile(join(clone, '.holi', 'seeded'), 'yes\n')
  }
  const guardedHost = createVaultHost({
    registry,
    claims: async () => [],
    onSnapshot: () => {},
    onSyncState: () => {},
    prepareClone,
    resolveDefaultBranch: async () => 'main',
    timings: { pullIntervalMs: 60_000, healIntervalMs: 60_000 },
  })
  hosts.push(guardedHost)
  await guardedHost.open('owner/repo', async () => {})
  expect(seeds).toBe(0)
  expect(await readFile(join(clone, 'work.md'), 'utf8')).toBe('local work\n')
  await expect(readFile(join(clone, '.holi', 'seeded'), 'utf8')).rejects.toMatchObject({
    code: 'ENOENT',
  })
  expect(await plainGit(clone, ['rev-parse', 'HEAD'])).toBe(head)
  expect(await plainGit(clone, ['show-ref', '--heads'])).toBe(refs)
})

it('shares admission across withRuntime and rejects a branch changed after preparation', async () => {
  const { clone, registry, host } = await setup()
  let acquired = 0
  const operation = await host.withRuntime(
    'owner/repo',
    async () => {
      acquired++
      await registry.add({ remote: 'owner/repo', path: clone, name: 'repo', lastOpenedAt: '' })
    },
    async (vault) => vault,
  )
  expect(operation.root).toBe(clone)
  expect(acquired).toBe(1)
  await plainGit(clone, ['switch', '-c', 'external-feature'])
  await writeFile(join(clone, 'later.md'), 'not committed\n')
  expect(await operation.commitNow()).toBeNull()
  expect(await readFile(join(clone, 'later.md'), 'utf8')).toBe('not committed\n')
})
