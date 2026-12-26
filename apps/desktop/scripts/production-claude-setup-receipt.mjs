import { resolve } from 'node:path'

export function validateProductionClaudeSetupReceipt(setup, request, pausedPid) {
  if (
    setup?.error ||
    setup?.status !== 0 ||
    typeof setup.stdout !== 'string' ||
    setup.stdout.length > 32768
  )
    throw new Error(
      `Claude native consent setup failed: ${setup?.error ?? setup?.status}: ${setup?.stderr ?? ''}`,
    )
  const lines = setup.stdout.trim().split(/\r?\n/u)
  if (lines.length !== 1) throw new Error('Claude native consent setup returned an invalid receipt')
  let consent
  try {
    consent = JSON.parse(lines[0])
  } catch {
    throw new Error('Claude native consent setup returned an invalid receipt')
  }
  if (
    !Number.isInteger(pausedPid) ||
    pausedPid <= 1 ||
    pausedPid > 0x7fffffff ||
    setup.policy !== pausedPid ||
    !Number.isInteger(request.port) ||
    request.port < 1 ||
    request.port > 65535 ||
    consent?.endpoint !== `http://127.0.0.1:${request.port}` ||
    consent.outcome !== 'complete' ||
    consent.consentTraffic !== 'none' ||
    consent.consentRequestCount !== 0 ||
    !Array.isArray(consent.receipts) ||
    consent.receipts.length !== 2 ||
    ['alpha', 'beta'].some((label) => {
      const vault = request[label]
      const matches = consent.receipts.filter((item) => item?.label === label)
      if (matches.length !== 1) return true
      const [item] = matches
      return (
        item.remote !== vault.remote ||
        item.clone !== resolve(vault.clone) ||
        item.ownership?.drained !== true ||
        item.consent?.confirmed !== true ||
        item.consent?.apiKeyApproved !== true ||
        !Array.isArray(item.decisions) ||
        !item.decisions.some(
          (decision) => decision?.kind === 'native-api-key-consent' && decision.approved === true,
        )
      )
    })
  )
    throw new Error('Claude native consent setup receipt was not valid')
  return {
    outcome: consent.outcome,
    consentTraffic: consent.consentTraffic,
    consentRequestCount: consent.consentRequestCount,
    receipts: consent.receipts,
  }
}
