import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { constants, tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { assertClaudeBackgroundIdentity } from '../apps/desktop/scripts/claude-background-identity.mjs'
import { runNativeAgentInbox } from '../apps/desktop/scripts/run-agent-inbox-codex-native.mjs'

const conversationId = '123e4567-e89b-12d3-a456-426614174000'
const report = () => {
  const directory = '/fixture'
  const remote = 'fixture/942-inbox'
  const identities = [
    { event: 'SessionStart', job: 'a1b2c3d4', sessionId: conversationId, pid: 4322 },
    { event: 'SessionStart', job: 'a1b2c3d4', sessionId: conversationId, pid: 4321 },
    {
      event: 'UserPromptSubmit',
      prompt: 'HOLI_942_OWNED_INPUT',
      job: 'a1b2c3d4',
      sessionId: conversationId,
      pid: 4321,
    },
  ].map((hook) => ({ ...hook, cwd: directory + '/vault', observedAt: 1700000000000 }))
  return {
    owners: [
      {
        directory,
        nativeDrained: true,
        removed: true,
        diagnostics: {
          failures: [],
          identities,
          native: [
            { kind: 'containment', exit: { code: 0, signal: null }, receipt: { drained: true } },
            { kind: 'foreground-supervisor', receipt: { drained: true } },
          ],
          workers: [
            { pid: 4322, started: 'Sun Dec  1 11:10:35 2024' },
            { pid: 4321, started: 'Sun Dec  1 11:10:33 2024' },
          ],
        },
      },
    ],
    identity: {
      remote,
      nativeConversation: true,
      sessionId: 'a1b2c3d4',
      nativeJob: 'a1b2c3d4',
      conversationId,
      nativeWorker: { job: 'a1b2c3d4', conversationId, pid: 4321 },
      resumed: { id: 'a1b2c3d4', sessionId: conversationId, pid: 4322 },
      processOwners: [
        { pid: 4322, started: 'Sun Dec  1 11:10:35 2024', present: true },
        { pid: 4321, started: 'Sun Dec  1 11:10:33 2024', present: false },
      ],
    },
    context: {
      remote,
      directory,
      workers: [
        { pid: 4321, started: 'Sun Dec  1 11:10:33 2024', present: false },
        { pid: 4322, started: 'Sun Dec  1 11:10:35 2024', present: false },
      ],
      identities,
    },
  }
}

test('accepts a distinct canonical Claude background conversation with matching ownership', () => {
  assert.doesNotThrow(() => assertClaudeBackgroundIdentity(report()))
})

test('binds serialized Claude identity and context to the Inbox fixture vault', () => {
  const evidence = report()
  const verify = () => assertClaudeBackgroundIdentity(JSON.parse(JSON.stringify(evidence)))
  assert.doesNotThrow(verify)
  for (const snapshot of [evidence.identity, evidence.context]) {
    const original = snapshot.remote
    for (const remote of [undefined, null, 42, 'fixture/other']) {
      snapshot.remote = remote
      assert.throws(verify)
    }
    snapshot.remote = original
  }
  evidence.identity.remote = evidence.context.remote = 'fixture/other'
  assert.throws(verify)
})

test('rejects malformed, impossible and noncanonical worker start stamps in every ledger', () => {
  for (const started of [
    'Sun Dec  1 11:10:33 2024suffix',
    'Sun Dec  1 11:10:33 2024\nWed Jan  1 00:00:00 2025',
    'Mon Dec  1 11:10:33 2024',
    'Sun Feb 29 11:10:33 2023',
    'Sun Dec  1 24:10:33 2024',
    'Sun Dec  1 11:60:33 2024',
    'Sun Dec  1 11:10:60 2024',
    'Sun Dec 01 11:10:33 2024',
  ]) {
    const evidence = report()
    for (const entries of [
      evidence.identity.processOwners,
      evidence.context.workers,
      evidence.owners[0].diagnostics.workers,
    ]) {
      for (const entry of entries) {
        if (entry.pid === 4321) entry.started = started
      }
    }
    assert.throws(() => assertClaudeBackgroundIdentity(evidence))
  }
})

test('keeps exited spare generations when a PID is recycled and new workers appear', () => {
  const evidence = report()
  const spare = { ...evidence.identity.processOwners[0], pid: 4323 }
  evidence.identity.processOwners.unshift(spare)
  evidence.context.workers.push(
    { ...spare, present: false },
    { ...spare, started: 'Sun Dec  1 11:10:36 2024' },
  )
  const final = evidence.owners[0].diagnostics.workers
  final.push(...evidence.context.workers.slice(2), { ...spare, pid: 4324 })
  assert.doesNotThrow(() => assertClaudeBackgroundIdentity(evidence))
  const later = final.splice(3, 1)
  assert.throws(() => assertClaudeBackgroundIdentity(evidence))
  final.push(...later)
  evidence.context.workers.splice(2, 1)
  assert.throws(() => assertClaudeBackgroundIdentity(evidence))
})

test('requires cleanup to retain Claude hook observations in order', () => {
  const evidence = report()
  const { identities } = evidence.context
  const altered = structuredClone(identities)
  altered[0].job = 'ffffffff'
  for (const final of [undefined, identities.slice(0, -1), [...identities].reverse(), altered]) {
    evidence.owners[0].diagnostics.identities = final
    assert.throws(() => assertClaudeBackgroundIdentity(evidence))
  }
})

for (const stage of ['initial', 'cleanup']) {
  test(`accepts 100 Claude hooks but rejects a 101st at ${stage} capture`, () => {
    const evidence = report()
    const hooks = [...evidence.context.identities]
    evidence.owners[0].diagnostics.identities = hooks
    if (stage === 'initial') evidence.context.identities = hooks
    while (hooks.length < 100) hooks.push({ ...hooks[0] })
    assert.doesNotThrow(() => assertClaudeBackgroundIdentity(evidence))
    hooks.push({ ...hooks[0] })
    assert.throws(() => assertClaudeBackgroundIdentity(evidence))
  })
}

test('binds Claude hooks to a canonical context directory owned through cleanup', () => {
  const evidence = report()
  evidence.owners[0].directory = '/other'
  assert.throws(() => assertClaudeBackgroundIdentity(evidence))
  for (const directory of [undefined, 'relative', '/other/../fixture', '/fixture/', '/bad\0path']) {
    evidence.context.directory = evidence.owners[0].directory = directory
    for (const hook of evidence.context.identities) hook.cwd = directory + '/vault'
    assert.throws(() => assertClaudeBackgroundIdentity(evidence))
  }
})

for (const event of ['SessionStart', 'UserPromptSubmit']) {
  test(`validates timestamps on initial and late Claude ${event} hooks without expiring replay`, () => {
    for (const late of [false, true]) {
      const evidence = report()
      const hook = {
        ...evidence.context.identities[0],
        event,
        prompt: 'control',
        observedAt: 1600000000000,
      }
      if (late) evidence.owners[0].diagnostics.identities = [...evidence.context.identities, hook]
      else evidence.context.identities.push(hook)
      assert.doesNotThrow(() => assertClaudeBackgroundIdentity(evidence))
      for (const observedAt of [undefined, null, '123', -1, 0, 1.5, Date.now() + 86400000]) {
        hook.observedAt = observedAt
        assert.throws(() => assertClaudeBackgroundIdentity(evidence))
      }
    }
  })

  test(`binds initial and cleanup Claude ${event} hooks to the fixture vault`, () => {
    for (const late of [false, true]) {
      const evidence = report()
      const hook = { ...evidence.context.identities[0], event, prompt: 'control' }
      if (late) evidence.owners[0].diagnostics.identities = [...evidence.context.identities, hook]
      else evidence.context.identities.push(hook)
      assert.doesNotThrow(() => assertClaudeBackgroundIdentity(evidence))
      for (const cwd of [undefined, '/other/vault', '/fixture/vault/sub', '/fixture/./vault']) {
        hook.cwd = cwd
        assert.throws(() => assertClaudeBackgroundIdentity(evidence))
      }
    }
  })

  test(`requires valid session IDs on secondary and late Claude ${event} hooks`, () => {
    for (const late of [false, true]) {
      const evidence = report()
      const hook = {
        ...evidence.context.identities[0],
        event,
        prompt: 'control',
        sessionId: 'FFFFFFFF-FFFF-8FFF-BFFF-FFFFFFFFFFFF',
      }
      if (late) evidence.owners[0].diagnostics.identities = [...evidence.context.identities, hook]
      else evidence.context.identities.push(hook)
      assert.doesNotThrow(() => assertClaudeBackgroundIdentity(evidence))
      for (const sessionId of [
        undefined,
        [conversationId],
        'not-a-uuid',
        'ffffffff-ffff-0fff-8fff-ffffffffffff',
        'ffffffff-ffff-4fff-cfff-ffffffffffff',
      ]) {
        hook.sessionId = sessionId
        assert.throws(() => assertClaudeBackgroundIdentity(evidence))
      }
    }
  })

  test(`requires cleanup ownership for late Claude ${event} hooks`, () => {
    const evidence = report()
    const { diagnostics } = evidence.owners[0]
    const hook = { ...evidence.context.identities[0], event, pid: 4323, prompt: 'control' }
    diagnostics.identities = [...structuredClone(evidence.context.identities), hook, { ...hook }]
    assert.throws(() => assertClaudeBackgroundIdentity(evidence))
    diagnostics.workers.push({ pid: hook.pid, started: 'Sun Dec  1 11:10:36 2024' })
    assert.doesNotThrow(() => assertClaudeBackgroundIdentity(evidence))
  })

  test(`requires a context worker for each Claude ${event} hook`, () => {
    const evidence = report()
    const hook = {
      event,
      cwd: evidence.context.identities[0].cwd,
      observedAt: 1700000000000,
      job: 'ffffffff',
      sessionId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
      pid: 4323,
      ...(event === 'UserPromptSubmit' && { prompt: 'control' }),
    }
    evidence.context.identities.push(hook)
    const worker = { pid: hook.pid, started: 'Sun Dec  1 11:10:36 2024' }
    evidence.owners[0].diagnostics.workers.push(worker)
    assert.throws(() => assertClaudeBackgroundIdentity(evidence))

    evidence.context.workers.push({ ...worker, present: false })
    evidence.context.identities.push({ ...hook })
    assert.doesNotThrow(() => assertClaudeBackgroundIdentity(evidence))
  })
}

test('requires one native launch receipt each for containment and the supervisor', () => {
  const [probe, supervisor] = report().owners[0].diagnostics.native
  for (const native of [
    undefined,
    {},
    [],
    [probe],
    [supervisor],
    [probe, probe, supervisor],
    [probe, supervisor, supervisor],
  ]) {
    const evidence = report()
    evidence.owners[0].diagnostics.native = native
    assert.throws(() => assertClaudeBackgroundIdentity(evidence))
  }
})

for (const [kind, code] of [
  ['version ', 1],
  [' version', 0],
  [' setup-consent', 0],
  ['unknown', 0],
]) {
  test(`rejects an unrecognized native launch kind ${JSON.stringify(kind)}`, () => {
    const evidence = report()
    evidence.owners[0].diagnostics.native.push({
      kind,
      exit: { code, signal: null },
      receipt: { drained: true },
    })
    assert.throws(() => assertClaudeBackgroundIdentity(evidence))
  })
}

for (const kind of ['foreground-supervisor', 'version', 'setup-consent']) {
  test(`rejects a native launch of ${kind} before containment`, () => {
    const evidence = report()
    const { native } = evidence.owners[0].diagnostics
    if (kind === 'foreground-supervisor') native.reverse()
    else native.unshift({ kind, exit: { code: 0, signal: null }, receipt: { drained: true } })
    assert.throws(() => assertClaudeBackgroundIdentity(evidence))
  })
}

function consentReport() {
  const evidence = report()
  const { native } = evidence.owners[0].diagnostics
  native.splice(
    1,
    0,
    { kind: 'version', exit: { code: 0, signal: null }, receipt: { drained: true } },
    { kind: 'setup-consent', receipt: { drained: true } },
  )
  evidence.context.executableVersion = '2.1.0 (Claude Code)'
  evidence.owners[0].diagnostics.executableVersion = evidence.context.executableVersion
  evidence.context.setupConsent = {
    selected: 'Yes, I trust this folder',
    confirmed: true,
    apiKeyApproved: true,
    apiKeyPromptObserved: true,
    progressedBeyondApiKeyConsent: true,
  }
  evidence.owners[0].diagnostics.setupConsent = { ...evidence.context.setupConsent }
  return evidence
}

test('serialized setup inputs must match delivered consent through cleanup', () => {
  const evidence = consentReport()
  const { context } = evidence
  const { diagnostics } = evidence.owners[0]
  const inputs = [
    ['terminal-readiness', '\x1b[?0u', 32],
    ['terminal-readiness', '\x1b[?1;2c', 32],
    ['terminal-readiness', '\x1bP>|holi-fixture(1)\x1b\\', 32],
    ['select-native-workspace-consent', '\x1b[B', 41],
    ['confirm-native-workspace-consent', '\r', 45],
    ['select-native-api-key-consent', '\x1b[A', 49],
    ['confirm-native-api-key-consent', '\r', 53],
  ].map(([action, text, outputOffset]) => ({
    action,
    bytes: [...Buffer.from(text)],
    outputOffset,
    delivery: 'delivered',
  }))
  const verify = () => assertClaudeBackgroundIdentity(JSON.parse(JSON.stringify(evidence)))
  context.setupInputs = diagnostics.setupInputs = inputs
  assert.doesNotThrow(verify)
  const setup = diagnostics.native[2]
  setup.rawOutput = Buffer.alloc(60).toString('base64')
  context.native = diagnostics.native.map(({ kind }) => ({ kind }))
  context.native[2].rawOutput = Buffer.alloc(54).toString('base64')
  assert.doesNotThrow(verify)
  for (const invalid of [
    [],
    inputs.slice(1),
    inputs.with(3, { ...inputs[3], bytes: [27] }),
    inputs.with(4, { ...inputs[4], outputOffset: 41 }),
    inputs.with(5, { ...inputs[5], action: 'confirm-native-api-key-consent' }),
    inputs.with(6, { ...inputs[6], delivery: 'uncertain' }),
    inputs.with(6, { ...inputs[6], outputOffset: 54 }),
  ]) {
    context.setupInputs = diagnostics.setupInputs = invalid
    assert.throws(verify)
  }
  context.setupInputs = inputs
  diagnostics.setupInputs = inputs.with(4, { ...inputs[4], outputOffset: 46 })
  assert.throws(verify)
  delete diagnostics.setupInputs
  assert.throws(verify)
  diagnostics.setupInputs = inputs
  delete context.native[2].rawOutput
  setup.rawOutput = Buffer.alloc(53).toString('base64')
  assert.throws(verify)
  setup.rawOutput = Buffer.alloc(300000).toString('base64')
  assert.doesNotThrow(verify)
})

test('without a setup launch only empty setup inputs are valid', () => {
  const evidence = report()
  const verify = () => assertClaudeBackgroundIdentity(JSON.parse(JSON.stringify(evidence)))
  const inputs = []
  evidence.context.setupInputs = evidence.owners[0].diagnostics.setupInputs = inputs
  assert.doesNotThrow(verify)
  inputs.push({
    action: 'terminal-readiness',
    bytes: [27],
    delivery: 'delivered',
    outputOffset: 32,
  })
  assert.throws(verify)
})

test('serialized consent receipts require a setup launch', () => {
  const evidence = report()
  const verify = () => assertClaudeBackgroundIdentity(JSON.parse(JSON.stringify(evidence)))
  const { diagnostics } = evidence.owners[0]
  const receipt = consentReport().context.setupConsent
  assert.doesNotThrow(verify)
  for (const [before, after] of [
    [receipt, undefined],
    [undefined, receipt],
    [receipt, receipt],
    [null, null],
  ]) {
    evidence.context.setupConsent = before
    diagnostics.setupConsent = after
    assert.throws(verify)
  }
})

test('requires workspace and synthetic-key consent in both serialized setup snapshots', () => {
  const evidence = consentReport()
  const verify = () => assertClaudeBackgroundIdentity(JSON.parse(JSON.stringify(evidence)))
  const { context } = evidence
  const { diagnostics } = evidence.owners[0]
  const approved = context.setupConsent
  assert.doesNotThrow(verify)
  for (const invalid of [
    undefined,
    null,
    { ...approved, selected: 'No, exit' },
    { ...approved, confirmed: false },
    { ...approved, apiKeyApproved: false },
    { ...approved, apiKeyPromptObserved: 'true' },
    { ...approved, progressedBeyondApiKeyConsent: undefined },
  ]) {
    context.setupConsent = invalid
    assert.throws(verify)
    diagnostics.setupConsent = invalid
    assert.throws(verify)
    context.setupConsent = approved
    assert.throws(verify)
    diagnostics.setupConsent = approved
  }
})

test('serialized executable versions require a version probe even without setup', () => {
  const evidence = report()
  const verify = () => assertClaudeBackgroundIdentity(JSON.parse(JSON.stringify(evidence)))
  const { diagnostics } = evidence.owners[0]
  const version = consentReport().context.executableVersion
  assert.doesNotThrow(verify)
  for (const [before, after] of [
    [version, undefined],
    [undefined, version],
    [null, null],
    [version, version],
  ]) {
    evidence.context.executableVersion = before
    diagnostics.executableVersion = after
    assert.throws(verify)
  }
  diagnostics.native.push(consentReport().owners[0].diagnostics.native[1])
  assert.doesNotThrow(verify)
})

test('requires matching nonblank executable versions for serialized setup consent', () => {
  const evidence = consentReport()
  const verify = () => assertClaudeBackgroundIdentity(JSON.parse(JSON.stringify(evidence)))
  const { context } = evidence
  const { diagnostics } = evidence.owners[0]
  const version = context.executableVersion
  assert.doesNotThrow(verify)
  for (const invalid of [undefined, null, 42, '', '  ']) {
    context.executableVersion = diagnostics.executableVersion = invalid
    assert.throws(verify)
  }
  for (const snapshot of [context, diagnostics]) {
    context.executableVersion = diagnostics.executableVersion = version
    for (const other of [undefined, '2.1.1 (Claude Code)', version + ' ']) {
      snapshot.executableVersion = other
      assert.throws(verify)
    }
  }
})

for (const [scenario, order] of [
  ['after two version probes', ['version', 'version', 'setup-consent', 'foreground-supervisor']],
  ['between version probes', ['version', 'setup-consent', 'version', 'foreground-supervisor']],
  [
    'with a repeated probe after startup',
    ['version', 'setup-consent', 'foreground-supervisor', 'version'],
  ],
  ['without a version probe', ['setup-consent', 'foreground-supervisor']],
  ['before the version probe', ['setup-consent', 'version', 'foreground-supervisor']],
  ['after supervisor launch', ['version', 'foreground-supervisor', 'setup-consent']],
  ['recorded twice', ['version', 'setup-consent', 'setup-consent', 'foreground-supervisor']],
]) {
  test(`rejects setup consent ${scenario}`, () => {
    const evidence = consentReport()
    const { native } = evidence.owners[0].diagnostics
    native.splice(
      1,
      native.length - 1,
      ...order.map((kind) => ({
        kind,
        receipt: { drained: true },
        exit: { code: 0, signal: null },
      })),
    )
    assert.throws(() => assertClaudeBackgroundIdentity(JSON.parse(JSON.stringify(evidence))))
  })
}

test('serialized native launches retain their order and completed receipts through cleanup', () => {
  for (const evidence of [report(), consentReport()]) {
    const verify = () => assertClaudeBackgroundIdentity(JSON.parse(JSON.stringify(evidence)))
    const launches = evidence.owners[0].diagnostics.native
    const snapshot = launches.map(({ kind, receipt }) => ({ kind, receipt, output: 'initial' }))
    delete snapshot.at(-1).receipt
    launches.at(-1).output = 'initial and later output'
    evidence.context.native = snapshot
    assert.doesNotThrow(verify)
    for (const invalid of [
      null,
      [],
      snapshot.slice(1),
      snapshot.toReversed(),
      [...snapshot, snapshot[0]],
    ]) {
      evidence.context.native = invalid
      assert.throws(verify)
    }
    for (const [index, launch] of snapshot.entries()) {
      for (const change of [
        { failure: 'failed' },
        { receipt: null },
        { receipt: { drained: false } },
        { receipt: { drained: true, started: true } },
      ]) {
        evidence.context.native = snapshot.with(index, { ...launch, ...change })
        assert.throws(verify, launch.kind)
      }
    }
  }
})

test('serialized native launches preserve earlier PTY bytes at cleanup', () => {
  const prefix = Buffer.from([0xff, 0]).toString('base64')
  const extended = Buffer.from([0xff, 0, 0x80]).toString('base64')
  for (const evidence of [report(), consentReport()]) {
    const launches = evidence.owners[0].diagnostics.native
    const snapshot = launches.map(({ kind }) => ({ kind }))
    const verify = () => assertClaudeBackgroundIdentity(JSON.parse(JSON.stringify(evidence)))
    for (const [index, launch] of launches.entries()) {
      for (const [before, after, valid] of [
        ['', '', true],
        ['', prefix, true],
        [prefix, prefix, true],
        [prefix, extended, true],
        [extended, prefix, false],
        [prefix, Buffer.from([0xfe, 0, 0x80]).toString('base64'), false],
        [prefix, undefined, false],
        [null, prefix, false],
        [prefix, null, false],
        [prefix + '!', prefix, false],
        [prefix, prefix + '!', false],
      ]) {
        evidence.context.native = snapshot.with(index, { kind: launch.kind, rawOutput: before })
        launch.rawOutput = after
        if (valid) assert.doesNotThrow(verify, launch.kind)
        else assert.throws(verify, launch.kind)
      }
      delete launch.rawOutput
    }
  }
})

test('final PTY recordings must be canonical even without earlier bytes', () => {
  for (const evidence of [report(), consentReport()]) {
    const launches = evidence.owners[0].diagnostics.native
    const verify = () => assertClaudeBackgroundIdentity(JSON.parse(JSON.stringify(evidence)))
    for (const snapshot of [undefined, launches.map(({ kind }) => ({ kind }))]) {
      evidence.context.native = snapshot
      for (const launch of launches) {
        for (const rawOutput of ['', '/wA=', undefined]) {
          launch.rawOutput = rawOutput
          assert.doesNotThrow(verify, launch.kind)
        }
        for (const rawOutput of [null, 42, '%bad%', '/wA', '/wB=', '/wA=\n']) {
          launch.rawOutput = rawOutput
          assert.throws(verify, launch.kind)
        }
        delete launch.rawOutput
      }
    }
  }
})

test('each PTY recording must fit the native capture limit after decoding', () => {
  const evidence = consentReport()
  const launches = evidence.owners[0].diagnostics.native
  const verify = () => assertClaudeBackgroundIdentity(JSON.parse(JSON.stringify(evidence)))
  const full = Buffer.alloc(524288, 255).toString('base64')
  const oversized = Buffer.alloc(524289, 255).toString('base64')
  for (const [index, launch] of launches.entries()) {
    evidence.context.native = launches.map(({ kind }) => ({ kind }))
    evidence.context.native[index].rawOutput = '/w=='
    launch.rawOutput = full
    assert.doesNotThrow(verify, launch.kind)
    launch.rawOutput = oversized
    assert.throws(verify, launch.kind)
    delete launch.rawOutput
  }
})

test('reported process IDs must identify three distinct roles per native launch', () => {
  const evidence = consentReport()
  const verify = () => assertClaudeBackgroundIdentity(JSON.parse(JSON.stringify(evidence)))
  const pids = { supervisorPid: 2, anchorPid: 500, nativePid: 0x7fffffff }
  for (const { kind, receipt } of evidence.owners[0].diagnostics.native) {
    Object.assign(receipt, pids)
    assert.doesNotThrow(verify, kind)
    for (const [role, pid] of Object.entries(pids)) {
      for (const invalid of [
        undefined,
        null,
        1,
        2.5,
        '500',
        0x80000000,
        ...Object.values(pids).filter((other) => other !== pid),
      ]) {
        receipt[role] = invalid
        assert.throws(verify, kind + ' ' + role)
      }
      receipt[role] = pid
    }
  }
})

test('rejects serialized cleanup errors on drained launches with or without setup', () => {
  for (const evidence of [report(), consentReport()]) {
    const verify = () => assertClaudeBackgroundIdentity(JSON.parse(JSON.stringify(evidence)))
    assert.doesNotThrow(verify)
    for (const { kind, receipt } of evidence.owners[0].diagnostics.native) {
      for (const error of ['close failed', '', null]) {
        receipt.cleanupError = error
        assert.throws(verify, kind)
      }
      delete receipt.cleanupError
    }
  }
})

test('requires explicit drainage without failure for every native launch including optional setup', () => {
  const evidence = consentReport()
  const { native } = evidence.owners[0].diagnostics
  assert.doesNotThrow(() => assertClaudeBackgroundIdentity(evidence))
  for (const [index, launch] of native.entries()) {
    for (const change of [
      { receipt: undefined },
      { receipt: { drained: false } },
      { receipt: { drained: 'true' } },
      { failure: 'launch failed' },
      { receipt: { drained: true, failure: 'close failed' } },
      { receipt: { drained: true, started: false } },
      { receipt: { drained: true, started: 'false' } },
      { receipt: { drained: true, started: null } },
      { kind: '' },
    ]) {
      native[index] = { ...launch, ...change }
      assert.throws(() => assertClaudeBackgroundIdentity(evidence))
    }
    native[index] = launch
  }
})

for (const kind of ['setup-consent', 'foreground-supervisor']) {
  test(`requires consistent ${kind} exits after serialization`, () => {
    const evidence = consentReport()
    const { native } = evidence.owners[0].diagnostics
    const launch = native.find((entry) => entry.kind === kind)
    const validate = () => assertClaudeBackgroundIdentity(JSON.parse(JSON.stringify(evidence)))
    const maxSignal = process.platform === 'darwin' ? 31 : 64
    for (const source of ['launch', 'receipt', 'both']) {
      const check = (exit) => {
        launch.exit = source === 'receipt' ? undefined : exit
        launch.receipt.nativeExit = source === 'launch' ? undefined : exit
        validate()
      }
      check({ code: 255, signal: null })
      check({ code: null, signal: maxSignal })
      for (const invalid of [
        null,
        {},
        { code: 256, signal: null },
        { code: 0, signal: 15 },
        { code: null, signal: maxSignal + 1 },
        { code: null, signal: constants.signals.SIGSTOP ?? 0 },
      ]) {
        assert.throws(() => check(invalid), source)
      }
    }
    for (const [exit, conflict] of [
      [
        { code: null, signal: 15 },
        { code: 0, signal: null },
      ],
      [
        { code: null, signal: 15 },
        { code: null, signal: 9 },
      ],
      [
        { code: 0, signal: null },
        { code: 1, signal: null },
      ],
    ]) {
      launch.exit = exit
      launch.receipt.nativeExit = exit
      assert.doesNotThrow(validate)
      launch.receipt.nativeExit = conflict
      assert.throws(validate)
    }
  })
}

for (const kind of ['containment', 'version']) {
  test(`requires an observed exit for the ${kind} probe`, () => {
    const evidence = report()
    const { native } = evidence.owners[0].diagnostics
    const probe = { kind, receipt: { drained: true } }
    if (kind === 'containment') native[0] = probe
    else native.splice(1, 0, probe)
    assert.throws(() => assertClaudeBackgroundIdentity(evidence))
    probe.receipt.nativeExit = { code: 0, signal: null }
    assert.doesNotThrow(() => assertClaudeBackgroundIdentity(evidence))
  })
}

test('rejects failed native launch probes but allows supervisor termination during cleanup', () => {
  const evidence = report()
  const { native } = evidence.owners[0].diagnostics
  native[1].exit = { code: null, signal: 15 }
  native.push({
    kind: 'version',
    exit: { code: 0, signal: null },
    receipt: { drained: true, started: true },
  })
  for (const probe of [native[0], native[2]]) {
    const success = { code: 0, signal: null }
    const failure = { code: 1, signal: null }
    probe.exit = probe.receipt.nativeExit = success
    assert.doesNotThrow(() => assertClaudeBackgroundIdentity(evidence))
    probe.exit = failure
    assert.throws(() => assertClaudeBackgroundIdentity(evidence))
    probe.exit = success
    probe.receipt.nativeExit = failure
    assert.throws(() => assertClaudeBackgroundIdentity(evidence))
    probe.receipt.nativeExit = success
  }
})

test('requires complete Claude cleanup diagnostics from one drained context', () => {
  for (const corrupt of [
    (value) => delete value.owners,
    (value) => value.owners.push(value.owners[0]),
    (value) => (value.owners[0].removed = false),
    (value) => (value.owners[0].nativeDrained = false),
    (value) => delete value.owners[0].diagnostics,
    (value) => value.owners[0].diagnostics.failures.push('worker still present'),
    (value) => delete value.owners[0].diagnostics.workers,
  ]) {
    const evidence = report()
    corrupt(evidence)
    assert.throws(() => assertClaudeBackgroundIdentity(evidence))
  }
})

test('rejects missing, substituted, duplicate and malformed Claude cleanup generations', () => {
  const [replacement, initial] = report().owners[0].diagnostics.workers
  for (const workers of [
    [initial],
    [replacement],
    [initial, { ...replacement, started: initial.started }],
    [initial, replacement, initial],
    [initial, replacement, { pid: 4323, started: ' ' }],
  ]) {
    const evidence = report()
    evidence.owners[0].diagnostics.workers = workers
    assert.throws(() => assertClaudeBackgroundIdentity(evidence))
  }
})

for (const snapshot of ['owners', 'workers']) {
  test(`rejects repeated worker generations in Claude ${snapshot}`, () => {
    const { identity, context, owners } = report()
    const entries = snapshot === 'owners' ? identity.processOwners : context.workers
    entries.push({ ...entries[0], present: !entries[0].present })
    assert.throws(() => assertClaudeBackgroundIdentity({ identity, context, owners }))
  })

  test(`requires explicit presence for every Claude ${snapshot} generation`, () => {
    for (const present of [undefined, null, 'false', 0]) {
      const evidence = report()
      const entries =
        snapshot === 'owners' ? evidence.identity.processOwners : evidence.context.workers
      entries[0].present = present
      assert.throws(() => assertClaudeBackgroundIdentity(evidence))
    }
  })

  test(`rejects multiple live Claude ${snapshot} generations for one PID`, () => {
    const evidence = report()
    const replacement = { pid: 4322, started: 'Sun Dec  1 11:10:36 2024' }
    evidence.identity.processOwners.push({ ...replacement, present: false })
    evidence.context.workers.push({ ...replacement, present: true })
    evidence.owners[0].diagnostics.workers.push(replacement)
    assert.doesNotThrow(() => assertClaudeBackgroundIdentity(evidence))
    const entries =
      snapshot === 'owners' ? evidence.identity.processOwners : evidence.context.workers
    for (const entry of entries) if (entry.pid === replacement.pid) entry.present = true
    assert.throws(() => assertClaudeBackgroundIdentity(evidence))
  })
}

test('rejects malformed spares even if repeated or newly discovered', () => {
  for (const invalid of [
    { pid: 1 },
    { pid: 1.5 },
    { pid: 0x80000000 },
    { started: ' ' },
    { started: 42 },
  ]) {
    const { identity, context, owners } = report()
    const spare = { ...identity.processOwners[0], pid: 4323, ...invalid }
    context.workers.push(spare)
    assert.throws(() => assertClaudeBackgroundIdentity({ identity, context, owners }))
    identity.processOwners.push(spare)
    assert.throws(() => assertClaudeBackgroundIdentity({ identity, context, owners }))
  }
})

test('requires a new worker for the same Claude job and conversation after respawn', () => {
  for (const mismatch of [
    { id: 'ffffffff' },
    { sessionId: 'ffffffff-ffff-4fff-8fff-ffffffffffff' },
    { pid: 4321 },
    { pid: undefined },
  ]) {
    const evidence = report()
    Object.assign(evidence.identity.resumed, mismatch)
    assert.throws(() => assertClaudeBackgroundIdentity(evidence))
  }
})

test('requires a valid replacement generation shared by both process snapshots', () => {
  for (const corrupt of [
    (value) => delete value.identity.resumed,
    (value) => value.identity.processOwners.shift(),
    (value) => value.context.workers.pop(),
    (value) => (value.context.workers[1].started = value.context.workers[0].started),
    (value) => (value.identity.processOwners[0].started = value.context.workers[1].started = ' '),
  ]) {
    const evidence = report()
    corrupt(evidence)
    assert.throws(() => assertClaudeBackgroundIdentity(evidence))
  }
  for (const pid of [1, 1.5, 0x80000000]) {
    const { identity, context, owners } = report()
    identity.resumed.pid = identity.processOwners[0].pid = context.workers[1].pid = pid
    assert.throws(() => assertClaudeBackgroundIdentity({ identity, context, owners }))
  }
})

test('requires the initial worker PID and start stamp together in the context snapshot', () => {
  const [initial, other] = report().context.workers
  for (const workers of [
    undefined,
    [],
    [other],
    [{ ...initial, started: other.started }],
    [
      { ...initial, started: other.started },
      { ...other, started: initial.started },
    ],
  ]) {
    const evidence = report()
    evidence.context.workers = workers
    assert.throws(() => assertClaudeBackgroundIdentity(evidence))
  }
})

test('requires a single SessionStart matching the initial worker, job and conversation together', () => {
  for (const mismatch of [
    { event: 'UserPromptSubmit' },
    { job: 'ffffffff' },
    { sessionId: 'ffffffff-ffff-4fff-8fff-ffffffffffff' },
    { pid: 4323 },
  ]) {
    const evidence = report()
    Object.assign(evidence.context.identities[1], mismatch)
    assert.throws(() => assertClaudeBackgroundIdentity(evidence))
  }
})

test('requires the exact Claude input marker in a prompt submission', () => {
  const evidence = report()
  const observations = evidence.context.identities
  const submission = observations.pop()
  assert.throws(() => assertClaudeBackgroundIdentity(evidence))
  observations.push(
    { ...submission, event: 'SessionStart' },
    { ...submission, prompt: submission.prompt + ' extra' },
  )
  assert.throws(() => assertClaudeBackgroundIdentity(evidence))
})

test('a marker first seen at cleanup cannot prove the original Claude input', () => {
  const evidence = report()
  evidence.context.identities = evidence.context.identities.slice(0, -1)
  assert.throws(() => assertClaudeBackgroundIdentity(evidence))
})

test('only the original Claude worker, job and conversation may receive the marker', () => {
  for (const mismatch of [
    { pid: 4322 },
    { job: 'ffffffff' },
    { sessionId: 'ffffffff-ffff-4fff-8fff-ffffffffffff' },
  ]) {
    const evidence = report()
    const observations = evidence.context.identities
    const marker = observations.at(-1)
    const other = { ...marker, ...mismatch }
    observations.push({ ...other, prompt: 'control' })
    assert.doesNotThrow(() => assertClaudeBackgroundIdentity(evidence))
    const diagnostics = evidence.owners[0].diagnostics
    diagnostics.identities = [...observations, { ...marker }, { ...other, prompt: 'late control' }]
    assert.doesNotThrow(() => assertClaudeBackgroundIdentity(evidence))
    diagnostics.identities.push(other)
    assert.throws(() => assertClaudeBackgroundIdentity(evidence))
    observations.push(other)
    diagnostics.identities = observations
    assert.throws(() => assertClaudeBackgroundIdentity(evidence))
  }
})

test('requires a recorded process start for the initial worker even after respawn', () => {
  for (const started of [undefined, 123, '   ']) {
    const evidence = report()
    evidence.identity.processOwners[1].started = started
    assert.throws(() => assertClaudeBackgroundIdentity(evidence))
  }
})

test('rejects malformed or contradictory Claude background identity evidence', () => {
  const malformed = [
    (value) => delete value.context,
    (value) => (value.context.identities = []),
    (value) => delete value.identity.processOwners,
    (value) => value.identity.processOwners.pop(),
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
