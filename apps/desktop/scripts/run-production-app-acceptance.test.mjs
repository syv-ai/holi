import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { Readable } from 'node:stream'
import { access, mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { constants, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, test } from 'node:test'
import { runProductionAppAcceptance } from './run-production-app-acceptance.mjs'
import { pausedClaudeSetupExpression } from './production-claude-setup-expression.mjs'
import { readBoundedJson } from './read-bounded-json.mjs'
import {
  assertProductionClaudeSetupRequest,
  validateProductionClaudeSetupReceipt,
} from './production-claude-setup-receipt.mjs'

const roots = []

test('reads bounded JSON without replacing invalid UTF-8 or valid U+FFFD', async () => {
  const literalReplacement = JSON.stringify({ value: '\uFFFD' })
  assert.deepEqual(await readBoundedJson(Readable.from([Buffer.from(literalReplacement)])), {
    value: '\uFFFD',
  })
  await assert.rejects(
    readBoundedJson(
      Readable.from([Buffer.from([0x7b, 0x22, 0x78, 0x22, 0x3a, 0x22, 0xc3, 0x28, 0x22, 0x7d])]),
    ),
  )
})

test('reads split UTF-8 and accepts exactly the byte limit', async () => {
  const prefix = '{"value":"'
  const suffix = '"}'
  const content = '😀'
  const padding = ' '.repeat(32768 - Buffer.byteLength(prefix + content + suffix))
  const bytes = Buffer.from(prefix + content + suffix + padding)
  const split = bytes.indexOf(Buffer.from(content)) + 2
  assert.deepEqual(
    await readBoundedJson(Readable.from([bytes.subarray(0, split), bytes.subarray(split)])),
    {
      value: content,
    },
  )
  await assert.rejects(readBoundedJson(Readable.from([Buffer.concat([bytes, Buffer.from(' ')])])))
})

const runtime = resolve('/owned')
const fixture = join(runtime, process.platform === 'linux' ? 'f' : 'fixture')
const requestedConsentVaults = {
  alpha: { remote: 'holi-production/alpha', clone: join(fixture, 'vaults/holi-production/alpha') },
  beta: { remote: 'holi-production/beta', clone: join(fixture, 'vaults/holi-production/beta') },
}

const consentRequest = {
  ...requestedConsentVaults,
  runtime,
  profile: join(runtime, 'claude-consent-home'),
  userData: join(fixture, 'profile'),
  port: 42143,
}
const pausedPid = 4201

function setupReceipt(overrides = {}) {
  const receipts = Object.entries(requestedConsentVaults).map(([label, vault]) => ({
    label,
    ...vault,
    configDir: join(
      consentRequest.userData,
      'agent-config',
      label === 'alpha' ? 'holi-production-alpha-1741b2e0' : 'holi-production-beta-169a8e9c',
    ),
    ownership: {
      supervisorPid: label === 'alpha' ? 5101 : 5201,
      anchorPid: label === 'alpha' ? 5102 : 5202,
      nativePid: label === 'alpha' ? 5103 : 5203,
      nativeExit: { code: 0, signal: null },
      drained: true,
    },
    consentOutputBytes: 501,
    consent: {
      selected: 'Yes, I trust this folder',
      confirmed: true,
      apiKeyApproved: true,
      apiKeyPromptObserved: true,
      progressedBeyondApiKeyConsent: true,
    },
    decisions: [{ kind: 'native-api-key-consent', approved: true }],
    inputs: [
      {
        action: 'terminal-readiness',
        bytes: [27, 91, 63, 48, 117],
        outputOffset: 100,
        delivery: 'delivered',
      },
      {
        action: 'terminal-readiness',
        bytes: [27, 91, 63, 49, 59, 50, 99],
        outputOffset: 100,
        delivery: 'delivered',
      },
      {
        action: 'terminal-readiness',
        bytes: [
          27, 80, 62, 124, 104, 111, 108, 105, 45, 102, 105, 120, 116, 117, 114, 101, 40, 49, 41,
          27, 92,
        ],
        outputOffset: 100,
        delivery: 'delivered',
      },
      {
        action: 'select-native-workspace-consent',
        bytes: [27, 91, 66],
        outputOffset: 200,
        delivery: 'delivered',
      },
      {
        action: 'confirm-native-workspace-consent',
        bytes: [13],
        outputOffset: 300,
        delivery: 'delivered',
      },
      {
        action: 'select-native-api-key-consent',
        bytes: [27, 91, 65],
        outputOffset: 400,
        delivery: 'delivered',
      },
      {
        action: 'confirm-native-api-key-consent',
        bytes: [13],
        outputOffset: 500,
        delivery: 'delivered',
      },
    ],
  }))
  return {
    policy: pausedPid,
    status: 0,
    stdout: JSON.stringify({
      endpoint: 'http://127.0.0.1:42143',
      outcome: 'complete',
      consentTraffic: 'none',
      consentRequestCount: 0,
      receipts,
      ...overrides,
    }),
  }
}
afterEach(async () =>
  Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))),
)

test('validates exactly the requested Claude consent receipts', () => {
  const setup = setupReceipt()
  const receipt = JSON.parse(setup.stdout)
  receipt.receipts[0].inputs[3].outputOffset = 107
  receipt.receipts[1].inputs[2].outputOffset = 107
  receipt.receipts[1].inputs[3].outputOffset = 107
  receipt.receipts[1].inputs.at(-1).outputOffset = 262143
  receipt.receipts[1].consentOutputBytes = 262144
  setup.stdout = JSON.stringify(receipt)
  const { endpoint, ...expected } = JSON.parse(setup.stdout)
  assert.deepEqual(validateProductionClaudeSetupReceipt(setup, consentRequest, pausedPid), expected)
})

