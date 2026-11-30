import assert from 'node:assert/strict'
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  readdir,
  lstat,
  symlink,
  rm,
  realpath,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'vitest'
import { preserveManagedIOSFailure } from '../scripts/managed-ios-scenarios.mjs'

test('managed failure evidence retains the primary context without reading protected fixtures', async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'holi-managed-failure-')))
  const artifacts = join(base, 'artifacts')
  const documents = join(base, 'Documents')
  const root = join(documents, 'owned')
  const transaction = join(root, '.git/holi-integration/txn-00000000-0000-0000-0000-000000000000')
  const primary = new Error('native integration exception')
  const runId = 'fixture-run'
  const active = { caseId: '7-integrate', pid: 123 }
  let primarySavedBeforeStop = false
  try {
    await mkdir(artifacts)
    await mkdir(transaction, { recursive: true })
    await writeFile(join(transaction, 'manifest.json'), '{"owned":true}')
    await writeFile(join(transaction, 'new-0'), 'owned staged bytes')
    await writeFile(join(root, '.env'), 'never capture this', { mode: 0o000 })
    await writeFile(join(root, 'ordinary.md'), 'working content is not evidence')
    await writeFile(join(documents, 'unrelated.md'), 'unrelated Documents content')
    await symlink(join(documents, 'unrelated.md'), join(transaction, 'old-0'))
    await writeFile(
      join(documents, 'vault-format-report.json'),
      JSON.stringify({ runId, managedGit: { ...active, ok: false } }),
    )
    const before = await lstat(join(root, '.env'))
    await preserveManagedIOSFailure({
      error: primary,
      artifacts,
      documents,
      runId,
      active,
      outcomes: [{ ...active, ok: false }],
      interruptions: [],
      deaths: [],
      roots: [root],
      http: { requests: [] },
      stop: async () => {
        const saved = JSON.parse(await readFile(join(artifacts, 'managed-failure.json'), 'utf8'))
        primarySavedBeforeStop =
          saved.error.message === String(primary) && saved.active.caseId === active.caseId
      },
    })
    assert.equal(primarySavedBeforeStop, true)
    const inventory = JSON.parse(
      await readFile(join(artifacts, 'managed-failure-inventory.json'), 'utf8'),
    )
    const saved = inventory.entries.filter((entry) => entry.saved)
    assert.ok(saved.some((entry) => entry.path.endsWith('/manifest.json')))
    const staged = saved.find((entry) => entry.path.endsWith('/new-0'))
    assert.ok(staged)
    assert.equal(await readFile(staged.saved, 'utf8'), 'owned staged bytes')
    assert.ok(saved.some((entry) => entry.path.endsWith('/vault-format-report.json')))
    assert.ok(inventory.entries.find((entry) => entry.path === join(root, '.env'))?.omitted)
    assert.ok(inventory.entries.find((entry) => entry.path === join(transaction, 'old-0'))?.omitted)
    assert.ok(!saved.some((entry) => entry.path.endsWith('/ordinary.md')))
    assert.ok(!inventory.entries.some((entry) => entry.path.endsWith('/unrelated.md')))
    const after = await lstat(join(root, '.env'))
    assert.equal(after.mode, before.mode)
    assert.equal(after.ino, before.ino)
    assert.ok(!(await readdir(artifacts)).includes('managed-failure-documents'))
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('secondary capture and cleanup failures cannot erase saved primary evidence', async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'holi-managed-failure-')))
  const primary = new Error('primary native failure')
  try {
    // Force HTTP capture failure after the primary was saved.
    await mkdir(join(base, 'managed-http.json'))
    await preserveManagedIOSFailure({
      error: primary,
      artifacts: base,
      documents: join(base, 'missing-documents'),
      runId: 'fixture-run',
      outcomes: [],
      interruptions: [],
      deaths: [],
      roots: [join(base, 'missing-root')],
      http: {},
      stop: async () => {
        throw new Error('secondary shutdown failure')
      },
    })
    const saved = JSON.parse(await readFile(join(base, 'managed-failure.json'), 'utf8'))
    assert.equal(saved.error.message, String(primary))
    const inventory = JSON.parse(
      await readFile(join(base, 'managed-failure-inventory.json'), 'utf8'),
    )
    assert.ok(inventory.failures.some((failure) => failure.name === 'stop'))
    assert.ok(inventory.failures.some((failure) => failure.name === 'http'))
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})
