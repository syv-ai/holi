import { mkdtemp, rm, mkdir, writeFile, realpath, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createVaultStorage } from '../app/vault-storage'
import {
  commitWorkingCopy,
  createManagedWorkingCopy,
  createWorkingCopy,
  type NativeCommitPublication,
  type NativeWorkingCopy,
  type ManagedWorkingCopyNative,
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
    mergeStatus: async () => null,
    recoveryPending: async () => false,
    status: async () => [],
    ...overrides,
  }
  return { ...value, commitWorkingCopy: commit }
}

describe('public working-copy commit', () => {
  it('pins identity across recovery and validates the managed commit receipt offline', async () => {
    const { root, files } = await fixture()
    const phases: string[] = []
    let committed = 0
    let malformed = false
    const managed = {
      canonicalRoot: async (path: string) => realpath(path),
      mergeStatus: async () => null,
      binding: async () => ({ remote: vault.remote, branch: vault.branch, nativeId: 'native-1' }),
      reopen: async () => ({ remote: vault.remote, branch: vault.branch, nativeId: 'native-1' }),
      recover: async (_path: string, expected: { nativeId?: string }) => {
        phases.push(`recover:${expected.nativeId}`)
      },
      commit: async (_path: string, identity: { nativeId: string }, request: typeof metadata) => {
        expect(identity.nativeId).toBe('native-1')
        expect(request.message).toBe('portable commit')
        committed++
        return {
          outcome: 'committed' as const,
          treeOID: 'a'.repeat(40),
          parentOID: 'b'.repeat(40),
          branch: malformed ? 'other' : 'main',
          commitOID: 'c'.repeat(40),
        }
      },
    } as unknown as ManagedWorkingCopyNative
    const copy = createManagedWorkingCopy(managed, { ...vault, root })
    const changed = { ...metadata, author: { ...metadata.author } }
    const operation = copy.commitLocal(changed)
    changed.message = 'mutated'
    await expect(operation).resolves.toMatchObject({ outcome: 'committed' })
    expect(phases).toEqual(['recover:native-1'])
    expect(committed).toBe(1)
    malformed = true
    await expect(copy.commitLocal(metadata)).rejects.toMatchObject({
      refusal: { code: 'rejected' },
    })
    expect(committed).toBe(2)
    void files
  })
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
  })

  it('refuses NUL messages, invalid actors and mixed object-id widths', async () => {
    const { root, files } = await fixture()
    const adapter = native(async () => ({
      outcome: 'committed',
      treeOID: 'a'.repeat(40),
      parentOID: 'b'.repeat(40),
      branch: 'main',
      commitOID: 'c'.repeat(64),
    }))
    await expect(commitWorkingCopy(files, adapter, { ...vault, root }, metadata)).rejects.toThrow()
    const unchanged = native(async () => ({
      outcome: 'unchanged',
      treeOID: 'a'.repeat(40),
      parentOID: 'b'.repeat(40),
      branch: 'main',
    }))
    for (const invalid of [
      { ...metadata, message: 'Save\0note' },
      { ...metadata, author: { ...metadata.author, name: 'Author <someone>' } },
      { ...metadata, author: { ...metadata.author, email: 'forged\nactor' } },
    ]) {
      await expect(
        commitWorkingCopy(files, unchanged, { ...vault, root }, invalid),
      ).rejects.toThrow()
    }
  })

  it('holds canonical aliases across storage recovery, save and move until commit, while independent roots proceed', async () => {
    const { root, files } = await fixture()
    const independent = await fixture()
    const alias = join(independent.root, 'alias')
    await symlink(root, alias, 'dir')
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
    let statusCanonicalized!: () => void
    const canonicalized = new Promise<void>((resolve) => (statusCanonicalized = resolve))
    const status = createWorkingCopy(
      {
        ...adapter,
        async canonicalRoot(input) {
          const canonical = await realpath(input)
          statusCanonicalized()
          return canonical
        },
      },
      { ...vault, root: alias },
    )
    let statusDone = false
    const read = status.status().then(() => {
      statusDone = true
    })
    const mutation = storage.create('other.md', new TextEncoder().encode('other'))
    try {
      await canonicalized
      await expect(independent.storage.list()).resolves.toEqual(['note.md'])
      expect(statusDone).toBe(false)
    } finally {
      release()
      await Promise.all([pending, read, mutation])
    }
    await expect(storage.list()).resolves.toEqual(['other.md', 'renamed.md'])
  })

  it('does not publish after recovery fails and releases the root lock', async () => {
    const { root, files } = await fixture()
    const failing = {
      ...files,
      async recoverGit() {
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