for (const vault of ['alpha', 'beta']) {
  test(`rejects Claude consent with a recorded error for ${vault}`, () => {
    const setup = setupReceipt()
    const receipt = JSON.parse(setup.stdout)
    const item = receipt.receipts.find(({ label }) => label === vault)
    for (const error of ['consent failed', '', null]) {
      item.error = error
      setup.stdout = JSON.stringify(receipt)
      assert.throws(
        () => validateProductionClaudeSetupReceipt(setup, consentRequest, pausedPid),
        /receipt was not valid/,
      )
    }
  })

  test(`checks each readiness query byte boundary for ${vault}`, () => {
    const setup = setupReceipt()
    const receipt = JSON.parse(setup.stdout)
    const { inputs } = receipt.receipts.find(({ label }) => label === vault)
    inputs[0].outputOffset = 4
    inputs[1].outputOffset = 7
    inputs[2].outputOffset = 12
    inputs[3].outputOffset = 19
    const validate = () =>
      validateProductionClaudeSetupReceipt(
        { ...setup, stdout: JSON.stringify(receipt) },
        consentRequest,
        pausedPid,
      )
    assert.doesNotThrow(validate)
    for (const input of inputs.slice(0, 3)) {
      input.outputOffset--
      assert.throws(validate, /receipt was not valid/)
      input.outputOffset++
    }
    inputs[3].outputOffset = 18
    assert.throws(validate, /receipt was not valid/)
    inputs[2].outputOffset = 19
    inputs[3].outputOffset = 19
    assert.doesNotThrow(validate)
  })
}

test('requires a reserved Claude consent port matching the receipt endpoint', () => {
  for (const port of [undefined, null, '42143', -1, 0, 1.5, 65536]) {
    const request = { ...consentRequest, port }
    assert.throws(() => assertProductionClaudeSetupRequest(request), /port/)
    assert.throws(
      () => validateProductionClaudeSetupReceipt(setupReceipt(), request, pausedPid),
      /port/,
    )
  }
  for (const port of [1, 65535]) {
    const request = { ...consentRequest, port }
    const setup = setupReceipt({ endpoint: 'http://127.0.0.1:' + port })
    assert.doesNotThrow(() => validateProductionClaudeSetupReceipt(setup, request, pausedPid))
    assert.throws(
      () => validateProductionClaudeSetupReceipt(setupReceipt(), request, pausedPid),
      /not valid/,
    )
  }
})

async function loadClaudeSetup(t) {
  const { createServer } = await import('vite')
  const loader = await createServer({
    root: import.meta.dirname,
    logLevel: 'error',
    configFile: false,
    server: { middlewareMode: true, watch: null, ws: false },
    optimizeDeps: { noDiscovery: true },
  })
  t.after(() => loader.close())
  const { runProductionClaudePrintSetup } = await loader.ssrLoadModule(
    '/production-claude-print-setup.ts',
  )
  return runProductionClaudePrintSetup
}

test('stops setup after a drained PTY failure without writing consent evidence', async (t) => {
  const failed = await checkConsentFailure(t, 'failure', /Claude setup PTY failed/)
  assert.equal(failed.ownership.failure, '')
})

test('stops setup when model traffic occurs during PTY drainage', async (t) => {
  await checkConsentFailure(t, 'traffic', /Model traffic occurred during consent/)
})

test('preserves an undefined consent rejection even when transport cleanup fails', async (t) => {
  const failed = await checkConsentFailure(t, 'consent', (reason) => reason === undefined)
  assert.equal(failed.error, 'undefined')
})

test('rejects setup when transport cleanup rejects with false after both vaults', async (t) => {
  await checkConsentFailure(t, 'cleanup', (reason) => reason === false)
})

test('standalone setup emits completion only after both vaults and cleanup succeed', async () => {
  for (const scenario of ['consent', 'cleanup', 'success']) {
    const request = await consentFixture(scenario)
    const child = spawnSync(
      process.execPath,
      [join(import.meta.dirname, 'production-claude-print-setup.ts')],
      {
        input: JSON.stringify(request),
        encoding: 'utf8',
        timeout: 15000,
      },
    )
    assert.ifError(child.error)
    if (scenario !== 'success') {
      assert.equal(child.status, 1, child.stderr)
      assert.equal(child.stdout, '')
      continue
    }
    assert.equal(child.status, 0, child.stderr)
    const receipt = JSON.parse(child.stdout)
    assert.equal(receipt.outcome, 'complete')
    assert.deepEqual(
      receipt.receipts.map(({ label }) => label),
      ['alpha', 'beta'],
    )
  }
})

for (const label of ['alpha', 'beta']) {
  test(`does not publish ${label} consent when its transcript cannot be written`, async (t) => {
    const request = await consentFixture('success')
    const { evidence } = request
    const path = join(evidence, label + '-transcript.base64')
    await mkdir(path, { recursive: true })
    const runSetup = await loadClaudeSetup(t)
    await assert.rejects(runSetup(request), { code: 'EISDIR', path })
    const failed = JSON.parse(await readFile(join(evidence, label + '-failed.json'), 'utf8'))
    assert.match(failed.error, /EISDIR/)
    assert.equal(failed.ownership.drained, true)
    await assert.rejects(access(join(evidence, label + '-consent.json')), { code: 'ENOENT' })
    if (label === 'alpha') {
      await assert.rejects(access(request.beta.clone), { code: 'ENOENT' })
    } else {
      await access(join(evidence, 'alpha-consent.json'))
      await access(join(evidence, 'alpha-transcript.base64'))
    }
  })
}

