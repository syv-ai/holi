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
      writesBefore: [],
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

test('allows preparation focus reports outside unchanged hint input windows', () => {
  const receipts = ['surface', 'agents'].flatMap((path) =>
    ['light', 'dark'].map((theme) => receipt(path, theme)),
  )
  for (const [index, stage] of receipts[0].stages.entries()) {
    stage.writesBefore = Array(index + 1).fill('\u001b[O')
    stage.writes = [...stage.writesBefore]
  }
  assert.doesNotThrow(() => validateAccountTransitionReceipts(receipts))
})

for (const [name, stageIndex, change] of [
  ['native process replacement', 1, (s) => ({ ...s, native: { ...s.native, pid: 124 } })],
  ['native process start change', 1, (s) => ({ ...s, native: { ...s.native, start: 'later' } })],
  [
    'restored-account stale opening',
    2,
    (s) => ({ ...s, opened: ['https://example.invalid/fixture'] }),
  ],
  ['restored-account key leakage', 2, (s) => ({ ...s, writes: ['a'] })],
  ['missing fresh activation', 3, (s) => ({ ...s, opened: [] })],
  ['wrong fresh URL', 3, (s) => ({ ...s, opened: ['https://unexpected.invalid'] })],
  ['duplicate fresh activation', 3, (s) => ({ ...s, opened: [...s.opened, ...s.opened] })],
  ['fresh key leakage', 3, (s) => ({ ...s, writes: ['a'] })],
]) {
  test('rejects ' + name, () => {
    const receipts = ['surface', 'agents'].flatMap((path) =>
      ['light', 'dark'].map((theme) => receipt(path, theme)),
    )
    receipts[0].stages[stageIndex] = change(receipts[0].stages[stageIndex])
    assert.throws(() => validateAccountTransitionReceipts(receipts))
  })
}

test('rejects absent OS identity across every transition', () => {
  const receipts = ['surface', 'agents'].flatMap((path) =>
    ['light', 'dark'].map((theme) => receipt(path, theme)),
  )
  for (const stage of receipts[0].stages) stage.native = { alive: true }
  assert.throws(() => validateAccountTransitionReceipts(receipts))
})
