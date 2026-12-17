import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'vitest'
import {
  assertCommitFixtureImage,
  createWorkingCopyCommitFixture,
  inspectWorkingCopyCommit,
  prepareCommitFixtureRefusal,
  snapshotCommitFixture,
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
  'native commit strips tracked protected paths from the managed checkout tree and index',
  async () => {
    assert.ok(available, 'Required native commit host is unavailable')
    const parent = await mkdtemp(join(tmpdir(), 'holi-native-commit-'))
    try {
      const fixture = await createWorkingCopyCommitFixture(parent, 'contract', {
        full: true,
        managed: true,
      })
      const { root, base, branch } = fixture
      const before = await inspectWorkingCopyCommit(root)
      assert.equal(before.commitOID, base)
      const metadata = {
        message: 'Save the complete tree\n\nNative host contract.\n',
        author: { name: 'Acceptance Actor', email: 'acceptance@example.invalid' },
      }
      const workingBefore = await snapshotCommitFixture(root, workOnly)
      const managed = JSON.parse(await readFile(join(root, '.git/holi-managed.json'), 'utf8'))
      const invocation = await runNativeCommit(binary, fixture, metadata, {
        expectedNativeId: managed.nativeId,
      })
      assert.equal(invocation.code, 0, invocation.stderr)
      const committed = await assertCommitFixtureImage(fixture, metadata)
      assert.deepEqual(invocation.stdout.at(-1), {
        outcome: 'committed',
        branch,
        parentOID: base,
        ...committed,
      })
      assert.deepEqual(await snapshotCommitFixture(root, workOnly), workingBefore)
      const checkout = await snapshotCommitFixture(root)
      const unchanged = await runNativeCommit(binary, fixture, metadata, {
        expectedNativeId: managed.nativeId,
      })
      assert.equal(unchanged.code, 0, unchanged.stderr)
      assert.deepEqual(unchanged.stdout.at(-1), {
        outcome: 'unchanged',
        branch,
        parentOID: committed.commitOID,
        treeOID: committed.treeOID,
      })
      assert.deepEqual(await snapshotCommitFixture(root), checkout)
      const stale = await runNativeCommit(binary, fixture, metadata, {
        expectedNativeId: 'stale-native-identity',
      })
      assert.equal(stale.code, 1, stale.stderr)
      assert.deepEqual(await snapshotCommitFixture(root), checkout)
    } finally {
      await rm(parent, { recursive: true, force: true })
    }
  },
)

