import assert from 'node:assert/strict'
import { test } from 'vitest'
import {
  createWorkingCopyCommitFixture,
  inspectWorkingCopyCommit,
} from '../scripts/working-copy-commit-fixture.mjs'
import { execFileSync } from 'node:child_process'
import { runNativeCommit } from './native-commit-contract.mjs'

const binary = process.env.HOLI_NATIVE_HOST
const enabled = process.platform === 'darwin' && Boolean(binary)

test('native commit publishes the selected branch and complete working tree', async () => {
  if (process.env.HOLI_NATIVE_CONTRACT_REQUIRED === '1') assert.ok(enabled && binary)
  if (!enabled) return
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const parent = await mkdtemp(`${tmpdir()}/holi-native-commit-`)
  try {
    const fixture = await createWorkingCopyCommitFixture(parent, 'contract')
    const before = await import('node:child_process').then(({ execFileSync }) =>
      execFileSync('git', ['-C', fixture.root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    )
    const metadata = {
      message: 'native acceptance commit',
      author: { name: 'Acceptance', email: 'acceptance@example.invalid' },
    }
    // This API version exposes recovery through the next commit invocation; it has no
    // separate recoverCommit selector. Killing at the native barrier must therefore
    // leave the repository recoverable by calling commitWorkingCopy again.
    const interrupted = await import('node:child_process').then(({ spawnSync }) =>
      spawnSync(
        binary,
        [
          'commit-working-copy',
          fixture.root,
          fixture.remote,
          fixture.branch,
          JSON.stringify(metadata),
        ],
        {
          env: { ...process.env, HOLI_COMMIT_KILL_AT: 'before-publication' },
          encoding: 'utf8',
          timeout: 15000,
        },
      ),
    )
    assert.equal(interrupted.signal, 'SIGKILL', `${interrupted.stdout}\n${interrupted.stderr}`)
    assert.match(interrupted.stdout, /before-publication/)
    const result = runNativeCommit(binary, fixture.root, metadata)
    const committed = await inspectWorkingCopyCommit(fixture.root)
    assert.equal(result.outcome, 'committed')
    assert.equal(committed.commitOID, result.commitOID)
    assert.equal(result.parentOID, before)
    assert.equal(committed.details.split('\n')[0], before)
    assert.match(committed.entries, /note\.md/)
    assert.match(committed.entries, /folder\/nested\.md/)
    const records = committed.entries.split('\0').filter(Boolean)
    assert.equal(records.length, 4)
    assert.ok(records.some((entry) => entry.includes('note.md')))
    assert.ok(records.some((entry) => entry.includes('folder/nested.md')))
    assert.ok(
      records.some((entry) => entry.startsWith('100755 blob ') && entry.includes('image.bin')),
    )
    assert.ok(records.some((entry) => entry.includes('keep.md')))
    assert.ok(records.every((entry) => !entry.includes('.env') && !entry.includes('.local.md')))
    assert.equal(
      execFileSync('git', ['-C', fixture.root, 'show', `${result.commitOID}:keep.md`], {
        encoding: 'utf8',
      }),
      'protected bytes\n',
    )
    assert.equal(
      await import('node:fs/promises').then(({ access }) =>
        access(fixture.hookMarker).then(
          () => true,
          () => false,
        ),
      ),
      false,
    )
    assert.equal(
      execFileSync('git', ['-C', fixture.root, 'show', `${result.commitOID}:image.bin`]).toString(
        'hex',
      ),
      '00ff1180',
    )
    assert.equal(
      execFileSync('git', ['-C', fixture.root, 'rev-parse', 'HEAD']).toString().trim(),
      result.commitOID,
    )
    assert.equal(
      execFileSync('git', ['-C', fixture.root, 'rev-parse', 'HEAD^']).toString().trim(),
      before,
    )
    const unchanged = runNativeCommit(binary, fixture.root, metadata)
    assert.equal(unchanged.outcome, 'unchanged')
    assert.equal(
      execFileSync('git', ['-C', fixture.root, 'rev-parse', 'HEAD']).toString().trim(),
      result.commitOID,
    )
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})
