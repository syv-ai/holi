import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { inspectCodexTuiEvidence, runCodexTuiProducer } from './codex-tui-producer.mjs'

function protocol() {
  const identity = {
    runId: 'synthetic-protocol-run',
    nonce: 'synthetic-protocol-challenge',
    root: '/tmp/holi-codex-tui-proof-synthetic',
  }
  let serial = 100
  const context = (approval = false, promptSubmission = false) => {
    const consentRoot = `${identity.root}/context-${serial}/vault`
    const folderPrompt = 'Trust this folder? 1. Trust and continue 2. Quit'
    const hooksPrompt =
      "Hooks need review <count> hooks are new or changed. Hooks can run outside the sandbox after you trust them. 1. Review hooks 2. Trust all and continue 3. Continue without trusting (hooks won't run) enter confirm esc skip"
    const folderOffset = Buffer.byteLength(folderPrompt)
    const renderedHooksPrompt = hooksPrompt
      .replace('<count> hooks are new or changed', '2 hooks are new or changed')
      .replace('Hooks need review', 'Hooks \x1b[2;10Heed review')
    const hooksOffset = folderOffset + Buffer.byteLength(renderedHooksPrompt)
    const composer = promptSubmission
      ? 'Ask Codex to do anything Reply with a short fixture acknowledgement. ⚠1 warning · f2 to view'
      : ''
    const terminalFrame = promptSubmission
      ? `\x1b[2J\x1b[HAsk Codex to do anything\x1b[38;1H› Reply with a short fixture acknowledgement.`
      : ''
    const promptOffset = Buffer.byteLength(
      `${folderPrompt}${renderedHooksPrompt}${composer}${terminalFrame}`,
    )
    const raw = Buffer.from(
      `${folderPrompt}${renderedHooksPrompt}${composer}${terminalFrame}${approval ? '\x1b]9;Approval requested\x07You canceled the request' : 'native fixture answer'}`,
    )
    const conversationId = `conversation-${serial}`
    return {
      removed: true,
      requestCount: 1,
      received: [
        {
          body: JSON.stringify({
            type: 'agent-turn-complete',
            client: 'codex-tui',
            'thread-id': conversationId,
          }),
        },
      ],
      consumed: [{ kind: 'turn', after: [{ id: 'p0123456789ab', state: 'idle', conversationId }] }],
      changes: approval ? [[{ state: 'needs-you' }]] : [],
      brackets: [{ edge: 'begin' }, { edge: 'end' }],
      native: [
        {
          argv: ['-f', 'owned-policy', 'owned-binary', '--no-daemon'],
          inputs: [
            { hex: '0d', outputOffset: folderOffset },
            { hex: '1b5b42', outputOffset: hooksOffset },
            { hex: '0d', outputOffset: hooksOffset },
            ...(promptSubmission ? [{ hex: '0d', outputOffset: promptOffset }] : []),
            ...(approval ? [{ hex: '1b', outputOffset: folderOffset }] : []),
          ],
          fixtureConsents: [
            {
              prompt: folderPrompt,
              root: consentRoot,
              input: '\r',
              outputOffset: folderOffset,
            },
            {
              prompt: hooksPrompt,
              root: consentRoot,
              input: '\x1b[B\r',
              outputOffset: hooksOffset,
            },
          ],
          receipt: {
            drained: true,
            supervisorPid: serial++,
            anchorPid: serial++,
            nativePid: serial++,
          },
          rawBase64: raw.toString('base64'),
          sha256: createHash('sha256').update(raw).digest('hex'),
        },
      ],
    }
  }
  const proof = {
    schema: 'holi.codex-tui-producer.v1',
    ...identity,
    workerPid: 99,
    owners: Array.from({ length: 6 }, () => ({ removed: true, nativeDrained: true })),
    classification: 'pass',
    cleanup: { bridgeClosed: true, contextsRemoved: true, nativeDrained: true },
    scenarios: [
      { name: 'success', status: 'pass', contexts: [context(false, true)] },
      { name: 'approval-cancel', status: 'pass', contexts: [context(true)] },
      { name: 'closed-session-notify', status: 'pass', contexts: [context(), context()] },
      { name: 'leave-isolation', status: 'pass', contexts: [context(), context()] },
    ],
  }
  return { proof, identity }
}

function inspect(proof, identity, receiptChanges = {}) {
  const bytes = Buffer.from(JSON.stringify(proof))
  const receipt = {
    ...identity,
    workerPid: proof.workerPid,
    settled: true,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    ...receiptChanges,
  }
  return inspectCodexTuiEvidence(bytes, receipt, identity)
}

test('complete synthetic wire protocol validates consumer evidence and final settlement', async () => {
  const { proof, identity } = protocol()
  assert.equal((await inspect(proof, identity)).complete, true)
  assert.equal((await inspect(proof, identity)).settled, true)
  proof.scenarios[0].contexts[0].requestCount = 0
  assert.equal((await inspect(proof, identity)).complete, false)
})

test('an explicit prompt submission requires an observed idle composer', async () => {
  const { proof, identity } = protocol()
  const native = proof.scenarios[0].contexts[0].native[0]
  assert.equal((await inspect(proof, identity)).complete, true)
  const raw = Buffer.from(native.rawBase64, 'base64')
  const invalid = Buffer.from(
    raw
      .toString('utf8')
      .replaceAll(
        'Reply with a short fixture acknowledgement.',
        ' '.repeat('Reply with a short fixture acknowledgement.'.length),
      ),
  )
  native.rawBase64 = invalid.toString('base64')
  native.sha256 = createHash('sha256').update(invalid).digest('hex')
  assert.equal((await inspect(proof, identity)).complete, false)
})

