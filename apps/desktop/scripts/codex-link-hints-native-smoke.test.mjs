import assert from 'node:assert/strict'
import test from 'node:test'
import {
  validateAccountTransitionReceipts,
  validateActiveResponseInterruptionReceipts,
  validatePointerActivationReceipts,
} from './codex-link-hints-native-smoke-receipts.mjs'

const makeReceipt = (path, theme) => ({
  path,
  theme,
  action: 'account-a-b-a-fresh-activation',
  status: 'pass',
  stages: ['initial-a', 'rejected-b', 'rejected-restored-a', 'fresh-activation'].map(
    (stage, index) => ({
      stage,
      account: [
        'isolated-native-fixture',
        'other',
        'isolated-native-fixture',
        'isolated-native-fixture',
      ][index],
      renderedAccount: [
        'isolated-native-fixture',
        'other',
        'isolated-native-fixture',
        'isolated-native-fixture',
      ][index],
      sessionId: 'p0123456789ab',
      terminalId: 'terminal-1',
      native: { pid: 123, ppid: 1, pgid: 123, start: 'start', command: 'codex', alive: true },
      opened: index === 3 ? ['https://example.invalid/fixture'] : [],
      writesBefore: [],
      writes: [],
    }),
  ),
})
const matrix = () =>
  ['surface', 'agents'].flatMap((path) =>
    ['light', 'dark'].map((theme) => makeReceipt(path, theme)),
  )

test('accepts complete account transition evidence for the surface and theme matrix', () => {
  const receipts = matrix()
  assert.equal(validateAccountTransitionReceipts(receipts), receipts)
})

const pointerMatrix = () =>
  ['surface', 'agents'].flatMap((path) =>
    ['light', 'dark'].map((theme) => {
      const native = { pid: 123, ppid: 1, pgid: 123, start: 'start', command: 'codex', alive: true }
      const displayed = {
        path,
        theme,
        terminalId: 'terminal-1',
        account: 'isolated-native-fixture',
        remote: 'fixture/codex-links',
        provider: 'codex',
        sessionId: 'p0123456789ab',
        launchedFor: 'p0123456789ab',
      }
      return {
        ...displayed,
        action: 'terminal-pointer-activation',
        status: 'pass',
        native,
        activations: ['none', 'meta'].map((modifier) => {
          const pointer = {
            trusted: true,
            button: 0,
            metaKey: modifier === 'meta',
            ctrlKey: false,
            shiftKey: false,
            altKey: false,
            x: 120,
            y: 80,
            terminalId: 'terminal-1',
          }
          return {
            ...pointer,
            modifier,
            bounds: { left: 20, top: 40, right: 500, bottom: 300 },
            target: { x: 120, y: 80, token: 'native-url' },
            nativeBefore: structuredClone(native),
            nativeAfter: structuredClone(native),
            displayedBefore: structuredClone(displayed),
            displayedAfter: structuredClone(displayed),
            observations: [{ ...pointer }],
            observationsBefore: [],
            opened: modifier === 'meta' ? ['https://example.invalid/fixture'] : [],
            callbackCount: modifier === 'meta' ? 1 : 0,
            writesBefore: [{ id: 'terminal-1', data: 'earlier native input' }],
            writes: [{ id: 'terminal-1', data: 'earlier native input' }],
          }
        }),
      }
    }),
  )

test('accepts passive and Cmd-click receipts across the displayed surface matrix', () => {
  const receipts = pointerMatrix()
  assert.equal(validatePointerActivationReceipts(receipts), receipts)
})

