import assert from 'node:assert/strict'
import test from 'node:test'
import { validateAccountTransitionReceipts } from './codex-link-hints-native-smoke-receipts.mjs'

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