for (const blocked of ['alpha-transcript.base64', 'alpha-failed.json']) {
  test(`preserves consent rejection when ${blocked} cannot be written`, async (t) => {
    const request = await consentFixture('consent')
    const { evidence } = request
    await mkdir(join(evidence, blocked), { recursive: true })
    const runSetup = await loadClaudeSetup(t)
    await assert.rejects(runSetup(request), (error) => error === undefined)
    if (blocked === 'alpha-transcript.base64') {
      const failed = JSON.parse(await readFile(join(evidence, 'alpha-failed.json'), 'utf8'))
      assert.equal(failed.error, 'undefined')
      assert.equal(failed.ownership.drained, true)
    } else {
      assert.equal(
        await readFile(join(evidence, 'alpha-transcript.base64'), 'utf8'),
        Buffer.alloc(10).toString('base64'),
      )
    }
    await assert.rejects(access(request.beta.clone), { code: 'ENOENT' })
  })
}

async function consentFixture(scenario) {
  const parent = await temporaryRoot()
  for (const [file, code] of Object.entries({
    'apps/desktop/scripts/production-model-transport.mjs': `export const requests=[];export const prepareProductionModelTransport=async()=>({requests,endpoint:"http://127.0.0.1:42143",close:async()=>{
        ${scenario === 'cleanup' || scenario === 'consent' ? 'throw false' : ''}
      }})`,
    'apps/desktop/src/plugins/agent/main/claude/config-dir.ts':
      'import {mkdir} from "node:fs/promises";export async function ensureAgentConfigDir(base,remote){const dir=base+"/"+remote;await mkdir(dir,{recursive:true});return dir}',
    'scripts/pi-native-tui-process.mjs': `import { requests } from '../apps/desktop/scripts/production-model-transport.mjs'
      export async function startOwnedPty() {
        let closing
        async function drain() {
          ${scenario === 'traffic' ? 'requests.push({ admitted: false })' : ''}
          return { drained: true, supervisorPid: 11, anchorPid: 12, nativePid: 13,
            nativeExit: { code: 0, signal: null }, ${scenario === 'failure' ? 'failure: ""' : ''} }
        }
        return { output: Buffer.alloc(10), close: () => closing ??= drain(), write: async () => {} }
      }`,
    'scripts/claude-native-tui-fixture.mjs':
      scenario === 'consent'
        ? 'export const consentToSyntheticWorkspace=async()=>{throw undefined}'
        : 'export const consentToSyntheticWorkspace=async()=>({confirmed:true,apiKeyApproved:true})',
  })) {
    const path = join(parent, file)
    await mkdir(resolve(path, '..'), { recursive: true })
    await writeFile(path, code)
  }
  const root = join(parent, 'runtime')
  const evidence = join(parent, 'evidence')
  const request = JSON.parse(JSON.stringify(consentRequest), (_, field) =>
    typeof field === 'string' ? field.replace(runtime, root) : field,
  )
  return { ...request, repository: parent, executable: join(parent, 'unused'), evidence }
}

async function checkConsentFailure(t, scenario, expectedError) {
  const request = await consentFixture(scenario)
  const { evidence } = request
  const runSetup = await loadClaudeSetup(t)
  await assert.rejects(runSetup(request), expectedError)
  if (scenario === 'cleanup') {
    await access(join(evidence, 'beta-consent.json'))
    return
  }
  assert.deepEqual((await readdir(evidence)).sort(), [
    'alpha-failed.json',
    'alpha-transcript.base64',
  ])
  const failed = JSON.parse(await readFile(join(evidence, 'alpha-failed.json'), 'utf8'))
  assert.equal(
    await readFile(join(evidence, 'alpha-transcript.base64'), 'utf8'),
    Buffer.alloc(10).toString('base64'),
  )
  await assert.rejects(access(request.beta.clone), { code: 'ENOENT' })
  return failed
}

