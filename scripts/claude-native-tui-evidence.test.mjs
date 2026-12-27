import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { startModelServer } from './claude-native-model.mjs'
import {
  captureNativeTuiEvidence,
  admitNativeTuiEvidence,
  validateNativeTuiEvidenceSequence,
} from './claude-native-tui-evidence.mjs'

const archive = JSON.parse(
  await readFile(
    new URL(
      '../apps/desktop/src/plugins/agent/test/fixtures/claude-native-tui-2.1.319.json',
      import.meta.url,
    ),
    'utf8',
  ),
)
const output = Buffer.from(archive.terminalOutputBase64, 'base64')
const { captures, fixtureReceipt } = archive
const admit = (
  receipt = captures[0],
  fixture = fixtureReceipt,
  bytes = output.subarray(0, receipt?.bytes),
) => admitNativeTuiEvidence({ receipt, fixtureReceipt: fixture, bytes })

test('admits actual bounded A/B/resumed-A prefixes as historical replay, including generation zero', () => {
  assert.equal(createHash('sha256').update(output).digest('hex'), archive.rawOutputSha256)
  for (const capture of captures) {
    const bytes = output.subarray(0, capture.bytes)
    assert.deepEqual(captureNativeTuiEvidence({ ...capture, bytes }), capture)
    const result = admit(capture)
    assert.equal(result.admitted, true)
    assert.equal(result.historical, true)
    assert.deepEqual(result.owner, capture.checkpoint)
  }
  assert.deepEqual(validateNativeTuiEvidenceSequence(captures, fixtureReceipt), { valid: true })
})

function navigationScreens() {
  const screens = [
    'native-help',
    'native-commands',
    'native-built-in-commands',
    'second-native-session',
    'first-native-session-resumed',
  ].map((stage) => ({ stage, lines: Array(40).fill('') }))
  screens[2].lines[12] = '  /clear  Clear conversation'
  return screens
}

test('recorded navigation screens must show command discovery in the complete native sequence', () => {
  const screens = navigationScreens()
  const check = (nativeEvidence, expected) => {
    const fixture = { ...fixtureReceipt, nativeEvidence }
    assert.equal(validateNativeTuiEvidenceSequence(captures, fixture).valid, expected)
    assert.equal(admit(captures[0], fixture).admitted, expected)
  }
  check({ screens }, true)
  for (const invalid of [null, {}, { screens: null }, { screens: [] }]) check(invalid, false)
  for (const mutate of [
    (entries) => entries.pop(),
    (entries) => entries.push(entries[0]),
    (entries) => entries.reverse(),
    (entries) => (entries[1] = entries[0]),
    (entries) => entries[3].lines.pop(),
    (entries) => (entries[4].lines[0] = null),
    (entries) => (entries[0].lines = Array(40)),
    (entries) => {
      entries[0].lines[0] = '/clear'
      entries[2].lines[12] = '/help'
    },
  ]) {
    const entries = structuredClone(screens)
    mutate(entries)
    check({ screens: entries }, false)
  }
})

test('replay accepts an omitted output artifact but rejects conflicting names', () => {
  const fixture = structuredClone(fixtureReceipt)
  delete fixture.output.artifact
  assert.equal(validateNativeTuiEvidenceSequence(captures, fixture).valid, true)
  assert.equal(admit(captures[0], fixture).admitted, true)
  for (const artifact of ['process-0.bin', './terminal-output.bin', null, undefined]) {
    fixture.output.artifact = artifact
    assert.equal(validateNativeTuiEvidenceSequence(captures, fixture).valid, false)
    assert.equal(admit(captures[0], fixture).admitted, false)
  }
})

test('input ledger proves delivered prompt cancellation and recovery bytes', () => {
  const fixture = structuredClone(fixtureReceipt)
  const actions = [
    ['type-held-open-prompt', 'f held-open cancellation'],
    ['submit-held-open-prompt', [13]],
    ['cancel-held-open-response', [27]],
    ['type-disposable-draft', 'DISPOSABLE_DRAFT_MUST_BE_CLEARED'],
    ['clear-disposable-draft', [3]],
    ['type-recovery-prompt', 'native recovery'],
    ['move-to-recovery-start', [1]],
    ['prefix-recovery-prompt', 'f '],
    ['submit-recovery-prompt', [13]],
  ]
  fixture.inputs = actions.map(([action, data], index) => ({
    action,
    bytes: [...Buffer.from(data)],
    outputOffset: index,
    delivery: 'delivered',
  }))
  fixture.postConsent.firstPrompt.outputOffset = 2
  fixture.postConsent.cancellation.outputOffset = 3
  fixture.postConsent.recovery.outputOffset = 10
  assert.equal(admit(captures[0], fixture).admitted, true)
  assert.equal(validateNativeTuiEvidenceSequence(captures, fixture).valid, true)

  const [first, second, resumed] = captures
  const type = {
    action: 'type-native-resume',
    delivery: 'delivered',
    outputOffset: second.bytes,
    bytes: [...Buffer.from('/resume ' + first.sessionId)],
  }
  const submit = {
    ...type,
    action: 'submit-native-resume',
    bytes: [13],
    outputOffset: resumed.bytes,
  }
  const clear = { ...type, action: 'type-native-clear', bytes: [...Buffer.from('/clear')] }
  const clearEnter = { ...submit, action: 'submit-native-clear', outputOffset: second.bytes }
  const prompt = {
    ...type,
    action: 'type-second-session-prompt',
    bytes: [...Buffer.from('f second native session')],
  }
  const enter = { ...submit, action: 'submit-second-session-prompt', outputOffset: second.bytes }
  for (const [writes, valid] of [
    [[prompt, enter], true],
    [[prompt, { ...enter, outputOffset: resumed.bytes }], true],
    [[prompt, enter, type, submit], true],
    [[type, { ...submit, outputOffset: second.bytes }, prompt, enter], false],
    [[{ ...prompt, bytes: [...Buffer.from('f substituted prompt')] }, enter], false],
    [[prompt, { ...enter, bytes: [10] }], false],
    [[prompt], false],
    [[enter], false],
    [[enter, prompt], false],
    [[prompt, enter, prompt, enter], false],
    [[prompt, { ...type, action: 'terminal-readiness' }, enter], false],
    [[{ ...prompt, outputOffset: second.bytes - 1 }, enter], false],
    [[prompt, { ...enter, outputOffset: resumed.bytes + 1 }], false],
    [[{ ...clear, outputOffset: first.bytes }, clearEnter], true],
    [[clear, clearEnter, prompt, enter, type, submit], true],
    [[{ ...clear, bytes: [...Buffer.from('/help')] }, clearEnter], false],
    [[clear, { ...clearEnter, bytes: [10] }], false],
    [[clear], false],
    [[clearEnter], false],
    [[clearEnter, clear], false],
    [[clear, clearEnter, clear, clearEnter], false],
    [[clear, { ...type, action: 'terminal-readiness' }, clearEnter], false],
    [[{ ...clear, outputOffset: first.bytes - 1 }, clearEnter], false],
    [[clear, { ...clearEnter, outputOffset: second.bytes + 1 }], false],
    [[prompt, enter, clear, clearEnter], false],
    [[type, { ...submit, outputOffset: second.bytes }, clear, clearEnter], false],
    [[type, submit], true],
    [[type, { ...submit, outputOffset: second.bytes }], true],
    [[{ ...type, bytes: [...Buffer.from('/resume ' + second.sessionId)] }, submit], false],
    [[type, { ...submit, bytes: [10] }], false],
    [[type], false],
    [[submit], false],
    [[{ ...submit, outputOffset: second.bytes }, type], false],
    [[type, type, submit], false],
    [[type, submit, submit], false],
    [[type, { ...type, action: 'terminal-readiness' }, submit], false],
    [[{ ...type, outputOffset: second.bytes - 1 }, submit], false],
    [[type, { ...submit, outputOffset: resumed.bytes + 1 }], false],
  ]) {
    const replay = { ...fixture, inputs: [...fixture.inputs, ...writes] }
    assert.equal(admit(first, replay).admitted, valid)
    assert.equal(validateNativeTuiEvidenceSequence(captures, replay).valid, valid)
  }

  const consent = [
    ['select-native-workspace-consent', [27, 91, 66]],
    ['confirm-native-workspace-consent', [13]],
    ['select-native-api-key-consent', [27, 91, 65]],
    ['confirm-native-api-key-consent', [13]],
  ].map(([action, bytes]) => ({ action, bytes, outputOffset: 0, delivery: 'delivered' }))
  const [workspace, confirm, key, approve] = consent
  const ready = { ...workspace, action: 'terminal-readiness', bytes: [27, 91, 73] }
  for (const reply of [
    [27, 91, 63, 48, 117],
    [27, 91, 63, 49, 59, 50, 99],
    [27, ...Buffer.from('P>|holi-fixture(1)'), 27, 92],
    ready.bytes,
  ]) {
    for (const [bytes, valid] of [
      [reply, true],
      [reply.with(0, 13), false],
      [reply.slice(0, -1), false],
      [[...reply, 13], false],
    ]) {
      const replay = { ...fixture, inputs: [{ ...ready, bytes }, ...fixture.inputs] }
      assert.equal(admit(captures[0], replay).admitted, valid)
      assert.equal(validateNativeTuiEvidenceSequence(captures, replay).valid, valid)
    }
  }
  for (const [inputs, valid] of [
    [[workspace, confirm, ready, key, approve, ...fixture.inputs], true],
    [[workspace, confirm, { ...ready, bytes: [13] }, key, approve, ...fixture.inputs], false],
    [[workspace, confirm, { ...key, bytes: workspace.bytes }, approve, ...fixture.inputs], false],
    [[workspace, { ...confirm, bytes: [10] }, key, approve, ...fixture.inputs], false],
    [[...consent.slice(0, -1), ...fixture.inputs], false],
    [[key, approve, workspace, confirm, ...fixture.inputs], false],
    [[...consent, ...consent, ...fixture.inputs], false],
    [[...fixture.inputs, ...consent.map((input) => ({ ...input, outputOffset: 10 }))], false],
  ]) {
    const replay = { ...fixture, inputs }
    assert.equal(admit(captures[0], replay).admitted, valid)
    assert.equal(validateNativeTuiEvidenceSequence(captures, replay).valid, valid)
  }

  const help = [
    ['discover-native-commands', '/help'],
    ['submit-native-help', [13]],
    ['help-commands-tab', [27, 91, 67]],
    ['help-commands-tab', [27, 91, 67]],
    ['help-built-in-commands-tab', [27, 91, 68]],
    ['close-native-help', [27]],
  ].map(([action, data]) => ({ ...type, action, bytes: [...Buffer.from(data)] }))
  for (const [navigation, valid] of [
    [[...help, clear, clearEnter], true],
    [help.map((input) => ({ ...input, outputOffset: first.bytes })), true],
    [help.with(0, { ...help[0], outputOffset: first.bytes - 1 }), false],
    [help.map((input) => ({ ...input, outputOffset: first.bytes - 1 })), false],
    [help.with(-1, { ...help.at(-1), outputOffset: second.bytes + 1 }), false],
    [help.with(0, { ...help[0], bytes: [...Buffer.from('/exit')] }), false],
    [help.with(2, { ...help[2], bytes: [27, 91, 68] }), false],
    [help.slice(1), false],
    [help.slice(0, -1), false],
    [help.toSpliced(2, 1), false],
    [help.toSpliced(3, 0, help[2]), false],
    [[...help, ...help], false],
    [[clear, clearEnter, ...help], false],
    [[type, { ...submit, outputOffset: second.bytes }, ...help], false],
  ]) {
    const replay = { ...fixture, inputs: [...fixture.inputs, ...navigation] }
    assert.equal(admit(captures[0], replay).admitted, valid)
    assert.equal(validateNativeTuiEvidenceSequence(captures, replay).valid, valid)
  }

  const surrounded = structuredClone(fixture)
  surrounded.inputs.unshift({
    ...fixture.inputs[0],
    action: 'terminal-readiness',
    bytes: [27, 91, 73],
  })
  surrounded.inputs.push({
    ...fixture.inputs[8],
    action: 'discover-native-commands',
    bytes: [47, 104, 101, 108, 112],
    outputOffset: 10,
  })
  assert.equal(admit(captures[0], surrounded).admitted, true)
  assert.equal(validateNativeTuiEvidenceSequence(captures, surrounded).valid, true)

  for (const mutate of [
    (inputs) => {
      inputs.unshift({ ...inputs[0], action: 'unrecognized-write', bytes: [13] })
    },
    (inputs) => {
      inputs.push({ ...help[0], action: 'discover-native-commands-again' })
    },
    (inputs) => {
      inputs.splice(2, 0, { ...inputs[1], action: 'terminal-readiness' })
    },
    (inputs) => {
      inputs[0].outputOffset = -1
    },
    (inputs) => {
      inputs[2].outputOffset = 1
    },
    (inputs) => {
      inputs[2].delivery = 'uncertain'
    },
    (inputs) => {
      inputs[2].bytes = [92, 120, 49, 98]
    },
    (inputs) => {
      inputs[2].bytes = [13]
    },
    (inputs) => {
      inputs[2].action = 'cancel-held-open-response-again'
    },
    (inputs) => {
      inputs[2].outputOffset = 0
    },
    (inputs) => {
      inputs[3].outputOffset = 1
    },
    (inputs) => {
      inputs[8].outputOffset = fixture.output.bytes + 1
    },
    (inputs) => {
      inputs.splice(2, 1)
    },
    (inputs) => {
      inputs.push({ ...inputs[2] })
    },
  ]) {
    const invalid = structuredClone(fixture)
    mutate(invalid.inputs)
    assert.equal(admit(captures[0], invalid).admitted, false)
    assert.equal(validateNativeTuiEvidenceSequence(captures, invalid).valid, false)
  }
})

