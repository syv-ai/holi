import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { runClaudeProductionCallers } from './run-claude-production-callers.mjs'
import {
  assertCancelledBash,
  assertClaudeProductionReceipt,
  assertNativePromptSafe,
  assertScrollEvidence,
  createFixturePresentationOwnership,
  physicalIdentity,
  runClaudeProductionScenario,
} from './claude-production-callers-scenarios.mjs'

const consent = 'workspace-and-synthetic-api-key'
const repository = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')

test('scroll evidence requires observed keys and the complete raw interval', () => {
  const evidence = syntheticScrollEvidence()
  assert.doesNotThrow(() => assertScrollEvidence(evidence))
  const recovery = structuredClone(evidence)
  recovery.recoveryInputHistory = [
    {
      action: 'solicited-native-terminal-protocol',
      id: 'terminal',
      data: '\x1b[O',
      admission: {
        output: Buffer.from(evidence.output.base64, 'base64').toString('utf8'),
        cursorReplies: 0,
        secondaryReplies: 0,
        statusReplies: 0,
        pointer: null,
      },
    },
  ]
  recovery.recoveryInputEndIndex++
  assert.doesNotThrow(() => assertScrollEvidence(recovery))
  const cursor = structuredClone(recovery)
  cursor.recoveryInputHistory[0].data = '\x1b[200;500R'
  cursor.recoveryInputHistory[0].admission.cursorReplies = 1
  assert.doesNotThrow(() => assertScrollEvidence(cursor))
  for (const data of ['\x1b[201;1R', '\x1b[1;501R']) {
    const invalid = structuredClone(cursor)
    invalid.recoveryInputHistory[0].data = data
    assert.throws(() => assertScrollEvidence(invalid))
  }
  assert.throws(() =>
    assertScrollEvidence({
      ...recovery,
      recoveryInputHistory: [
        {
          ...recovery.recoveryInputHistory[0],
          data: 'unexplained',
        },
      ],
    }),
  )
  assert.throws(() =>
    assertScrollEvidence(evidence, { owner: { ...JSON.parse(evidence.owner), pid: 98765 } }),
  )
  assert.throws(() =>
    assertScrollEvidence(evidence, { owners: [{ ...JSON.parse(evidence.owner), pid: 98765 }] }),
  )
  assert.throws(() =>
    assertScrollEvidence({
      ...evidence,
      measuredKeys: { ...evidence.measuredKeys, events: evidence.measuredKeys.events.slice(1) },
    }),
  )
  assert.throws(() =>
    assertScrollEvidence({
      ...evidence,
      output: { ...evidence.output, sha256: 'a'.repeat(64) },
    }),
  )
  assert.throws(() =>
    assertScrollEvidence({
      ...evidence,
      measuredKeys: { ...evidence.measuredKeys, invalidations: [{ type: 'resize' }] },
    }),
  )
  assert.throws(() =>
    assertScrollEvidence({
      ...evidence,
      gestures: evidence.gestures.map((gesture, index) =>
        index === 0
          ? { ...gesture, inputRecord: { ...gesture.inputRecord, id: 'other-terminal' } }
          : gesture,
      ),
    }),
  )
  assert.throws(() =>
    assertScrollEvidence({
      ...evidence,
      initialAdmission: { ...evidence.initialAdmission, target: 'https://other.invalid/' },
    }),
  )
  assert.throws(() =>
    assertScrollEvidence({
      ...evidence,
      away: { ...evidence.away, markers: evidence.targetMarkers },
    }),
  )
})

function syntheticScrollEvidence() {
  const identity = { sessionId: 'session', terminalId: 'terminal', pid: 12345, started: 'launch' }
  const owner = JSON.stringify(identity)
  const display = {
    caller: 'AgentSurface',
    theme: 'light',
    login: 'synthetic-fixture-A',
    remote: 'fixture/owner-A',
    vault: '/fixture/A',
    provider: 'claude',
    sessionId: identity.sessionId,
    terminalId: identity.terminalId,
    launchedFor: identity.sessionId,
  }
  const target = 'https://example.invalid/holi-1169-recovery'
  const keys = ['PageUp', 'PageDown']
  const gestures = keys.map((key, index) => {
    const expectedBytes = index === 0 ? '\x1b[5~' : '\x1b[6~'
    const inputRecord = {
      action: 'fixture:native-scroll:' + key,
      id: identity.terminalId,
      data: expectedBytes,
    }
    const events = ['keydown', 'keyup'].map((type) => ({
      type,
      key,
      code: key,
      trusted: true,
      repeat: false,
      terminalId: identity.terminalId,
      terminalInstanceCurrent: true,
      windowCurrent: true,
      displayMatchesAnchor: true,
      targetTag: 'TEXTAREA',
      modifiers: { alt: false, ctrl: false, meta: false, shift: false },
      display,
    }))
    return {
      key,
      expectedBytes,
      beforeInputCount: index,
      afterInputCount: index + 1,
      inputRecord,
      events,
    }
  })
  const raw = Buffer.from('\x1b[?1004h\x1b[6nretained scroll output')
  const inputs = gestures.map((gesture) => gesture.inputRecord)
  const markers = (first) =>
    Array.from({ length: 3 }, (_, i) => 'HOLI_SCROLL_ROW_' + String(first + i).padStart(3, '0'))
  return {
    target,
    gestures,
    initialAdmission: { target, terminalId: identity.terminalId, display },
    measuredKeys: {
      dropped: 0,
      invalidations: [],
      events: gestures.flatMap((gesture) => gesture.events),
    },
    inputAction: 'fixture:native-scroll:',
    inputStartIndex: 0,
    inputEndIndex: 2,
    inputHistory: inputs,
    recoveryInputEndIndex: 2,
    recoveryInputHistory: [],
    away: {
      markers: markers(81),
      staleRejected: true,
      opened: [],
      inputCount: 1,
      owner,
      owners: [identity],
      display,
      dimensions: { cols: 120, rows: 40 },
      image: 'away.png',
    },
    returned: {
      markers: markers(121),
      staleRejected: true,
      opened: [],
      inputCount: 2,
      owner,
      owners: [identity],
      display,
      dimensions: { cols: 120, rows: 40 },
      image: 'return.png',
    },
    targetMarkers: markers(121),
    owner,
    owners: [identity],
    display,
    output: {
      startOffset: 4,
      endOffset: raw.length,
      bytes: raw.length - 4,
      sha256: createHash('sha256').update(raw.subarray(4)).digest('hex'),
      base64: raw.toString('base64'),
    },
    startDimensions: { cols: 120, rows: 40 },
    initialOpened: [],
    initialInputCount: 0,
    freshActivation: { target, opened: [target], inputCount: 2 },
    urlDelta: [target],
    modelRequestsAfterStart: 0,
    alternateBufferChanged: false,
  }
}

test('public physical identity excludes routing metadata while owners retain their remote', () => {
  const owner = {
    remote: 'fixture/A',
    sessionId: 'session-A',
    terminalId: 'terminal-A',
    pid: 123,
    started: 'launch-A',
  }
  assert.deepEqual(physicalIdentity(owner), {
    sessionId: 'session-A',
    terminalId: 'terminal-A',
    pid: 123,
    started: 'launch-A',
  })
  assert.equal(owner.remote, 'fixture/A')
})

test('presentation selection retires captured cleanup authority before the view changes', async () => {
  const presentation = createFixturePresentationOwnership()
  presentation.select('fixture/A')
  const previous = presentation.lease('fixture/A')
  assert.equal(previous(), true)
  const closed = []
  const cleanup = async () => {
    await nextTurn()
    if (previous()) closed.push('fixture/A')
  }
  presentation.select('fixture/B')
  assert.equal(previous(), false)
  await cleanup()
  assert.deepEqual(closed, [])
  assert.equal(presentation.lease('fixture/B')(), true)
  const current = presentation.lease('fixture/B')
  presentation.select(null)
  assert.equal(current(), false)
  assert.equal(presentation.lease('fixture/B')(), false)
})

