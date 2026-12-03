import { mkdtemp, rm, mkdir, writeFile, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createVaultStorage } from '../app/vault-storage'
import {
  commitWorkingCopy,
  type NativeCommitPublication,
  type NativeWorkingCopy,
} from '../app/working-copy'
import { createNodeFiles } from './native-files-node'

const roots: string[] = []
const vault = { root: '', remote: 'holi/vault', branch: 'main' }
const metadata = {
  message: 'portable commit',
  author: { name: 'Test', email: 'test@example.invalid' },
}
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'holi-public-commit-'))
  roots.push(root)
  const canonical = await realpath(root)
  await mkdir(join(root, '.git'))
  await writeFile(join(root, 'note.md'), 'before')
  const files = createNodeFiles()
  return {
    root: canonical,
    files,
    storage: createVaultStorage(files, { ...vault, root: canonical }),
  }
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

function native(
  commit: NativeCommitPublication['commitWorkingCopy'],
  overrides: Partial<NativeWorkingCopy> = {},
) {
  const value: NativeWorkingCopy = {
    canonicalRoot: async (root) => realpath(root),
    identity: async () => ({ remotes: ['holi/vault'], branch: 'main', attached: true }),
    candidates: async () => [],
    authorize: async () => true,
    recoveryPending: async () => false,
    status: async () => [],
    ...overrides,
  }
  return { ...value, commitWorkingCopy: commit }
}

describe('public working-copy commit', () => {
  it('uses the production path policy and refuses unsafe metadata or protected files', async () => {
    const { root, files } = await fixture()
    let policy!: (path: string) => number
    let calls = 0
    const adapter = native(async (_root, _remote, _branch, receivedPolicy) => {
      calls++
      policy = receivedPolicy
      return {
        outcome: 'unchanged',
        treeOID: 'a'.repeat(40),
        parentOID: 'b'.repeat(40),
        branch: 'main',
      }
    })
    const scopedVault = { ...vault, root }
    await expect(
      commitWorkingCopy(files, adapter, scopedVault, { ...metadata, message: ' ' }),
    ).rejects.toThrow()
    await expect(commitWorkingCopy(files, adapter, scopedVault, metadata)).resolves.toMatchObject({
      outcome: 'unchanged',
    })
    expect(policy('.env')).toBe(0)
    expect(policy('private.local.md')).toBe(0)
    expect(policy('note.md')).toBe(1)
    expect(calls).toBe(1)
    const malformed = native(async () => ({
      outcome: 'committed',
      treeOID: 'bad',
      parentOID: 'b'.repeat(40),
      branch: 'main',
      commitOID: 'c'.repeat(40),
    }))
    await expect(commitWorkingCopy(files, malformed, scopedVault, metadata)).rejects.toThrow()
  })

  it('holds canonical aliases across storage recovery, save and move until commit, while independent roots proceed', async () => {
    const { root, files } = await fixture()
    const alias = `${root}/../${root.split('/').at(-1)}`
    const storage = createVaultStorage(files, { remote: vault.remote, root: alias })
    const initial = await storage.read('note.md')
    await storage.save('note.md', new TextEncoder().encode('saved'), initial.revision)
    const saved = await storage.read('note.md')
    await storage.move('note.md', 'renamed.md', saved.revision)
    let release!: () => void
    let entered!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const started = new Promise<void>((resolve) => (entered = resolve))
    const adapter = native(async () => {
      entered()
      await gate
      return {
        outcome: 'unchanged',
        treeOID: 'a'.repeat(40),
        parentOID: 'b'.repeat(40),
        branch: 'main',
      }
    })
    const pending = commitWorkingCopy(files, adapter, { ...vault, root }, metadata)
    await started
    const independent = join(root, '..', 'independent')
    await mkdir(independent)
    await expect(
      createVaultStorage(files, { remote: vault.remote, root: independent }).list(),
    ).resolves.toEqual([])
    let mutationDone = false
    const mutation = storage.create('other.md', new TextEncoder().encode('other')).then(() => {
      mutationDone = true
    })
    await Promise.resolve()
    expect(mutationDone).toBe(false)
    release()
    await pending
    await mutation
    expect(mutationDone).toBe(true)
  })

  it('does not publish after recovery fails and releases the root lock', async () => {
    const { root, files } = await fixture()
    const failing = {
      ...files,
      async recoverIntegration() {
        throw new Error('recovery failed')
      },
    }
    let commits = 0
    const adapter = native(async () => {
      commits++
      return {
        outcome: 'unchanged',
        treeOID: 'a'.repeat(40),
        parentOID: 'b'.repeat(40),
        branch: 'main',
      }
    })
    await expect(commitWorkingCopy(failing, adapter, { ...vault, root }, metadata)).rejects.toThrow(
      'recovery failed',
    )
    await expect(
      commitWorkingCopy(files, adapter, { ...vault, root }, metadata),
    ).resolves.toMatchObject({ outcome: 'unchanged' })
    expect(commits).toBe(1)
  })
})