test('validates Claude consent paths and port before setup creates directories', async (t) => {
  const parent = await temporaryRoot()
  const runProductionClaudePrintSetup = await loadClaudeSetup(t)
  for (const suffix of ['\0other', '\ud800', '\udc00', '�', '🌍']) {
    const root = join(parent, 'runtime' + suffix)
    const relocate = (value) =>
      JSON.parse(JSON.stringify(value), (_, field) =>
        typeof field === 'string' ? field.replace(runtime, root) : field,
      )
    const request = relocate(consentRequest)
    const setup = setupReceipt()
    setup.stdout = JSON.stringify(relocate(JSON.parse(setup.stdout)))
    const validate = () => validateProductionClaudeSetupReceipt(setup, request, pausedPid)
    const validRoot = suffix === '�' || suffix === '🌍'
    if (validRoot) {
      assert.doesNotThrow(validate)
      const paths = {
        repository: join(parent, 'missing' + suffix),
        evidence: root + '-evidence',
        executable: join(parent, 'unused' + suffix),
      }
      await assert.rejects(runProductionClaudePrintSetup({ ...request, ...paths }), {
        code: 'ENOENT',
      })
      for (const executable of ['claude', './bin/claude', '../claude']) {
        await assert.rejects(
          runProductionClaudePrintSetup({ ...request, ...paths, executable }),
          /Executable path must be absolute/,
        )
        assert.deepEqual(await readdir(parent), [])
      }
      for (const evidence of ['evidence', './logs/consent', 'child/../transcripts']) {
        await assert.rejects(
          runProductionClaudePrintSetup({ ...request, ...paths, evidence }),
          /Evidence path must be absolute/,
        )
        assert.deepEqual(await readdir(parent), [])
      }
      for (const evidence of [
        root,
        request.alpha.clone,
        root + '-logs/../runtime' + suffix + '/transcripts',
        root + '/..hidden',
      ]) {
        await assert.rejects(
          runProductionClaudePrintSetup({ ...request, ...paths, evidence }),
          /Evidence must be outside the disposable runtime/,
        )
        assert.deepEqual(await readdir(parent), [])
      }
      for (const key of Object.keys(paths)) {
        for (const invalid of ['\0', '\ud800', '\udc00']) {
          await assert.rejects(
            runProductionClaudePrintSetup({
              ...request,
              ...paths,
              repository: parent,
              [key]: paths[key] + invalid,
            }),
            /Invalid setup path/,
          )
          assert.deepEqual(await readdir(parent), [])
        }
      }
    } else {
      assert.throws(() => assertProductionClaudeSetupRequest(request), /workspace/)
      assert.throws(validate, /workspace/)
    }
    await assert.rejects(
      runProductionClaudePrintSetup({
        ...request,
        port: validRoot ? 0 : request.port,
        repository: parent,
        executable: join(parent, 'unused'),
        evidence: join(parent, 'evidence'),
      }),
      validRoot ? /port/ : /workspace/,
    )
    assert.deepEqual(await readdir(parent), [])
  }
})

test('binds Claude consent home and production profile to one synthetic runtime', () => {
  for (const change of [
    { profile: resolve('/foreign/home') },
    { profile: undefined },
    { profile: consentRequest.userData },
    { profile: runtime + '/./claude-consent-home' },
    { runtime: undefined },
    { runtime: 'owned' },
    { runtime: runtime + '/.' },
    { runtime: resolve('/foreign'), profile: resolve('/foreign/claude-consent-home') },
  ]) {
    const request = { ...consentRequest, ...change }
    assert.throws(() => assertProductionClaudeSetupRequest(request), /workspace/)
    assert.throws(
      () => validateProductionClaudeSetupReceipt(setupReceipt(), request, pausedPid),
      /workspace/,
    )
  }
})

test('rejects matching consent evidence for misdirected Claude workspaces', () => {
  for (const label of ['alpha', 'beta']) {
    const other = label === 'alpha' ? 'beta' : 'alpha'
    for (const clone of [
      consentRequest[other].clone,
      '/foreign/vaults/holi-production/' + label,
      'vaults/holi-production/' + label,
      undefined,
    ]) {
      const request = structuredClone(consentRequest)
      request[label].clone = clone
      assert.throws(() => assertProductionClaudeSetupRequest(request), /workspace/)
      const setup = setupReceipt()
      const parsed = JSON.parse(setup.stdout)
      parsed.receipts.find((item) => item.label === label).clone = clone
      setup.stdout = JSON.stringify(parsed)
      assert.throws(
        () => validateProductionClaudeSetupReceipt(setup, request, pausedPid),
        /workspace/,
      )
    }
  }
})

test('rejects Claude consent outside the paused production process', () => {
  for (const policy of [undefined, 4202, '4201'])
    assert.throws(
      () =>
        validateProductionClaudeSetupReceipt(
          { ...setupReceipt(), policy },
          consentRequest,
          pausedPid,
        ),
      /receipt was not valid/,
    )
})

test('rejects missing, contradictory, replayed and reordered Claude consent evidence', () => {
  const malformed = [
    (receipt) => (receipt.receipts[0].inputs.at(-1).outputOffset = 262144),
    (receipt) => delete receipt.receipts[0].consentOutputBytes,
    (receipt) => (receipt.receipts[1].consentOutputBytes = 500),
    (receipt) => (receipt.receipts[1].consentOutputBytes = 499),
    (receipt) => (receipt.receipts[0].consentOutputBytes = 501.5),
    (receipt) => (receipt.receipts[0].consentOutputBytes = '501'),
    (receipt) => (receipt.receipts[1].consentOutputBytes = 262145),
    (receipt) => delete receipt.receipts[0].consent.apiKeyPromptObserved,
    (receipt) => (receipt.receipts[0].consent.progressedBeyondApiKeyConsent = false),
    (receipt) => (receipt.receipts[1].inputs[1].outputOffset = 99),
    (receipt) => (receipt.receipts[1].inputs[2].outputOffset = 201),
    (receipt) => (receipt.receipts[1].inputs[0].outputOffset = 0),
    (receipt) => (receipt.receipts[1].inputs[3].outputOffset = 100),
    (receipt) => (receipt.receipts[0].inputs[3].outputOffset = 101),
    (receipt) => (receipt.receipts[1].inputs[3].outputOffset = 106),
    (receipt) => (receipt.receipts[1].inputs[6].outputOffset = 262145),
    (receipt) => delete receipt.receipts[0].inputs,
    (receipt) => receipt.receipts[0].inputs.pop(),
    (receipt) => receipt.receipts[0].inputs.reverse(),
    (receipt) => (receipt.receipts[0].inputs[5] = receipt.receipts[0].inputs[3]),
    (receipt) =>
      receipt.receipts[1].decisions.unshift({ kind: 'native-api-key-consent', approved: false }),
    (receipt) => (receipt.receipts[0].inputs[4].bytes = [13, 10]),
    (receipt) => (receipt.receipts[0].inputs[5].outputOffset = 300),
    (receipt) => (receipt.receipts[0].inputs[3].delivery = 'delivered-again'),
    (receipt) => (receipt.receipts[0].inputs[3].action = 'arbitrary-input'),
    (receipt) =>
      receipt.receipts[0].decisions.push({ kind: 'native-api-key-consent', approved: true }),
  ]
  for (const mutate of malformed) {
    const setup = setupReceipt()
    const parsed = JSON.parse(setup.stdout)
    mutate(parsed)
    setup.stdout = JSON.stringify(parsed)
    assert.throws(
      () => validateProductionClaudeSetupReceipt(setup, consentRequest, pausedPid),
      /receipt was not valid/,
    )
  }
})

