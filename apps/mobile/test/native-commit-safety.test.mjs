import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { copyFile, lstat, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { test } from 'vitest'
import {
  probeNativeCommitRecovery,
  runNativeCommit,
  runNativeRecovery,
} from './native-commit-contract.mjs'
import {
  createWorkingCopyCommitFixture,
  snapshotCommitFixture,
  workingCopyFixtureGit,
} from './working-copy-commit-fixture.mjs'

const binary = process.env.HOLI_NATIVE_HOST
const integration = process.env.HOLI_NATIVE_INTEGRATION_HOST
const available = process.platform === 'darwin' && binary && integration
const native = test.skipIf(!available && process.env.HOLI_NATIVE_CONTRACT_REQUIRED !== '1')
const metadata = {
  message: 'Save the checkout\n',
  author: { name: 'Safety Fixture', email: 'safety@example.invalid' },
}
const exec = promisify(execFile)

async function withCheckout(run) {
  assert.ok(available, 'Required native hosts are unavailable')
  const parent = await mkdtemp(join(tmpdir(), 'holi-native-safety-'))
  try {
    const fixture = await createWorkingCopyCommitFixture(parent, 'safety')
    const git = (...args) => workingCopyFixtureGit(fixture.root, ...args)
    const head = async () => (await git('rev-parse', 'HEAD')).toString().trim()
    await run({ fixture, parent, git, head, index: join(fixture.root, '.git/index') })
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
}

async function recover(fixture) {
  const result = await runNativeRecovery(binary, fixture)
  assert.equal(result.code, 0, result.stderr)
  assert.equal(result.stdout.at(-1)?.recovered, true)
  const pending = await probeNativeCommitRecovery(binary, fixture.root)
  assert.equal(pending.code, 0, pending.stderr)
  assert.equal(pending.stdout.at(-1)?.pending, false)
}

native.each([
  { phase: 'commit-bootstrap-private' },
  { phase: 'commit-inode-private', path: 'old-index' },
  { phase: 'commit-inode-recorded', path: 'old-index' },
  { phase: 'commit-inode-private', path: 'lock-index' },
  { phase: 'commit-inode-recorded', path: 'lock-index' },
  { phase: 'commit-inode-recorded', path: 'logs' },
])('can retry after $phase at $path without exposing partial Git metadata', (checkpoint) =>
  withCheckout(async ({ fixture, head, index, git }) => {
    if (checkpoint.path === 'logs') await rm(join(fixture.root, '.git/logs'), { recursive: true })
    const indexBefore = await readFile(index)
    const died = await runNativeCommit(binary, fixture, metadata, {
      checkpoint: { mode: 'interrupt', ...checkpoint },
    })
    assert.equal(died.code, 86, died.stderr)
    assert.equal(await head(), fixture.base)
    assert.deepEqual(await readFile(index), indexBefore)
    await recover(fixture)
    const retry = await runNativeCommit(binary, fixture, metadata)
    assert.equal(retry.code, 0, retry.stderr)
    assert.equal(retry.stdout.at(-1)?.outcome, 'committed')
    assert.equal((await git('rev-parse', 'HEAD^')).toString().trim(), fixture.base)
    assert.equal((await git('show', 'HEAD:note.md')).toString(), 'after\n')
    assert.equal((await git('write-tree')).toString().trim(), retry.stdout.at(-1)?.treeOID)
  }),
)

native.each(['ref', 'index', 'index.lock'])(
  'preserves a foreign inode at the live %s name',
  (role) =>
    withCheckout(async ({ fixture, parent, git, head, index }) => {
      const ref = `refs/heads/${fixture.branch}`
      const path = role === 'ref' ? ref : role
      const live = join(fixture.root, '.git', path)
      const parked = join(parent, 'replacement')
      const alternateIndex = join(parent, 'independent-index')
      const next = (
        await git(
          'commit-tree',
          `${fixture.base}^{tree}`,
          '-p',
          fixture.base,
          '-m',
          'Independent history',
        )
      )
        .toString()
        .trim()
      if (role === 'index') {
        await copyFile(index, alternateIndex)
        await workingCopyFixtureGit(
          {
            directory: fixture.root,
            index: alternateIndex,
            objects: join(fixture.root, '.git/objects'),
          },
          'add',
          'note.md',
        )
      }
      let identity, bytes
      const result = await runNativeCommit(binary, fixture, metadata, {
        checkpoint: {
          mode: 'hold',
          phase:
            role === 'index.lock' ? 'commit-before-lock-retire' : 'commit-before-metadata-move',
          path,
        },
        async onLine() {
          await rename(live, join(parent, 'previous'))
          if (role === 'index') await rename(alternateIndex, parked)
          else await writeFile(parked, role === 'ref' ? `${next}\n` : '')
          bytes = await readFile(parked)
          identity = (await lstat(parked, { bigint: true })).ino
          await rename(parked, live)
        },
      })
      assert.equal(result.code, 1, result.stderr)
      assert.ok(identity, 'native operation reached the mutation boundary')
      assert.equal((await lstat(live, { bigint: true })).ino, identity)
      assert.deepEqual(await readFile(live), bytes)
      if (role === 'ref') assert.equal(await head(), next)
      if (role === 'index') assert.equal((await git('show', ':note.md')).toString(), 'after\n')
    }),
)

native.each(['commit-prepared', 'commit-ref-published'])(
  'refuses a correctly encoded blob stored under the wrong hash at %s',
  (phase) =>
    withCheckout(async ({ fixture, parent, git, head, index }) => {
      const objectPath = (oid) => join(fixture.root, '.git/objects', oid.slice(0, 2), oid.slice(2))
      const toCorrupt = (await git('hash-object', 'note.md')).toString().trim()
      const replacement = join(parent, 'unrelated-blob')
      await writeFile(replacement, 'alien\n')
      const otherOID = (await git('hash-object', '-w', replacement)).toString().trim()
      assert.notEqual(otherOID, toCorrupt)
      const retained = join(parent, 'original-blob')
      const indexBefore = await readFile(index)
      let published
      const refused = await runNativeCommit(binary, fixture, metadata, {
        checkpoint: { mode: 'hold', phase },
        async onLine() {
          published = await head()
          await rename(objectPath(toCorrupt), retained)
          await copyFile(objectPath(otherOID), objectPath(toCorrupt))
        },
      })
      assert.equal(refused.code, 1, refused.stderr)
      assert.ok(published, 'native commit reached the corruption boundary')
      assert.equal(await head(), published)
      assert.deepEqual(await readFile(index), indexBefore)
      if (phase === 'commit-prepared') assert.equal(published, fixture.base)
      else {
        assert.notEqual(published, fixture.base)
        const recovery = await runNativeRecovery(binary, fixture)
        assert.equal(recovery.code, 1, recovery.stderr)
        assert.deepEqual(await readFile(index), indexBefore)
      }
      await rename(retained, objectPath(toCorrupt))
      await recover(fixture)
      if (phase === 'commit-ref-published') {
        assert.equal(await head(), published)
        assert.equal((await git('show', 'HEAD:note.md')).toString(), 'after\n')
        assert.equal(
          (await git('write-tree')).toString().trim(),
          (await git('rev-parse', 'HEAD^{tree}')).toString().trim(),
        )
      }
    }),
)

native('cleanup after lock release preserves a newer index staged by Git', () =>
  withCheckout(async ({ fixture, git, head, index }) => {
    const died = await runNativeCommit(binary, fixture, metadata, {
      checkpoint: { mode: 'interrupt', phase: 'commit-lock-retired', path: 'index.lock' },
    })
    assert.equal(died.code, 86, died.stderr)
    const committed = await head()
    assert.notEqual(committed, fixture.base)
    await writeFile(join(fixture.root, 'note.md'), 'new independent staging\n')
    await git('add', 'note.md')
    const newerIndex = await readFile(index)
    await recover(fixture)
    assert.equal(await head(), committed)
    assert.deepEqual(await readFile(index), newerIndex)
    assert.equal((await git('show', ':note.md')).toString(), 'new independent staging\n')
    assert.equal((await git('show', 'HEAD:note.md')).toString(), 'after\n')
  }),
)

native('native integration mutations cannot cross a commit owner or a pending commit', () =>
  withCheckout(async ({ fixture, head }) => {
    const callIntegration = async (action, options) => {
      const result = await exec(integration, [
        fixture.root,
        action,
        ...(options ? [JSON.stringify(options)] : []),
      ])
      return JSON.parse(result.stdout)
    }
    const result = await runNativeCommit(binary, fixture, metadata, {
      checkpoint: { mode: 'hold', phase: 'commit-journal' },
      async onLine() {
        const before = await snapshotCommitFixture(fixture.root)
        assert.deepEqual(await callIntegration('pending'), { result: false, error: null })
        const pending = await probeNativeCommitRecovery(binary, fixture.root)
        assert.equal(pending.code, 0, pending.stderr)
        assert.equal(pending.stdout.at(-1)?.pending, true)
        const contender = await callIntegration('recover')
        assert.equal(contender.result, false)
        assert.equal(contender.error?.recoveryNeeded, true)
        assert.deepEqual(await snapshotCommitFixture(fixture.root), before)
      },
    })
    assert.equal(result.code, 0, result.stderr)
    assert.equal(result.stdout.at(-1)?.outcome, 'committed')
    await writeFile(join(fixture.root, 'note.md'), 'a second uncommitted edit\n')
    const committed = await head()
    const died = await runNativeCommit(binary, fixture, metadata, {
      checkpoint: { mode: 'interrupt', phase: 'commit-journal' },
    })
    assert.equal(died.code, 86, died.stderr)
    const before = await snapshotCommitFixture(fixture.root)
    const contender = await callIntegration('recover')
    assert.equal(contender.result, false)
    assert.equal(contender.error?.recoveryNeeded, true)
    assert.deepEqual(await snapshotCommitFixture(fixture.root), before)
    await recover(fixture)
    assert.deepEqual(await callIntegration('recover'), { result: true, error: null })
    assert.equal(await head(), committed)
  }),
)

native('an eligible native fast-forward waits for a commit before any journal exists', () =>
  withCheckout(async ({ fixture, git, head }) => {
    const loopback = 'https://127.0.0.1:1/fixture/vault.git'
    await git('branch', '-m', 'main')
    await git('config', 'remote.origin.fetch', '+refs/heads/main:refs/remotes/origin/main')
    // This case exercises native exclusion, not dirty-checkout refusal. Other
    // cases keep historically protected content unreadable and untouched.
    await git('restore', '--', '.')
    const selected = { ...fixture, branch: 'main' }
    const target = (
      await git('commit-tree', `${fixture.base}^{tree}`, '-p', fixture.base, '-m', 'Remote advance')
    )
      .toString()
      .trim()
    await git('update-ref', 'refs/remotes/origin/main', target)
    await git('remote', 'set-url', 'origin', loopback)
    const callIntegration = async (action) => {
      const { stdout } = await exec(integration, [fixture.root, action])
      return JSON.parse(stdout)
    }
    const identity = await callIntegration('identity')
    assert.equal(identity.error, null)
    assert.equal(identity.result?.remote, fixture.remote)
    await git('remote', 'set-url', 'origin', 'https://github.com/fixture/vault.git')
    const attempt = await runNativeCommit(binary, selected, metadata, {
      checkpoint: { mode: 'hold', phase: 'commit-prepared' },
      async onLine() {
        // Both adapters use real managed identity checks. Switch the disposable
        // repo back to the integration host's offline endpoint and restore its
        // tracked content so the only blocker is the native mutation lease.
        await git('remote', 'set-url', 'origin', loopback)
        await git('restore', '--', 'note.md')
        const before = await snapshotCommitFixture(fixture.root)
        const contender = await callIntegration('integrate')
        assert.equal(contender.result, null)
        assert.equal(contender.error?.recoveryNeeded, true)
        assert.deepEqual(await snapshotCommitFixture(fixture.root), before)
        assert.equal(await head(), fixture.base)
      },
    })
    assert.equal(attempt.code, 1, attempt.stderr)
    assert.equal(attempt.stdout.at(-1)?.checkpoint, 'commit-prepared')
    const advanced = await callIntegration('integrate')
    assert.equal(advanced.error, null, JSON.stringify(advanced.error))
    assert.equal(advanced.result?.outcome, 'fast-forward')
    assert.equal(await head(), target)
  }),
)