test('retired async attachment cannot publish after ABA but a current attachment still can', async () => {
  const presentation = createFixturePresentationOwnership()
  const unavailable = presentation.lease('fixture/A')
  assert.equal(unavailable(), false)
  presentation.select('fixture/A')
  assert.equal(unavailable(), false)
  const original = presentation.lease('fixture/A')
  let finishSnapshot
  const snapshot = new Promise((resolve) => {
    finishSnapshot = resolve
  })
  const attach = async (lease) => {
    if (!lease()) return ''
    const replay = await snapshot
    return lease() ? replay : ''
  }
  const retiredAttachment = attach(original)
  presentation.select('fixture/B')
  const other = presentation.lease('fixture/B')
  const hidden = presentation.lease('fixture/A')
  assert.equal(hidden(), false)
  presentation.select('fixture/A')
  assert.equal(hidden(), false)
  const current = presentation.lease('fixture/A')
  const currentAttachment = attach(current)
  finishSnapshot('retained native replay')
  assert.equal(await retiredAttachment, '')
  assert.equal(await currentAttachment, 'retained native replay')
  assert.equal(original(), false)
  assert.equal(other(), false)
  assert.equal(current(), true)
  presentation.select('fixture/A')
  assert.equal(current(), false)
  assert.equal(original(), false)
  assert.equal(presentation.lease('fixture/A')(), true)
})