test('rejects Claude consent without complete owned-PTY drainage evidence', () => {
  const malformed = [
    (ownership) => (ownership.failure = ''),
    (ownership) => (ownership.failure = null),
    (ownership) => (ownership.failure = false),
    (ownership) => (ownership.failure = 0),
    (ownership) => (ownership.started = false),
    (ownership) => (ownership.started = 'false'),
    (ownership) => (ownership.started = null),
    (ownership) => (ownership.failure = 'not launched'),
    (ownership) => (ownership.cleanupError = 'close failed'),
    (ownership) => (ownership.cleanupError = ''),
    (ownership) => (ownership.cleanupError = null),
    (ownership) => delete ownership.supervisorPid,
    (ownership) => (ownership.supervisorPid = pausedPid),
    (ownership) => (ownership.anchorPid = ownership.supervisorPid),
    (ownership) => (ownership.nativePid = ownership.anchorPid),
    (ownership) => (ownership.nativePid = pausedPid),
    (ownership) => (ownership.supervisorPid = 1),
    (ownership) => (ownership.anchorPid = 0x80000000),
    (ownership) => (ownership.nativeExit = { code: null, signal: null }),
    (ownership) => (ownership.nativeExit = { code: 0, signal: 9 }),
    (ownership) => (ownership.nativeExit = { code: null, signal: 65 }),
    ...(process.platform === 'darwin'
      ? [32, 64].map((signal) => (ownership) => (ownership.nativeExit = { code: null, signal }))
      : []),
    ...['SIGSTOP', 'SIGTSTP', 'SIGTTIN', 'SIGTTOU', 'SIGCONT'].map(
      (name) => (ownership) =>
        (ownership.nativeExit = { code: null, signal: constants.signals[name] }),
    ),
    (ownership) => (ownership.nativeExit = { code: -1, signal: null }),
    (ownership) => (ownership.nativeExit = { code: 256, signal: null }),
    (ownership) => (ownership.drained = false),
  ]
  for (const mutate of malformed) {
    const setup = setupReceipt()
    const parsed = JSON.parse(setup.stdout)
    for (const index of [0, 1]) {
      const receipt = structuredClone(parsed)
      mutate(receipt.receipts[index].ownership)
      setup.stdout = JSON.stringify(receipt)
      assert.throws(
        () => validateProductionClaudeSetupReceipt(setup, consentRequest, pausedPid),
        /receipt was not valid/,
      )
    }
  }
})

test('accepts coherent exit-code and signal owned-PTY consent exits', () => {
  const setup = setupReceipt()
  const receipt = JSON.parse(setup.stdout)
  receipt.receipts[0].ownership.started = true
  receipt.receipts[1].ownership.nativePid = receipt.receipts[0].ownership.nativePid
  receipt.receipts[0].ownership.nativeExit = { code: 7, signal: null }
  for (const signal of [15, process.platform === 'darwin' ? constants.signals.SIGUSR2 : 64]) {
    receipt.receipts[1].ownership.nativeExit = { code: null, signal }
    setup.stdout = JSON.stringify(receipt)
    assert.equal(
      validateProductionClaudeSetupReceipt(setup, consentRequest, pausedPid).outcome,
      'complete',
    )
  }
})

test('rejects stale, mislabelled and non-boolean Claude consent evidence', () => {
  const malformed = [
    (receipt) => delete receipt.endpoint,
    (receipt) => (receipt.endpoint = 'http://127.0.0.1:42144'),
    (receipt) => (receipt.endpoint = 'http://localhost:42143'),
    (receipt) => (receipt.consentTraffic = 'observed'),
    (receipt) => (receipt.consentRequestCount = 1),
    (receipt) => receipt.receipts.pop(),
    (receipt) => (receipt.receipts[0].remote = 'holi-production/other'),
    (receipt) => (receipt.receipts[1].clone = '/owned/other'),
    (receipt) => (receipt.receipts[0].label = 'beta'),
    (receipt) => delete receipt.receipts[1].configDir,
    (receipt) => (receipt.receipts[0].configDir = receipt.receipts[1].configDir),
    (receipt) => {
      const [alpha, beta] = receipt.receipts
      ;[alpha.configDir, beta.configDir] = [beta.configDir, alpha.configDir]
    },
    (receipt) =>
      (receipt.receipts[1].configDir = receipt.receipts[1].configDir.replace(
        runtime,
        resolve('/foreign'),
      )),
    (receipt) => (receipt.receipts[0].ownership.drained = 1),
    (receipt) => (receipt.receipts[0].consent.confirmed = 'yes'),
    (receipt) => (receipt.receipts[0].consent.apiKeyApproved = 1),
    (receipt) => (receipt.receipts[0].decisions[0].approved = 'true'),
  ]
  for (const mutate of malformed) {
    const setup = setupReceipt()
    const parsed = JSON.parse(setup.stdout)
    mutate(parsed)
    setup.stdout = JSON.stringify(parsed)
    assert.throws(
      () => validateProductionClaudeSetupReceipt(setup, consentRequest, pausedPid),
      /receipt was not valid/,
    )
  }
})