test.skipIf(!available && !required)(
  'configured native commits preserve the exact remote endpoint and refuse mismatches',
  async () => {
    assert.ok(available, 'Required native commit host is unavailable')
    const parent = await mkdtemp(join(tmpdir(), 'holi-native-configured-commit-'))
    try {
      const fixture = await createWorkingCopyCommitFixture(parent, 'configured', { managed: true })
      const endpoint = 'https://127.0.0.1:7443/fixture/vault.git'
      await workingCopyFixtureGit(fixture.root, 'remote', 'set-url', 'origin', endpoint)
      const identityPath = join(fixture.root, '.git/holi-managed.json')
      const identity = JSON.parse(await readFile(identityPath, 'utf8'))
      await writeFile(identityPath, JSON.stringify({ ...identity, endpoint }))
      const before = await snapshotCommitFixture(fixture.root)
      const metadata = {
        message: 'Configured offline checkpoint',
        author: { name: 'Ada', email: 'ada@example.invalid' },
      }
      for (const refusedEndpoint of [
        undefined,
        'https://127.0.0.1:7444/fixture/vault.git',
        'https://127.0.0.1:7443/other/vault.git',
        'https://example.invalid/fixture/vault.git',
      ]) {
        const refusal = await runNativeCommit(binary, fixture, metadata, {
          endpoint: refusedEndpoint,
          expectedNativeId: identity.nativeId,
        })
        assert.equal(refusal.code, 1, refusal.stderr)
        assert.deepEqual(await snapshotCommitFixture(fixture.root), before)
      }
      const invocation = await runNativeCommit(binary, fixture, metadata, {
        endpoint,
        expectedNativeId: identity.nativeId,
      })
      assert.equal(invocation.code, 0, invocation.stderr)
      assert.equal(invocation.stdout.at(-1)?.outcome, 'committed')
      await assertCommitFixtureImage(fixture, metadata)
      assert.equal(
        (await workingCopyFixtureGit(fixture.root, 'remote', 'get-url', 'origin'))
          .toString()
          .trim(),
        endpoint,
      )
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
    const recovered = await runNativeRecovery(binary, fixture)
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

const regression = test.skipIf(!available && !required)
const actor = { name: 'Acceptance Actor', email: 'acceptance@example.invalid' }
const hostMetadata = { message: 'Save the offline checkout\n', author: actor }
const workOnly = (path) => path === '.git' || path.startsWith('.git/')

regression('refuses a managed commit when the checkout has no native identity', async () => {
  assert.ok(available, 'Required native commit host is unavailable')
  const parent = await mkdtemp(join(tmpdir(), 'holi-commit-missing-identity-'))
  try {
    const fixture = await createWorkingCopyCommitFixture(parent, 'missing-identity')
    const before = await snapshotCommitFixture(fixture.root)
    const result = await runNativeCommit(binary, fixture, hostMetadata, {
      expectedNativeId: 'required-native-identity',
    })
    assert.equal(result.code, 1, result.stderr)
    assert.deepEqual(await snapshotCommitFixture(fixture.root), before)
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

regression.each(['unmerged index', 'unsafe symlink'])(
  'refuses %s without modifying the checkout',
  async (kind) => {
    assert.ok(available, 'Required native commit host is unavailable')
    const parent = await mkdtemp(join(tmpdir(), 'holi-commit-refusal-'))
    try {
      const fixture = await createWorkingCopyCommitFixture(parent, 'refusal')
      const { root } = fixture
      await prepareCommitFixtureRefusal(fixture, kind)
      const before = await snapshotCommitFixture(root)
      const refusal = await runNativeCommit(binary, fixture, hostMetadata)
      assert.equal(refusal.code, 1, refusal.stderr)
      assert.deepEqual(await snapshotCommitFixture(root), before)
    } finally {
      await rm(parent, { recursive: true, force: true })
    }
  },
)

regression.each([
  ['working bytes', 'commit-journal'],
  ['byte-identical replacement lock', 'commit-index-locked'],
  ['newer ref', 'commit-ref-published'],
])('preserves %s changed while held at %s', async (mutation, phase) => {
  assert.ok(available, 'Required native commit host is unavailable')
  const parent = await mkdtemp(join(tmpdir(), 'holi-commit-held-'))
  try {
    const fixture = await createWorkingCopyCommitFixture(parent, 'held')
    const { root, base, branch } = fixture
    const git = (...args) => workingCopyFixtureGit(root, ...args)
    const ref = join(root, '.git/refs/heads', branch)
    const index = join(root, '.git/index')
    const indexBefore = await readFile(index)
    const newer =
      mutation === 'newer ref'
        ? (await git('commit-tree', `${base}^{tree}`, '-p', base, '-m', 'Independent new history'))
            .toString()
            .trim()
        : null
    let observed = false
    const attempted = await runNativeCommit(binary, fixture, hostMetadata, {
      checkpoint: { mode: 'hold', phase },
      async onLine(marker) {
        assert.equal(marker.checkpoint, phase)
        observed = true
        if (mutation === 'working bytes')
          await writeFile(join(root, 'note.md'), 'newer user edit\n')
        else if (mutation === 'byte-identical replacement lock') {
          assert.equal(marker.path, 'index.lock')
          const lock = join(root, '.git', marker.path)
          await rename(lock, join(parent, 'original-lock'))
          await writeFile(lock, await readFile(join(parent, 'original-lock')), { flag: 'wx' })
        } else {
          assert.notEqual((await readFile(ref, 'utf8')).trim(), base)
          await writeFile(ref, `${newer}\n`)
          await writeFile(join(root, 'keep.md'), 'newer uncommitted bytes\n')
        }
      },
    })
    assert.ok(observed)
    assert.equal(attempted.code, 1, attempted.stderr)
    assert.deepEqual(await readFile(index), indexBefore)
    assert.equal((await readFile(ref, 'utf8')).trim(), newer ?? base)
    const before = await snapshotCommitFixture(root)
    const workingBefore = await snapshotCommitFixture(root, workOnly)
    for (let attempt = 0; attempt < 2; attempt++) {
      const recovered = await runNativeRecovery(binary, fixture)
      if (mutation === 'working bytes') {
        assert.equal(recovered.code, 0, recovered.stderr)
        assert.equal(recovered.stdout.at(-1)?.recovered, true)
        assert.deepEqual(await snapshotCommitFixture(root, workOnly), workingBefore)
        assert.deepEqual(await readFile(index), indexBefore)
        assert.equal((await readFile(ref, 'utf8')).trim(), base)
      } else {
        assert.equal(recovered.code, 1, recovered.stderr)
        assert.deepEqual(await snapshotCommitFixture(root), before)
      }
    }
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

regression('reports a held observer failure as the original error', async () => {
  assert.ok(available, 'Required native commit host is unavailable')
  const parent = await mkdtemp(join(tmpdir(), 'holi-commit-observer-'))
  try {
    const fixture = await createWorkingCopyCommitFixture(parent, 'observer')
    const failure = new SyntaxError('observer invariant failed')
    await assert.rejects(
      runNativeCommit(binary, fixture, hostMetadata, {
        checkpoint: { mode: 'hold', phase: 'commit-prepared' },
        onLine() {
          throw failure
        },
      }),
      (error) => error === failure,
    )
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

regression('recovery inspects immutable fixture ancestry even if HEAD is displaced', async () => {
  assert.ok(available, 'Required native commit host is unavailable')
  const parent = await mkdtemp(join(tmpdir(), 'holi-commit-no-head-'))
  try {
    const fixture = await createWorkingCopyCommitFixture(parent, 'no-head')
    const staged = await runNativeCommit(binary, fixture, hostMetadata, {
      checkpoint: { mode: 'interrupt', phase: 'commit-journal' },
    })
    assert.equal(staged.stdout.at(-1)?.checkpoint, 'commit-journal')
    const headFile = join(fixture.root, '.git/HEAD')
    const retained = join(parent, 'HEAD')
    await rename(headFile, retained)
    const before = await snapshotCommitFixture(fixture.root)
    const refused = await runNativeRecovery(binary, fixture)
    assert.equal(refused.code, 1, refused.stderr)
    assert.deepEqual(await snapshotCommitFixture(fixture.root), before)
    const again = await runNativeRecovery(binary, fixture)
    assert.equal(again.code, 1, again.stderr)
    assert.deepEqual(await snapshotCommitFixture(fixture.root), before)
    assert.equal(await readFile(retained, 'utf8'), `ref: refs/heads/${fixture.branch}\n`)
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

regression('refuses cold commit recovery under a different managed identity', async () => {
  assert.ok(available, 'Required native commit host is unavailable')
  const parent = await mkdtemp(join(tmpdir(), 'holi-commit-rebound-'))
  try {
    const fixture = await createWorkingCopyCommitFixture(parent, 'rebound', { managed: true })
    const interrupted = await runNativeCommit(binary, fixture, hostMetadata, {
      checkpoint: { mode: 'interrupt', phase: 'commit-ref-published' },
    })
    assert.equal(interrupted.code, 86, interrupted.stderr)
    assert.equal(interrupted.stdout.at(-1)?.checkpoint, 'commit-ref-published')
    const { commitOID } = await inspectWorkingCopyCommit(fixture.root)
    assert.notEqual(commitOID, fixture.base)
    const record = join(fixture.root, '.git/holi-managed.json')
    const identity = JSON.parse(await readFile(record, 'utf8'))
    await writeFile(record, JSON.stringify({ ...identity, nativeId: randomUUID() }))
    const before = await snapshotCommitFixture(fixture.root)
    const refused = await runNativeRecovery(binary, fixture)
    assert.equal(refused.code, 1, refused.stderr)
    assert.deepEqual(await snapshotCommitFixture(fixture.root), before)
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})