test('a request ledger binds cancellation, recovery and second-session prompts in order', () => {
  const request = (...messages) => ({ body: { messages } })
  const user = (content) => ({ role: 'user', content })
  const probe = { method: 'GET', url: '/probe', status: 404 }
  const held = request(user('f held-open cancellation'))
  const recovery = request(
    user('f held-open cancellation'),
    user([
      { type: 'text', text: '<system-reminder>context</system-reminder>' },
      { type: 'text', text: '[Request interrupted by user]' },
      { type: 'text', text: 'f native ' },
      { type: 'text', text: 'recovery' },
    ]),
  )
  const navigation = request(
    user([
      { type: 'text', text: 'f second ' },
      { type: 'text', text: 'native session' },
    ]),
  )
  const missingBlocks = [
    [request(user([, { type: 'text', text: 'f held-open cancellation' }])), recovery, navigation],
    [
      held,
      request(user([{ type: 'text', text: 'f native ' }, , { type: 'text', text: 'recovery' }])),
      navigation,
    ],
    [held, recovery, request(user([{ type: 'text', text: 'f second native session' }, ,]))],
  ]
  const atLimit = [...Array(5).fill(probe), held, recovery, navigation]
  const valid = [
    atLimit,
    [probe, held, recovery, navigation],
    [
      { ...held, body: { ...held.body, model: 'fixture' } },
      { ...recovery, status: 200 },
      { ...navigation, malformed: false },
    ],
    [held, recovery, { ...navigation, method: 'POST', url: '/v1/messages?beta=true' }],
  ]
  for (const requests of [
    ...valid,
    ...missingBlocks,
    ...JSON.parse(JSON.stringify(missingBlocks)),
    [...atLimit, probe],
    [held, , recovery, navigation],
    ...[null, false, 0, '/probe', []].map((entry) => [held, recovery, navigation, entry]),
    null,
    [],
    [probe],
    [held],
    [held, recovery],
    [held, recovery, recovery],
    [held, recovery, request(user('f second native session'), user('wrong'))],
    [held, recovery, navigation, navigation],
    [{ ...held, body: { ...held.body, model: '' } }, recovery, navigation],
    [held, { ...recovery, body: { ...recovery.body, model: null } }, navigation],
    [held, { ...recovery, malformed: true }, navigation],
    [held, recovery, { ...navigation, status: 404 }],
    [{ ...held, method: 'GET' }, recovery, navigation],
    [held, { ...recovery, url: '/v1/messages/count_tokens' }, navigation],
    [held, recovery, { ...navigation, url: '/probe' }],
    [held, recovery, { ...navigation, method: null }],
    [held, recovery, { ...navigation, url: ['/v1/messages'] }],
    [held, recovery, { ...navigation, url: '/v1/messages?beta=true#fragment' }],
    [recovery, held, navigation],
    [held, request(user('f native recovery'), user('native recovery')), navigation],
    [held, { url: '/v1/messages?beta=true', body: { messages: null } }, recovery, navigation],
    [held, { url: '/v1/messages', malformed: true }, recovery, navigation],
    [held, request(user('f native recovery'), null), navigation],
    [held, request(user([null])), navigation],
    [held, { body: { messages: {} } }, recovery, navigation],
  ]) {
    const fixture = { ...fixtureReceipt, requests }
    for (const capture of captures)
      assert.equal(admit(capture, fixture).admitted, valid.includes(requests))
    assert.equal(
      validateNativeTuiEvidenceSequence(captures, fixture).valid,
      valid.includes(requests),
    )
  }
})

test('replay counts compact UTF-8 body bytes across the entire request ledger', () => {
  const turns = ['f held-open cancellation', 'f native recovery', 'f second native session'].map(
    (content) => ({
      body: { messages: [{ role: 'user', content }], system: '界'.repeat(200_000) },
    }),
  )
  const check = (extra, expected) => {
    const fixture = {
      ...fixtureReceipt,
      requests: [{ url: '/probe', status: 404 }, ...turns, ...extra],
    }
    for (const capture of captures) assert.equal(admit(capture, fixture).admitted, expected)
    assert.equal(validateNativeTuiEvidenceSequence(captures, fixture).valid, expected)
  }
  const used = turns.reduce((total, { body }) => total + Buffer.byteLength(JSON.stringify(body)), 0)
  turns[0].body.system += 'x'.repeat(2_000_000 - used)
  check([], true)
  turns[2].body.system += 'x'
  check([], false)
  turns[2].body.system = turns[2].body.system.slice(0, -1)
  check([{ url: '/other', body: 0 }], false)
  turns[0].body.system = turns[0].body
  check([], false)
})