test('counts UTF-8 bytes including the Claude setup line terminator', () => {
  const setup = setupReceipt()
  const json = JSON.stringify({ ...JSON.parse(setup.stdout), note: '界' })
  setup.stdout = json + ' '.repeat(32768 - Buffer.byteLength(json) - 1) + '\n'
  assert.equal(
    validateProductionClaudeSetupReceipt(setup, consentRequest, pausedPid).outcome,
    'complete',
  )
  setup.stdout = setup.stdout.replace('\n', '\r\n')
  assert.throws(
    () => validateProductionClaudeSetupReceipt(setup, consentRequest, pausedPid),
    /setup failed/,
  )
})

test('accepts one Claude setup record with at most one LF or CRLF terminator', () => {
  const setup = setupReceipt()
  const json = JSON.stringify(JSON.parse(setup.stdout))
  for (const ending of ['', '\n', '\r\n']) {
    setup.stdout = json + ending
    assert.equal(
      validateProductionClaudeSetupReceipt(setup, consentRequest, pausedPid).outcome,
      'complete',
    )
  }
  for (const stdout of [
    '\n' + json,
    json + '\n\n',
    json + '\r\n\r\n',
    json + '\r',
    json.replace('{', '{\r'),
  ]) {
    setup.stdout = stdout
    assert.throws(
      () => validateProductionClaudeSetupReceipt(setup, consentRequest, pausedPid),
      /invalid receipt/,
    )
  }
})

function captureClaudeSetup(bytes) {
  const script =
    "process.stdout.write(Buffer.from(require('node:fs').readFileSync(0, 'utf8'), 'base64'))"
  const expression = pausedClaudeSetupExpression({ script, input: bytes.toString('base64') })
  const result = execFileSync(
    process.execPath,
    ['-e', `process.stdout.write(JSON.stringify(${expression}))`],
    { encoding: 'utf8' },
  )
  return { ...JSON.parse(result), policy: pausedPid }
}

test('rejects malformed UTF-8 from the paused Claude setup child and preserves valid Unicode', () => {
  const { stdout } = setupReceipt({ note: '界 �' })
  const bytes = Buffer.from(stdout)
  const valid = captureClaudeSetup(bytes)
  assert.equal(valid.stdout, stdout)
  assert.doesNotThrow(() => validateProductionClaudeSetupReceipt(valid, consentRequest, pausedPid))
  bytes[bytes.indexOf('界')] = 0xff
  for (const invalid of [bytes, Buffer.concat([Buffer.from(stdout), Buffer.from([0xc3])])]) {
    const setup = captureClaudeSetup(invalid)
    assert.equal(setup.status, 0)
    assert.equal(setup.error, 'ERR_INVALID_UTF8')
    assert.throws(() => validateProductionClaudeSetupReceipt(setup, consentRequest, pausedPid))
  }
})

test('rejects Claude setup completion records carrying an error field', () => {
  for (const error of ['Consent refused', null, false, 0, '']) {
    const setup = captureClaudeSetup(Buffer.from(setupReceipt({ error }).stdout))
    assert.equal(setup.error, null)
    assert.throws(
      () => validateProductionClaudeSetupReceipt(setup, consentRequest, pausedPid),
      /setup receipt was not valid/,
    )
  }
})

test('rejects Claude setup process errors even with successful consent output', () => {
  const setup = setupReceipt()
  const validate = (result) =>
    validateProductionClaudeSetupReceipt(result, consentRequest, pausedPid)
  assert.equal(validate(setup).outcome, 'complete')
  assert.equal(validate({ ...setup, error: null }).outcome, 'complete')
  for (const error of [false, 0, '']) {
    assert.throws(() => validate({ ...setup, error }), /setup failed/)
  }
  assert.throws(() => validate({ ...setup, error: 'ENOBUFS' }), /ENOBUFS/)
})

test('preserves Claude setup process, size and single-line checks', () => {
  assert.throws(
    () =>
      validateProductionClaudeSetupReceipt(
        { ...setupReceipt(), status: 1 },
        consentRequest,
        pausedPid,
      ),
    /setup failed/,
  )
  assert.throws(
    () =>
      validateProductionClaudeSetupReceipt(
        { ...setupReceipt(), stdout: 'x'.repeat(32769) },
        consentRequest,
        pausedPid,
      ),
    /setup failed/,
  )
  assert.throws(
    () =>
      validateProductionClaudeSetupReceipt(
        { ...setupReceipt(), stdout: `${setupReceipt().stdout}\n${setupReceipt().stdout}` },
        consentRequest,
        pausedPid,
      ),
    /invalid receipt/,
  )
})

