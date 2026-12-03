import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'vitest'
import {
  createWorkingCopyCommitFixture,
  inspectWorkingCopyCommit,
  workingCopyFixtureGit,
} from './working-copy-commit-fixture.mjs'
import { runNativeCommit } from './native-commit-contract.mjs'

const binary = process.env.HOLI_NATIVE_HOST
const available = process.platform === 'darwin' && Boolean(binary)
const required = process.env.HOLI_NATIVE_CONTRACT_REQUIRED === '1'

test.skipIf(!available && !required)(
  'native commit publishes the selected branch and complete authorized working tree',
  async () => {
    assert.ok(available, 'Required native commit host is unavailable')
    const parent = await mkdtemp(join(tmpdir(), 'holi-native-commit-'))
    try {
      const fixture = await createWorkingCopyCommitFixture(parent, 'contract')
      const { root, branch, hookMarker } = fixture
      const git = (...args) => workingCopyFixtureGit(root, ...args)
      const before = await inspectWorkingCopyCommit(root)
      const metadata = {
        message: 'Save the complete tree\n\nNative host contract.\n',
        author: { name: 'Acceptance Actor', email: 'acceptance@example.invalid' },
      }
      const protectedPaths = ['folder/.ENV', 'private.local.md']
      const readProtected = () =>
        Promise.all(
          protectedPaths.map(async (relative) => {
            const path = join(root, relative)
            return { bytes: await readFile(path), mode: (await stat(path)).mode & 0o777 }
          }),
        )
      const protectedBefore = await readProtected()

      // Recovery selectors are declared but not implemented at this checkpoint.
      // This contract covers publication only, not recovery or process interruption.
      const result = await runNativeCommit(binary, fixture, metadata)
      const committed = await inspectWorkingCopyCommit(root)
      assert.equal(result.outcome, 'committed')
      assert.equal(result.branch, branch)
      assert.equal(result.commitOID, committed.commitOID)
      assert.equal(result.treeOID, committed.treeOID)
      assert.equal(result.parentOID, before.commitOID)
      assert.equal((await git('symbolic-ref', 'HEAD')).toString().trim(), `refs/heads/${branch}`)
      assert.equal(
        (await git('rev-parse', `refs/heads/${branch}`)).toString().trim(),
        committed.commitOID,
      )
      assert.equal((await git('write-tree')).toString().trim(), committed.treeOID)
      const { name, email } = metadata.author
      assert.equal(
        committed.details,
        [before.commitOID, name, email, name, email, metadata.message].join('\n'),
      )
      const entries = committed.entries
        .split('\0')
        .filter(Boolean)
        .map((entry) => {
          const [descriptor, path] = entry.split('\t')
          return [path, descriptor.split(' ')[0]]
        })
      assert.deepEqual(Object.fromEntries(entries), {
        'folder/nested.md': '100644',
        'image.bin': '100755',
        'keep.md': '100644',
        'note.md': '100644',
      })
      assert.equal((await git('show', 'HEAD:note.md')).toString(), 'after\n')
      assert.equal((await git('show', 'HEAD:folder/nested.md')).toString(), 'nested\n')
      assert.deepEqual(await git('show', 'HEAD:image.bin'), Buffer.from([0, 255, 17, 128]))
      assert.deepEqual(
        await git('show', 'HEAD:keep.md'),
        await git('show', `${before.commitOID}:keep.md`),
      )
      assert.deepEqual(await readProtected(), protectedBefore)
      await assert.rejects(stat(hookMarker), { code: 'ENOENT' })

      const unchanged = await runNativeCommit(binary, fixture, metadata)
      assert.equal(unchanged.outcome, 'unchanged')
      assert.equal(unchanged.treeOID, committed.treeOID)
      assert.equal((await git('rev-parse', 'HEAD')).toString().trim(), committed.commitOID)
    } finally {
      await rm(parent, { recursive: true, force: true })
    }
  },
)
