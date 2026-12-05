import { execFile } from 'node:child_process'
import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

const exec = promisify(execFile)
const roots: string[] = []
beforeEach(() => {
  vi.resetModules()
  vi.stubGlobal('process', {
    ...process,
    defaultApp: true,
    env: {
      ...process.env,
      HOLI_SNAPSHOT_PROFILE: '1',
      HOLI_DEMO_PROFILE: '/tmp/synthetic',
      HOLI_SNAPSHOT_CANDIDATE: '1',
    },
  })
})
afterEach(async () => {
  vi.unstubAllGlobals()
  delete (globalThis as Record<string, unknown>).__HOLI_SNAPSHOT_PROFILE__
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})
async function fixture(isPackaged = false, demoActivated = true) {
  const root = await mkdtemp(join(tmpdir(), 'holi-snapshot-candidate-'))
  roots.push(root)
  await exec('git', ['init', '-q', root])
  const { configureSnapshotProfile } = await import('../src/main/snapshot-profile')
  configureSnapshotProfile(isPackaged, demoActivated)
  const { scanVault } = await import('../src/main/vault/vault-store')
  const candidate = await import('../src/main/vault/snapshot-candidate')
  return { root, scanVault, ...candidate }
}

test('complete identical scans suppress only redundant deliveries; explicit and new lifetimes still deliver', async () => {
  const { root, scanVault, createSnapshotPublication } = await fixture()
  await writeFile(join(root, 'note.md'), '# Note\n')
  const publish = createSnapshotPublication(),
    runtime = {},
    recipient = {}
  let deliveries = 0
  const send = () => {
    deliveries++
  }
  expect(publish(runtime, recipient, await scanVault(root, []), false, send)).toBe(true)
  expect(publish(runtime, recipient, await scanVault(root, []), false, send)).toBe(false)
  expect(publish(runtime, recipient, await scanVault(root, []), true, send)).toBe(true)
  expect(publish({}, recipient, await scanVault(root, []), false, send)).toBe(true)
  expect(publish(runtime, {}, await scanVault(root, []), false, send)).toBe(true)
  expect(publish(runtime, null, await scanVault(root, []), false, send)).toBe(false)
  expect(publish(runtime, recipient, await scanVault(root, []), false, send)).toBe(true)
  expect(deliveries).toBe(5)
})

test.each([
  ['note.md', Buffer.from('old body'), Buffer.from('new body')],
  ['code.txt', Buffer.from('old body'), Buffer.from('new body')],
  ['image.bin', Buffer.from([0, 1, 2]), Buffer.from([0, 1, 3])],
  ['invalid.md', Buffer.from([255]), Buffer.from([254])],
])(
  'same-size restored-mtime byte changes to %s refresh and publish',
  async (path, before, after) => {
    const { root, scanVault, createSnapshotPublication } = await fixture()
    const file = join(root, path)
    await writeFile(file, before)
    await utimes(file, 946684800, 946684800)
    const initial = await scanVault(root, [])
    const publish = createSnapshotPublication(),
      runtime = {},
      recipient = {}
    expect(publish(runtime, recipient, initial, false, () => {})).toBe(true)
    await writeFile(file, after)
    await utimes(file, 946684800, 946684800)
    const changed = await scanVault(root, [])
    const metadata = (snapshot: typeof initial) =>
      [...snapshot.docs, ...snapshot.files].find((item) => item.path === path)!
    expect(metadata(changed).updatedAt).toBe(metadata(initial).updatedAt)
    expect(metadata(changed).contentVersion).not.toBe(metadata(initial).contentVersion)
    expect(publish(runtime, recipient, changed, false, () => {})).toBe(true)
    expect(publish(runtime, recipient, await scanVault(root, []), false, () => {})).toBe(false)
  },
)

test('raw claimed changes and changes to resolved metadata remain observable', async () => {
  const { root, scanVault, createSnapshotPublication } = await fixture()
  const path = join(root, 'task.md')
  await writeFile(path, 'old')
  const claims = [
    {
      plugin: 'test',
      match: (path: string) => path === 'task.md',
      parse: () => ({ path: 'task.md' }),
    },
  ]
  const publish = createSnapshotPublication(),
    runtime = {},
    recipient = {}
  const first = await scanVault(root, claims)
  publish(runtime, recipient, first, false, () => {})
  await writeFile(path, 'new')
  const second = await scanVault(root, claims)
  expect(second).toEqual(first)
  expect(publish(runtime, recipient, second, false, () => {})).toBe(true)
  const changedClaims = [
    { ...claims[0]!, parse: () => ({ path: 'task.md', label: 'changed metadata' }) },
  ]
  expect(publish(runtime, recipient, await scanVault(root, changedClaims), false, () => {})).toBe(
    true,
  )
})

