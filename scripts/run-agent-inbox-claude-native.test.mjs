import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { runNativeAgentInbox } from '../apps/desktop/scripts/run-agent-inbox-codex-native.mjs'

test('Claude native admission rejects unsupported modes without creating evidence', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'holi-claude-admission-'))
  const evidence = join(parent, 'not-created')
  try {
    for (const [provider, mode] of [
      ['unknown', 'ordinary'],
      ['claude', 'fenced'],
    ]) {
      const outcome = await runNativeAgentInbox(evidence, provider, mode)
      assert.equal(outcome.failed, true)
      await assert.rejects(readFile(evidence))
    }
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

test('Claude native admission preserves existing evidence and cannot report success', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'holi-claude-evidence-'))
  const evidence = join(parent, 'evidence')
  const marker = join(evidence, 'marker.txt')
  try {
    await mkdir(evidence)
    await writeFile(marker, 'keep')
    const outcome = await runNativeAgentInbox(evidence, 'claude')
    assert.equal(outcome.failed, true)
    assert.equal(outcome.evidence.ok, false)
    assert.equal(await readFile(marker, 'utf8'), 'keep')
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})