test('replay distinguishes accepted and rejected loopback model requests', async (t) => {
  for (const model of ['fixture', '', null]) {
    const { server, port, requests } = await startModelServer()
    t.after(() => new Promise((resolve) => server.close(resolve)))
    const accepted = model === 'fixture'
    for (const content of [
      'f held-open cancellation',
      'f native recovery',
      'f second native session',
    ]) {
      const response = await fetch(`http://127.0.0.1:${port}/v1/messages`, {
        method: 'POST',
        body: JSON.stringify({ model, messages: [{ role: 'user', content }] }),
      })
      await response.text()
      assert.equal(response.status, accepted ? 200 : 404)
    }
    const fixture = { ...fixtureReceipt, requests }
    for (const capture of captures) assert.equal(admit(capture, fixture).admitted, accepted)
    assert.equal(validateNativeTuiEvidenceSequence(captures, fixture).valid, accepted)
  }
})

test('reported consent must approve the native API key', () => {
  const approved = { kind: 'native-api-key-consent', approved: true }
  for (const [decisionNeeded, valid] of [
    [approved, true],
    [{ ...approved, approved: false }, false],
    [{ ...approved, approved: 'true' }, false],
    [{ kind: 'unrelated-native-selector', approved: true }, false],
    [null, false],
  ]) {
    const fixture = { ...fixtureReceipt, decisionNeeded }
    for (const capture of captures) assert.equal(admit(capture, fixture).admitted, valid)
    assert.equal(validateNativeTuiEvidenceSequence(captures, fixture).valid, valid)
  }
})

test('recorded Claude sequence verdict must agree with independent replay', () => {
  const evidence = { captures: structuredClone(captures) }
  const fixture = { ...fixtureReceipt, evidence }
  evidence.sequence = validateNativeTuiEvidenceSequence(evidence.captures, fixture)
  assert.equal(validateNativeTuiEvidenceSequence(captures, fixture).valid, true)
  assert.equal(admit(captures[0], fixture).admitted, true)
  for (const sequence of [
    null,
    {},
    { valid: 'true' },
    { valid: false, reason: 'checkpoint-sequence' },
    { valid: true, reason: 'checkpoint-sequence' },
  ]) {
    const conflicting = { ...fixtureReceipt, evidence: { captures, sequence } }
    assert.equal(admit(captures[0], conflicting).admitted, false)
    assert.equal(validateNativeTuiEvidenceSequence(captures, conflicting).valid, false)
  }
  evidence.captures[1].sessionId = captures[0].sessionId
  assert.equal(validateNativeTuiEvidenceSequence(evidence.captures, fixture).valid, false)
  assert.equal(admit(captures[0], fixture).admitted, false)
})

test('embedded Claude captures must form the same complete replay', () => {
  const evidence = { outcome: 'unverified', captures: structuredClone(captures) }
  const fixture = { ...fixtureReceipt, evidence }
  assert.deepEqual(validateNativeTuiEvidenceSequence(evidence.captures, fixture), { valid: true })
  for (const receipt of captures) assert.equal(admit(receipt, fixture).admitted, true)
  const wrongSession = structuredClone(captures)
  wrongSession[1].sessionId = captures[0].sessionId
  for (const invalid of [
    null,
    {},
    { captures: [] },
    { captures: captures.toReversed() },
    { captures: wrongSession },
  ]) {
    const conflicting = { ...fixtureReceipt, evidence: invalid }
    assert.equal(admit(captures[0], conflicting).admitted, false)
    assert.equal(validateNativeTuiEvidenceSequence(captures, conflicting).valid, false)
  }
  evidence.captures[1].outputSha256 = captures[0].outputSha256
  assert.equal(admit(captures[1], fixture).admitted, false)
  assert.equal(validateNativeTuiEvidenceSequence(captures, fixture).valid, false)
})

test('completed Claude replay cannot claim verified link and control provenance', () => {
  const outcome = 'unverified'
  const evidence = { captures, sequence: { valid: true } }
  const remaining = ['native link/control provenance and consumed integration']
  for (const [summary, valid] of [
    [{ outcome }, true],
    [{ remaining }, true],
    [{ outcome, remaining }, true],
    [{ outcome, evidence: { ...evidence, outcome } }, true],
    [{ outcome, evidence: { ...evidence, outcome: 'verified' } }, false],
    [{ evidence: { ...evidence, outcome: null } }, false],
    [{ evidence: { ...evidence, outcome: undefined } }, false],
    [{ outcome: 'verified', remaining }, false],
    [{ outcome: null }, false],
    [{ outcome, remaining: [] }, false],
    [{ remaining: null }, false],
    [{ remaining: [...remaining, 'native session identity through navigation/resume'] }, false],
    [{ remaining: ['post-trust typing, cancellation and shortcuts'] }, false],
  ]) {
    const fixture = { ...fixtureReceipt, ...summary }
    assert.equal(admit(captures[0], fixture).admitted, valid)
    assert.equal(validateNativeTuiEvidenceSequence(captures, fixture).valid, valid)
  }
})

test('verified navigation requires exactly three native requests when reported', () => {
  for (const nativeRequests of [3, 2, 4, null, '3']) {
    const fixture = { ...fixtureReceipt, nativeRequests }
    const valid = nativeRequests === 3
    for (const capture of captures) assert.equal(admit(capture, fixture).admitted, valid)
    assert.equal(validateNativeTuiEvidenceSequence(captures, fixture).valid, valid)
  }
})

test('captures retain the binary identity recorded before the fixture changes', () => {
  const fixture = structuredClone(fixtureReceipt)
  const receipts = captures.map((capture) =>
    captureNativeTuiEvidence({
      ...capture,
      bytes: output.subarray(0, capture.bytes),
      provenance: fixture.provenance,
    }),
  )
  fixture.provenance.binarySha256 = 'e'.repeat(64)
  for (const receipt of receipts) {
    assert.equal(admit(receipt, fixture).admitted, false)
    assert.equal(admit(receipt, fixtureReceipt).admitted, true)
  }
  assert.equal(validateNativeTuiEvidenceSequence(receipts, fixture).valid, false)
  assert.equal(validateNativeTuiEvidenceSequence(receipts, fixtureReceipt).valid, true)
})

test('changing a navigation checkpoint cannot reassign an earlier capture', () => {
  const checkpoint = structuredClone(fixtureReceipt.navigation.first)
  const bytes = output.subarray(0, captures[0].bytes)
  const receipt = captureNativeTuiEvidence({ ...captures[0], bytes, checkpoint })
  checkpoint.processId += 1
  assert.equal(admit(receipt).admitted, true)
})

for (const processId of [1, 2, 0x7fffffff, 0x80000000]) {
  test(`checks native checkpoint PID ${processId} at capture creation`, () => {
    for (const capture of captures) {
      const bytes = output.subarray(0, capture.bytes)
      const checkpoint = { ...capture.checkpoint, processId }
      const input = { ...capture, bytes, checkpoint }
      if (processId === 1 || processId === 0x80000000) {
        assert.throws(() => captureNativeTuiEvidence(input), TypeError)
      } else {
        assert.equal(captureNativeTuiEvidence(input).checkpoint.processId, processId)
      }
    }
  })
}

for (const sessionId of ['other', ' ', captures[1].sessionId.toUpperCase()]) {
  test(`refuses a consistent but invalid native session ID: ${JSON.stringify(sessionId)}`, () => {
    const snapshots = structuredClone(captures)
    const fixture = structuredClone(fixtureReceipt)
    const second = snapshots[1]
    second.sessionId = sessionId
    second.checkpoint.sessionId = sessionId
    fixture.ownership.checkpoints[1].sessionId = sessionId
    fixture.navigation.second.sessionId = sessionId

    assert.equal(validateNativeTuiEvidenceSequence(snapshots, fixture).valid, false)
    for (const snapshot of snapshots) assert.equal(admit(snapshot, fixture).admitted, false)
    const bytes = output.subarray(0, second.bytes)
    assert.throws(() => captureNativeTuiEvidence({ ...second, bytes }), TypeError)
  })
}

test('requires a fixture ending at the resumed checkpoint to agree on the output digest', () => {
  const resumed = captures[2]
  const fixture = structuredClone(fixtureReceipt)
  fixture.output.bytes = resumed.bytes
  fixture.output.sha256 = resumed.outputSha256
  assert.equal(admit(resumed, fixture).admitted, true)
  assert.equal(validateNativeTuiEvidenceSequence(captures, fixture).valid, true)

  fixture.output.sha256 = fixtureReceipt.output.sha256
  assert.equal(admit(resumed, fixture).admitted, false)
  assert.equal(validateNativeTuiEvidenceSequence(captures, fixture).valid, false)
})

test('distinguishes a removed runtime directory from a retained runtime marker', () => {
  const fixture = structuredClone(fixtureReceipt)
  fixture.cleanup.runtimeDirectory = '/tmp/claude-runtime'
  assert.equal(admit(captures[0], fixture).admitted, true)
  assert.equal(validateNativeTuiEvidenceSequence(captures, fixture).valid, true)

  for (const marker of [fixture.cleanup.runtimeDirectory, '', false, null]) {
    fixture.cleanup.retainedRuntime = marker
    assert.equal(admit(captures[0], fixture).admitted, false)
    assert.equal(validateNativeTuiEvidenceSequence(captures, fixture).valid, false)
  }
})

test('admits explicitly started processes', () => {
  const fixture = structuredClone(fixtureReceipt)
  for (const process of fixture.cleanup.processes) process.started = true
  assert.equal(admit(captures[0], fixture).admitted, true)
  assert.equal(validateNativeTuiEvidenceSequence(captures, fixture).valid, true)
})

