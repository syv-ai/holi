const paths = ['surface', 'agents']
const themes = ['light', 'dark']
const stages = ['initial-a', 'rejected-b', 'rejected-restored-a', 'fresh-activation']
const accounts = [
  'isolated-native-fixture',
  'other',
  'isolated-native-fixture',
  'isolated-native-fixture',
]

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
        return (
          stage.stage !== stages[index] ||
          stage.account !== accounts[index] ||
          stage.sessionId !== 'native-pi-hint-session' ||
          stage.terminalId !== 'native-pi-hint-terminal' ||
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
          native.pid !== first.native?.pid ||
          native.ppid !== first.native?.ppid ||
          native?.pgid !== first.native?.pgid ||
          native?.start !== first.native?.start ||
          native?.command !== first.native?.command ||
          native?.alive !== true ||
          !Array.isArray(stage.opened) ||
          !Array.isArray(stage.writes) ||
          (index < 3 && stage.opened.length !== 0) ||
          (index === 3 &&
            (stage.opened.length !== 1 || stage.opened[0] !== 'https://example.invalid/fixture')) ||
          !Array.isArray(stage.writesBefore) ||
          stage.writesBefore.some((write) => typeof write !== 'string') ||
          stage.writes.length !== stage.writesBefore.length ||
          stage.writes.some((write, writeIndex) => write !== stage.writesBefore[writeIndex])
        )
      })
    )
      throw new Error(`Incomplete account transition evidence for ${key}`)
    seen.add(key)
  }
  if (seen.size !== expected.size) throw new Error('Missing account transition receipt')
  return receipts
}
