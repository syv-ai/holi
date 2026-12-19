import assert from 'node:assert/strict'
import test from 'node:test'
import {
  validateAccountTransitionReceipts,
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