test('live admission requires installation and explicit narrow setup consent without creating evidence', async () => {
  const root = await mkdtemp(join(tmpdir(), 'claude-callers-admission-'))
  const evidence = join(root, 'evidence')
  try {
    for (const options of [
      {},
      { installation: root },
      { installation: root, setupConsent: 'all' },
      { setupConsent: consent },
    ]) {
      const outcome = await runClaudeProductionCallers({ evidence, ...options })
      assert.equal(outcome.failed, true)
      assert.equal(outcome.evidence.ok, false)
      await assert.rejects(stat(evidence), { code: 'ENOENT' })
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('live admission preserves existing evidence and refuses repository evidence through a symlink', async () => {
  const root = await mkdtemp(join(tmpdir(), 'claude-callers-evidence-'))
  try {
    const evidence = join(root, 'evidence')
    await mkdir(evidence)
    await writeFile(join(evidence, 'keep'), 'original')
    const preserved = await runClaudeProductionCallers({
      evidence,
      installation: root,
      setupConsent: consent,
    })
    assert.equal(preserved.failed, true)
    assert.equal(await readFile(join(evidence, 'keep'), 'utf8'), 'original')
    await symlink(repository, join(root, 'repository'))
    const refused = await runClaudeProductionCallers({
      evidence: join(root, 'repository', 'fixture-evidence-must-not-exist'),
      installation: root,
      setupConsent: consent,
    })
    assert.equal(refused.failed, true)
    await assert.rejects(stat(join(repository, 'fixture-evidence-must-not-exist')), {
      code: 'ENOENT',
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('missing explicit installation produces failure receipts and drains unused disposable root without starting Electron', async () => {
  const root = await mkdtemp(join(tmpdir(), 'claude-callers-startup-'))
  const evidence = join(root, 'evidence')
  try {
    const outcome = await runClaudeProductionCallers({
      evidence,
      installation: join(root, 'missing-install'),
      setupConsent: consent,
    })
    assert.equal(outcome.failed, true)
    const receipt = JSON.parse(await readFile(join(evidence, 'runner-result.json'), 'utf8'))
    const cleanup = JSON.parse(await readFile(join(evidence, 'cleanup.json'), 'utf8'))
    assert.equal(receipt.ok, false)
    assert.match(receipt.error, /ENOENT/)
    assert.equal(cleanup.electron.spawned, false)
    assert.equal(cleanup.processesDrained, true)
    assert.equal(cleanup.rootRemoved, true)
    await assert.rejects(stat(cleanup.root), { code: 'ENOENT' })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('scenario refuses unexpected native setup or unrelated permission prompts before any input', async () => {
  for (const text of [
    'Quick safety check: Yes, I trust this folder',
    'Use this API key?',
    'Select login method',
    'Do you want to proceed? Write secret.txt',
  ]) {
    let input = false
    const driver = {
      state: async () => ({ text, identityReady: true }),
      wait: async (_label, predicate) => predicate(),
      type: async () => {
        input = true
      },
      key: async () => {
        input = true
      },
    }
    await assert.rejects(
      runClaudeProductionScenario({ scenario: 'bash-tool-use', driver }),
      /Unexpected native/,
    )
    assert.equal(input, false)
  }
  assert.doesNotThrow(() =>
    assertNativePromptSafe(
      'Quoted inert text: Permission denied; approval required. fixture-command-name',
    ),
  )
  assert.equal(
    assertNativePromptSafe('Bash command: printf holi-fixture\nDo you want to proceed?', {
      bash: true,
    }),
    true,
  )
})

test('native Bash cancellation needs positive refusal evidence, not absence or a successful tool result', () => {
  const request = (result) => [
    {
      body: {
        messages: [
          {
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: 'fixture_bash_1', ...result }],
          },
        ],
      },
    },
  ]
  assert.throws(() => assertCancelledBash([]), /No native Bash cancellation/)
  assert.throws(
    () => assertCancelledBash(request({ content: 'holi-fixture' })),
    /not positively refused/,
  )
  assert.throws(
    () => assertCancelledBash(request({ is_error: true, content: 'unexpected tool failure' })),
    /not positively refused/,
  )
  assert.doesNotThrow(() =>
    assertCancelledBash(request({ is_error: true, content: 'User rejected tool use' })),
  )
})

function admittedMouseInput(id) {
  return {
    action: 'solicited-native-terminal-protocol',
    id,
    data: '\x1b[<0;3;2M',
    admission: {
      output: '\x1b[?1003h',
      cursorReplies: 0,
      secondaryReplies: 0,
      statusReplies: 0,
      pointer: { row: 2, minColumn: 2, maxColumn: 5, remaining: 4 },
    },
  }
}

function pointerObservationResult(display, modified) {
  return {
    events: [pointerObservation(display, modified)],
    point: { x: 30, y: 40, row: 2, minColumn: 2, maxColumn: 5 },
  }
}

function pointerObservation(display, modified) {
  return {
    type: 'pointerdown',
    trusted: true,
    isPrimary: true,
    button: 0,
    pointerType: 'mouse',
    x: 30,
    y: 40,
    modifiers: { alt: false, ctrl: false, meta: modified, shift: false },
    terminalId: display.terminalId,
    bounds: { left: 10, top: 20, right: 200, bottom: 300 },
    display: structuredClone(display),
  }
}

function syntheticLinkDriver({ reviveRestoredAccount = false, bash = false } = {}) {
  const state = {
    identityReady: true,
    outputBytes: 100,
    displayedRemote: 'fixture/owner-A',
    displayedLogin: 'synthetic-fixture-A',
    identity: {
      sessionId: 'session',
      terminalId: 'terminal',
      pid: 12345,
      started: 'fixture-owner',
    },
    hints: [],
    prompts: [],
    requests: [{ method: 'GET', url: '/probe', status: 404 }],
    streams: [],
    opened: ['https://example.invalid/holi-1169-recovery'],
    inputCount: 0,
    terminalControls: 0,
    inputs: [],
    display: {
      caller: 'AgentSurface',
      theme: 'light',
      login: 'synthetic-fixture-A',
      remote: 'fixture/owner-A',
      vault: '/fixture/A',
      provider: 'claude',
      sessionId: 'session',
      terminalId: 'terminal',
      launchedFor: 'session',
    },
  }
  state.owners = [
    { remote: 'fixture/owner-A', ...state.identity },
    {
      remote: 'fixture/owner-B',
      sessionId: 'session-B',
      terminalId: 'terminal-B',
      pid: 12346,
      started: 'fixture-owner-B',
    },
  ]
  let editor = ''
  let prose = ''
  let hintsActive = false
  let terminalSize = { cols: 120, rows: 40 }
  const captures = []
  const driver = {
    async state() {
      const currentA = state.displayedRemote === 'fixture/owner-A'
      const lines = [
        currentA ? prose : '',
        '──────────────────────── fixture session ─',
        '❯ ' + (currentA ? editor : ''),
        '─────────────────────────────────────────',
        'auto mode on (shift+tab to cycle)',
      ]
      return structuredClone({
        ...state,
        prompts: currentA ? state.prompts : [],
        requests: currentA ? state.requests : [],
        streams: currentA ? state.streams : [],
        lines,
        text: lines.join('\n'),
      })
    },
    async wait(label, predicate) {
      for (let remaining = 8; remaining > 0; remaining--) {
        if (await predicate()) return
        await nextTurn()
      }
      const error = new Error(label)
      error.code = 'FIXTURE_WAIT_DEADLINE'
      throw error
    },
    async capture(stage) {
      captures.push(stage)
    },
    async selectVault(remote) {
      const owner = state.owners.find((owner) => owner.remote === remote)
      assert(owner, 'Unregistered vault')
      const { remote: displayedRemote, ...identity } = owner
      state.displayedRemote = displayedRemote
      state.identity = { ...identity }
      Object.assign(state.display, {
        remote,
        vault: remote === 'fixture/owner-A' ? '/fixture/A' : '/fixture/B',
        sessionId: identity.sessionId,
        terminalId: identity.terminalId,
        launchedFor: identity.sessionId,
      })
      this.presentation++
      state.hints = []
      hintsActive = false
      return displayedRemote
    },
    async switchAccount(login) {
      state.displayedLogin = login
      state.display.login = login
      this.presentation++
      state.hints = []
      hintsActive = false
      return login
    },
    async settle() {},
    async hints(scope) {
      hintsActive = scope === 'terminal'
      state.hints =
        scope === 'terminal' &&
        (bash || state.displayedRemote !== 'fixture/owner-A' || !prose.includes('https://'))
          ? []
          : scope === 'global'
            ? [{ target: 'Fixture navigation' }]
            : [
                { target: 'http://example.invalid/holi-1169-recovery', key: 'a' },
                { target: 'https://example.invalid/holi-1169-recovery', key: 'b' },
              ]
    },
    async resizeWindow() {
      this.presentation++
      const before = { ...terminalSize }
      terminalSize = { cols: 90, rows: 28 }
      const redraw = Buffer.from('native terminal reflow at resized dimensions')
      return {
        owner: { pid: 12345, started: 'fixture-owner', tty: 'fixture-tty' },
        before,
        changed: { ...terminalSize },
        redraw: { bytes: redraw.length, sha256: 'a'.repeat(64) },
      }
    },
    async restoreWindow() {
      terminalSize = { cols: 120, rows: 40 }
      const redraw = Buffer.from('native terminal reflow at restored dimensions')
      return {
        restored: { ...terminalSize },
        restoreRedraw: { bytes: redraw.length, sha256: 'b'.repeat(64) },
        orderedResizes: [
          { id: 'terminal', cols: 90, rows: 28 },
          { id: 'terminal', cols: 120, rows: 40 },
        ],
      }
    },
    async rememberHint(url) {
      assert.equal(state.displayedRemote, 'fixture/owner-A')
      assert(prose.includes(url))
      this.rememberedPresentation = this.presentation
      this.rememberedLogin = state.displayedLogin
      this.rememberedUrl = url
      return { target: url, terminalId: state.identity.terminalId, display: state.display }
    },
    presentation: 0,
    async revisit() {
      this.presentation++
      hintsActive = false
      state.hints = []
    },
    async activateRememberedHint() {
      const current =
        this.rememberedPresentation === this.presentation ||
        (reviveRestoredAccount && this.rememberedLogin === state.displayedLogin)
      if (current) state.opened.push(this.rememberedUrl)
      return current
    },
    async hintKey(key) {
      if (!hintsActive) return
      const target = state.hints.find((hint) => hint.key === key)
      if (!target) return
      setImmediate(() => state.opened.push(target.target))
      state.hints = []
      hintsActive = false
    },
    async clearHints() {
      state.hints = []
    },
    async type(text) {
      editor += text
      for (const data of text)
        state.inputs.push({ action: 'user', id: state.identity.terminalId, data })
      state.inputCount += text.length
    },
    async key(key) {
      state.inputs.push({
        action: 'user',
        id: state.identity.terminalId,
        data: key === 'Enter' ? '\r' : '\x1b',
      })
      state.inputCount++
      if (key === 'Escape') {
        state.streams.at(-1).closed = true
        prose = ''
        return
      }
      assert.equal(key, 'Enter')
      state.prompts.push(editor)
      state.requests.push({ body: { messages: [{ role: 'user', content: editor }] } })
      editor = ''
      if (state.prompts.length === 1) {
        state.streams.push({ started: true, closed: false, completed: false })
        prose = bash
          ? 'Bash command: printf holi-fixture\nDo you want to proceed?'
          : 'Synthetic response underway.'
      } else {
        if (bash)
          state.requests.push({
            body: {
              messages: [
                {
                  role: 'user',
                  content: [
                    {
                      type: 'tool_result',
                      tool_use_id: 'fixture_bash_1',
                      is_error: true,
                      content: 'User rejected tool use',
                    },
                  ],
                },
              ],
            },
          })
        state.streams.push({ started: true, closed: false, completed: true })
        prose =
          state.prompts.at(-1) === 'f show synthetic scroll fixture'
            ? Array.from(
                { length: 160 },
                (_, index) => `HOLI_SCROLL_ROW_${String(index + 1).padStart(3, '0')}`,
              ).join(' ') +
              ' http://example.invalid/holi-1169-recovery https://example.invalid/holi-1169-recovery'
            : 'http://example.invalid/holi-1169-recovery https://example.invalid/holi-1169-recovery approval required. fixture-command-name'
      }
    },
    async scrollTranscript(target) {
      captures.push('scroll-away', 'scroll-return')
      const evidence = syntheticScrollEvidence()
      const owner = JSON.stringify(state.identity)
      const initialInputCount = state.inputCount
      const initialOpened = [...state.opened]
      const startIndex = state.inputs.length
      evidence.owner = owner
      evidence.owners = structuredClone(state.owners)
      evidence.display = structuredClone(state.display)
      evidence.initialAdmission = {
        target,
        terminalId: state.identity.terminalId,
        display: structuredClone(state.display),
      }
      evidence.initialOpened = initialOpened
      evidence.initialInputCount = initialInputCount
      evidence.away.opened = [...initialOpened]
      evidence.returned.opened = [...initialOpened]
      evidence.away.inputCount = initialInputCount + 1
      evidence.returned.inputCount = initialInputCount + 2
      evidence.target = target
      evidence.urlDelta = [target]
      evidence.freshActivation = {
        target,
        opened: [...initialOpened, target],
        inputCount: initialInputCount + 2,
      }
      evidence.inputAction = 'fixture:native-scroll:'
      evidence.inputStartIndex = startIndex
      for (const gesture of evidence.gestures) {
        gesture.beforeInputCount = state.inputCount
        gesture.inputRecord.action = evidence.inputAction + gesture.key
        gesture.inputRecord.id = state.identity.terminalId
        gesture.events.forEach((event) => {
          event.display = structuredClone(state.display)
          event.terminalId = state.identity.terminalId
        })
        state.inputs.push(gesture.inputRecord)
        state.inputCount++
        gesture.afterInputCount = state.inputCount
      }
      evidence.inputHistory = structuredClone(state.inputs.slice(startIndex))
      evidence.inputEndIndex = state.inputs.length
      evidence.recoveryInputEndIndex = evidence.inputEndIndex
      evidence.away.owner = owner
      evidence.away.owners = structuredClone(state.owners)
      evidence.away.display = structuredClone(state.display)
      evidence.returned.owner = owner
      evidence.returned.owners = structuredClone(state.owners)
      evidence.returned.display = structuredClone(state.display)
      evidence.measuredKeys.events = evidence.gestures.flatMap((gesture) => gesture.events)
      return evidence
    },
    async pointer(url, modified) {
      state.inputs.push(admittedMouseInput(state.identity.terminalId))
      if (modified) state.opened.push(url)
      return {
        events: [pointerObservation(state.display, modified)],
        point: { x: 30, y: 40, row: 2, minColumn: 2, maxColumn: 5 },
      }
    },
  }
  return { driver, state, captures }
}

test('constructed scenario rejects old account targets and opens a freshly discovered URL once despite history', async () => {
  const { driver, state, captures } = syntheticLinkDriver()
  const outcome = await runClaudeProductionScenario({ scenario: 'native-link-hint', driver })
  assert.equal(outcome.ok, true)
  assert(outcome.checks.includes('native-pty-resize-redraw-preserves-stale-target-rejection'))
  assert.deepEqual(outcome.resizeEvidence.restored, outcome.resizeEvidence.before)
  assert.deepEqual(state.opened, [
    'https://example.invalid/holi-1169-recovery',
    'https://example.invalid/holi-1169-recovery',
    'https://example.invalid/holi-1169-recovery',
    'https://example.invalid/holi-1169-recovery',
    'https://example.invalid/holi-1169-recovery',
    'http://example.invalid/holi-1169-recovery',
    'https://example.invalid/holi-1169-recovery',
  ])
  assert.deepEqual(state.prompts, [
    'f held response fixture',
    'f show synthetic links fixture',
    'f show synthetic scroll fixture',
  ])
  assert.deepEqual(outcome.accountEvidence.activation.opened, [
    ...outcome.accountEvidence.initialOpened,
    outcome.accountEvidence.original,
  ])
  assert.deepEqual(
    outcome.vaultEvidence.transitions.map((entry) => entry.displayedRemote),
    ['fixture/owner-B', 'fixture/owner-A'],
  )
  assert.deepEqual(outcome.vaultEvidence.activation.opened, [
    ...outcome.vaultEvidence.initialOpened,
    outcome.vaultEvidence.original,
  ])
  assert.deepEqual(outcome.vaultEvidence.activation.owners, outcome.vaultEvidence.initialOwners)
  for (const stage of [
    'native-vault-initial',
    'native-vault-B-rejected',
    'native-vault-A-restored-rejected',
    'native-vault-fresh-hints',
    'native-vault-fresh-activated',
  ])
    assert(captures.includes(stage))
  assert(captures.includes('native-account-initial'))
  assert(captures.includes('native-account-B-rejected'))
  assert(captures.includes('native-account-A-restored-rejected'))
  assert(captures.includes('native-account-fresh-hints'))
  assert(captures.includes('native-account-fresh-activated'))
})

function resizeReadinessDriver(fault) {
  const fixture = syntheticLinkDriver()
  const { driver, state } = fixture
  const capture = driver.capture.bind(driver)
  const hints = driver.hints.bind(driver)
  const key = driver.hintKey.bind(driver)
  let resized = false
  let redraws = 0
  let activations = 0
  let staleDispatches = 0
  let baseline
  const restore = driver.restoreWindow.bind(driver)
  driver.restoreWindow = async () => {
    const result = await restore()
    resized = true
    baseline = structuredClone(state)
    return result
  }
  driver.hints = async (scope) => {
    await hints(scope)
    if (resized && redraws > 0)
      state.hints = state.hints.map((hint, index) => ({
        ...hint,
        key: index === 0 ? 'c' : 'd',
      }))
  }
  driver.capture = async (stage) => {
    await capture(stage)
    if (stage !== 'native-restored-fresh-hints') return
    if (redraws === 0 || fault === 'continuous-redraw') {
      redraws++
      if (fault !== 'missing-without-output' && fault !== 'failed-activation') {
        state.outputBytes += 32
        driver.presentation++
      }
      if (fault !== 'failed-activation') await driver.clearHints()
    }
  }
  driver.hintKey = async (value) => {
    if (resized) {
      activations++
      if (!state.hints.some((hint) => hint.key === value)) staleDispatches++
      if (fault === 'failed-activation') {
        state.outputBytes += 32
        driver.presentation++
        await driver.clearHints()
        return
      }
    }
    await key(value)
  }
  return {
    ...fixture,
    observations: () => ({ redraws, activations, staleDispatches, baseline }),
  }
}

test('resize readiness rejects a capture-retired key and opens only a genuinely fresh original target', async () => {
  const { driver, state, observations } = resizeReadinessDriver('capture-redraw')
  const outcome = await runClaudeProductionScenario({ scenario: 'native-link-hint', driver })
  assert.equal(outcome.ok, true)
  const { activations, staleDispatches, baseline } = observations()
  assert.equal(staleDispatches, 0, 'A retired key reached trusted dispatch')
  assert.equal(activations, 1, 'Fresh recovery must activate once')
  assert.deepEqual(state.opened, [
    ...baseline.opened,
    'https://example.invalid/holi-1169-recovery',
    'http://example.invalid/holi-1169-recovery',
    'https://example.invalid/holi-1169-recovery',
  ])
  assert.equal(state.inputCount, baseline.inputCount + 'f show synthetic scroll fixture'.length + 3)
  assert.deepEqual(state.identity, baseline.identity)
  assert.deepEqual(state.owners, baseline.owners)
  assert(outcome.resizeEvidence.readinessRetirements.length > 0)
})

for (const fault of ['missing-without-output', 'failed-activation', 'continuous-redraw']) {
  test(`resize readiness fails without dispatch retries: ${fault}`, async () => {
    const { driver, state, observations } = resizeReadinessDriver(fault)
    await assert.rejects(
      runClaudeProductionScenario({ scenario: 'native-link-hint', driver }),
      fault === 'missing-without-output' ? undefined : { code: 'FIXTURE_WAIT_DEADLINE' },
    )
    const { activations, staleDispatches, baseline } = observations()
    assert.equal(activations, fault === 'failed-activation' ? 1 : 0)
    assert.equal(staleDispatches, 0)
    assert.deepEqual(state.opened, baseline.opened)
    assert.equal(state.inputCount, baseline.inputCount)
    assert.deepEqual(state.identity, baseline.identity)
    assert.deepEqual(state.owners, baseline.owners)
  })
}

function freshReadinessDriver(segment, fault) {
  const fixture = syntheticLinkDriver()
  const { driver, state } = fixture
  const capture = driver.capture.bind(driver)
  const hints = driver.hints.bind(driver)
  const key = driver.hintKey.bind(driver)
  let preparing = false
  let redraws = 0
  let dispatches = 0
  let staleDispatches = 0
  let baseline
  driver.hints = async (scope) => {
    await hints(scope)
    if (preparing && redraws > 0)
      state.hints = state.hints.map((hint, index) => ({
        ...hint,
        key: index === 0 ? 'c' : 'd',
      }))
  }
  driver.capture = async (stage) => {
    await capture(stage)
    if (stage === `native-${segment}-fresh-activated`) preparing = false
    if (stage !== `native-${segment}-fresh-hints`) return
    preparing = true
    baseline ??= structuredClone(state)
    if (redraws === 0 || fault === 'continuous-redraw') {
      redraws++
      if (fault !== 'missing-without-output' && fault !== 'failed-activation') {
        state.outputBytes += 32
        driver.presentation++
      }
      if (fault !== 'failed-activation') await driver.clearHints()
      if (fault === 'wrong-owner') state.identity.pid++
      if (fault === 'wrong-remote') state.displayedRemote = 'fixture/owner-B'
      if (fault === 'leaked-input') state.inputCount++
    }
  }
  driver.hintKey = async (value) => {
    if (preparing) {
      dispatches++
      if (!state.hints.some((hint) => hint.key === value)) staleDispatches++
      if (fault === 'failed-activation') {
        state.outputBytes += 32
        driver.presentation++
        await driver.clearHints()
        return
      }
    }
    await key(value)
  }
  return {
    ...fixture,
    observations: () => ({ dispatches, staleDispatches, baseline }),
  }
}

for (const segment of ['account', 'vault']) {
  test(`${segment} readiness replaces capture-retired hints before a single fresh activation`, async () => {
    const { driver, state, observations } = freshReadinessDriver(segment, 'capture-redraw')
    const outcome = await runClaudeProductionScenario({ scenario: 'native-link-hint', driver })
    const { dispatches, staleDispatches, baseline } = observations()
    assert.equal(outcome.ok, true)
    assert.equal(dispatches, 1)
    assert.equal(staleDispatches, 0)
    const evidence = outcome[`${segment}Evidence`]
    assert.deepEqual(evidence.activation.opened, [...baseline.opened, evidence.original])
    assert(evidence.readinessRetirements.length > 0)
    assert(evidence.readinessRetirements.every((entry) => entry.staleRejected))
    assert.equal(
      state.inputCount,
      baseline.inputCount + 'f show synthetic scroll fixture'.length + 3,
    )
    assert.equal(state.displayedRemote, baseline.displayedRemote)
    assert.equal(state.displayedLogin, baseline.displayedLogin)
    assert.deepEqual(state.identity, baseline.identity)
    assert.deepEqual(state.owners, baseline.owners)
  })

  for (const fault of [
    'missing-without-output',
    'continuous-redraw',
    'failed-activation',
    'wrong-owner',
    'wrong-remote',
    'leaked-input',
  ]) {
    test(`${segment} readiness fails closed without activation retries: ${fault}`, async () => {
      const { driver, state, observations } = freshReadinessDriver(segment, fault)
      await assert.rejects(runClaudeProductionScenario({ scenario: 'native-link-hint', driver }))
      const { dispatches, staleDispatches, baseline } = observations()
      assert.equal(dispatches, fault === 'failed-activation' ? 1 : 0)
      assert.equal(staleDispatches, 0)
      assert.deepEqual(state.opened, baseline.opened)
      if (fault !== 'leaked-input') assert.equal(state.inputCount, baseline.inputCount)
    })
  }
}

test('Bash cancellation completes without an account driver or account evidence', async () => {
  const { driver, state, captures } = syntheticLinkDriver({ bash: true })
  delete driver.switchAccount
  const outcome = await runClaudeProductionScenario({ scenario: 'bash-tool-use', driver })
  assert.equal(outcome.ok, true)
  assert.equal(outcome.accountEvidence, undefined)
  assert(outcome.checks.includes('native-bash-cancelled-without-execution'))
  assert(captures.includes('native-bash-refusal-result'))
  assert.deepEqual(state.opened, ['https://example.invalid/holi-1169-recovery'])
})

test('scenario rejects a driver that revives the original A target after A to B to A', async () => {
  const { driver } = syntheticLinkDriver({ reviveRestoredAccount: true })
  await assert.rejects(
    runClaudeProductionScenario({ scenario: 'native-link-hint', driver }),
    /Stale account hint activated/,
  )
})

test('link scenarios cannot silently omit account switching', async () => {
  const { driver } = syntheticLinkDriver()
  delete driver.switchAccount
  await assert.rejects(
    runClaudeProductionScenario({ scenario: 'native-link-hint', driver }),
    /Account switching driver is required/,
  )
})

function productionReceipt() {
  const checks = [
    'global-hints-available',
    'native-typing-owned',
    'native-held-response-interrupted',
    'terminal-scoped-http-hint-activates-without-pty-leakage',
    'synthetic-account-change-rejects-stale-target-without-native-owner-change',
    'vault-selection-rejects-stale-target-with-both-native-owners-retained',
    'presentation-revisit-rejects-stale-target',
    'native-pty-resize-redraw-preserves-stale-target-rejection',
    'http-native-pointer-modifier-only',
    'https-native-pointer-modifier-only',
    'native-bash-cancelled-without-execution',
    'claude-hints-cannot-approve',
  ]
  const scenarios = ['AgentSurface', 'AgentsView'].flatMap((caller) =>
    ['light', 'dark'].flatMap((theme) =>
      ['native-link-hint', 'bash-tool-use'].map((scenario) => ({
        caller,
        theme,
        scenario,
        ok: true,
        checks,
        identity: {
          sessionId: 'owned-session',
          terminalId: 'owned-terminal',
          listing: { pid: 12345 },
          terminalOwner: { process: { pid: 12345, started: 'owned-start' } },
        },
        rawOutput: {
          bytes: 1,
          sha256: createHash('sha256').update('x').digest('hex'),
          base64: Buffer.from('x').toString('base64'),
        },
        context: {
          executableVersion: '2.1.319 (Claude Code)',
          setupConsent: { confirmed: true },
        },
        closedContexts: [
          {
            remote: 'fixture/owner-A',
            closedContext: {
              remote: 'fixture/owner-A',
              native: [{ kind: 'containment', receipt: { drained: true } }],
            },
            closedModel: { listening: false, connections: 0 },
          },
        ],
        closedContext: { native: [{ receipt: { drained: true } }] },
        closedModel: { listening: false, connections: 0 },
      })),
    ),
  )
  const identity = {
    sessionId: 'owned-session',
    terminalId: 'owned-terminal',
    pid: 12345,
    started: 'owned-start',
  }
  const url = 'https://example.invalid/holi-1169-recovery'
  for (const scenario of scenarios.filter((entry) => entry.scenario === 'native-link-hint')) {
    const owners = [
      { remote: 'fixture/owner-A', ...identity },
      {
        remote: 'fixture/owner-B',
        sessionId: 'owned-session-B',
        terminalId: 'owned-terminal-B',
        pid: 12346,
        started: 'owned-start-B',
      },
    ]
    scenario.contexts = owners.map((owner) => ({
      remote: owner.remote,
      sessionId: owner.sessionId,
      terminalId: owner.terminalId,
      vault: '/fixture/' + owner.remote,
      context: { remote: owner.remote, directory: '/fixture/disposable/' + owner.sessionId },
      terminalOwner: {
        sessionId: owner.sessionId,
        path: '/isolated/ownership/' + owner.sessionId,
        journal: 'HOLI-POSIX-1 ' + owner.sessionId + '\nROOT ' + owner.pid + '\nCOMPLETE\n',
        nativePid: owner.pid,
        retired: false,
        process: { pid: owner.pid, started: owner.started },
      },
    }))
    scenario.closedContexts = scenario.contexts.map((context) => ({
      remote: context.remote,
      closedContext: {
        remote: context.remote,
        terminalOwners: [
          {
            sessionId: context.sessionId,
            nativePid: context.terminalOwner.nativePid,
            path: context.terminalOwner.path,
            journal: context.terminalOwner.journal,
            retired: true,
          },
        ],
        native: [{ kind: 'containment', receipt: { drained: true, nativePid: 23456 } }],
      },
      closedModel: { listening: false, connections: 0 },
    }))
    scenario.closedContext = scenario.closedContexts[0].closedContext
    scenario.closedModel = scenario.closedContexts[0].closedModel
    scenario.identity.remote = owners[0].remote
    const pointerState = structuredClone({
      display: {
        caller: scenario.caller,
        theme: scenario.theme,
        login: 'synthetic-fixture-A',
        remote: owners[0].remote,
        vault: scenario.contexts[0].vault,
        provider: 'claude',
        sessionId: identity.sessionId,
        terminalId: identity.terminalId,
        launchedFor: identity.sessionId,
      },
      identity,
      owners,
      opened: [url, url, url, url],
      inputs: [
        ...Array.from({ length: 20 }, (_, index) => ({
          action: 'user',
          id: index === 0 ? owners[1].terminalId : identity.terminalId,
          data: 'prior native prompt ' + index,
        })),
        {
          action: 'solicited-native-terminal-protocol',
          id: identity.terminalId,
          data: '\x1b[0n',
          admission: {
            output: '\x1b[5n',
            cursorReplies: 0,
            secondaryReplies: 0,
            statusReplies: 1,
            pointer: null,
          },
        },
      ],
    })
    scenario.pointerEvidence = ['http', 'https'].map((protocol, index) => {
      const target = protocol + '://example.invalid/holi-1169-recovery'
      const before = structuredClone(pointerState)
      const mouse = admittedMouseInput(identity.terminalId)
      mouse.admission.statusReplies = index + 1
      mouse.admission.output += '\x1b[5n'.repeat(index + 1)
      pointerState.inputs.push(mouse)
      const plain = {
        ...pointerObservationResult(before.display, false),
        after: structuredClone(pointerState),
      }
      pointerState.inputs.push({
        action: 'solicited-native-terminal-protocol',
        id: identity.terminalId,
        data: '\x1b[0n',
        admission: {
          output: '\x1b[5n'.repeat(index + 2),
          cursorReplies: 0,
          secondaryReplies: 0,
          statusReplies: index + 2,
          pointer: null,
        },
      })
      pointerState.opened.push(target)
      const modified = {
        ...pointerObservationResult(before.display, true),
        after: structuredClone(pointerState),
      }
      return { protocol, url: target, before, plain, modified }
    })
    scenario.vaultEvidence = structuredClone({
      original: url,
      initialOpened: [url, url],
      initialInputCount: 20,
      initialIdentity: identity,
      initialRemote: owners[0].remote,
      initialOwners: owners,
      transitions: [owners[1], owners[0]].map(({ remote, ...identity }) => ({
        remote,
        displayedRemote: remote,
        displayedLogin: 'synthetic-fixture-A',
        identity,
        owners,
        opened: [url, url],
        inputCount: 20,
        rejected: true,
      })),
      activation: {
        target: url,
        displayedRemote: owners[0].remote,
        identity,
        owners,
        opened: [url, url, url],
        inputCount: 20,
        staleRejected: true,
      },
    })
    scenario.accountEvidence = structuredClone({
      original: url,
      initialOpened: [url],
      initialInputCount: 20,
      initialIdentity: identity,
      transitions: ['synthetic-fixture-B', 'synthetic-fixture-A'].map((login) => ({
        login,
        displayedLogin: login,
        rejected: true,
        opened: [url],
        inputCount: 20,
        identity,
      })),
      activation: {
        target: url,
        opened: [url, url],
        inputCount: 20,
        identity,
        displayedLogin: 'synthetic-fixture-A',
      },
    })
    scenario.vaultEvidence = JSON.parse(JSON.stringify(scenario.vaultEvidence))
    scenario.accountEvidence = JSON.parse(JSON.stringify(scenario.accountEvidence))
    scenario.resizeEvidence = {
      owner: { pid: 12345, started: 'owned-start', tty: 'owned-tty' },
      before: { cols: 120, rows: 40 },
      changed: { cols: 90, rows: 28 },
      restored: { cols: 120, rows: 40 },
      redraw: { startOffset: 10, endOffset: 20, bytes: 10, sha256: 'a'.repeat(64) },
      restoreRedraw: { startOffset: 20, endOffset: 30, bytes: 10, sha256: 'b'.repeat(64) },
      orderedResizes: [
        { id: 'owned-terminal', cols: 90, rows: 28, outputBytes: 10 },
        { id: 'owned-terminal', cols: 120, rows: 40, outputBytes: 20 },
      ],
    }
  }
  for (const scenario of scenarios.filter((entry) => entry.scenario === 'native-link-hint')) {
    const owner = JSON.stringify({
      sessionId: scenario.identity.sessionId,
      terminalId: scenario.identity.terminalId,
      pid: 12345,
      started: 'owned-start',
    })
    const owners = scenario.vaultEvidence.initialOwners
    const display = scenario.pointerEvidence[0].before.display
    const dimensions = { cols: 120, rows: 40 }
    scenario.checks = [
      ...scenario.checks,
      'native-transcript-scroll-retires-stale-target-and-rediscovers-current-link',
    ]
    scenario.scrollEvidence = syntheticScrollEvidence()
    const scroll = scenario.scrollEvidence
    scroll.target = 'https://example.invalid/holi-1169-recovery'
    scroll.owner = owner
    scroll.owners = owners
    scroll.display = display
    scroll.initialAdmission = {
      target: scroll.target,
      terminalId: scenario.identity.terminalId,
      display,
    }
    scroll.away.image = `${scenario.caller}-${scenario.theme}-native-link-hint-scroll-away.png`
    scroll.returned.image = `${scenario.caller}-${scenario.theme}-native-link-hint-scroll-return.png`
    scroll.inputAction = 'fixture:native-scroll:'
    scroll.initialOpened = [...scenario.pointerEvidence.at(-1).modified.after.opened]
    scroll.initialInputCount = 0
    scroll.freshActivation = {
      target: scroll.target,
      opened: [...scroll.initialOpened, scroll.target],
      inputCount: 2,
    }
    scroll.urlDelta = [scroll.target]
    for (const gesture of scroll.gestures) {
      gesture.inputRecord.id = scenario.identity.terminalId
      gesture.inputRecord.action = scroll.inputAction + gesture.key
      gesture.events.forEach((event) => {
        event.terminalId = scenario.identity.terminalId
        event.display = display
      })
    }
    scroll.measuredKeys.events = scroll.gestures.flatMap((gesture) => gesture.events)
    scroll.away.opened = [...scroll.initialOpened]
    scroll.returned.opened = [...scroll.initialOpened]
    scroll.away.owner = owner
    scroll.away.owners = owners
    scroll.away.display = display
    scroll.returned.owner = owner
    scroll.returned.owners = owners
    scroll.returned.display = display
    const scrollOutput = Buffer.from(scroll.output.base64, 'base64')
    scenario.rawOutput = {
      bytes: scrollOutput.length,
      sha256: createHash('sha256').update(scrollOutput).digest('hex'),
      base64: scrollOutput.toString('base64'),
    }
  }
  const inputs = []
  for (const [index, scenario] of scenarios.entries()) {
    if (scenario.scenario !== 'native-link-hint') continue
    Object.assign(
      scenario,
      JSON.parse(
        JSON.stringify(scenario)
          .replaceAll('owned-session', 'owned-session-' + index)
          .replaceAll('owned-terminal', 'owned-terminal-' + index),
      ),
    )
    const priorUserCount = inputs.filter(
      (input) => input.action !== 'solicited-native-terminal-protocol',
    ).length
    for (const evidence of [scenario.accountEvidence, scenario.vaultEvidence]) {
      evidence.initialInputCount += priorUserCount
      evidence.activation.inputCount += priorUserCount
      for (const transition of evidence.transitions) transition.inputCount += priorUserCount
    }
    scenario.scrollEvidence.initialInputCount = priorUserCount
    scenario.scrollEvidence.away.inputCount = priorUserCount + 1
    scenario.scrollEvidence.returned.inputCount = priorUserCount + 2
    scenario.scrollEvidence.freshActivation.inputCount = priorUserCount + 2
    scenario.scrollEvidence.gestures.forEach((gesture, gestureIndex) => {
      gesture.beforeInputCount = priorUserCount + gestureIndex
      gesture.afterInputCount = priorUserCount + gestureIndex + 1
    })
    for (const entry of scenario.pointerEvidence)
      for (const state of [entry.before, entry.plain.after, entry.modified.after])
        state.inputs = [...structuredClone(inputs), ...state.inputs]
    inputs.splice(
      0,
      inputs.length,
      ...structuredClone(scenario.pointerEvidence[1].modified.after.inputs),
    )
    scenario.scrollEvidence.inputStartIndex = inputs.length
    for (const gesture of scenario.scrollEvidence.gestures) {
      inputs.push(gesture.inputRecord)
    }
    scenario.scrollEvidence.inputEndIndex = inputs.length
    scenario.scrollEvidence.recoveryInputEndIndex = inputs.length
    scenario.scrollEvidence.inputHistory = scenario.scrollEvidence.gestures.map(
      (gesture) => gesture.inputRecord,
    )
  }
  return {
    inputs,
    scenarios,
    captures: scenarios.flatMap((scenario) =>
      (scenario.scenario === 'native-link-hint'
        ? [
            'native-ready',
            'native-links-activated',
            'native-vault-initial',
            'native-vault-B-rejected',
            'native-vault-A-restored-rejected',
            'native-vault-fresh-hints',
            'native-vault-fresh-activated',
            'native-account-initial',
            'native-account-B-rejected',
            'native-account-A-restored-rejected',
            'native-account-fresh-hints',
            'native-account-fresh-activated',
            'scroll-away',
            'scroll-return',
          ]
        : ['native-ready', 'native-bash-refusal-result']
      ).map((stage) => ({
        label: `${scenario.caller}-${scenario.theme}-${scenario.scenario}`,
        stage,
        filename: `${scenario.caller}-${scenario.theme}-${scenario.scenario}-${stage}.png`,
        ...(stage === 'scroll-away' || stage === 'scroll-return'
          ? {
              terminalId: scenario.identity.terminalId,
              sessionId: scenario.identity.sessionId,
              remote: scenario.identity.remote,
              outputBytes: scenario.rawOutput.bytes,
              outputSha256: scenario.rawOutput.sha256,
              snapshot: {
                display: scenario.scrollEvidence.display,
                lines:
                  stage === 'scroll-away'
                    ? scenario.scrollEvidence.away.markers
                    : scenario.scrollEvidence.returned.markers,
              },
            }
          : {}),
      })),
    ),
    nonactivating: { visible: false, focused: false },
    rejected: [],
    frames: 1,
  }
}

test('native acceptance requires resize proof tied to the same live terminal owner', () => {
  const report = productionReceipt()
  assert.doesNotThrow(() => assertClaudeProductionReceipt(report))
  delete report.scenarios[0].resizeEvidence
  assert.throws(
    () => assertClaudeProductionReceipt(report),
    /Live native resize evidence is absent/,
  )
})

test('native acceptance requires committed vault transition evidence', () => {
  const report = productionReceipt()
  delete report.scenarios[0].vaultEvidence
  assert.throws(() => assertClaudeProductionReceipt(report), /Complete vault evidence is required/)
})

test('native acceptance requires account evidence even when all outcome flags claim success', () => {
  const report = productionReceipt()
  delete report.scenarios[0].accountEvidence
  assert.throws(
    () => assertClaudeProductionReceipt(report),
    /Synthetic account transition evidence is absent/,
  )
})

test('native acceptance rejects changed account input, URL history, or missing owner identity', () => {
  for (const mutate of [
    (account) => {
      account.transitions[0].inputCount++
    },
    (account) => {
      account.activation.inputCount++
    },
    (account) => {
      account.activation.opened = [account.original]
    },
    (account) => {
      account.activation.opened.push(account.original)
    },
    (account) => {
      account.transitions[1].identity.started = ''
    },
    (account) => {
      account.initialIdentity.sessionId = ''
    },
  ]) {
    const report = productionReceipt()
    mutate(report.scenarios[0].accountEvidence)
    assert.throws(
      () => assertClaudeProductionReceipt(report),
      /Synthetic account transition evidence is absent/,
    )
  }
})

test('native acceptance requires captured account stages', () => {
  const report = productionReceipt()
  report.captures = report.captures.filter(
    (capture) => capture.stage !== 'native-account-B-rejected',
  )
  assert.throws(
    () => assertClaudeProductionReceipt(report),
    /Actual account or vault transition captures are absent/,
  )
})

test('native acceptance cannot pass from successful scenario flags without live evidence', () => {
  assert.throws(() => assertClaudeProductionReceipt({ scenarios: [] }), /matrix is incomplete/)
  const scenarios = ['AgentSurface', 'AgentsView'].flatMap((caller) =>
    ['light', 'dark'].flatMap((theme) =>
      ['native-link-hint', 'bash-tool-use'].map((scenario) => ({
        caller,
        theme,
        scenario,
        ok: true,
      })),
    ),
  )
  assert.throws(
    () => assertClaudeProductionReceipt({ scenarios }),
    /Required native outcomes are absent/,
  )
})

test('link scenarios require committed vault selection and reject stale revival, owner drift and side effects', async () => {
  for (const fault of [
    'missing-driver',
    'missing-B',
    'wrong-commit',
    'wrong-display',
    'wrong-identity',
    'missing-owner',
    'replacement',
    'input-leak',
    'unrelated-open',
    'stale-revival',
    'restored-revival',
    'discovery-revival',
    'fresh-failure',
  ]) {
    const { driver, state } = syntheticLinkDriver()
    const select = driver.selectVault.bind(driver)
    let visited = false
    if (fault === 'missing-driver') delete driver.selectVault
    else
      driver.selectVault = async (remote) => {
        if (fault === 'missing-B') throw new Error('Unregistered vault')
        const committed = await select(remote)
        visited = true
        if (fault === 'wrong-display') state.displayedRemote = 'fixture/wrong'
        if (fault === 'wrong-identity')
          state.identity = { ...state.owners.find((owner) => owner.remote !== remote) }
        if (fault === 'missing-owner') state.owners.pop()
        if (fault === 'replacement') state.owners[0].started = 'replacement'
        if (fault === 'input-leak') state.inputCount++
        if (fault === 'unrelated-open') state.opened.push('https://example.invalid/unrelated')
        return fault === 'wrong-commit' ? 'fixture/wrong' : committed
      }
    const activate = driver.activateRememberedHint.bind(driver)
    let discovered = false
    driver.activateRememberedHint = async () =>
      visited &&
      (fault === 'stale-revival' ||
        (fault === 'restored-revival' && state.displayedRemote === 'fixture/owner-A') ||
        (fault === 'discovery-revival' && discovered))
        ? true
        : activate()
    const hints = driver.hints.bind(driver)
    driver.hints = async (scope) => {
      await hints(scope)
      if (visited) discovered = true
    }
    const key = driver.hintKey.bind(driver)
    driver.hintKey = async (value) => {
      if (visited && fault === 'fresh-failure') return
      await key(value)
    }
    await assert.rejects(
      runClaudeProductionScenario({ scenario: 'native-link-hint', driver }),
      undefined,
      fault,
    )
  }
})

test('native acceptance requires both unchanged physical owners, actual B then A, stale refusal and exact fresh recovery', () => {
  for (const mutate of [
    (vault) => {
      vault.transitions.shift()
    },
    (vault) => {
      vault.transitions[0].remote = vault.initialRemote
    },
    (vault) => {
      vault.transitions[0].displayedRemote = vault.initialRemote
    },
    (vault) => {
      vault.transitions[0].displayedLogin = 'synthetic-fixture-B'
    },
    (vault) => {
      vault.transitions[0].identity = vault.initialIdentity
    },
    (vault) => {
      vault.initialOwners.pop()
    },
    (vault) => {
      vault.initialOwners[1].pid = vault.initialOwners[0].pid
    },
    (vault) => {
      vault.transitions[1].owners = []
    },
    (vault) => {
      vault.transitions[1].owners[1] = { ...vault.initialOwners[1], started: 'replacement' }
    },
    (vault) => {
      vault.transitions[0].rejected = false
    },
    (vault) => {
      vault.transitions[1].inputCount++
    },
    (vault) => {
      vault.transitions[0].opened = [...vault.initialOpened, vault.original]
    },
    (vault) => {
      vault.activation.staleRejected = false
    },
    (vault) => {
      vault.activation.target = 'https://example.invalid/unrelated'
    },
    (vault) => {
      vault.activation.displayedRemote = 'fixture/owner-B'
    },
    (vault) => {
      vault.activation.owners = []
    },
    (vault) => {
      vault.activation.inputCount++
    },
    (vault) => {
      vault.activation.opened = [...vault.initialOpened]
    },
    (vault) => {
      vault.activation.opened.push(vault.original)
    },
    (vault) => {
      vault.original = 'https://example.invalid/other'
    },
  ]) {
    const report = productionReceipt()
    mutate(report.scenarios[0].vaultEvidence)
    assert.throws(() => assertClaudeProductionReceipt(report))
  }
})

test('native acceptance requires exact remote retirement of both original production owners', () => {
  for (const index of [0, 1])
    for (const mutate of [
      (scenario) => {
        scenario.closedContexts.splice(index, 1)
      },
      (scenario) => {
        scenario.closedContexts[index].remote = 'fixture/wrong'
      },
      (scenario) => {
        scenario.closedContexts[index].closedContext.remote = 'fixture/wrong'
      },
      (scenario) => {
        scenario.closedContexts[index].closedContext.terminalOwners = []
      },
      (scenario) => {
        scenario.closedContexts[index].closedContext.terminalOwners[0].retired = false
      },
      (scenario) => {
        scenario.closedContexts[index].closedContext.terminalOwners[0].sessionId = 'replacement'
      },
      (scenario) => {
        scenario.closedContexts[index].closedContext.terminalOwners[0].nativePid++
      },
      (scenario) => {
        scenario.closedContexts[index].closedContext.terminalOwners[0].journal += 'replacement'
      },
      (scenario) => {
        scenario.closedContexts[index].closedContext.terminalOwners[0].path += '-replacement'
      },
      (scenario) => {
        scenario.contexts[index].terminalOwner.process.started = 'replacement'
      },
      (scenario) => {
        delete scenario.contexts[index].terminalOwner.journal
      },
    ]) {
      const report = productionReceipt()
      mutate(report.scenarios[0])
      assert.throws(() => assertClaudeProductionReceipt(report), /retirement evidence/)
    }
})

test('native acceptance rejects undrained helpers or model listeners in either closed vault', () => {
  for (const index of [0, 1])
    for (const mutate of [
      (closed) => {
        delete closed.closedContext.native
      },
      (closed) => {
        closed.closedContext.native[0].receipt.drained = false
      },
      (closed) => {
        closed.closedModel.listening = true
      },
      (closed) => {
        closed.closedModel.connections = 1
      },
      (closed) => {
        delete closed.closedModel
      },
    ]) {
      for (const scenarioIndex of index === 0 ? [0, 1] : [0]) {
        const report = productionReceipt()
        mutate(report.scenarios[scenarioIndex].closedContexts[index])
        assert.throws(() => assertClaudeProductionReceipt(report), /drained|listener|clients/)
      }
    }
})

test('native acceptance requires actual vault transition captures', () => {
  const report = productionReceipt()
  report.captures = report.captures.filter((capture) => capture.stage !== 'native-vault-B-rejected')
  assert.throws(() => assertClaudeProductionReceipt(report), /transition captures are absent/)
})

test('native acceptance requires interaction-local pointer evidence despite successful named checks', () => {
  const report = productionReceipt()
  delete report.scenarios[0].pointerEvidence
  assert.throws(() => assertClaudeProductionReceipt(report), /pointer/i)
})

test('native acceptance rejects corrupted pointer observations, ownership and complete histories', () => {
  for (const mutate of [
    (evidence) => evidence.pop(),
    (evidence) => evidence.push(structuredClone(evidence[0])),
    (evidence) => {
      evidence[1].protocol = 'http'
    },
    (evidence) => {
      evidence[0].plain.after.inputs.at(-1).admission.pointer.row++
    },
    (evidence) => {
      evidence[0].modified.after.inputs.at(-1).admission.output = ''
    },
    (evidence) => {
      evidence[0].plain.events = []
    },
    (evidence) => {
      evidence[0].plain.events.push(structuredClone(evidence[0].plain.events[0]))
    },
    (evidence) => {
      evidence[0].plain.events[0].trusted = false
    },
    (evidence) => {
      evidence[0].plain.events[0].isPrimary = false
    },
    (evidence) => {
      evidence[0].plain.events[0].button = 2
    },
    (evidence) => {
      evidence[0].modified.events[0].modifiers.meta = false
    },
    (evidence) => {
      evidence[0].plain.events[0].modifiers.ctrl = true
    },
    (evidence) => {
      evidence[0].plain.events[0].terminalId = 'wrong'
    },
    (evidence) => {
      evidence[0].plain.events[0].x = -1
    },
    ...[
      'caller',
      'theme',
      'login',
      'remote',
      'vault',
      'provider',
      'sessionId',
      'terminalId',
      'launchedFor',
    ].map((field) => (evidence) => {
      evidence[0].plain.after.display[field] = 'wrong'
    }),
    (evidence) => {
      evidence[0].plain.events[0].display.remote = 'fixture/wrong'
    },
    (evidence) => {
      evidence[0].modified.after.identity.started = 'replacement'
    },
    (evidence) => {
      evidence[0].before.identity.pid++
    },
    (evidence) => {
      evidence[0].plain.after.owners[1].started = 'replacement'
    },
    (evidence) => {
      evidence[0].plain.after.inputs[0].data = 'replacement'
    },
    (evidence) => {
      evidence[0].modified.after.inputs.push({ action: 'user', id: 'other-pty', data: 'x' })
    },
    (evidence) => {
      evidence[0].plain.after.inputs.push({
        action: 'solicited-native-terminal-protocol',
        id: 'other-pty',
        data: 'x',
      })
    },
    (evidence) => {
      evidence[0].plain.after.opened[0] = 'https://example.invalid/replacement'
    },
    (evidence) => {
      evidence[0].plain.after.opened.push(evidence[0].url)
    },
    (evidence) => {
      evidence[0].modified.after.opened.pop()
    },
    (evidence) => {
      evidence[0].modified.after.opened.push(evidence[0].url)
    },
    (evidence) => {
      evidence[0].modified.after.opened[evidence[0].modified.after.opened.length - 1] =
        'https://example.invalid/wrong'
    },
  ]) {
    const report = productionReceipt()
    assert(report.scenarios[0].pointerEvidence, 'Complete constructed pointer evidence is required')
    mutate(report.scenarios[0].pointerEvidence)
    assert.throws(() => assertClaudeProductionReceipt(report))
  }
})

test('native acceptance uses the owned vault path rather than inventing fields in the context snapshot', () => {
  const report = productionReceipt()
  for (const scenario of report.scenarios.filter(
    (entry) => entry.scenario === 'native-link-hint',
  )) {
    for (const context of scenario.contexts) {
      assert.equal(typeof context.vault, 'string')
      context.context = { directory: '/fixture/disposable/' + context.sessionId }
    }
  }
  assert.doesNotThrow(() => assertClaudeProductionReceipt(report))
})

test('native acceptance rejects replayed final query replies and unowned protocol terminals', () => {
  for (const fault of ['duplicate', 'unowned']) {
    const report = productionReceipt()
    const inputs = report.scenarios[0].pointerEvidence[1].modified.after.inputs
    const reply = structuredClone(inputs.at(-1))
    if (fault === 'unowned') reply.id = 'unowned-terminal'
    inputs.push(reply)
    report.inputs = structuredClone(inputs)
    assert.throws(
      () => assertClaudeProductionReceipt(report),
      /Scroll inputs|counter|terminal.*owner/,
      fault,
    )
  }
})

test('native acceptance rejects reused mouse budgets within one interaction', () => {
  const report = productionReceipt()
  const inputs = report.scenarios[0].pointerEvidence[1].modified.after.inputs
  const mouse = admittedMouseInput(report.scenarios[0].identity.terminalId)
  mouse.admission.statusReplies = inputs.at(-1).admission.statusReplies
  mouse.admission.output += inputs.at(-1).admission.output
  inputs.push(mouse, structuredClone(mouse))
  report.inputs = structuredClone(inputs)
  assert.throws(
    () => assertClaudeProductionReceipt(report),
    /Scroll inputs|interaction coordinate budget/,
  )
})

test('native acceptance anchors every pointer snapshot to the complete retained input log', () => {
  for (const fault of ['remove-prefix', 'replace-prefix', 'other-pty-prefix']) {
    const report = productionReceipt()
    const scenario = report.scenarios[0]
    report.inputs = structuredClone(scenario.pointerEvidence[1].modified.after.inputs)
    if (fault === 'other-pty-prefix') {
      report.inputs[0].id = scenario.contexts[1].terminalId
      for (const entry of scenario.pointerEvidence)
        for (const state of [entry.before, entry.plain.after, entry.modified.after])
          state.inputs[0].id = scenario.contexts[1].terminalId
    }
    for (const entry of scenario.pointerEvidence)
      for (const state of [entry.before, entry.plain.after, entry.modified.after]) {
        if (fault === 'replace-prefix')
          state.inputs[0].data = 'x'.repeat(state.inputs[0].data.length)
        else state.inputs.shift()
      }
    assert.throws(() => assertClaudeProductionReceipt(report), undefined, fault)
  }
})

test('native acceptance rejects a remote and vault crosswired onto another physical owner', () => {
  const report = productionReceipt()
  const scenario = report.scenarios[0]
  scenario.identity.remote = scenario.contexts[1].remote
  for (const entry of scenario.pointerEvidence) {
    for (const state of [entry.before, entry.plain.after, entry.modified.after]) {
      state.display.remote = scenario.contexts[1].remote
      state.display.vault = scenario.contexts[1].vault
    }
    for (const interaction of [entry.plain, entry.modified]) {
      interaction.events[0].display.remote = scenario.contexts[1].remote
      interaction.events[0].display.vault = scenario.contexts[1].vault
    }
  }
  assert.throws(() => assertClaudeProductionReceipt(report))
})

test('native acceptance permits separately owned query budgets and a fully consumed mouse interaction', () => {
  const report = productionReceipt()
  const scenario = report.scenarios.filter((entry) => entry.scenario === 'native-link-hint').at(-1)
  const inputs = scenario.pointerEvidence[1].modified.after.inputs
  for (const owner of scenario.contexts) {
    inputs.push({
      action: 'solicited-native-terminal-protocol',
      id: owner.terminalId,
      data: '\x1b[2;3R',
      admission: {
        output: '\x1b[6n\x1b[5n\x1b[5n\x1b[5n',
        cursorReplies: 1,
        secondaryReplies: 0,
        statusReplies: owner === scenario.contexts[0] ? 3 : 0,
        pointer: null,
      },
    })
    inputs.push({
      action: 'solicited-native-terminal-protocol',
      id: owner.terminalId,
      data: '\x1b[>0;276;0c',
      admission: {
        ...structuredClone(inputs.at(-1).admission),
        output: inputs.at(-1).admission.output + '\x1b[>c',
        secondaryReplies: 1,
      },
    })
  }
  for (let remaining = 4; remaining > 0; remaining--) {
    const mouse = admittedMouseInput(scenario.identity.terminalId)
    Object.assign(mouse.admission, {
      output: '\x1b[?1003h\x1b[6n\x1b[>c' + '\x1b[5n'.repeat(3),
      cursorReplies: 1,
      secondaryReplies: 1,
      statusReplies: 3,
    })
    mouse.admission.pointer.remaining = remaining
    inputs.push(mouse)
  }
  scenario.scrollEvidence.inputStartIndex = inputs.length
  scenario.scrollEvidence.inputEndIndex =
    inputs.length + scenario.scrollEvidence.inputHistory.length
  scenario.scrollEvidence.recoveryInputEndIndex = scenario.scrollEvidence.inputEndIndex
  report.inputs = structuredClone([...inputs, ...scenario.scrollEvidence.inputHistory])
  assert.doesNotThrow(() => assertClaudeProductionReceipt(report))
})