test('admits a nonzero byte exit and a closed listener at the upper port limit', () => {
  const fixture = structuredClone(fixtureReceipt)
  fixture.cleanup.processes.find((p) => p.label === 'listing-initial').nativeExit = {
    code: 255,
    signal: null,
  }
  fixture.cleanup.listener.port = 65535
  assert.equal(admit(captures[0], fixture).admitted, true)
  assert.equal(validateNativeTuiEvidenceSequence(captures, fixture).valid, true)
})

test('admits sequential listings that reuse PIDs and exit by Darwin signal', () => {
  const fixture = withListings(5)
  for (const process of fixture.cleanup.processes.filter((p) => /^listing-[12]$/.test(p.label))) {
    process.supervisorPid = 2
    process.anchorPid = 3
    process.nativePid = 0x7fffffff
    process.nativeExit = { code: null, signal: 31 }
  }
  assert.equal(admit(captures[0], fixture).admitted, true)
  assert.equal(validateNativeTuiEvidenceSequence(captures, fixture).valid, true)
})

for (const [name, signal] of Object.entries({
  SIGSTOP: 17,
  SIGTSTP: 18,
  SIGCONT: 19,
  SIGTTIN: 21,
  SIGTTOU: 22,
})) {
  test(`rejects Darwin ${name} as a terminal status for archived processes`, () => {
    for (const label of ['tui', 'listing-1']) {
      const fixture = withListings(4)
      fixture.cleanup.processes.find((p) => p.label === label).nativeExit = { code: null, signal }
      for (const capture of captures) assert.equal(admit(capture, fixture).admitted, false)
      assert.equal(validateNativeTuiEvidenceSequence(captures, fixture).valid, false)
    }
  })
}

for (const label of ['containment', 'version']) {
  for (const nativeExit of [
    { code: 1, signal: null },
    { code: null, signal: 9 },
  ]) {
    test(`rejects a ${label} probe terminated by ${nativeExit.signal ? 'signal' : 'nonzero exit'}`, () => {
      const fixture = structuredClone(fixtureReceipt)
      fixture.cleanup.processes.find((p) => p.label === label).nativeExit = nativeExit
      assert.equal(admit(captures[0], fixture).admitted, false)
      assert.equal(validateNativeTuiEvidenceSequence(captures, fixture).valid, false)
    })
  }
}

function withListings(count) {
  const fixture = structuredClone(fixtureReceipt)
  const processes = fixture.cleanup.processes
  const first = processes.find((p) => p.label === 'listing-1')
  for (let i = 4; i <= count; i++) {
    processes.push({
      ...first,
      label: 'listing-' + i,
      supervisorPid: 20000 + i * 3,
      anchorPid: 20001 + i * 3,
      nativePid: 20002 + i * 3,
    })
  }
  return fixture
}

test('recorded commands match discovery and listing exits across ownership retries', () => {
  const fixture = withListings(5)
  const processes = fixture.cleanup.processes.reverse()
  processes.find((p) => p.label === 'listing-1').nativeExit = { code: 1, signal: null }
  processes.find((p) => p.label === 'listing-initial').nativeExit = { code: 2, signal: null }
  const success = { code: 0, signal: null }
  const commands = [
    { args: ['--help'], exit: success, output: 'Claude Code' },
    { args: ['agents', '--help'], exit: success, output: 'interactive sessions --json' },
    ...[1, 0, 0, 2, 0, 0].map((code) => ({
      args: ['agents', '--json', '--all'],
      exit: { code, signal: null },
      output: code ? '' : '[]',
    })),
  ]
  const check = (entries, expected) => {
    fixture.nativeEvidence = { screens: navigationScreens(), commands: entries }
    assert.equal(admit(captures[0], fixture).admitted, expected)
    assert.equal(validateNativeTuiEvidenceSequence(captures, fixture).valid, expected)
  }
  check(commands, true)
  for (const invalid of [null, [], commands.slice(1), [...commands, commands[2]]])
    check(invalid, false)
  for (const mutate of [
    (entries) => entries.reverse(),
    (entries) => (entries[0].exit = { code: 3, signal: null }),
    (entries) => (entries[1].output = 'interactive'),
    (entries) => (entries[1].output = '--json'),
    (entries) => (entries[2].args = ['--version']),
    (entries) => (entries[3].output = null),
    (entries) => (entries[5].exit = success),
    (entries) => entries.splice(3, 0, ...entries.splice(5, 1)),
    (entries) => entries.splice(6, 0, ...entries.splice(5, 1)),
  ]) {
    const entries = structuredClone(commands)
    mutate(entries)
    check(entries, false)
  }
})

test('admits reordered cleanup through the final allowed listing retry', () => {
  const fixture = withListings(12)
  fixture.cleanup.processes.find((p) => p.label === 'listing-11').nativeExit = {
    code: 255,
    signal: null,
  }
  fixture.cleanup.processes.reverse()
  for (const capture of captures) assert.equal(admit(capture, fixture).admitted, true)
  assert.equal(validateNativeTuiEvidenceSequence(captures, fixture).valid, true)
})

test('reported Claude commands identify one binary across probes, sessions and retries', () => {
  const fixture = withListings(4)
  const processes = fixture.cleanup.processes.reverse()
  processes.find((p) => p.label === 'containment').command = '/fixture/node'
  processes.find((p) => p.label === 'listing-3').nativeExit = { code: 1, signal: null }
  const launches = processes.filter((p) => p.label !== 'containment')
  const binary = '/fixture/Claude Code/claude'
  for (const launch of launches) {
    launch.command = binary
    assert.equal(admit(captures[0], fixture).admitted, true)
    assert.equal(validateNativeTuiEvidenceSequence(captures, fixture).valid, true)
  }
  for (const launch of launches) {
    launch.command = '/other/claude'
    assert.equal(admit(captures[0], fixture).admitted, false, launch.label)
    assert.equal(validateNativeTuiEvidenceSequence(captures, fixture).valid, false, launch.label)
    launch.command = binary
  }
})

test('a lone reported Claude command must be an absolute executable path', () => {
  const fixture = structuredClone(fixtureReceipt)
  const tui = fixture.cleanup.processes.find((p) => p.label === 'tui')
  for (const command of [null, 42, '', '  ', 'claude', 'C:\claude', '/fixture/claude\0other']) {
    tui.command = command
    assert.equal(admit(captures[0], fixture).admitted, false)
    assert.equal(validateNativeTuiEvidenceSequence(captures, fixture).valid, false)
  }
})

test('reported listing arguments must identify session discovery even on failed retries', () => {
  const fixture = withListings(4)
  const listings = fixture.cleanup.processes.filter((p) => p.label.startsWith('listing-'))
  const expected = ['agents', '--json', '--all']
  for (const listing of listings) listing.args = expected
  listings.find((p) => p.label === 'listing-3').nativeExit = { code: 1, signal: null }
  assert.equal(admit(captures[0], fixture).admitted, true)
  assert.equal(validateNativeTuiEvidenceSequence(captures, fixture).valid, true)
  for (const listing of listings) {
    for (const args of [
      null,
      '--help',
      ['--help'],
      ['agents', '--json'],
      [...expected, '--help'],
    ]) {
      listing.args = args
      assert.equal(admit(captures[0], fixture).admitted, false, listing.label)
      assert.equal(validateNativeTuiEvidenceSequence(captures, fixture).valid, false, listing.label)
    }
    listing.args = expected
  }
})

test('reported probe and interactive arguments must match their native commands', () => {
  const fixture = structuredClone(fixtureReceipt)
  const processes = fixture.cleanup.processes.reverse()
  const commands = {
    version: ['--version'],
    help: ['--help'],
    'agents-help': ['agents', '--help'],
    tui: [],
  }
  for (const [label, args] of Object.entries(commands)) {
    const process = processes.find((p) => p.label === label)
    for (const invalid of [
      null,
      args.join(' '),
      ['--version', '--help'],
      args.length ? [] : ['--help'],
    ]) {
      process.args = invalid
      assert.equal(admit(captures[0], fixture).admitted, false, label)
      assert.equal(validateNativeTuiEvidenceSequence(captures, fixture).valid, false, label)
    }
    process.args = args
    assert.equal(admit(captures[0], fixture).admitted, true, label)
    assert.equal(validateNativeTuiEvidenceSequence(captures, fixture).valid, true, label)
  }
})

function hookReceipt(pid) {
  const hook = fixtureReceipt.cleanup.hooks[0]
  return { ...hook, pid, identity: hook.identity.replace(/^\d+/, String(pid)) }
}

test('recorded native hook payloads agree with the bounded raw JSON', () => {
  const observed = fixtureReceipt.cleanup.hooks.map(({ pid }) => ({ hookPid: pid }))
  const native = {
    hook_event_name: 'SessionStart',
    session_id: fixtureReceipt.navigation.first.sessionId,
  }
  const raw = JSON.stringify(native)
  const json = JSON.stringify({ prompt: 'é' })
  const limit = json + ' '.repeat(65536 - Buffer.byteLength(json))
  for (const [payload, valid] of [
    [{ native }, true],
    [
      {
        native,
        raw: JSON.stringify(
          { session_id: native.session_id, hook_event_name: 'SessionStart' },
          null,
          2,
        ),
      },
      true,
    ],
    [{ native: JSON.parse(limit), raw: limit }, true],
    [{ native: JSON.parse(limit), raw: limit + ' ' }, false],
    [{ native: { ...native, hook_event_name: 'UserPromptSubmit' }, raw }, false],
    [{ raw }, false],
    [{ native, raw: '{' }, false],
    [{ native, raw: null }, false],
    [{ native: null, raw: 'null' }, false],
    [{ native: [], raw: '[]' }, false],
  ]) {
    const hooks = [...observed, { ...observed[0], ...payload }]
    const fixture = { ...fixtureReceipt, nativeEvidence: { screens: navigationScreens(), hooks } }
    assert.equal(validateNativeTuiEvidenceSequence(captures, fixture).valid, valid)
    assert.equal(admit(captures[0], fixture).admitted, valid)
  }
})

