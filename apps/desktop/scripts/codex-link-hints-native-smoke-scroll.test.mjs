import assert from 'node:assert/strict'
import test from 'node:test'
import { validateScroll } from './codex-link-hints-native-smoke-scroll.mjs'

const url = 'https://example.invalid/fixture'
function receipt() {
  const owner = {
    terminalId: 'codex-1',
    sessionId: 'session',
    remote: 'fixture/codex-links',
    account: 'isolated-native-fixture',
    provider: 'codex',
  }
  const wheels = Array.from({ length: 16 }, (_, i) => ({
    trusted: true,
    terminal: owner.terminalId,
    delta: i < 8 ? -900 : 900,
  }))
  const writes = wheels.map(({ delta }) => ({
    id: owner.terminalId,
    sessionId: owner.sessionId,
    remote: owner.remote,
    data: delta < 0 ? '\x1b[<64;15;9M' : '\x1b[<65;15;9M',
    applied: true,
  }))
  const stages = ['initial', 'away', 'returned', 'fresh', 'activated'].map((label, i) => {
    const count = Math.min(16, i * 8)
    const lines =
      i === 1
        ? ['SCROLL-ROW-062', 'SCROLL-ROW-063', 'SCROLL-ROW-064']
        : ['SCROLL-ROW-070', 'SCROLL-ROW-071', 'SCROLL-ROW-072', url]
    return {
      label,
      owner,
      presentation: { ...owner, path: 'surface', theme: 'light', epoch: 1, visible: true },
      native: { pid: 12, alive: true },
      generation: 'one',
      box: { width: 90 },
      resizes: 1,
      attached: true,
      launchCount: 1,
      offset: 10 + count,
      stream: { completed: true },
      requests: [{ source: 'user' }],
      writes: structuredClone(writes.slice(0, count)),
      wheels: structuredClone(wheels.slice(0, count)),
      opened: i === 4 ? [url] : [],
      current: i === 0,
      refused: i !== 0,
      recognized: [...lines],
      screen: lines,
    }
  })
  return { path: 'surface', theme: 'light', stages }
}
test('accepts a round trip with only native wheel reports and one fresh callback', () => {
  validateScroll(receipt())
})
for (const [reason, alter] of Object.entries({
  'unchanged paint': (s) => (s[1].recognized = s[0].recognized),
  'unrelated native rows': (s) => (s[1].screen = s[0].screen),
  'untrusted wheel': (s) => (s[1].wheels[0].trusted = false),
  'wrong terminal': (s) => (s[2].owner = { ...s[2].owner, terminalId: 'replacement' }),
  remount: (s) => (s[1].attached = false),
  resize: (s) => s[1].resizes++,
  'replaced native owner': (s) => (s[1].generation = 'two'),
  'revived hint': (s) => (s[2].current = true),
  'stale activation': (s) => (s[3].refused = false),
  'leaked hint': (s) => s[4].writes.push({ data: 'f' }),
  'extra turn': (s) => (s[4].requests = [...s[4].requests, { source: 'user' }]),
  'duplicate callback': (s) => s[4].opened.push(url),
}))
  test('rejects ' + reason, () => {
    const r = receipt()
    alter(r.stages)
    assert.throws(() => validateScroll(r))
  })