test('missing or incomplete evidence never establishes a reusable baseline and recovery delivers', async () => {
  const { root, scanVault, createSnapshotPublication } = await fixture()
  const publish = createSnapshotPublication(),
    runtime = {},
    recipient = {}
  const missing = join(root, 'missing')
  expect(publish(runtime, recipient, await scanVault(missing, []), false, () => {})).toBe(true)
  expect(publish(runtime, recipient, await scanVault(missing, []), false, () => {})).toBe(true)
  expect(publish(runtime, recipient, await scanVault(root, []), false, () => {})).toBe(true)
  expect(publish(runtime, recipient, await scanVault(root, []), false, () => {})).toBe(false)
  const noEvidence = structuredClone(await scanVault(root, []))
  expect(publish(runtime, recipient, noEvidence, false, () => {})).toBe(true)
  expect(publish(runtime, recipient, noEvidence, false, () => {})).toBe(true)
})

test('a failed delivery cannot suppress the next attempt', async () => {
  const { root, scanVault, createSnapshotPublication } = await fixture()
  const publish = createSnapshotPublication(),
    runtime = {},
    recipient = {}
  const snapshot = await scanVault(root, [])
  publish(runtime, recipient, snapshot, false, () => {})
  expect(() =>
    publish(runtime, recipient, snapshot, true, () => {
      throw new Error('recipient closed')
    }),
  ).toThrow()
  expect(publish(runtime, recipient, snapshot, false, () => {})).toBe(true)
})

test('real vault refresh, selection and replacement lifetimes deliver their snapshots', async () => {
  const { root, createSnapshotPublication } = await fixture()
  const { makeClone, makeRemote, cleanupFixtures } = await import('./helpers/git-fixtures')
  const { VaultRegistry } = await import('../src/main/vault/registry')
  const { createVaultHost } = await import('../src/main/vault/active-vault')
  const registry = new VaultRegistry(join(root, 'registry.local.json'))
  for (const name of ['a', 'b']) {
    const path = await makeClone(await makeRemote(), 'candidate-' + name)
    await registry.add({ remote: 'test/' + name, path, name, lastOpenedAt: '2026-01-01T00:00:00Z' })
  }
  const publish = createSnapshotPublication(),
    recipient = {},
    delivered: string[] = []
  const host = createVaultHost({
    registry,
    claims: async () => [],
    onSyncState: () => {},
    timings: { healIntervalMs: 60000, pullIntervalMs: 60000 },
    onSnapshot: (remote, snapshot, force) => {
      const runtime = host.active()
      if (runtime?.remote === remote)
        publish(runtime, recipient, snapshot, force === true, () => {
          delivered.push(remote)
        })
    },
  })
  try {
    const first = await host.open('test/a')
    expect(delivered.at(-1)).toBe('test/a')
    let before = delivered.length
    await first.refresh()
    expect(delivered.length).toBeGreaterThan(before)
    before = delivered.length
    await host.open('test/a')
    expect(delivered.length).toBeGreaterThan(before)
    await host.open('test/b')
    expect(delivered.at(-1)).toBe('test/b')
    before = delivered.length
    await host.open('test/a')
    expect(delivered.length).toBeGreaterThan(before)
    expect(delivered.at(-1)).toBe('test/a')
    await host.close()
    before = delivered.length
    await host.open('test/a')
    expect(delivered.length).toBeGreaterThan(before)
  } finally {
    try {
      await host.closeAll()
    } finally {
      await cleanupFixtures()
    }
  }
})

test.each([
  ['profiling opt-out', false, true, '0'],
  ['packaged launch', true, true, '1'],
  ['unaccepted demo', false, false, '1'],
] as const)(
  '%s cannot enable candidate payloads even with defaultApp true',
  async (_, packaged, demoActivated, profileFlag) => {
    vi.stubGlobal('process', {
      ...process,
      defaultApp: true,
      env: { ...process.env, HOLI_SNAPSHOT_PROFILE: profileFlag },
    })
    const { root, scanVault, snapshotCandidateEnabled } = await fixture(packaged, demoActivated)
    await writeFile(join(root, 'note.md'), 'body')
    await writeFile(join(root, 'code.txt'), 'body')
    const snapshot = await scanVault(root, [])
    expect(snapshotCandidateEnabled()).toBe(false)
    expect(snapshot.docs[0]).not.toHaveProperty('contentVersion')
    expect(snapshot.files[0]).not.toHaveProperty('contentVersion')
  },
)