test('recorded hook parents match the original process row by hook PID', () => {
  const fixture = structuredClone(fixtureReceipt)
  const [first, second] = fixture.cleanup.hooks
  const parent = 31001
  first.identity = first.identity.replace(/^\d+\s+\d+/, `${first.pid}\t${parent}`)
  const hooks = fixture.cleanup.hooks.map(({ pid }) => ({ hookPid: pid })).reverse()
  hooks[0].hookParentPid = fixture.navigation.first.processId
  fixture.nativeEvidence = { screens: navigationScreens(), hooks }
  for (const hookParentPid of [
    parent,
    fixture.navigation.first.processId,
    second.pid,
    String(parent),
    null,
    undefined,
  ]) {
    hooks.at(-1).hookParentPid = hookParentPid
    const valid = hookParentPid === parent
    assert.equal(validateNativeTuiEvidenceSequence(captures, fixture).valid, valid)
    assert.equal(admit(captures[0], fixture).admitted, valid)
  }
})

test('Claude hooks cannot report the terminal supervisor or anchor as their parent', () => {
  const fixture = structuredClone(fixtureReceipt)
  const tui = fixture.cleanup.processes.find((process) => process.label === 'tui')
  const hook = fixture.cleanup.hooks.at(-1)
  const original = hook.identity
  for (const parent of [tui.supervisorPid, tui.anchorPid]) {
    hook.identity = original.replace(String(tui.nativePid), String(parent))
    assert.equal(validateNativeTuiEvidenceSequence(captures, fixture).valid, false)
    assert.equal(admit(captures[0], fixture).admitted, false)
  }
})

test('replays supplied Claude hook ancestry only when it reaches the terminal owner', () => {
  const fixture = structuredClone(fixtureReceipt)
  const { processId, terminal } = fixture.navigation.first
  const { anchorPid, supervisorPid } = fixture.cleanup.processes.find(
    (process) => process.label === 'tui',
  )
  const owner = [
    processId,
    anchorPid,
    anchorPid,
    terminal,
    'Mon Jan 01 00:00:00 2024 /usr/bin/claude',
  ].join(' ')
  const hooks = fixture.cleanup.hooks.map(({ pid }) => ({ hookPid: pid })).reverse()
  fixture.nativeEvidence = { screens: navigationScreens(), hooks }
  const [first, second] = fixture.cleanup.hooks
  hooks.at(-2).ancestry = [second.identity, owner]
  const direct = first.identity
  const check = (ancestry, expected) => {
    hooks.at(-1).ancestry = ancestry
    assert.equal(validateNativeTuiEvidenceSequence(captures, fixture).valid, expected)
    assert.equal(admit(captures[0], fixture).admitted, expected)
  }
  check([direct, owner], true)
  first.identity = direct.replace(String(processId), '32000')
  const row = (pid, parent) => [pid, parent, pid, '?? Mon Jan 01 00:00:00 2024 /bin/sh'].join(' ')
  const chain = (count) => [
    first.identity,
    ...Array.from({ length: count }, (_, i) =>
      row(32000 + i, i === count - 1 ? processId : 32001 + i),
    ),
    owner,
  ]
  check(chain(1), true)
  check(chain(6), true)
  for (const ancestry of [
    null,
    [],
    ['unrelated'],
    [direct, owner],
    chain(7),
    [first.identity, row(32000, supervisorPid), row(supervisorPid, processId), owner],
    [first.identity, row(32000, anchorPid), row(anchorPid, processId), owner],
    [first.identity, owner],
    [first.identity, row(32000, 32001)],
    [first.identity, row(32000, 32000), row(32000, processId), owner],
    [first.identity, row(32000, processId).replace('00:00:00', '99:99:99'), owner],
    [first.identity, row(32000, processId), owner.replace(terminal, '??')],
    [first.identity, row(32000, processId), owner.replace('00:00:00', '00:01:00')],
  ])
    check(ancestry, false)
})

test('recorded Claude hook owners must identify the native terminal process', () => {
  const owner = fixtureReceipt.navigation.first.processId
  const hooks = fixtureReceipt.cleanup.hooks.map(({ pid }) => ({ hookPid: pid })).reverse()
  hooks[0].claudePid = String(owner)
  const fixture = { ...fixtureReceipt, nativeEvidence: { screens: navigationScreens(), hooks } }
  for (const [claudePid, valid] of [
    [owner, true],
    [String(owner), true],
    [owner + 1, false],
    [String(owner + 1), false],
    ['0' + owner, false],
    [' ' + owner, false],
    [[owner], false],
    [null, false],
    [undefined, false],
  ]) {
    hooks.at(-1).claudePid = claudePid
    assert.equal(validateNativeTuiEvidenceSequence(captures, fixture).valid, valid)
    assert.equal(admit(captures[0], fixture).admitted, valid)
  }
})

test('recorded hook working directories identify one vault across sessions', () => {
  const observed = fixtureReceipt.cleanup.hooks.map(({ pid }) => ({ hookPid: pid }))
  const vault = '/tmp/notes café'
  const first = { ...observed[0], native: { cwd: vault, session_id: captures[0].sessionId } }
  for (const [prefix, cwd, valid] of [
    [[first], vault, true],
    [[first], '/other', false],
    [[first], vault + '/', false],
    ...['relative', '', '/bad\0path', null, 1, undefined].map((value) => [[], value, false]),
  ]) {
    const native = { cwd, session_id: captures[1].sessionId }
    const last = { ...observed.at(-1), native, raw: JSON.stringify(native) }
    const hooks = [...prefix, ...observed, last]
    const fixture = { ...fixtureReceipt, nativeEvidence: { screens: navigationScreens(), hooks } }
    assert.equal(validateNativeTuiEvidenceSequence(captures, fixture).valid, valid)
    assert.equal(admit(captures[0], fixture).admitted, valid)
  }
})

test('recorded hook claims match native events and session IDs when supplied', () => {
  const observed = fixtureReceipt.cleanup.hooks.map(({ pid }) => ({ hookPid: pid }))
  const session_id = fixtureReceipt.navigation.first.sessionId
  for (const [native, valid] of [
    [{ hook_event_name: 'SessionStart', session_id }, true],
    [{ hook_event_name: 'UserPromptSubmit' }, true],
    [{ session_id, prompt: 'hello' }, true],
    [{ hook_event_name: 'Stop', session_id }, false],
    [{ hook_event_name: null }, false],
    [{ session_id: 'not-a-session' }, false],
    [{ session_id: null }, false],
    [null, false],
    [[], false],
    ['SessionStart', false],
  ]) {
    for (const payload of [{ native }, { native, raw: JSON.stringify(native) }]) {
      const hooks = [{ ...observed[0], ...payload }, ...observed]
      const fixture = { ...fixtureReceipt, nativeEvidence: { screens: navigationScreens(), hooks } }
      assert.equal(validateNativeTuiEvidenceSequence(captures, fixture).valid, valid)
      assert.equal(admit(captures[0], fixture).admitted, valid)
    }
  }
})

test('recorded hook epochs stay within terminal output and never move backwards', () => {
  const observed = fixtureReceipt.cleanup.hooks.map(({ pid }) => ({ hookPid: pid }))
  const at = (outputEpoch) => ({ ...observed[0], outputEpoch })
  for (const [hooks, valid] of [
    [[at(0), ...observed, at(output.length), at(output.length)], true],
    [[at(2), ...observed, at(1)], false],
    ...[-1, 0.5, output.length + 1, '1', null, undefined].map((epoch) => [
      [...observed, at(epoch)],
      false,
    ]),
  ]) {
    const fixture = { ...fixtureReceipt, nativeEvidence: { screens: navigationScreens(), hooks } }
    assert.equal(validateNativeTuiEvidenceSequence(captures, fixture).valid, valid)
    assert.equal(admit(captures[0], fixture).admitted, valid)
  }
})

test('recorded hook generations follow navigation through the final checkpoint', () => {
  const observed = fixtureReceipt.cleanup.hooks.map(({ pid }) => ({ hookPid: pid }))
  const at = (generation) => ({ ...observed[0], generation })
  for (const [hooks, valid] of [
    [[at(0), at(1), ...observed, at(1), at(3)], true],
    [[at(2), ...observed, at(1)], false],
    ...[-1, 0.5, 4, '1', null, undefined].map((generation) => [
      [...observed, at(generation)],
      false,
    ]),
  ]) {
    const fixture = { ...fixtureReceipt, nativeEvidence: { screens: navigationScreens(), hooks } }
    assert.equal(validateNativeTuiEvidenceSequence(captures, fixture).valid, valid)
    assert.equal(admit(captures[0], fixture).admitted, valid)
  }
})