test('a prompt in transcript history cannot certify an editable composer submission', async () => {
  const { proof, identity } = protocol()
  const native = proof.scenarios[0].contexts[0].native[0]
  const original = Buffer.from(native.rawBase64, 'base64')
  const raw = Buffer.from(
    original
      .toString('utf8')
      .replace(
        '\x1b[38;1H› Reply with a short fixture acknowledgement.',
        '\x1b[7;1H› Reply with a short fixture acknowledgement.\x1b[38;1H',
      ),
  )
  native.rawBase64 = raw.toString('base64')
  native.sha256 = createHash('sha256').update(raw).digest('hex')
  native.inputs[3].outputOffset += raw.length - original.length
  assert.equal((await inspect(proof, identity)).complete, false)
})

test('partial or skipped scenarios cannot establish acceptance even with a settlement receipt', async () => {
  for (const change of [
    (proof) => proof.scenarios.pop(),
    (proof) => {
      proof.scenarios[1].status = 'skipped'
    },
    (proof) => {
      proof.scenarios[0].contexts[0].consumed = []
    },
    (proof) => {
      proof.scenarios[1].contexts[0].changes = []
    },
    (proof) => {
      proof.scenarios[1].contexts[0].native[0].inputs = [{ hex: '0a' }]
    },
  ]) {
    const { proof, identity } = protocol()
    change(proof)
    assert.equal((await inspect(proof, identity)).complete, false)
  }
})

test('fixture consents require observed prompts and exact choices in their owned synthetic root', async () => {
  const { proof, identity } = protocol()
  const native = proof.scenarios[0].contexts[0].native[0]
  const [folderConsent, hooksConsent] = native.fixtureConsents
  assert.equal((await inspect(proof, identity)).complete, true)
  folderConsent.root = '/tmp/foreign/context-1/vault'
  assert.equal((await inspect(proof, identity)).complete, false)
  folderConsent.root = `${identity.root}/context-100/vault`
  folderConsent.prompt = 'Trust another folder'
  assert.equal((await inspect(proof, identity)).complete, false)
  folderConsent.prompt = 'Trust this folder? 1. Trust and continue 2. Quit'
  folderConsent.input = 'y'
  assert.equal((await inspect(proof, identity)).complete, false)
  folderConsent.input = '\r'
  native.fixtureConsents.pop()
  assert.equal((await inspect(proof, identity)).complete, false)
  native.fixtureConsents.push(hooksConsent)
  native.inputs = [{ hex: '0d', outputOffset: folderConsent.outputOffset }]
  assert.equal((await inspect(proof, identity)).complete, false)
  native.inputs = [
    { hex: '0d', outputOffset: folderConsent.outputOffset },
    { hex: '1b5b42', outputOffset: hooksConsent.outputOffset },
    { hex: '0d', outputOffset: hooksConsent.outputOffset },
  ]
  const folderOnly = Buffer.from('Trust this folder? 1. Trust and continue 2. Quit')
  native.rawBase64 = folderOnly.toString('base64')
  native.sha256 = createHash('sha256').update(folderOnly).digest('hex')
  hooksConsent.outputOffset = folderOnly.length
  assert.equal((await inspect(proof, identity)).complete, false)
  const bothPrompts = Buffer.from(
    `Trust this folder? 1. Trust and continue 2. Quit${hooksConsent.prompt}`,
  )
  native.rawBase64 = bothPrompts.toString('base64')
  native.sha256 = createHash('sha256').update(bothPrompts).digest('hex')
  hooksConsent.outputOffset = bothPrompts.length
  native.inputs = [
    { hex: '1b5b42', outputOffset: hooksConsent.outputOffset },
    { hex: '0d', outputOffset: folderConsent.outputOffset },
    { hex: '0d', outputOffset: hooksConsent.outputOffset },
  ]
  assert.equal((await inspect(proof, identity)).complete, false)
})

test('foreign identity, tampered bytes and missing physical receipts fail closed', async () => {
  const { proof, identity } = protocol()
  await assert.rejects(inspect(proof, { ...identity, nonce: 'foreign' }))
  assert.equal(
    (await inspect(proof, identity, { sha256: 'not-the-artifact-digest' })).settled,
    false,
  )
  proof.owners.push({ removed: false, nativeDrained: false })
  assert.equal((await inspect(proof, identity)).settled, false)
  proof.owners.pop()
  proof.scenarios[0].contexts[0].native[0].receipt.drained = false
  assert.equal((await inspect(proof, identity)).settled, false)
  assert.equal((await inspect(proof, identity)).complete, false)
  await assert.rejects(inspectCodexTuiEvidence(Buffer.alloc(4 * 1024 * 1024 + 1), {}, identity))
})

test('unavailable package command preserves diagnostics and removes an unadmitted runtime', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'holi-tui-runner-test-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const result = await runCodexTuiProducer({
    npm: join(directory, 'missing-npm'),
    evidencePath: join(directory, 'evidence.json'),
  })
  assert.equal(result.failed, true)
  assert.equal(result.evidence.classification, 'setup-unavailable')
  assert.equal(result.evidence.cleanup.rootRemoved, true)
  assert.equal(
    JSON.parse(await readFile(result.evidence.artifact, 'utf8')).classification,
    'setup-unavailable',
  )
})
