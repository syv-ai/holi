import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { runNativeCodexInbox } from '../apps/desktop/scripts/run-agent-inbox-codex-native.mjs'

test('native inbox rejects relative evidence paths without creating them', async () => {
  const relative = `native-inbox-${process.pid}-${Date.now()}`
  const outcome = await runNativeCodexInbox(relative)

  assert.equal(outcome.failed, true)
  assert.equal(outcome.evidence.error, 'Evidence path must be a new absolute directory')
  await assert.rejects(readFile(relative))
})

test('native inbox preserves an existing evidence directory and its files', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'holi-native-evidence-test-'))
  const evidence = join(parent, 'evidence')
  const marker = join(evidence, 'marker.txt')
  try {
    const { mkdir } = await import('node:fs/promises')
    await mkdir(evidence)
    await writeFile(marker, 'keep')

    const outcome = await runNativeCodexInbox(evidence)

    assert.equal(outcome.failed, true)
    assert.equal(await readFile(marker, 'utf8'), 'keep')
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})
