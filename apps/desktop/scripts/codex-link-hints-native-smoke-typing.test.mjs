import assert from 'node:assert/strict'
import test from 'node:test'
import { validateNativeTyping } from './codex-link-hints-native-smoke-typing.mjs'

const owner = {
  remote: 'fixture/codex-links',
  sessionId: 'session',
  terminalId: 'codex-1',
  account: 'fixture',
}
const receipt = () => {
  const native = { pid: 12, alive: true }
  const writes = [
    ...[...'fjord'].map((data) => ({
      id: owner.terminalId,
      sessionId: owner.sessionId,
      remote: owner.remote,
      data,
      applied: true,
      presentationEpoch: 1,
    })),
    ...Array(5)
      .fill(null)
      .map(() => ({
        id: owner.terminalId,
        sessionId: owner.sessionId,
        remote: owner.remote,
        data: '\x7f',
        applied: true,
        presentationEpoch: 1,
      })),
  ]
  const events = (keys) =>
    keys.map((key) => ({ key, trusted: true, target: 'terminal', terminalId: owner.terminalId }))
  const stage = (label, screen, keyEvents, count) => ({
    label,
    screen,
    recognized: screen,
    binding: { ...owner, live: true, epoch: 1, leaseId: 'presentation-1', attachmentEpoch: 1 },
    keyEvents: events(keyEvents),
    overlays: 0,
    overlaySeen: false,
    presentation: { ...owner, epoch: 1, visible: true, path: 'surface', theme: 'light' },
    owner,
    generation: 'one',
    stream: { completed: true },
    vim: false,
    native,
    opened: [],
    requests: [],
    writes: writes.slice(0, count),
  })
  return {
    path: 'surface',
    theme: 'light',
    vim: false,
    stages: [
      stage('initial', ['› Ask Codex to do anything'], [], 0),
      stage('typed', ['› fjord'], [...'fjord'], 5),
      stage(
        'erased',
        ['› Ask Codex to do anything'],
        [...'fjord', ...Array(5).fill('Backspace')],
        10,
      ),
    ],
  }
}

test('accepts trusted native typing and erasure with stable ownership and no hints', () => {
  assert.equal(validateNativeTyping(receipt()), true)
})

for (const [reason, change] of [
  ['preference ignored', (v) => (v.stages[1].vim = true)],
  ['native replacement', (v) => (v.stages[1].native = { pid: 13, alive: true })],
  ['frozen paint', (v) => (v.stages[1].recognized = v.stages[0].recognized)],
  ['partial erasure', (v) => (v.stages[2].screen = ['› f'])],
  ['stale attachment', (v) => v.stages[1].binding.attachmentEpoch++],
  ['stale write', (v) => v.stages[2].writes.at(-1).presentationEpoch++],
  ['untrusted key', (value) => (value.stages[1].keyEvents[0].trusted = false)],
  ['wrong native target', (value) => (value.stages[1].keyEvents[0].terminalId = 'other')],
  ['visible overlay', (value) => (value.stages[1].overlays = 1)],
  ['transient overlay', (value) => (value.stages[1].overlaySeen = true)],
  ['draft did not paint', (value) => (value.stages[1].screen = ['› Ask Codex to do anything'])],
  ['draft did not erase', (value) => (value.stages[2].screen = ['› fjord'])],
  [
    'leaked link activation',
    (value) => (value.stages[2].opened = ['https://example.invalid/fixture']),
  ],
  ['extra request', (value) => (value.stages[2].requests = ['request'])],
  ['wrong PTY write', (value) => (value.stages[2].writes[0].id = 'other')],
])
  test('rejects ' + reason, () => {
    const value = receipt()
    change(value)
    assert.throws(() => validateNativeTyping(value))
  })
