import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, readdir, lstat, rm, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'vitest'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createManagedGitFixture } from '../scripts/managed-git-fixture.mjs'
import { runManagedIOSScenarios } from '../scripts/managed-ios-scenarios.mjs'

// Host failure handling only: the real Git/TLS fixture owns and closes its listeners.
// No simulator is used and this does not establish native integration acceptance.
test('borrowed app session remains owned by its caller after managed work fails', async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'holi-borrowed-session-')))
  const artifacts = join(base, 'artifacts')
  const container = join(base, 'container')
  const primary = new Error('managed request failed')
  const calls = []
  const session = {
    async request(command, options) {
      const { managedRequest } = command
      assert.equal(command.phase, 'managed-git')
      assert.equal(managedRequest.action, 'coordinator-acquire')
      assert.equal(
        new URL(managedRequest.endpoint).pathname,
        `/${managedRequest.target.remote}.git`,
      )
      assert.equal(
        managedRequest.target.root,
        join(container, 'Documents/vaults', managedRequest.target.remote),
      )
      assert.ok(options.credential)
      calls.push('request')
      throw primary
    },
    async interrupt() {
      calls.push('interrupt')
      throw new Error('unexpected interruption')
    },
    async close() {
      calls.push('close')
    },
    summary() {
      return { pid: 12345 }
    },
  }
  await mkdir(artifacts)
  await mkdir(join(container, 'Documents'), { recursive: true })
  try {
    await assert.rejects(
      runManagedIOSScenarios({
        simulator: 'caller-owned-simulator',
        container,
        bundleId: 'invalid.fixture.mobile',
        artifacts,
        runId: 'borrowed-session-run',
        command: async (_file, args) => {
          assert.equal(args[1], 'keychain')
          return ''
        },
        session,
      }),
      (error) => error === primary,
    )
    assert.deepEqual(calls, ['request'])
    const failure = JSON.parse(await readFile(join(artifacts, 'managed-failure.json'), 'utf8'))
    assert.equal(failure.error.message, String(primary))
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test.each([false, true])(
  'managed scenario failures preserve safe evidence and protected files (capture failure: %s)',
  async (captureFailure) => {
    const base = await realpath(await mkdtemp(join(tmpdir(), 'holi-managed-failure-')))
    const artifacts = join(base, 'artifacts')
    const container = join(base, 'container')
    const documents = join(container, 'Documents')
    const baseline = join(documents, 'baseline')
    const secret = join(baseline, '.env')
    const runId = 'fixture-run'
    const primary = new Error('primary scenario command failure')
    const reportPath = join(documents, 'vault-format-report.json')
    const report = { runId, managedGit: { ok: false } }
    try {
      await mkdir(artifacts)
      await mkdir(baseline, { recursive: true })
      await writeFile(secret, 'never capture this', { mode: 0o000 })
      await writeFile(join(baseline, 'ordinary.md'), 'working content is not evidence')
      await writeFile(join(documents, 'unrelated.md'), 'unrelated Documents content')
      await writeFile(reportPath, JSON.stringify(report))
      if (captureFailure) {
        // A real filesystem failure in secondary evidence capture must not mask
        // the rejected scenario command or prevent the other safe artifacts.
        await mkdir(join(artifacts, 'managed-http.json'))
      }
      const before = await lstat(secret, { bigint: true })
      const reportBefore = await lstat(reportPath)
      let finalizationStart
      await assert.rejects(
        runManagedIOSScenarios({
          simulator: 'unavailable-simulator',
          container,
          bundleId: 'invalid.fixture.mobile',
          artifacts,
          runId,
          command: async (file, args) => {
            // Model an unavailable simulator tool: reject its command promise,
            // never pretend a certificate was installed or an app was launched.
            assert.equal(file, 'xcrun')
            assert.equal(args[0], 'simctl')
            throw primary
          },
          beginFinalization: () => {
            finalizationStart ??= Date.now()
            return { startedAt: finalizationStart, deadline: finalizationStart + 5_000 }
          },
        }),
        (error) => error === primary,
      )
      assert.ok(finalizationStart, 'managed failure must establish finalization before cleanup')
      const saved = JSON.parse(await readFile(join(artifacts, 'managed-failure.json'), 'utf8'))
      assert.equal(saved.runId, runId)
      assert.equal(saved.error.name, primary.name)
      assert.equal(saved.error.message, String(primary))
      assert.equal(saved.error.stack, primary.stack)
      const inventory = JSON.parse(
        await readFile(join(artifacts, 'managed-failure-inventory.json'), 'utf8'),
      )
      assert.equal(inventory.runId, runId)
      // No managed clone was acquired. Existing Documents content is not owned
      // evidence; only the correlated report may supply bytes or metadata.
      assert.equal(inventory.entries.length, 1)
      const [entry] = inventory.entries
      assert.equal(entry.path, reportPath)
      assert.equal(entry.mode, reportBefore.mode)
      assert.equal(entry.ino, String(reportBefore.ino))
      assert.deepEqual(JSON.parse(await readFile(entry.saved, 'utf8')), report)
      assert.equal((await lstat(entry.saved)).mode & 0o777, 0o600)
      assert.deepEqual(
        await readdir(join(artifacts, 'managed-failure-evidence'), { recursive: true }),
        ['vault-format-report.json'],
      )
      if (captureFailure) {
        assert.ok(inventory.failures.some((failure) => failure.name === 'http'))
      } else {
        assert.deepEqual(inventory.failures, [])
        const http = JSON.parse(await readFile(join(artifacts, 'managed-http.json'), 'utf8'))
        assert.deepEqual(http.requests, [])
        assert.equal(http.backendFailures, 0)
      }
      const after = await lstat(secret, { bigint: true })
      for (const field of ['mode', 'dev', 'ino', 'size', 'atimeNs', 'mtimeNs', 'ctimeNs']) {
        assert.equal(after[field], before[field], `Protected baseline changed: ${field}`)
      }
      assert.equal(
        await readFile(join(baseline, 'ordinary.md'), 'utf8'),
        'working content is not evidence',
      )
      assert.equal(
        await readFile(join(documents, 'unrelated.md'), 'utf8'),
        'unrelated Documents content',
      )
      assert.ok(!(await readdir(artifacts)).includes('managed-failure-documents'))
      assert.equal(await readFile(reportPath, 'utf8'), JSON.stringify(report))
    } finally {
      await rm(base, { recursive: true, force: true })
    }
  },
  30000,
)

test('coordinator fixture aliases serve exact identities and truncate a real authenticated Git exchange', async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'holi-coordinator-fixture-')))
  let fixture
  try {
    fixture = await createManagedGitFixture(base)
    const endpoint = await fixture.addRemote('coordinator/one')
    const partial = await fixture.addRemote('coordinator/partial', { partial: true })
    const env = {
      ...fixture.env,
      GIT_SSL_CAINFO: fixture.cert,
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'http.extraHeader',
      GIT_CONFIG_VALUE_0: `Authorization: Basic ${Buffer.from(`${fixture.username}:${fixture.password}`).toString('base64')}`,
    }
    const exec = promisify(execFile)
    const root = join(base, 'checkout')
    await exec('git', ['clone', '--branch', 'review/mobile', endpoint, root], {
      env,
      timeout: 15000,
    })
    assert.equal(await fixture.git(root, 'symbolic-ref', 'HEAD'), 'refs/heads/review/mobile')
    assert.equal(await readFile(join(root, 'selected.md'), 'utf8'), 'selected branch bytes\n')
    await assert.rejects(
      exec('git', ['clone', '--branch', 'review/mobile', partial, join(base, 'partial')], {
        env,
        timeout: 15000,
      }),
    )
    assert.ok(
      fixture.requests.some(
        ({ path, method, authenticated }) =>
          path === '/coordinator/partial.git/git-upload-pack' && method === 'POST' && authenticated,
      ),
    )
    assert.equal(fixture.backendFailures, 0)
  } finally {
    await fixture?.close({ deadline: Date.now() + 5000 })
    await rm(base, { recursive: true, force: true })
  }
}, 30000)
