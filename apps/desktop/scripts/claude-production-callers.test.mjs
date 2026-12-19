import assert from 'node:assert/strict'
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
  runClaudeProductionScenario,
} from './claude-production-callers-scenarios.mjs'

const consent = 'workspace-and-synthetic-api-key'
const repository = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')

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

function syntheticLinkDriver({ reviveRestoredAccount = false, bash = false } = {}) {
  const state = {
    identityReady: true,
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
  }
  let editor = ''
  let prose = ''
  let hintsActive = false
  let terminalSize = { cols: 120, rows: 40 }
  const staleActivationSizes = []
  const captures = []
  const driver = {
    async state() {
      const lines = [
        prose,
        '──────────────────────── fixture session ─',
        '❯ ' + editor,
        '─────────────────────────────────────────',
        'auto mode on (shift+tab to cycle)',
      ]
      return structuredClone({ ...state, lines, text: lines.join('\n') })
    },
    async wait(label, predicate) {
      if (!(await predicate())) await nextTurn()
      assert.equal(await predicate(), true, label)
    },
    async capture(stage) {
      captures.push(stage)
    },
    async switchAccount(login) {
      state.displayedLogin = login
      this.presentation++
      state.hints = []
      hintsActive = false
      return login
    },
    async settle() {},
    async hints(scope) {
      hintsActive = scope === 'terminal'
      state.hints =
        scope === 'terminal' && bash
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
      assert(state.opened.includes(url))
      this.rememberedPresentation = this.presentation
      this.rememberedLogin = state.displayedLogin
      this.rememberedUrl = url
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
      if (!current && this.presentation >= 3) staleActivationSizes.push({ ...terminalSize })
      if (current) state.opened.push(this.rememberedUrl)
      return current
    },
    async hintKey(key) {
      assert(hintsActive)
      const target = state.hints.find((hint) => hint.key === key)
      assert(target)
      setImmediate(() => state.opened.push(target.target))
      state.hints = []
      hintsActive = false
    },
    async clearHints() {
      state.hints = []
    },
    async type(text) {
      editor += text
      state.inputCount += text.length
    },
    async key(key) {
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
        state.streams.push({ started: true, closed: true, completed: true })
        prose =
          'http://example.invalid/holi-1169-recovery https://example.invalid/holi-1169-recovery approval required. fixture-command-name'
      }
    },
    async pointer(url, modified) {
      if (modified) state.opened.push(url)
    },
  }
  return { driver, state, staleActivationSizes, captures }
}

test('constructed scenario rejects old account targets and opens a freshly discovered URL once despite history', async () => {
  const { driver, state, staleActivationSizes, captures } = syntheticLinkDriver()
  const outcome = await runClaudeProductionScenario({ scenario: 'native-link-hint', driver })
  assert.equal(outcome.ok, true)
  assert(outcome.checks.includes('native-pty-resize-redraw-preserves-stale-target-rejection'))
  assert.deepEqual(outcome.resizeEvidence.restored, outcome.resizeEvidence.before)
  assert.deepEqual(staleActivationSizes, [
    { cols: 120, rows: 40 },
    { cols: 90, rows: 28 },
    { cols: 120, rows: 40 },
  ])
  assert.deepEqual(state.opened, [
    'https://example.invalid/holi-1169-recovery',
    'https://example.invalid/holi-1169-recovery',
    'https://example.invalid/holi-1169-recovery',
    'https://example.invalid/holi-1169-recovery',
    'http://example.invalid/holi-1169-recovery',
    'https://example.invalid/holi-1169-recovery',
  ])
  assert.deepEqual(state.prompts, ['f held response fixture', 'f show synthetic links fixture'])
  assert.deepEqual(outcome.accountEvidence.activation.opened, [
    ...outcome.accountEvidence.initialOpened,
    outcome.accountEvidence.original,
  ])
  assert(captures.includes('native-account-initial'))
  assert(captures.includes('native-account-B-rejected'))
  assert(captures.includes('native-account-A-restored-rejected'))
  assert(captures.includes('native-account-fresh-hints'))
  assert(captures.includes('native-account-fresh-activated'))
})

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
        rawOutput: { bytes: 1, sha256: 'a'.repeat(64) },
        context: {
          executableVersion: '2.1.319 (Claude Code)',
          setupConsent: { confirmed: true },
        },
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
    scenario.vaultTransitions = ['fixture/owner-B', 'fixture/owner-A'].map((remote) => ({
      remote,
      displayedRemote: remote,
      committed: true,
      sessionAlive: true,
      terminalAlive: true,
      identity,
    }))
    scenario.accountEvidence = {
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
    }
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
  return {
    scenarios,
    captures: scenarios.flatMap((scenario) =>
      (scenario.scenario === 'native-link-hint'
        ? [
            'native-ready',
            'native-links-activated',
            'native-account-initial',
            'native-account-B-rejected',
            'native-account-A-restored-rejected',
            'native-account-fresh-hints',
            'native-account-fresh-activated',
          ]
        : ['native-ready', 'native-bash-refusal-result']
      ).map((stage) => ({
        label: `${scenario.caller}-${scenario.theme}-${scenario.scenario}`,
        stage,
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
  delete report.scenarios[0].vaultTransitions
  assert.throws(
    () => assertClaudeProductionReceipt(report),
    /Committed vault transition evidence is absent/,
  )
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
    /Actual account transition captures are absent/,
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
