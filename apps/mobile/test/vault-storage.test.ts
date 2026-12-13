import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { runVaultStorageCheck } from '../app/vault-storage-check'
import { createVaultStorage } from '../app/vault-storage'
import { createNodeFiles, nodeFiles } from './native-files-node'
import { captureStorageEvidence } from '../scripts/storage-evidence.mjs'

const runId = randomUUID()
const suiteRoot = `/tmp/holi-588-suite-${runId}`
const evidenceRoot = `/tmp/holi-588-suite-evidence-${runId}`
const roots: string[] = []
async function root() {
  await mkdir(suiteRoot, { recursive: true })
  await mkdir(evidenceRoot, { recursive: true })
  const path = await mkdtemp(join(suiteRoot, 'root-'))
  roots.push(path)
  return path
}
afterEach(async ({ task }) => {
  if (task.result?.state === 'fail')
    await captureStorageEvidence([...roots], join(evidenceRoot, `failed-${Date.now()}.json`))
  await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true })))
  await rm(suiteRoot, { recursive: true, force: true })
})

describe('vault storage with real directories', () => {
  it('runs the shared adversarial scenario on real roots and retains its evidence', async () => {
    const a = await root()
    const b = await root()
    const outside = await root()
    await writeFile(join(outside, 'note.md'), 'outside')
    await symlink(outside, join(a, 'linked'))
    await symlink(join(outside, 'note.md'), join(a, 'leaf-link.md'))
    await symlink(join(outside, 'missing.md'), join(a, 'dangling-link.md'))
    const result = await runVaultStorageCheck(nodeFiles, a, b, (phase) =>
      createNodeFiles(async (at) => {
        if (at === phase) throw new Error(`injected ${phase}`)
      }),
    )
    await writeFile(join(evidenceRoot, 'node-storage.json'), JSON.stringify(result, null, 2))
    expect(result).toMatchObject({ passed: 1, failed: 0, exactBytes: true, staleRejected: true })
    expect(await readFile(join(outside, 'note.md'), 'utf8')).toBe('outside')
  })

  it('keeps durable bytes intact at each real staging failure checkpoint', async () => {
    for (const phase of [
      'stage-open',
      'stage-write',
      'stage-sync',
      'stage-close',
      'publish',
    ] as const) {
      const base = await root()
      const setup = createVaultStorage(nodeFiles, { remote: 'holi/failure-setup', root: base })
      const prior = new TextEncoder().encode('durable previous bytes')
      const document = await setup.create('note.md', prior)
      const failing = createVaultStorage(
        createNodeFiles(async (at) => {
          if (at === phase) throw new Error(`injected ${phase}`)
        }),
        { remote: 'holi/failure-injection', root: base },
      )
      await expect(
        failing.save('note.md', new TextEncoder().encode('partial replacement'), document.revision),
      ).rejects.toThrow()
      expect([...(await setup.read('note.md')).bytes]).toEqual([...prior])
      expect(
        (await readdir(base)).filter((name) => name.startsWith('.holi-storage-stage-')),
      ).toEqual([])
    }
  })

  it('rejects traversal, case aliases, links and file/directory collisions', async () => {
    const base = await root()
    const outside = await root()
    const store = createVaultStorage(nodeFiles, { remote: 'holi/base', root: base })
    await store.create('Name.md', new TextEncoder().encode('safe'))
    await writeFile(join(outside, 'escape.md'), 'outside')
    await symlink(outside, join(base, 'linked'))
    await expect(store.read('../escape.md')).rejects.toThrow()
    await expect(store.read('missing/child.md')).rejects.toThrow()
    expect(await readdir(base)).not.toContain('missing')
    await expect(store.read('name.md')).rejects.toThrow()
    await expect(store.read('linked/escape.md')).rejects.toThrow()
    await expect(store.create('Name.md/child', new Uint8Array())).rejects.toThrow()
    expect(await readFile(join(outside, 'escape.md'), 'utf8')).toBe('outside')
  })

  it('creates only beneath existing parents when requested and preserves collisions', async () => {
    const base = await root()
    const existing = join(base, 'existing')
    await mkdir(existing)
    const store = createVaultStorage(
      nodeFiles,
      { remote: 'holi/existing-parents', root: base },
      { createParents: false },
    )
    await store.create('root.md', new TextEncoder().encode('root note'))
    await store.create('existing/note.md', new TextEncoder().encode('created'))
    expect(await readFile(join(existing, 'note.md'), 'utf8')).toBe('created')
    await symlink(existing, join(base, 'linked'))
    for (const path of ['linked/no.md', 'Existing/no.md', 'root.md/no.md', 'existing/note.md'])
      await expect(store.create(path, new Uint8Array())).rejects.toThrow()
    expect(await readFile(join(existing, 'note.md'), 'utf8')).toBe('created')
    await expect(store.create('missing/note.md', new TextEncoder().encode('no'))).rejects.toThrow()
    expect(await readdir(base)).not.toContain('missing')
    const racingStore = createVaultStorage(
      createNodeFiles(async (phase) => {
        if (phase === 'publish') await writeFile(join(existing, 'racing.md'), 'another writer')
      }),
      { remote: 'holi/create-race', root: base },
      { createParents: false },
    )
    await expect(
      racingStore.create('existing/racing.md', new TextEncoder().encode('overwrite')),
    ).rejects.toThrow()
    expect(await readFile(join(existing, 'racing.md'), 'utf8')).toBe('another writer')
  })

  it('does not recreate a parent removed while a creation is staged', async () => {
    const base = await root()
    const parent = join(base, 'selected')
    await mkdir(parent)
    const store = createVaultStorage(
      createNodeFiles(async (phase) => {
        if (phase === 'publish') await rm(parent, { recursive: true })
      }),
      { remote: 'holi/removed-parent', root: base },
      { createParents: false },
    )
    await expect(store.create('selected/note.md', new Uint8Array([1]))).rejects.toThrow()
    expect(await readdir(base)).not.toContain('selected')
  })

  it('keeps local documents readable and writable while hiding them from listing', async () => {
    const base = await root()
    const store = createVaultStorage(nodeFiles, { remote: 'holi/local', root: base })
    const created = await store.create('private.local.md', new TextEncoder().encode('local'))
    expect(await store.list()).not.toContain('private.local.md')
    expect((await store.read('private.local.md')).revision).toBe(created.revision)
    const saved = await store.save(
      'private.local.md',
      new TextEncoder().encode('updated local'),
      created.revision,
    )
    expect(new TextDecoder().decode(saved.bytes)).toBe('updated local')
    await expect(store.move('private.local.md', 'public.md', saved.revision)).rejects.toThrow()
    await expect(store.move('public.md', 'private.local.md', saved.revision)).rejects.toThrow()
  })

  it('preserves file identity for identical saves while rejecting stale revisions', async () => {
    const base = await root()
    const store = createVaultStorage(nodeFiles, { remote: 'holi/identity', root: base })
    const bytes = new TextEncoder().encode('unchanged')
    const created = await store.create('note.md', bytes)
    const before = await stat(join(base, 'note.md'))
    const saved = await store.save('note.md', bytes, created.revision)
    const after = await stat(join(base, 'note.md'))
    expect(saved.revision).toBe(created.revision)
    expect(after.ino).toBe(before.ino)
    await writeFile(join(base, 'note.md'), 'external change')
    await expect(store.save('note.md', bytes, created.revision)).rejects.toThrow(
      'Stale document revision',
    )
  })

  it('does not publish local, secret, ignored or internal artifacts', async () => {
    const base = await root()
    const store = createVaultStorage(nodeFiles, { remote: 'holi/filtered', root: base })
    await mkdir(join(base, '.git'))
    await writeFile(join(base, '.git', 'hidden.md'), 'x')
    await writeFile(join(base, 'private.local.md'), 'x')
    await writeFile(join(base, '.env'), 'x')
    await writeFile(join(base, '.holi-storage-owned.tmp'), 'x')
    expect(await store.list()).toEqual([])
    await expect(store.read('.env')).rejects.toThrow()
  })
})