test('each ownership checkpoint needs a possible session start in recorded hooks', () => {
  const hooks = fixtureReceipt.cleanup.hooks.map(({ pid }, index) => {
    const { generation, outputEpoch, sessionId } = captures[Math.floor(index / 2)].checkpoint
    return {
      hookPid: pid,
      generation,
      outputEpoch,
      native: {
        session_id: sessionId,
        hook_event_name: index % 2 ? 'SessionStart' : 'UserPromptSubmit',
      },
    }
  })
  const fixture = { ...fixtureReceipt, nativeEvidence: { screens: navigationScreens(), hooks } }
  const check = (expected) => {
    assert.equal(validateNativeTuiEvidenceSequence(captures, fixture).valid, expected)
    assert.equal(admit(captures[0], fixture).admitted, expected)
  }
  check(true)
  for (const index of [1, 3, 5]) {
    const start = hooks[index]
    hooks[index] = { ...start, native: { hook_event_name: 'UserPromptSubmit' } }
    check(false)
    hooks[index] = { ...start, native: { session_id: captures[index === 3 ? 0 : 1].sessionId } }
    check(false)
    hooks[index] = { hookPid: start.hookPid }
    check(true)
    hooks[index] = start
  }
  hooks[1].outputEpoch++
  check(false)
  delete hooks[1].outputEpoch
  hooks[1].generation = 1
  check(false)
})

test('hook generations and output epochs agree with ownership checkpoints', () => {
  const observed = fixtureReceipt.cleanup.hooks.map(({ pid }) => ({ hookPid: pid }))
  const [first, second, resumed] = captures.map((capture) => capture.outputEpoch)
  for (const [generation, outputEpoch, valid] of [
    [0, second, true],
    [0, second + 1, false],
    [1, first - 1, false],
    [1, first, true],
    [1, second, true],
    [2, first, true],
    [2, resumed, true],
    [2, resumed + 1, false],
    [3, second - 1, false],
    [3, second, true],
    [3, output.length, true],
  ]) {
    const hooks = [...observed, { ...observed[0], generation, outputEpoch }]
    const fixture = { ...fixtureReceipt, nativeEvidence: { screens: navigationScreens(), hooks } }
    assert.equal(validateNativeTuiEvidenceSequence(captures, fixture).valid, valid)
    assert.equal(admit(captures[0], fixture).admitted, valid)
  }
})

test('recorded hook observations cover exactly the cleaned processes', () => {
  const observed = fixtureReceipt.cleanup.hooks.map(({ pid }) => ({ hookPid: pid })).reverse()
  const full = [...observed, ...Array(32 - observed.length).fill(observed[0])]
  for (const [hooks, valid] of [
    [observed, true],
    [full, true],
    [[...full, observed[0]], false],
    [observed.slice(1), false],
    [[...observed, { hookPid: 99999 }], false],
    [[...observed, ,], false],
    [[...observed, null], false],
    [null, false],
    [undefined, false],
  ]) {
    const fixture = { ...fixtureReceipt, nativeEvidence: { screens: navigationScreens(), hooks } }
    assert.equal(validateNativeTuiEvidenceSequence(captures, fixture).valid, valid)
    assert.equal(admit(captures[0], fixture).admitted, valid)
  }
})

test('checks hook process rows without assuming a direct parent, locale or single-word command', () => {
  const fixture = structuredClone(fixtureReceipt)
  const hook = fixture.cleanup.hooks.at(-1)
  const start = 'Tue Mar  3 12:34:56 2026'
  const tail = 'ttys001 ' + start + ' /Applications/My Tools/node'
  for (const date of [start, '日 12/27 01:14:55 2026', '2026년 12월 27일 일요일 01시 15분 00초']) {
    hook.identity = hook.pid + '\t234  345 ttys001 ' + date + ' /Applications/My Tools/node'
    assert.equal(admit(captures[0], fixture).admitted, true, date)
    assert.equal(validateNativeTuiEvidenceSequence(captures, fixture).valid, true, date)
    hook.identity = hook.pid + ' 234 345 ?? ' + date
    assert.equal(admit(captures[0], fixture).admitted, false, date)
    assert.equal(validateNativeTuiEvidenceSequence(captures, fixture).valid, false, date)
  }
  for (const row of [
    'garbage',
    '0 345 ' + tail,
    '234 2147483648 ' + tail,
    '234 3e2 ' + tail,
    '234 345 ??',
    '234 345 ' + start + ' node',
    '234 345 ?? ' + start + '\nnode',
  ]) {
    hook.identity = hook.pid + ' ' + row
    for (const capture of captures) assert.equal(admit(capture, fixture).admitted, false, row)
    assert.equal(validateNativeTuiEvidenceSequence(captures, fixture).valid, false, row)
  }
})

test('checks hook start times before any clock-like command arguments', () => {
  const fixture = structuredClone(fixtureReceipt)
  const hook = fixture.cleanup.hooks.at(-1)
  for (const [clock, valid] of [
    ['00:00:00', true],
    ['23.59.59', true],
    ['23시 59분 60초', true],
    ['24:00:00', false],
    ['12.60.00', false],
    ['12시 34분 61초', false],
    ['99:99:99', false],
  ]) {
    hook.identity = hook.pid + ' 234 345 ?? Tue Mar 3 ' + clock + ' 2026 /My Tools 12:34:56 node'
    for (const capture of captures) assert.equal(admit(capture, fixture).admitted, valid, clock)
    assert.equal(validateNativeTuiEvidenceSequence(captures, fixture).valid, valid, clock)
  }
})

test('admits one through thirty-two distinct hooks at the PID boundaries', () => {
  const fixture = structuredClone(fixtureReceipt)
  fixture.cleanup.hooks = [hookReceipt(0x7fffffff)]
  for (let count = 1; count <= 32; count++) {
    assert.equal(admit(captures[0], fixture).admitted, true)
    assert.equal(validateNativeTuiEvidenceSequence(captures, fixture).valid, true)
    fixture.cleanup.hooks.push(hookReceipt(count + 1))
  }
})

for (const role of ['supervisorPid', 'anchorPid', 'nativePid']) {
  test(`rejects a hook sharing the live TUI ${role}`, () => {
    const fixture = structuredClone(fixtureReceipt)
    const tui = fixture.cleanup.processes.find((p) => p.label === 'tui')
    fixture.cleanup.hooks.push(hookReceipt(tui[role]))
    for (const capture of captures) assert.equal(admit(capture, fixture).admitted, false)
    assert.equal(validateNativeTuiEvidenceSequence(captures, fixture).valid, false)
  })
}

test('admits a hook reusing a completed version probe PID', () => {
  const fixture = structuredClone(fixtureReceipt)
  const version = fixture.cleanup.processes.find((p) => p.label === 'version')
  fixture.cleanup.hooks.push(hookReceipt(version.nativePid))
  for (const capture of captures) assert.equal(admit(capture, fixture).admitted, true)
  assert.equal(validateNativeTuiEvidenceSequence(captures, fixture).valid, true)
})

for (const [parent, valid] of [
  ['?', false],
  ['12x', false],
  ['1', false],
  ['2147483648', false],
  [String(fixtureReceipt.cleanup.hooks[0].pid), false],
  ['2', true],
  ['2147483647', true],
]) {
  test(`${valid ? 'admits' : 'rejects'} hook parent PID ${parent}`, () => {
    const fixture = structuredClone(fixtureReceipt)
    const hook = fixture.cleanup.hooks[0]
    hook.identity = hook.identity.replace(/^\d+\s+\d+/, `${hook.pid}\t  ${parent}`)
    for (const capture of captures) assert.equal(admit(capture, fixture).admitted, valid)
    assert.equal(validateNativeTuiEvidenceSequence(captures, fixture).valid, valid)
  })
}

