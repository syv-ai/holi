import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { assertClaudeBackgroundIdentity } from '../apps/desktop/scripts/claude-background-identity.mjs'
import { runNativeAgentInbox } from '../apps/desktop/scripts/run-agent-inbox-codex-native.mjs'

const conversationId = '123e4567-e89b-12d3-a456-426614174000'
const report = () => ({
  identity: {
    nativeConversation: true,
    sessionId: 'a1b2c3d4',
    nativeJob: 'a1b2c3d4',
    conversationId,
    nativeWorker: { job: 'a1b2c3d4', conversationId, pid: 4321 },
  },
})

test('accepts a distinct canonical Claude background conversation with matching ownership', () => {
  assert.doesNotThrow(() => assertClaudeBackgroundIdentity(report()))
})

test('rejects malformed or contradictory Claude background identity evidence', () => {
  const malformed = [
    (value) => (value.identity.nativeConversation = false),
    (value) => (value.identity.sessionId = 'A1B2C3D4'),
    (value) => (value.identity.sessionId = conversationId),
    ({ identity }) => {
      identity.nativeWorker.job = identity.nativeJob = identity.sessionId = 'not-a-job'
    },
    ({ identity }) => {
      identity.nativeWorker.conversationId = identity.conversationId = identity.sessionId
    },
    ({ identity }) => {
      identity.nativeWorker.conversationId = identity.conversationId = 'not-a-uuid'
    },
    (value) => (value.identity.nativeWorker.job = 'ffffffff'),
    (value) =>
      (value.identity.nativeWorker.conversationId = 'ffffffff-ffff-4fff-8fff-ffffffffffff'),
    (value) => (value.identity.nativeWorker.pid = 1),
    (value) => (value.identity.nativeWorker.pid = 0x80000000),
    (value) => (value.identity.nativeWorker.pid = 1.5),
  ]
  for (const corrupt of malformed) {
    const evidence = report()
    corrupt(evidence)
    assert.throws(() => assertClaudeBackgroundIdentity(evidence))
  }
})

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