async function temporaryRoot() {
  const root = await mkdtemp(join(tmpdir(), 'holi-production-acceptance-test-'))
  roots.push(root)
  return root
}

test('rejects invalid acceptance arguments before filesystem changes', async () => {
  await assert.rejects(runProductionAppAcceptance({ evidence: 'relative/path' }), /absolute/)
  await assert.rejects(
    runProductionAppAcceptance({ evidence: '/tmp/not-created', cancelWhenNativeReady: true }),
    /live native cancellation requires a native inbox scenario/,
  )
  await assert.rejects(
    runProductionAppAcceptance({
      evidence: '/tmp/not-created',
      scenario: 'codex-job-banner',
      cancelWhenNativeReady: true,
    }),
    /live native cancellation requires a native inbox scenario/,
  )
  await assert.rejects(
    runProductionAppAcceptance({ evidence: '/tmp/not-created', scenario: 'unknown' }),
    /unknown production scenario/,
  )
})

for (const cancelWhenNativeReady of [false, true]) {
  test(
    `recognizes Claude banner${cancelWhenNativeReady ? ' cancellation' : ''} without starting acceptance`,
    { skip: process.platform !== 'linux' },
    async () => {
      const root = await temporaryRoot()
      const evidence = join(root, 'evidence')
      const controller = new AbortController()
      const reason = new Error('cancel before worker start')
      controller.abort(reason)
      await assert.rejects(
        runProductionAppAcceptance({
          evidence,
          scenario: 'claude-banner',
          cancelWhenNativeReady,
          signal: controller.signal,
        }),
        (error) => error === reason,
      )
      await assert.rejects(access(evidence), { code: 'ENOENT' })
    },
  )
}

for (const cancelWhenNativeReady of [false, true]) {
  test(
    `rejects Claude banner${cancelWhenNativeReady ? ' cancellation' : ''} off Linux before creating evidence`,
    { skip: process.platform === 'linux' },
    async () => {
      const root = await temporaryRoot()
      const evidence = join(root, 'evidence')
      await assert.rejects(
        runProductionAppAcceptance({ evidence, scenario: 'claude-banner', cancelWhenNativeReady }),
        /requires Linux PID namespace and process identity proof/,
      )
      await assert.rejects(access(evidence), { code: 'ENOENT' })
    },
  )
}

for (const cancelWhenNativeReady of [false, true]) {
  test(`recognizes Claude print jobs${cancelWhenNativeReady ? ' held cancellation' : ''} before worker launch`, async () => {
    const root = await temporaryRoot()
    const evidence = join(root, 'evidence')
    const controller = new AbortController()
    const reason = new Error('cancel before worker start')
    controller.abort(reason)
    await assert.rejects(
      runProductionAppAcceptance({
        evidence,
        scenario: 'claude-print-job',
        cancelWhenNativeReady,
        signal: controller.signal,
      }),
      process.platform === 'linux'
        ? (error) => error === reason
        : /requires Linux PID namespace and process identity proof/,
    )
    await assert.rejects(access(evidence), { code: 'ENOENT' })
  })
}

test(
  'recognizes Codex job banners as Linux-contained native scenarios',
  { skip: process.platform === 'linux' },
  async () => {
    await assert.rejects(
      runProductionAppAcceptance({
        evidence: '/tmp/not-created',
        scenario: 'codex-job-banner',
      }),
      /requires Linux PID namespace and process identity proof/,
    )
  },
)

test('Inbox checks cannot stand in for physical Pi banners', async () => {
  const evidence = join(await temporaryRoot(), 'evidence')
  for (const bannerTarget of ['resume-pi', 'unavailable-pi']) {
    await assert.rejects(
      runProductionAppAcceptance({ evidence, scenario: 'pi-inbox-resume', bannerTarget }),
      /requires pi-banner scenario/,
    )
  }
  await assert.rejects(access(evidence), { code: 'ENOENT' })
})

for (const bannerTarget of ['ended-codex', 'resume-codex', 'unavailable-codex']) {
  test(`rejects ${bannerTarget} for job notifications before filesystem changes`, async () => {
    await assert.rejects(
      runProductionAppAcceptance({
        evidence: '/tmp/not-created',
        scenario: 'codex-job-banner',
        bannerTarget,
      }),
      /requires codex-banner scenario/,
    )
  })
}

test(
  'recognizes Codex banner cancellation as a Linux-contained native scenario',
  { skip: process.platform === 'linux' },
  async () => {
    await assert.rejects(
      runProductionAppAcceptance({
        evidence: '/tmp/not-created',
        scenario: 'codex-banner',
        cancelWhenNativeReady: true,
      }),
      /requires Linux PID namespace and process identity proof/,
    )
  },
)

test(
  'rejects the Linux desktop probe on other platforms before creating evidence',
  { skip: process.platform === 'linux' },
  async () => {
    const root = await temporaryRoot()
    await assert.rejects(
      runProductionAppAcceptance({
        evidence: join(root, 'evidence'),
        scenario: 'desktop-bootstrap',
      }),
      /requires Linux/,
    )
    assert.deepEqual(await readdir(root), [])
  },
)

