const paths = ['surface', 'agents']
const themes = ['light', 'dark']
const stages = ['initial-a', 'rejected-b', 'rejected-restored-a', 'fresh-activation']
const accounts = [
  'isolated-native-fixture',
  'other',
  'isolated-native-fixture',
  'isolated-native-fixture',
]
const url = 'https://example.invalid/fixture'

export function validatePointerActivationReceipts(receipts) {
  if (!Array.isArray(receipts)) throw new TypeError('Pointer receipts must be an array')
  const expected = new Set(paths.flatMap((path) => themes.map((theme) => `${path}:${theme}`)))
  const seen = new Set()
  let firstNative
  for (const receipt of receipts) {
    const key = `${receipt?.path}:${receipt?.theme}`
    const native = receipt?.native
    const activation = receipt?.activations
    const sameProcess =
      native &&
      Number.isSafeInteger(native.pid) &&
      native.pid > 1 &&
      Number.isSafeInteger(native.ppid) &&
      native.ppid >= 1 &&
      Number.isSafeInteger(native.pgid) &&
      native.pgid >= 1 &&
      typeof native.start === 'string' &&
      native.start.trim() &&
      typeof native.command === 'string' &&
      native.command.trim() &&
      native.alive === true
    if (!expected.has(key) || seen.has(key)) throw new Error('Unexpected pointer receipt')
    if (
      (firstNative &&
        ['pid', 'ppid', 'pgid', 'start', 'command'].some(
          (field) => native?.[field] !== firstNative[field],
        )) ||
      receipt.action !== 'terminal-pointer-activation' ||
      receipt.status !== 'pass' ||
      !sameProcess ||
      !receipt.terminalId ||
      receipt.account !== 'isolated-native-fixture' ||
      receipt.remote !== 'fixture/codex-links' ||
      receipt.provider !== 'codex' ||
      receipt.sessionId !== 'p0123456789ab' ||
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
          !['left', 'top', 'right', 'bottom'].every((field) =>
            Number.isFinite(item.bounds[field]),
          ) ||
          item.bounds.left < 0 ||
          item.bounds.top < 0 ||
          item.bounds.right <= item.bounds.left ||
          item.bounds.bottom <= item.bounds.top ||
          !item.target ||
          !Number.isFinite(item.target.x) ||
          !Number.isFinite(item.target.y) ||
          typeof item.target.token !== 'string' ||
          !item.target.token ||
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
            (write) => !write || typeof write.id !== 'string' || typeof write.data !== 'string',
          ) ||
          JSON.stringify(item.writes) !== JSON.stringify(item.writesBefore) ||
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
    firstNative ??= native
    seen.add(key)
  }
  if (seen.size !== expected.size) throw new Error('Missing pointer receipt')
  return receipts
}

export function validateAccountTransitionReceipts(receipts) {
  if (!Array.isArray(receipts)) throw new TypeError('Transition receipts must be an array')
  const expected = new Set(paths.flatMap((path) => themes.map((theme) => `${path}:${theme}`)))
  const seen = new Set()
  for (const receipt of receipts) {
    const key = `${receipt?.path}:${receipt?.theme}`
    if (!expected.has(key) || seen.has(key))
      throw new Error('Unexpected or duplicate transition receipt')
    const first = receipt.stages?.[0]
    if (
      receipt.action !== 'account-a-b-a-fresh-activation' ||
      receipt.status !== 'pass' ||
      !Array.isArray(receipt.stages) ||
      receipt.stages.length !== stages.length ||
      receipt.stages.some((stage, index) => {
        const native = stage.native
        const sameProcess =
          first?.native &&
          ['pid', 'ppid', 'pgid', 'start', 'command'].every(
            (field) => native?.[field] === first.native[field],
          )
        return (
          stage.stage !== stages[index] ||
          stage.account !== accounts[index] ||
          stage.renderedAccount !== accounts[index] ||
          stage.sessionId !== 'p0123456789ab' ||
          !stage.terminalId ||
          stage.terminalId !== first?.terminalId ||
          !Number.isSafeInteger(native?.pid) ||
          native.pid <= 1 ||
          !Number.isSafeInteger(native?.ppid) ||
          native.ppid < 1 ||
          !Number.isSafeInteger(native?.pgid) ||
          native.pgid < 1 ||
          typeof native?.start !== 'string' ||
          !native.start.trim() ||
          typeof native?.command !== 'string' ||
          !native.command.trim() ||
          native?.alive !== true ||
          !sameProcess ||
          !Array.isArray(stage.opened) ||
          !Array.isArray(stage.writes) ||
          (index < 3 && stage.opened.length !== 0) ||
          (index === 3 && (stage.opened.length !== 1 || stage.opened[0] !== url)) ||
          !Array.isArray(stage.writesBefore) ||
          stage.writesBefore.some(
            (write) => !write || typeof write.id !== 'string' || typeof write.data !== 'string',
          ) ||
          stage.writes.length !== stage.writesBefore.length ||
          stage.writes.some(
            (write, writeIndex) =>
              JSON.stringify(write) !== JSON.stringify(stage.writesBefore[writeIndex]),
          )
        )
      })
    )
      throw new Error(`Incomplete account transition evidence for ${key}`)
    seen.add(key)
  }
  if (seen.size !== expected.size) throw new Error('Missing account transition receipt')
  return receipts
}