test('rejects incomplete or unsafe pointer activation evidence', () => {
  const invalid = [
    (r) => r.splice(0, 1),
    (r) => r.push(structuredClone(r[0])),
    (r) => (r[0].activations[0].trusted = false),
    (r) => (r[0].activations[1].modifier = 'shift'),
    (r) => (r[0].activations[0].button = 2),
    (r) => (r[0].activations[1].x = -1),
    (r) => (r[0].activations[1].callbackCount = 0),
    (r) => (r[0].activations[1].callbackCount = 2),
    (r) => (r[0].activations[1].opened = []),
    (r) => (r[0].activations[0].opened = ['https://example.invalid/fixture']),
    (r) => (r[0].activations[0].writes = [{ id: 'terminal-1', data: 'leak' }]),
    (r) => (r[1].native.pid = 124),
    (r) => (r[0].native.alive = false),
    (r) => delete r[0].activations[0].bounds,
    (r) => (r[0].activations[0].bounds.right = NaN),
    (r) => (r[0].activations[0].bounds.right = 20),
    (r) => (r[0].activations[0].y = 301),
    (r) => (r[0].activations[0].target.x = 130),
    (r) => (r[0].activations[0].terminalId = 'another-terminal'),
    (r) => (r[0].activations[0].displayedAfter.remote = 'another/vault'),
    (r) => (r[0].activations[0].displayedBefore.account = 'another-account'),
    (r) => r[0].activations[0].nativeAfter.pid++,
    (r) => {
      r[0].activations[0].nativeBefore.pid++
      r[0].activations[0].nativeAfter.pid++
    },
    (r) => (r[0].activations[0].observations = []),
    (r) => (r[0].activations[0].observations[0].trusted = false),
    (r) => r[0].activations[0].observations.push({ ...r[0].activations[0].observations[0] }),
    (r) => (r[0].activations[0].writesBefore = r[0].activations[0].writes = [null]),
    (r) => (r[0].activations[1].metaKey = false),
    (r) => (r[0].activations[0].ctrlKey = true),
    (r) => (r[0].activations[1].opened = ['https://wrong.invalid']),
    (r) => r[0].activations[1].opened.push('https://example.invalid/fixture'),
  ]
  for (const mutate of invalid) {
    const receipts = pointerMatrix()
    mutate(receipts)
    assert.throws(() => validatePointerActivationReceipts(receipts))
  }
})

test('rejects missing stages, changed ownership, writes, account, or URL evidence', () => {
  const invalid = [
    (r) => {
      r.stages.pop()
    },
    (r) => {
      r.stages[1].sessionId = 'different'
    },
    (r) => {
      r.stages[1].terminalId = 'different'
    },
    (r) => {
      r.stages[1].native.pid = 124
    },
    (r) => {
      r.stages[1].renderedAccount = 'isolated-native-fixture'
    },
    (r) => {
      r.stages[1].writes = [{ id: 'terminal-1', data: 'leak' }]
    },
    (r) => {
      r.stages[3].opened = []
    },
    (r) => {
      r.stages[3].opened.push('https://unexpected.invalid')
    },
  ]
  for (const mutate of invalid) {
    const receipts = matrix()
    mutate(receipts[0])
    assert.throws(() => validateAccountTransitionReceipts(receipts))
  }
  assert.throws(() => validateAccountTransitionReceipts(matrix().slice(1)))
})

const interruptionReceipt = (path, theme) => {
  const owner = {
    account: 'isolated-native-fixture',
    remote: 'fixture/codex-links',
    provider: 'codex',
    sessionId: 'session',
    terminalId: 'terminal',
  }
  const native = { pid: 123, ppid: 1, pgid: 123, start: 'start-123', command: 'codex', alive: true }
  const launch = { pid: 123, contextIndex: 0, argv: ['codex', '--fixture'] }
  const baseline = [{ id: 'terminal', data: 'prompt' }]
  const interruptedWrites = [...baseline, { id: 'terminal', data: '\u001b' }]
  const stage = (stream, requestCount, writes, recognized) => ({
    owner: structuredClone(owner),
    native: structuredClone(native),
    launch: structuredClone(launch),
    launchCount: 1,
    stream: { ...stream, requestIndex: stream.ordinal === 1 ? 1 : 3, threadId: 'native-thread' },
    turnRequestCount: requestCount,
    requestCount: requestCount + 1,
    requests: [
      { index: 1, source: 'user', threadId: 'native-thread' },
      { index: 2, source: 'thread_title', threadId: 'title-thread' },
      ...(requestCount === 2 ? [{ index: 3, source: 'user', threadId: 'native-thread' }] : []),
    ],
    opened: [],
    writes,
    recognized,
  })
  return {
    path,
    theme,
    held: stage({ ordinal: 1, started: true, closed: false, completed: false }, 1, baseline, [
      'Held-open synthetic response.',
    ]),
    interrupted: stage(
      { ordinal: 1, started: true, closed: true, completed: false },
      1,
      interruptedWrites,
      ['interrupted'],
    ),
    recovery: {
      ...stage(
        { ordinal: 2, started: true, closed: true, completed: true },
        2,
        [...interruptedWrites, { id: 'terminal', data: `Recovery ${path}-${theme}\r` }],
        ['https://example.invalid/fixture', 'Allow this tool? Yes No. command example'],
      ),
      prompt: `Recovery ${path}-${theme}`,
      receivedPrompt: `Recovery ${path}-${theme}`,
    },
    escape: {
      key: 'Escape',
      code: 'Escape',
      trusted: true,
      modifiers: { alt: false, ctrl: false, meta: false, shift: false },
      target: 'terminal',
      terminalId: 'terminal',
    },
  }
}

const interruptionMatrix = () =>
  ['surface', 'agents'].flatMap((path) =>
    ['light', 'dark'].map((theme) => interruptionReceipt(path, theme)),
  )