test(
  'recognizes Pi banner activation and cancellation as a Linux-contained native scenario',
  { skip: process.platform === 'linux' },
  async () => {
    const root = await temporaryRoot()
    const evidence = join(root, 'evidence')
    await assert.rejects(
      runProductionAppAcceptance({ evidence, scenario: 'pi-banner', cancelWhenNativeReady: true }),
      /requires Linux PID namespace and process identity proof/,
    )
    assert.deepEqual(await readdir(root), [])
  },
)

for (const cancelWhenNativeReady of [false, true]) {
  test(
    `recognizes Claude inbox${cancelWhenNativeReady ? ' cancellation' : ''} without starting acceptance`,
    { skip: process.platform !== 'linux' },
    async () => {
      const root = await temporaryRoot()
      const evidence = join(root, 'evidence')
      const controller = new AbortController()
      const reason = new Error('cancel before worker start')
      controller.abort(reason)
      await assert.rejects(
        runProductionAppAcceptance({
          evidence,
          scenario: 'claude-inbox',
          cancelWhenNativeReady,
          signal: controller.signal,
        }),
        (error) => error === reason,
      )
      await assert.rejects(access(evidence), { code: 'ENOENT' })
    },
  )
}

test(
  'rejects Claude inbox and cancellation on other platforms before creating evidence',
  { skip: process.platform === 'linux' },
  async () => {
    const root = await temporaryRoot()
    for (const cancelWhenNativeReady of [false, true]) {
      const evidence = join(root, `evidence-${cancelWhenNativeReady}`)
      await assert.rejects(
        runProductionAppAcceptance({ evidence, scenario: 'claude-inbox', cancelWhenNativeReady }),
        /requires Linux PID namespace and process identity proof/,
      )
      await assert.rejects(access(evidence), { code: 'ENOENT' })
    }
  },
)

test('recognizes competing Codex Inbox acceptance and cancellation before worker launch', async () => {
  const root = await temporaryRoot()
  const evidence = join(root, 'evidence')
  const controller = new AbortController()
  const reason = new Error('cancel before worker start')
  controller.abort(reason)
  for (const cancelWhenNativeReady of [false, true]) {
    await assert.rejects(
      runProductionAppAcceptance({
        evidence,
        scenario: 'codex-inbox-competing',
        cancelWhenNativeReady,
        signal: controller.signal,
      }),
      process.platform === 'linux'
        ? (error) => error === reason
        : /requires Linux PID namespace and process identity proof/,
    )
    await assert.rejects(access(evidence), { code: 'ENOENT' })
  }
})

test(
  'recognizes Pi inbox as a Linux-contained native scenario',
  { skip: process.platform === 'linux' },
  async () => {
    await assert.rejects(
      runProductionAppAcceptance({ evidence: '/tmp/not-created', scenario: 'pi-inbox' }),
      /requires Linux PID namespace and process identity proof/,
    )
  },
)

test('refuses existing evidence directories without changing their files', async () => {
  const root = await temporaryRoot()
  const evidence = join(root, 'evidence')
  await mkdir(evidence)
  await writeFile(join(evidence, 'keep'), 'original')
  await assert.rejects(runProductionAppAcceptance({ evidence }), /exist/)
  assert.equal(await readFile(join(evidence, 'keep'), 'utf8'), 'original')
})

test('refuses evidence symlinks without changing their target', async () => {
  const root = await temporaryRoot()
  const evidence = join(root, 'evidence')
  const target = join(root, 'target')
  await mkdir(target)
  await writeFile(join(target, 'keep'), 'original')
  await symlink(target, evidence)
  await assert.rejects(runProductionAppAcceptance({ evidence }), /exist/)
  assert.equal(await readFile(join(target, 'keep'), 'utf8'), 'original')
})

test('an already aborted parent creates no evidence and preserves existing evidence', async () => {
  const root = await temporaryRoot()
  const evidence = join(root, 'evidence')
  const controller = new AbortController()
  const reason = new Error('cancelled before acceptance')
  controller.abort(reason)
  await assert.rejects(
    runProductionAppAcceptance({ evidence, signal: controller.signal }),
    (error) => error === reason,
  )
  await assert.rejects(access(evidence), { code: 'ENOENT' })
  await mkdir(evidence)
  await writeFile(join(evidence, 'receipt.json'), 'original evidence')
  await assert.rejects(
    runProductionAppAcceptance({ evidence, signal: controller.signal }),
    (error) => error === reason,
  )
  assert.deepEqual(await readdir(evidence), ['receipt.json'])
  assert.equal(await readFile(join(evidence, 'receipt.json'), 'utf8'), 'original evidence')
})

test('admits Claude background lifecycle banner targets and rejects mismatched targets', async () => {
  const root = await temporaryRoot()
  const controller = new AbortController()
  const reason = new Error('cancel before worker start')
  controller.abort(reason)
  for (const bannerTarget of ['live', 'stopped-claude', 'removed-claude']) {
    await assert.rejects(
      runProductionAppAcceptance({
        evidence: join(root, `evidence-${bannerTarget}`),
        scenario: 'claude-background-banner',
        bannerTarget,
        signal: controller.signal,
      }),
      (error) =>
        process.platform === 'linux' ? error === reason : /requires Linux/.test(error.message),
    )
  }
  await assert.rejects(
    runProductionAppAcceptance({
      evidence: join(root, 'mismatched'),
      scenario: 'claude-background-banner',
      bannerTarget: 'ended-codex',
    }),
    /Codex banner target requires codex-banner scenario/,
  )
  await assert.rejects(access(join(root, 'mismatched')), { code: 'ENOENT' })
})
