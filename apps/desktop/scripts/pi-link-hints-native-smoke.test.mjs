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
  observations: [
    'hint-retained-at-a',
    'b-rendered-before-rejection',
    'a-rendered-before-rejection',
    'fresh-hint-activated',
  ],
  opened: ['https://example.invalid/fixture'],
  ptyWritesUnchanged: true,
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
  assert.throws(() =>
    validateAccountTransitionReceipts(
      complete.map((item, index) => (index === 0 ? { ...item, ptyWritesUnchanged: false } : item)),
    ),
  )
})
