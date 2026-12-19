import assert from 'node:assert/strict'
import test from 'node:test'
import { validateAccountTransitionReceipts } from './pi-link-hints-native-smoke-receipts.mjs'

const receipt = (path, theme) => ({
  path,
  theme,
  action: 'account-a-b-a-fresh-activation',
  status: 'pass',
  ownership: {
    sessionId: 'native-pi-hint-session',
    terminalId: 'native-pi-hint-terminal',
    nativePid: 123,
  },
  stages: ['initial-a', 'rejected-b', 'rejected-restored-a', 'fresh-activation'].map(
    (stage, index) => ({
      stage,
      account: [
        'isolated-native-fixture',
        'other',
        'isolated-native-fixture',
        'isolated-native-fixture',
      ][index],
      sessionId: 'native-pi-hint-session',
      terminalId: 'native-pi-hint-terminal',
      native: { pid: 123, ppid: 1, pgid: 123, start: '1', command: 'pi', alive: true },
      opened: index === 3 ? ['https://example.invalid/fixture'] : [],
      writes: [],
    }),
  ),
})

test('accepts one complete live ownership receipt for each caller and theme', () => {
  const receipts = ['surface', 'agents'].flatMap((path) =>
    ['light', 'dark'].map((theme) => receipt(path, theme)),
  )
  assert.equal(validateAccountTransitionReceipts(receipts), receipts)
})

test('rejects missing, duplicate, or false-pass transition evidence', () => {
  const complete = ['surface', 'agents'].flatMap((path) =>
    ['light', 'dark'].map((theme) => receipt(path, theme)),
  )
  assert.throws(() => validateAccountTransitionReceipts(complete.slice(1)))
  assert.throws(() => validateAccountTransitionReceipts([...complete, complete[0]]))
  const mutate = (change) =>
    complete.map((item, index) =>
      index === 0
        ? { ...item, stages: item.stages.map((stage, n) => (n === 1 ? change(stage) : stage)) }
        : item,
    )
  for (const change of [
    (stage) => ({ ...stage, sessionId: undefined }),
    (stage) => ({ ...stage, terminalId: 'different-terminal' }),
    (stage) => ({ ...stage, native: { ...stage.native, ppid: undefined } }),
    (stage) => ({ ...stage, native: { ...stage.native, alive: false } }),
    (stage) => ({ ...stage, stage: 'rejected-restored-a' }),
    (stage) => ({ ...stage, account: 'isolated-native-fixture' }),
    (stage) => ({ ...stage, opened: ['https://unexpected.invalid'] }),
    (stage) => ({ ...stage, writes: ['leaked'] }),
  ])
    assert.throws(() => validateAccountTransitionReceipts(mutate(change)))
})