test('accepts complete active-response interruption and recovery matrix', () => {
  const receipts = interruptionMatrix()
  assert.equal(validateActiveResponseInterruptionReceipts(receipts), receipts)
})

test('rejects interruption evidence that could mistake completion or stale recovery for success', () => {
  const cases = [
    (r) => {
      r.interrupted.stream.threadId = 'different-thread'
    },
    (r) => {
      r.recovery.stream.requestIndex = 2
    },
    (r) => {
      r.held.requests[1].source = 'user'
    },
    (r) => {
      r.interrupted.requests[0].threadId = 'replacement-thread'
    },
    (r) => {
      r.held.requestCount = 1
    },
    (r) => {
      r.recovery.requests = []
    },
    (r) => {
      r.interrupted.stream.closed = false
    },
    (r) => {
      r.interrupted.turnRequestCount = 2
    },
    (r) => {
      r.recovery.stream.ordinal = 1
    },
    (r) => {
      r.held.recognized = ['stale ready screen']
    },
    (r) => {
      r.recovery.writes = structuredClone(r.interrupted.writes)
    },
    (r) => {
      r.recovery.writes.at(-1).data = 'wrong prompt\r'
    },
    (r) => {
      r.escape.code = 'KeyF'
    },
    (r) => {
      delete r.held.native.start
    },
    (r) => {
      r.held.stream.closed = true
      r.held.stream.completed = true
    },
    (r) => {
      r.interrupted.stream.completed = true
    },
    (r) => {
      r.escape = undefined
    },
    (r) => {
      r.escape.trusted = false
    },
    (r) => {
      r.escape.terminalId = 'other'
    },
    (r) => {
      r.escape.modifiers.ctrl = true
    },
    (r) => {
      r.interrupted.writes[1].data = 'ESC'
    },
    (r) => {
      r.recovery.receivedPrompt = `${r.recovery.prompt} stale`
    },
    (r) => {
      r.recovery.receivedPrompt = `prefix ${r.recovery.prompt}`
    },
    (r) => {
      r.recovery.stream.completed = false
    },
    (r) => {
      r.recovery.recognized = ['']
    },
    (r) => {
      r.held.owner.account = 'other'
    },
    (r) => {
      r.interrupted.owner.remote = 'other/repo'
    },
    (r) => {
      r.recovery.owner.provider = 'claude'
    },
    (r) => {
      r.recovery.owner.sessionId = 'other-session'
    },
    (r) => {
      r.recovery.owner.terminalId = 'other-terminal'
    },
    (r) => {
      r.recovery.native.pid = 124
      r.recovery.launch.pid = 124
    },
    (r) => {
      r.recovery.native.start = 'reused-pid'
    },
    (r) => {
      r.recovery.launch.argv = ['other']
    },
    (r) => {
      r.recovery.launchCount = 2
    },
    (r) => {
      r.interrupted.opened = ['https://example.invalid']
    },
    (r) => {
      r.recovery.writes.push({ id: 'other', data: '\u001b' })
    },
  ]
  for (const change of cases) {
    const receipts = interruptionMatrix()
    change(receipts[0])
    assert.throws(() => validateActiveResponseInterruptionReceipts(receipts))
  }
  const complete = interruptionMatrix()
  assert.throws(() => validateActiveResponseInterruptionReceipts(complete.slice(1)))
  assert.throws(() => validateActiveResponseInterruptionReceipts([...complete, complete[0]]))
})

test('preserves earlier link openings while refusing new interruption openings', () => {
  const receipts = interruptionMatrix()
  for (const receipt of receipts) {
    for (const name of ['held', 'interrupted', 'recovery'])
      receipt[name].opened = ['https://example.invalid/fixture']
  }
  assert.doesNotThrow(() => validateActiveResponseInterruptionReceipts(receipts))
  receipts[0].recovery.opened.push('https://example.invalid/fixture')
  assert.throws(() => validateActiveResponseInterruptionReceipts(receipts))
})

test('recognizes painted reply text despite native URL punctuation misrecognition', () => {
  const receipts = interruptionMatrix()
  receipts[0].recovery.recognized = [
    'https:L/example.invalid/fixture',
    'Allow this tool? Yes No. command example',
  ]
  assert.doesNotThrow(() => validateActiveResponseInterruptionReceipts(receipts))
})

test('recognizes painted reply text spanning native OCR lines', () => {
  const receipts = interruptionMatrix()
  receipts[0].recovery.recognized = ['Allow this tool? Yes No.', 'command example']
  assert.doesNotThrow(() => validateActiveResponseInterruptionReceipts(receipts))
})
