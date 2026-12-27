import { constants } from 'node:os'
import { isAbsolute, resolve } from 'node:path'

const { SIGSTOP, SIGTSTP, SIGTTIN, SIGTTOU, SIGCONT } = constants.signals
const maxExitSignal = process.platform === 'darwin' ? 31 : 64
const jobControlSignals = new Set([SIGSTOP, SIGTSTP, SIGTTIN, SIGTTOU, SIGCONT])

const configSlugs = {
  alpha: 'holi-production-alpha-1741b2e0',
  beta: 'holi-production-beta-169a8e9c',
}

const readinessQueries = ['\u001b[?u', '\u001b[c', '\u001b[>0q']
const readinessAckBytes = Buffer.byteLength('\u001b[>4;2m')

const nativeInputs = [
  { action: 'terminal-readiness', bytes: [27, 91, 63, 48, 117] },
  { action: 'terminal-readiness', bytes: [27, 91, 63, 49, 59, 50, 99] },
  {
    action: 'terminal-readiness',
    bytes: [
      27, 80, 62, 124, 104, 111, 108, 105, 45, 102, 105, 120, 116, 117, 114, 101, 40, 49, 41, 27,
      92,
    ],
  },
  { action: 'select-native-workspace-consent', bytes: [27, 91, 66] },
  { action: 'confirm-native-workspace-consent', bytes: [13] },
  { action: 'select-native-api-key-consent', bytes: [27, 91, 65] },
  { action: 'confirm-native-api-key-consent', bytes: [13] },
]

function validOwnedPtyReceipt(ownership, pausedPid) {
  if (
    ownership?.drained !== true ||
    Object.hasOwn(ownership, 'failure') ||
    Object.hasOwn(ownership, 'cleanupError') ||
    (Object.hasOwn(ownership, 'started') && ownership.started !== true)
  )
    return false
  const pids = [ownership.supervisorPid, ownership.anchorPid, ownership.nativePid]
  if (
    !pids.every((pid) => Number.isInteger(pid) && pid > 1 && pid <= 0x7fffffff) ||
    new Set([...pids, pausedPid]).size !== 4
  )
    return false
  return validNativeExit(ownership.nativeExit)
}

export function validNativeExit(exit) {
  const { code, signal } = exit ?? {}
  return code === null
    ? Number.isInteger(signal) &&
        signal > 0 &&
        signal <= maxExitSignal &&
        !jobControlSignals.has(signal)
    : signal === null && Number.isInteger(code) && code >= 0 && code <= 255
}

export function hasWorkspaceAndKeyConsent(consent) {
  return (
    consent?.selected === 'Yes, I trust this folder' &&
    consent.confirmed === true &&
    consent.apiKeyApproved === true &&
    consent.apiKeyPromptObserved === true &&
    consent.progressedBeyondApiKeyConsent === true
  )
}

export function hasClaudeSetupInputs(inputs, consentOutputBytes) {
  if (!Array.isArray(inputs) || inputs.length !== nativeInputs.length) return false
  let previousOffset = 0
  let queryBytes = 0
  for (let index = 0; index < nativeInputs.length; index += 1) {
    const input = inputs[index]
    const expected = nativeInputs[index]
    if (index < readinessQueries.length) queryBytes += Buffer.byteLength(readinessQueries[index])
    if (
      input?.action !== expected.action ||
      input.delivery !== 'delivered' ||
      !Array.isArray(input.bytes) ||
      input.bytes.length !== expected.bytes.length ||
      input.bytes.some((byte, byteIndex) => byte !== expected.bytes[byteIndex]) ||
      !Number.isSafeInteger(input.outputOffset) ||
      input.outputOffset < queryBytes ||
      input.outputOffset >= consentOutputBytes ||
      input.outputOffset < previousOffset ||
      (index === 3 &&
        input.outputOffset < Math.max(queryBytes, inputs[0].outputOffset) + readinessAckBytes) ||
      (index > 3 && input.outputOffset === previousOffset)
    )
      return false
    previousOffset = input.outputOffset
  }
  return true
}

function hasNativeConsentEvidence(item) {
  if (
    !hasWorkspaceAndKeyConsent(item.consent) ||
    !Array.isArray(item.decisions) ||
    item.decisions.length !== 1 ||
    item.decisions[0]?.kind !== 'native-api-key-consent' ||
    item.decisions[0]?.approved !== true ||
    !Number.isSafeInteger(item.consentOutputBytes) ||
    item.consentOutputBytes > 262144 ||
    !hasClaudeSetupInputs(item.inputs, item.consentOutputBytes)
  )
    return false
  return true
}

export function assertProductionClaudeSetupRequest(request) {
  const runtime = request?.runtime
  if (
    typeof runtime !== 'string' ||
    runtime.includes('\0') ||
    !runtime.isWellFormed() ||
    !isAbsolute(runtime) ||
    runtime !== resolve(runtime) ||
    request.profile !== resolve(runtime, 'claude-consent-home') ||
    request.userData !== resolve(runtime, process.platform === 'linux' ? 'f' : 'fixture', 'profile')
  )
    throw new Error('Invalid Claude consent workspace profile')
  for (const label of ['alpha', 'beta']) {
    const vault = request[label]
    const remote = 'holi-production/' + label
    if (
      vault?.remote !== remote ||
      vault.clone !== resolve(request.userData, '..', 'vaults', remote)
    )
      throw new Error('Invalid Claude consent workspace for ' + label)
  }
  if (!Number.isInteger(request.port) || request.port < 1 || request.port > 65535)
    throw new Error('Invalid Claude consent port')
}

export function validateProductionClaudeSetupReceipt(setup, request, pausedPid) {
  if (
    setup?.error != null ||
    setup?.status !== 0 ||
    typeof setup.stdout !== 'string' ||
    Buffer.byteLength(setup.stdout) > 32768
  )
    throw new Error(
      `Claude native consent setup failed: ${setup?.error ?? setup?.status}: ${setup?.stderr ?? ''}`,
    )
  const line = setup.stdout.replace(/\r?\n$/u, '')
  if (/[\r\n]/u.test(line))
    throw new Error('Claude native consent setup returned an invalid receipt')
  let consent
  try {
    consent = JSON.parse(line)
  } catch {
    throw new Error('Claude native consent setup returned an invalid receipt')
  }
  assertProductionClaudeSetupRequest(request)
  if (
    !Number.isInteger(pausedPid) ||
    pausedPid <= 1 ||
    pausedPid > 0x7fffffff ||
    setup.policy !== pausedPid ||
    consent?.endpoint !== `http://127.0.0.1:${request.port}` ||
    Object.hasOwn(consent, 'error') ||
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
        Object.hasOwn(item, 'error') ||
        item.remote !== vault.remote ||
        item.configDir !== resolve(request.userData, 'agent-config', configSlugs[label]) ||
        item.clone !== vault.clone ||
        !validOwnedPtyReceipt(item.ownership, pausedPid) ||
        !hasNativeConsentEvidence(item)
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
