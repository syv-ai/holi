const paths = ['surface', 'agents']
const themes = ['light', 'dark']
const expectedObservations = [
  'hint-retained-at-a',
  'b-rendered-before-rejection',
  'a-rendered-before-rejection',
  'fresh-hint-activated',
]

export function validateAccountTransitionReceipts(receipts) {
  if (!Array.isArray(receipts)) throw new TypeError('Transition receipts must be an array')
  const expected = new Set(paths.flatMap((path) => themes.map((theme) => `${path}:${theme}`)))
  const seen = new Set()
  for (const receipt of receipts) {
    const key = `${receipt?.path}:${receipt?.theme}`
    if (!expected.has(key) || seen.has(key))
      throw new Error('Unexpected or duplicate transition receipt')
    if (
      receipt.action !== 'account-a-b-a-fresh-activation' ||
      receipt.status !== 'pass' ||
      receipt.ownership?.sessionId !== 'native-pi-hint-session' ||
      receipt.ownership?.terminalId !== 'native-pi-hint-terminal' ||
      !Number.isSafeInteger(receipt.ownership?.nativePid) ||
      receipt.ownership.nativePid <= 1 ||
      JSON.stringify(receipt.observations) !== JSON.stringify(expectedObservations) ||
      JSON.stringify(receipt.opened) !== JSON.stringify(['https://example.invalid/fixture']) ||
      receipt.ptyWritesUnchanged !== true
    )
      throw new Error(`Incomplete account transition evidence for ${key}`)
    seen.add(key)
  }
  if (seen.size !== expected.size) throw new Error('Missing account transition receipt')
  return receipts
}