const invalidFixtures = {
  'agents-help sharing the live TUI supervisor': (f) => {
    const processes = f.cleanup.processes
    processes.find((p) => p.label === 'agents-help').anchorPid = processes.find(
      (p) => p.label === 'tui',
    ).supervisorPid
  },
  'the initial listing sharing the live TUI anchor': (f) => {
    const processes = f.cleanup.processes
    processes.find((p) => p.label === 'listing-initial').nativePid = processes.find(
      (p) => p.label === 'tui',
    ).anchorPid
  },
  'a listing retry sharing the live native TUI PID': (f) => {
    const processes = withListings(12).cleanup.processes.reverse()
    processes.find((p) => p.label === 'listing-12').supervisorPid = processes.find(
      (p) => p.label === 'tui',
    ).nativePid
    f.cleanup.processes = processes
  },
  'only the interactive process': (f) => {
    f.cleanup.processes = f.cleanup.processes.filter((p) => p.label === 'tui')
  },
  'a hole in the process receipts': (f) => {
    delete f.cleanup.processes[0]
  },
  'a missing containment probe': (f) => {
    f.cleanup.processes = f.cleanup.processes.filter((p) => p.label !== 'containment')
  },
  'a duplicate discovery process': (f) => {
    f.cleanup.processes.find((p) => p.label === 'help').label = 'agents-help'
  },
  'an unknown process instead of initial discovery': (f) => {
    f.cleanup.processes.find((p) => p.label === 'listing-initial').label = 'other'
  },
  'too few ownership listings': (f) => {
    f.cleanup.processes = f.cleanup.processes.filter((p) => p.label !== 'listing-3')
  },
  'only two successful ownership listings despite successful initial discovery': (f) => {
    f.cleanup.processes.find((p) => p.label === 'listing-2').nativeExit = { code: 1, signal: null }
  },
  'a failed final listing after three successful observations': (f) => {
    f.cleanup.processes = withListings(4).cleanup.processes.reverse()
    f.cleanup.processes.find((p) => p.label === 'listing-4').nativeExit = { code: null, signal: 9 }
  },
  'a gap in listing retries': (f) => {
    f.cleanup.processes.find((p) => p.label === 'listing-2').label = 'listing-4'
  },
  'more than twelve listings': (f) => {
    f.cleanup.processes = withListings(13).cleanup.processes
  },
  'a wildcard listener': (f) => {
    f.cleanup.listener.host = '0.0.0.0'
  },
  'an unassigned listener port': (f) => {
    f.cleanup.listener.port = 0
  },
  'an oversized listener port': (f) => {
    f.cleanup.listener.port = 65536
  },
  'a fractional listener port': (f) => {
    f.cleanup.listener.port = 1.5
  },
  'a string start flag': (f) => {
    f.cleanup.processes.at(-1).started = 'false'
  },
  'a null start flag': (f) => {
    f.cleanup.processes[0].started = null
  },
  'an empty process failure': (f) => {
    f.cleanup.processes.at(-1).failure = ''
  },
  'a false hook failure': (f) => {
    f.cleanup.hooks.at(-1).failure = false
  },
  'a never-started process': (f) => {
    f.cleanup.processes[0].started = false
  },
  'a supervisor using the init PID': (f) => {
    f.cleanup.processes[0].supervisorPid = 1
  },
  'a native PID beyond signed pid_t': (f) => {
    f.cleanup.processes[0].nativePid = 0x80000000
  },
  'a native process acting as its own anchor': (f) => {
    const tui = f.cleanup.processes.find((p) => p.label === 'tui')
    tui.anchorPid = tui.nativePid
  },
  'a signal outside the Darwin range': (f) => {
    f.cleanup.processes.find((p) => p.label === 'help').nativeExit = { code: null, signal: 32 }
  },
  'simultaneous exit code and signal': (f) => {
    f.cleanup.processes.find((p) => p.label === 'help').nativeExit = { code: 0, signal: 9 }
  },
  'a negative exit code': (f) => {
    f.cleanup.processes.find((p) => p.label === 'help').nativeExit = { code: -1, signal: null }
  },
  'an oversized exit code': (f) => {
    f.cleanup.processes.find((p) => p.label === 'help').nativeExit = { code: 256, signal: null }
  },
  'a missing signal field': (f) => {
    f.cleanup.processes.find((p) => p.label === 'help').nativeExit = { code: 0 }
  },
  'a missing exit code field': (f) => {
    f.cleanup.processes.find((p) => p.label === 'help').nativeExit = { signal: 9 }
  },
  'wrong pinned version': (f) => {
    f.provenance.version = '2.1.318'
  },
  'wrong observed native version': (f) => {
    f.provenance.observedVersion = '2.1.318 (Claude Code)'
  },
  'non-native package': (f) => {
    f.provenance.package = '@anthropic-ai/claude-code'
  },
  'mismatched binary': (f) => {
    f.provenance.binarySha256 = 'a'.repeat(64)
  },
  'mismatched manifest': (f) => {
    f.provenance.packageManifestSha256 = 'a'.repeat(64)
  },
  'malformed hash': (f) => {
    f.provenance.binarySha256 = 'bad'
  },
  'dirty source': (f) => {
    f.source.dirty = true
  },
  'null source revision': (f) => {
    f.source.commit = '0'.repeat(40)
  },
  'missing source revision': (f) => {
    delete f.source.commit
  },
  'no native launch': (f) => {
    f.nativeLaunched = false
  },
  'no workspace selection': (f) => {
    delete f.workspaceConsent.selected
  },
  'a declined workspace': (f) => {
    f.workspaceConsent.selected = 'No, exit'
  },
  'no API-key prompt observation': (f) => {
    delete f.workspaceConsent.apiKeyPromptObserved
  },
  'approval without seeing the API-key prompt': (f) => {
    f.workspaceConsent.apiKeyPromptObserved = false
  },
  'incomplete consent': (f) => {
    f.workspaceConsent.progressedBeyondApiKeyConsent = false
  },
  'failed post-consent': (f) => {
    f.postConsent.outcome = 'unverified'
  },
  'missing first prompt text': (f) => {
    delete f.postConsent.firstPrompt.text
  },
  'missing recovery prompt text': (f) => {
    delete f.postConsent.recovery.text
  },
  'swapped prompt texts': (f) => {
    const { firstPrompt, recovery } = f.postConsent
    ;[firstPrompt.text, recovery.text] = [recovery.text, firstPrompt.text]
  },
  'altered first prompt text': (f) => {
    f.postConsent.firstPrompt.text += ' '
  },
  'unedited recovery prompt text': (f) => {
    f.postConsent.recovery.text = 'native recovery'
  },
  'a finished first response': (f) => {
    f.postConsent.firstPrompt.unfinished = false
  },
  'no first response offset': (f) => {
    delete f.postConsent.firstPrompt.outputOffset
  },
  'a zero first response offset': (f) => {
    f.postConsent.firstPrompt.outputOffset = 0
  },
  'a fractional cancellation offset': (f) => {
    f.postConsent.cancellation.outputOffset += 0.5
  },
  'cancellation before the first response': (f) => {
    f.postConsent.cancellation.outputOffset = f.postConsent.firstPrompt.outputOffset - 1
  },
  'cancellation beyond the recording': (f) => {
    f.postConsent.cancellation.outputOffset = f.output.bytes + 1
  },
  'no new output during recovery': (f) => {
    f.postConsent.recovery.outputOffset = f.postConsent.cancellation.outputOffset
  },
  'recovery after the initial checkpoint': (f) => {
    f.postConsent.recovery.outputOffset = f.ownership.checkpoints[0].outputEpoch + 1
  },
  'incomplete cancellation': (f) => {
    f.postConsent.cancellation.closed = false
  },
  'failed recovery': (f) => {
    f.postConsent.recovery.completed = false
  },
  'failed navigation': (f) => {
    f.navigation.outcome = 'unverified'
  },
  'mismatched navigation': (f) => {
    f.navigation.first.sessionId = 'other'
  },
  'no process cleanup': (f) => {
    f.cleanup.processes = []
  },
  'undrained process': (f) => {
    f.cleanup.processes[0].drained = false
  },
  'process failure': (f) => {
    f.cleanup.processes[0].failure = 'failed'
  },
  'no owned TUI': (f) => {
    f.cleanup.processes = f.cleanup.processes.filter((p) => p.label !== 'tui')
  },
  'different TUI PID': (f) => {
    f.cleanup.processes.find((p) => p.label === 'tui').nativePid++
  },
  'no physical anchor': (f) => {
    delete f.cleanup.processes.find((p) => p.label === 'tui').anchorPid
  },
  'missing hook cleanup': (f) => {
    delete f.cleanup.hooks
  },
  'empty hook cleanup': (f) => {
    f.cleanup.hooks = []
  },
  'a duplicate hook PID': (f) => {
    f.cleanup.hooks.push(structuredClone(f.cleanup.hooks[0]))
  },
  'more hooks than the producer can record': (f) => {
    f.cleanup.hooks = Array.from({ length: 33 }, (_, i) => hookReceipt(i + 2))
  },
  'a hook using the init PID': (f) => {
    f.cleanup.hooks[0] = hookReceipt(1)
  },
  'a hook PID beyond signed pid_t': (f) => {
    f.cleanup.hooks[0] = hookReceipt(0x80000000)
  },
  'a hook PID matching only the start of another PID': (f) => {
    f.cleanup.hooks[0] = { ...hookReceipt(123), pid: 12 }
  },
  'a bare PID instead of a hook identity': (f) => {
    const hook = f.cleanup.hooks[0]
    hook.identity = String(hook.pid)
  },
  'multiple process rows for a single hook': (f) => {
    f.cleanup.hooks[0].identity += '\n' + f.cleanup.hooks[1].identity
  },
  'undrained hook': (f) => {
    f.cleanup.hooks[0].drained = false
  },
  'hook failure': (f) => {
    f.cleanup.hooks[0].failure = 'failed'
  },
  'cleanup error': (f) => {
    f.cleanup.error = 'failed'
  },
  'runtime retained': (f) => {
    f.cleanup.runtimeRemoved = false
  },
  'server open': (f) => {
    f.cleanup.serverClosed = false
  },
  'listener open': (f) => {
    f.cleanup.listener.closed = false
  },
  'current owner retained': (f) => {
    f.ownership.currentSession = f.navigation.first
  },
  'missing final owner': (f) => {
    delete f.ownership.currentSession
  },
  'targets retained': (f) => {
    f.ownership.targets = [{}]
  },
  'missing targets': (f) => {
    delete f.ownership.targets
  },
  'no checkpoints': (f) => {
    f.ownership.checkpoints = []
  },
  'malformed checkpoint': (f) => {
    f.ownership.checkpoints[0] = null
  },
}
for (const [scenario, mutate] of Object.entries(invalidFixtures)) {
  test(`refuses archived evidence with ${scenario}`, () => {
    const fixture = structuredClone(fixtureReceipt)
    mutate(fixture)
    assert.equal(admit(captures[0], fixture).admitted, false)
    assert.equal(validateNativeTuiEvidenceSequence(captures, fixture).valid, false)
  })
}

