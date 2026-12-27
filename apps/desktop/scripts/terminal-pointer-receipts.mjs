import { isDeepStrictEqual } from 'node:util'
import { validFixtureTerminalId, validNative } from './native-process-identity.mjs'

const paths = ['surface', 'agents']
const themes = ['light', 'dark']
const url = 'https://example.invalid/fixture'

function validTargetToken(token) {
  if (typeof token !== 'string') return false
  const match = /^(\d+):(\d+):(\d+):(\d+):(\d+):([\s\S]*)$/.exec(token)
  if (!match || match[6] !== url) return false
  const fields = match.slice(1, 6)
  if (fields.some((field) => field.length > 1 && field.startsWith('0'))) return false
  const [revision, startY, startX, endY, endX] = fields.map(Number)
  return (
    Number.isSafeInteger(revision) &&
    [startY, startX, endY, endX].every((value) => Number.isSafeInteger(value) && value > 0) &&
    (endY > startY || (endY === startY && endX >= startX))
  )
}

export function validatePointerActivationReceipts(
  receipts,
  {
    account = 'isolated-native-fixture',
    remote = 'fixture/codex-links',
    provider = 'codex',
    sessionId = /^p[0-9a-f]{12}$/,
  } = {},
) {
  if (!Array.isArray(receipts)) throw new TypeError('Pointer receipts must be an array')
  const expected = new Set(paths.flatMap((path) => themes.map((theme) => `${path}:${theme}`)))
  const histories = new Map()
  const first = receipts[0]
  const firstNative = first?.native
  for (const receipt of receipts) {
    const key = `${receipt?.path}:${receipt?.theme}`
    const native = receipt?.native
    const activation = receipt?.activations
    if (!expected.has(key) || histories.has(key)) throw new Error('Unexpected pointer receipt')
    if (
      (firstNative &&
        ['pid', 'ppid', 'pgid', 'start', 'command'].some(
          (field) => native?.[field] !== firstNative[field],
        )) ||
      receipt.action !== 'terminal-pointer-activation' ||
      receipt.status !== 'pass' ||
      !validNative(native) ||
      typeof receipt.terminalId !== 'string' ||
      !receipt.terminalId.trim() ||
      (provider === 'codex' && !validFixtureTerminalId(receipt.terminalId)) ||
      receipt.terminalId !== first.terminalId ||
      receipt.sessionId !== first.sessionId ||
      receipt.account !== account ||
      receipt.remote !== remote ||
      receipt.provider !== provider ||
      ((provider === 'pi' || receipt.launchedFor !== undefined) &&
        receipt.launchedFor !== receipt.sessionId) ||
      (sessionId instanceof RegExp
        ? !sessionId.test(receipt.sessionId)
        : receipt.sessionId !== sessionId) ||
      !Array.isArray(activation) ||
      activation.length !== 2 ||
      activation.some((item, index) => {
        const cmd = index === 1
        return (
          item.modifier !== (cmd ? 'meta' : 'none') ||
          item.trusted !== true ||
          item.metaKey !== cmd ||
          item.ctrlKey !== false ||
          item.shiftKey !== false ||
          item.altKey !== false ||
          item.button !== 0 ||
          item.terminalId !== receipt.terminalId ||
          !item.bounds ||
          !['left', 'top', 'right', 'bottom'].every(
            (field) =>
              Number.isFinite(item.bounds[field]) &&
              item.bounds[field] === activation[0].bounds[field],
          ) ||
          item.bounds.left < 0 ||
          item.bounds.top < 0 ||
          item.bounds.right <= item.bounds.left ||
          item.bounds.bottom <= item.bounds.top ||
          !item.target ||
          !Number.isFinite(item.target.x) ||
          !Number.isFinite(item.target.y) ||
          item.target.x !== activation[0].target.x ||
          item.target.y !== activation[0].target.y ||
          item.target.x < item.bounds.left ||
          item.target.x >= item.bounds.right ||
          item.target.y < item.bounds.top ||
          item.target.y >= item.bounds.bottom ||
          !validTargetToken(item.target.token) ||
          Math.abs(item.x - item.target.x) > 1 ||
          Math.abs(item.y - item.target.y) > 1 ||
          !Array.isArray(item.observations) ||
          item.observations.length !== 1 ||
          [
            'trusted',
            'button',
            'metaKey',
            'ctrlKey',
            'shiftKey',
            'altKey',
            'x',
            'y',
            'terminalId',
          ].some((field) => item.observations[0]?.[field] !== item[field]) ||
          !item.displayedBefore ||
          !item.displayedAfter ||
          ['path', 'theme', 'account', 'remote', 'provider', 'sessionId', 'terminalId'].some(
            (field) =>
              item.displayedBefore[field] !== receipt[field] ||
              item.displayedAfter[field] !== receipt[field],
          ) ||
          item.displayedBefore.launchedFor !== receipt.sessionId ||
          item.displayedAfter.launchedFor !== receipt.sessionId ||
          !Number.isFinite(item.x) ||
          item.x < item.bounds?.left ||
          item.x >= item.bounds?.right ||
          !Number.isFinite(item.y) ||
          item.y < item.bounds?.top ||
          item.y >= item.bounds?.bottom ||
          item.callbackCount !== (cmd ? 1 : 0) ||
          !Array.isArray(item.opened) ||
          (cmd ? item.opened.length !== 1 || item.opened[0] !== url : item.opened.length !== 0) ||
          !Array.isArray(item.writesBefore) ||
          !Array.isArray(item.writes) ||
          item.writesBefore.some(
            (write) =>
              !write ||
              write.id !== receipt.terminalId ||
              (write.sessionId !== undefined && write.sessionId !== receipt.sessionId) ||
              (write.remote !== undefined && write.remote !== receipt.remote) ||
              typeof write.data !== 'string' ||
              (provider === 'codex' && write.data.length > 65536),
          ) ||
          JSON.stringify(item.writes) !== JSON.stringify(item.writesBefore) ||
          (cmd && !isDeepStrictEqual(item.writesBefore, activation[0].writes)) ||
          !item.nativeBefore ||
          !item.nativeAfter ||
          ['pid', 'ppid', 'pgid', 'start', 'command', 'alive'].some(
            (field) =>
              item.nativeBefore[field] !== native[field] ||
              item.nativeAfter[field] !== native[field],
          )
        )
      })
    )
      throw new Error(`Incomplete pointer activation evidence for ${key}`)
    histories.set(key, activation[1].writes)
  }
  if (histories.size !== expected.size) throw new Error('Missing pointer receipt')
  let previous = []
  for (const key of expected) {
    const writes = histories.get(key)
    if (!isDeepStrictEqual(writes.slice(0, previous.length), previous))
      throw new Error(`Inconsistent pointer input history for ${key}`)
    previous = writes
  }
  return receipts
}
