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
import {
  probeNativeCommitRecovery,
  runNativeCommit,
  runNativeRecovery,
} from './native-commit-contract.mjs'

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

      const invocation = await runNativeCommit(binary, fixture, metadata)
      assert.equal(invocation.code, 0, invocation.stderr)
      const result = invocation.stdout.at(-1)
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

      const unchangedInvocation = await runNativeCommit(binary, fixture, metadata)
      assert.equal(unchangedInvocation.code, 0, unchangedInvocation.stderr)
      const unchanged = unchangedInvocation.stdout.at(-1)
      assert.equal(unchanged.outcome, 'unchanged')
      assert.equal(unchanged.treeOID, committed.treeOID)
      assert.equal((await git('rev-parse', 'HEAD')).toString().trim(), committed.commitOID)
    } finally {
      await rm(parent, { recursive: true, force: true })
    }
  },
)

test
  .skipIf(!available && !required)
  .each([
    'commit-prepared',
    'commit-journal',
    'commit-index-locked',
    'commit-ref-locked',
    'commit-ref-published',
    'commit-index-published',
    'commit-cleanup',
  ])('cold recovery completes safely after interruption at %s', async (phase) => {
  assert.ok(available, 'Required native commit host is unavailable')
  const parent = await mkdtemp(join(tmpdir(), 'holi-native-commit-interrupt-'))
  try {
    const fixture = await createWorkingCopyCommitFixture(parent, phase)
    const before = await inspectWorkingCopyCommit(fixture.root)
    const metadata = {
      message: `Interrupted at ${phase}`,
      author: { name: 'Acceptance Actor', email: 'acceptance@example.invalid' },
    }
    const interrupted = await runNativeCommit(binary, fixture, metadata, {
      checkpoint: { mode: 'interrupt', phase },
    })
    assert.equal(interrupted.code, 86, interrupted.stderr)
    assert.equal(interrupted.stdout.at(-1)?.checkpoint, phase)
    const pending = await probeNativeCommitRecovery(binary, fixture.root)
    assert.equal(pending.code, 0, pending.stderr)
    assert.equal(typeof pending.stdout.at(-1)?.pending, 'boolean')
    const interruptedState = await inspectWorkingCopyCommit(fixture.root)
    if (['commit-ref-published', 'commit-index-published', 'commit-cleanup'].includes(phase))
      assert.notEqual(interruptedState.commitOID, before.commitOID)
    const recovered = await runNativeRecovery(binary, fixture.root)
    assert.equal(recovered.code, 0, recovered.stderr)
    assert.equal(recovered.stdout.at(-1)?.recovered, true)
    const afterRecovery = await inspectWorkingCopyCommit(fixture.root)
    if (interruptedState.commitOID !== before.commitOID)
      assert.equal(afterRecovery.commitOID, interruptedState.commitOID)
    const retry = await runNativeCommit(binary, fixture, metadata)
    assert.equal(retry.code, 0, retry.stderr)
    const result = retry.stdout.at(-1)
    const after = await inspectWorkingCopyCommit(fixture.root)
    if (afterRecovery.commitOID === before.commitOID) {
      // Recovery may abandon a transaction that never published its branch.
      assert.equal(result.outcome, 'committed')
    } else {
      assert.equal(result.outcome, 'unchanged')
      assert.equal(after.commitOID, afterRecovery.commitOID)
    }
    assert.notEqual(after.commitOID, before.commitOID)
    assert.equal(after.details.split('\n')[0], before.commitOID)
    assert.equal(
      (await workingCopyFixtureGit(fixture.root, 'write-tree')).toString().trim(),
      after.treeOID,
    )
    const finalPending = await probeNativeCommitRecovery(binary, fixture.root)
    assert.equal(finalPending.code, 0, finalPending.stderr)
    assert.equal(finalPending.stdout.at(-1)?.pending, false)
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})