for (const os of ['darwin', 'linux', 'win32']) {
  for (const cpu of ['arm64', 'x64']) {
    const supported = os === 'darwin'
    test(`${supported ? 'admits' : 'rejects'} matching ${os}-${cpu} package claims`, () => {
      const fixture = structuredClone(fixtureReceipt)
      fixture.provenance.package = `@anthropic-ai/claude-code-${os}-${cpu}`
      const receipts = captures.map((capture) => ({ ...capture, provenance: fixture.provenance }))
      assert.equal(admit(receipts[0], fixture).admitted, supported)
      assert.equal(validateNativeTuiEvidenceSequence(receipts, fixture).valid, supported)
    })
  }
}

const blank = ' \t\u00a0'
for (const [field, value] of [
  ['terminal', blank],
  ['origin', blank],
  ['terminal', '??'],
  ['terminal', 'ttys028 other'],
  ['terminal', '\tttys028'],
  ['terminal', 'ttys028\n'],
  ['terminal', 'tty\u00a0028'],
  ['terminal', 'ttys028\0other'],
  ['terminal', ' ??\t'],
]) {
  test(`rejects matching ${field} claims of ${JSON.stringify(value)} during capture and replay`, () => {
    const fixture = structuredClone(fixtureReceipt)
    const receipts = structuredClone(captures)
    if (field === 'terminal') {
      for (const checkpoint of fixture.ownership.checkpoints) checkpoint.terminal = value
      for (const stage of ['first', 'second', 'resumed']) fixture.navigation[stage].terminal = value
      for (const receipt of receipts) {
        receipt.ptyId = value
        receipt.checkpoint.terminal = value
      }
    } else {
      fixture.provenance.origin = value
      for (const receipt of receipts) receipt.provenance.origin = value
    }
    for (const receipt of receipts) {
      const bytes = output.subarray(0, receipt.bytes)
      assert.equal(admit(receipt, fixture, bytes).admitted, false)
      assert.throws(() => captureNativeTuiEvidence({ ...receipt, bytes }), TypeError)
    }
    assert.equal(validateNativeTuiEvidenceSequence(receipts, fixture).valid, false)
  })
}

test('matching origin claims cannot upgrade historical registry evidence', () => {
  const fixture = structuredClone(fixtureReceipt)
  fixture.provenance.origin = 'verified by npm'
  const receipts = captures.map((capture) =>
    captureNativeTuiEvidence({
      ...capture,
      provenance: fixture.provenance,
      bytes: output.subarray(0, capture.bytes),
    }),
  )
  for (const receipt of receipts) assert.equal(admit(receipt, fixture).admitted, false)
  assert.equal(validateNativeTuiEvidenceSequence(receipts, fixture).valid, false)
})

test('rejects consistently malformed provenance rather than accepting matching claims', () => {
  for (const change of [
    { version: '2.1.318', observedVersion: '2.1.318 (Claude Code)' },
    { observedVersion: '2.1.319' },
    { package: '@anthropic-ai/claude-code' },
    { binarySha256: 'bad' },
    { packageManifestSha256: null },
  ]) {
    const fixture = structuredClone(fixtureReceipt)
    Object.assign(fixture.provenance, change)
    const receipts = captures.map((capture) => ({ ...capture, provenance: fixture.provenance }))
    assert.equal(admit(receipts[0], fixture).admitted, false)
    assert.equal(validateNativeTuiEvidenceSequence(receipts, fixture).valid, false)
  }
  for (const fixture of [null, {}, { ...fixtureReceipt, cleanup: null }]) {
    assert.equal(admit(captures[0], fixture).admitted, false)
  }
})

test('rejects malformed, oversized, corrupt and mismatched captures without throwing', () => {
  for (const receipt of [
    null,
    {},
    { ...captures[0], provider: 'pi' },
    { ...captures[0], bytes: 262145, outputEpoch: 262145 },
    { ...captures[0], prefixBase64: 'bad' },
    { ...captures[0], outputSha256: 'bad' },
    { ...captures[0], checkpoint: null },
  ]) {
    assert.equal(admit(receipt).admitted, false)
  }
  const corrupt = Buffer.from(output.subarray(0, captures[0].bytes))
  corrupt[0] ^= 1
  assert.equal(admit(captures[0], fixtureReceipt, corrupt).admitted, false)
  assert.equal(admit(captures[0], fixtureReceipt, output).admitted, false)
  const receipt = structuredClone(captures[0])
  receipt.provenance.origin = 'different claim'
  assert.equal(admit(receipt).admitted, false)
})

test('rejects a changed physical PID even when the changed checkpoint appears in ownership', () => {
  const receipts = structuredClone(captures)
  const fixture = structuredClone(fixtureReceipt)
  receipts[1].checkpoint.processId++
  fixture.ownership.checkpoints[1].processId++
  fixture.navigation.second.processId++
  assert.equal(validateNativeTuiEvidenceSequence(receipts, fixture).valid, false)
})

for (const [index, { stage }] of captures.entries()) {
  test(`refuses a missing ${stage} capture in a full-length sequence`, () => {
    const receipts = captures.slice()
    delete receipts[index]
    assert.equal(validateNativeTuiEvidenceSequence(receipts, fixtureReceipt).valid, false)
  })

  test(`refuses a missing ${stage} ownership checkpoint in a full-length sequence`, () => {
    const fixture = structuredClone(fixtureReceipt)
    delete fixture.ownership.checkpoints[index]
    assert.equal(validateNativeTuiEvidenceSequence(captures, fixture).valid, false)
    for (const capture of captures) assert.equal(admit(capture, fixture).admitted, false)
  })
}

test('requires every bounded prefix to overlap the longest recorded prefix', () => {
  const rebuild = (capture, bytes) => captureNativeTuiEvidence({ ...capture, bytes })
  for (let index = 0; index < captures.length; index++) {
    const bytes = Buffer.from(output.subarray(0, captures[index].bytes))
    bytes[4095] ^= 1
    const receipts = captures.map((capture, captureIndex) =>
      rebuild(capture, captureIndex === index ? bytes : output.subarray(0, capture.bytes)),
    )
    assert.equal(validateNativeTuiEvidenceSequence(receipts, fixtureReceipt).valid, false)
  }
})

test('accepts growing short prefixes only with exact lengths, encoding and digests', () => {
  const fixture = structuredClone(fixtureReceipt)
  fixture.postConsent.firstPrompt.outputOffset = 10
  fixture.postConsent.cancellation.outputOffset = 20
  fixture.postConsent.recovery.outputOffset = 30
  const snapshots = captures.map((capture, index) => {
    const outputEpoch = [64, 4096, 4097][index]
    const checkpoint = { ...capture.checkpoint, outputEpoch }
    fixture.ownership.checkpoints[index] = checkpoint
    fixture.navigation[['first', 'second', 'resumed'][index]] = checkpoint
    return captureNativeTuiEvidence({
      ...capture,
      checkpoint,
      outputEpoch,
      bytes: output.subarray(0, outputEpoch),
    })
  })
  assert.equal(validateNativeTuiEvidenceSequence(snapshots, fixture).valid, true)

  for (const index of [0, 1]) {
    const receipts = snapshots.slice()
    receipts[index] = { ...snapshots[index], outputSha256: snapshots[2].outputSha256 }
    assert.equal(validateNativeTuiEvidenceSequence(receipts, fixture).valid, false)
  }

  for (const prefix of [
    { prefixBase64: snapshots[1].prefixBase64.slice(0, -1) },
    { prefixBase64: snapshots[0].prefixBase64, prefixSha256: snapshots[0].prefixSha256 },
    { prefixSha256: '0'.repeat(64) },
  ]) {
    const receipts = snapshots.slice()
    receipts[1] = { ...snapshots[1], ...prefix }
    assert.equal(validateNativeTuiEvidenceSequence(receipts, fixture).valid, false)
  }
})

for (const generations of [
  [1, 2, 3],
  [0, 1, 3],
  [0, 2, 4],
  [0, 1, 2],
]) {
  test(`rejects consistent but impossible navigation generations ${generations}`, () => {
    const snapshots = structuredClone(captures)
    const fixture = structuredClone(fixtureReceipt)
    for (const [index, stage] of ['first', 'second', 'resumed'].entries()) {
      const generation = generations[index]
      snapshots[index].generation = generation
      snapshots[index].checkpoint.generation = generation
      if (generation !== captures[index].generation) {
        const bytes = output.subarray(0, snapshots[index].bytes)
        assert.throws(() => captureNativeTuiEvidence({ ...snapshots[index], bytes }), TypeError)
      }
      fixture.ownership.checkpoints[index].generation = generation
      fixture.navigation[stage].generation = generation
    }
    assert.equal(validateNativeTuiEvidenceSequence(snapshots, fixture).valid, false)
    for (const snapshot of snapshots) assert.equal(admit(snapshot, fixture).admitted, false)
  })
}

test('rejects invalid ordering, stale generations and different resumed sessions', () => {
  for (const receipts of [
    null,
    captures.slice(1),
    [captures[1], captures[0], captures[2]],
    captures.map((c) => ({ ...c, generation: 0 })),
    captures.map((c, i) => (i === 2 ? { ...c, sessionId: 'other' } : c)),
  ]) {
    assert.equal(validateNativeTuiEvidenceSequence(receipts, fixtureReceipt).valid, false)
  }
})
