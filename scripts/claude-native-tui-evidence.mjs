import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { maximumModelRequestBytes, maximumModelRequests } from './claude-native-model.mjs'
import { isNativeHookEvent, isNativeSessionId } from './claude-native-session-ownership.mjs'

const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
const stages = ['settled-a', 'owned-b', 'resumed-a']
const maximumBytes = 262144
const launchArgs = {
  version: ['--version'],
  help: ['--help'],
  'agents-help': ['agents', '--help'],
  tui: [],
}
const positive = (value) => Number.isSafeInteger(value) && value > 0
const nonempty = (value) =>
  typeof value === 'string' && value.length <= 4096 && value.trim().length > 0
const hash = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const checkpointStages = [
  { stage: 'initial-session', generation: 0 },
  { stage: 'new-session', generation: 2 },
  { stage: 'resumed-session', generation: 3 },
]

function validProvenance(provenance) {
  return (
    provenance?.version === '2.1.319' &&
    provenance.observedVersion === '2.1.319 (Claude Code)' &&
    typeof provenance.package === 'string' &&
    /^@anthropic-ai\/claude-code-darwin-(arm64|x64)$/.test(provenance.package) &&
    hash(provenance.packageManifestSha256) &&
    hash(provenance.binarySha256) &&
    provenance.expectedRegistry === 'https://registry.npmjs.org/' &&
    nonempty(provenance.origin)
  )
}

function validCheckpoint(checkpoint, expected) {
  return (
    checkpoint &&
    checkpoint.stage === expected.stage &&
    checkpoint.generation === expected.generation &&
    isNativeSessionId(checkpoint.sessionId) &&
    nonempty(checkpoint.terminal) &&
    checkpoint.terminal !== '??' &&
    !/[\s\0]/.test(checkpoint.terminal) &&
    validPid(checkpoint.processId) &&
    positive(checkpoint.outputEpoch) &&
    checkpoint.outputEpoch <= maximumBytes
  )
}

const validPid = (pid) => Number.isInteger(pid) && pid > 1 && pid <= 0x7fffffff

function validHookPayload(observation) {
  const { raw, native } = observation
  if (!Object.hasOwn(observation, 'native')) return !Object.hasOwn(observation, 'raw')
  if (!native || typeof native !== 'object' || Array.isArray(native)) return false
  if (Object.hasOwn(native, 'hook_event_name') && !isNativeHookEvent(native.hook_event_name))
    return false
  if (Object.hasOwn(native, 'session_id') && !isNativeSessionId(native.session_id)) return false
  if (!Object.hasOwn(observation, 'raw')) return true
  if (typeof raw !== 'string' || Buffer.byteLength(raw) > 65536) return false
  try {
    return isDeepStrictEqual(JSON.parse(raw), native)
  } catch {
    return false
  }
}

function processIdentity(identity, pid) {
  if (!nonempty(identity)) return null
  if (/[\r\n\u2028\u2029\0]/.test(identity)) return null
  const [id, parent, group, tty, ...tail] = identity.trimEnd().split(/[ \t]+/)
  const row = tail.join(' ')
  const clock = / (?:\d{2}[:.]\d{2}[:.]\d{2}|\d{2}시 \d{2}분 \d{2}초)(?= |$)/.exec(row)
  if (!clock) return null
  const [hour, minute, second] = clock[0].match(/\d+/g).map(Number)
  if (hour > 23 || minute > 59 || second > 60) return null
  const afterClock = row.slice(clock.index + clock[0].length).trimStart()
  const command = afterClock.replace(/^(?:\d{4}|\([^)]+\))(?: |$)/, '')
  if (
    !validPid(pid) ||
    id !== String(pid) ||
    parent === id ||
    ![parent, group].every((field) => /^[1-9]\d*$/.test(field) && validPid(Number(field))) ||
    !/^(?:\?\?|console|tty\S+)$/.test(tty) ||
    tail.length < 5 ||
    !nonempty(command)
  )
    return null
  return { identity, parent: Number(parent), group: Number(group), tty }
}

function validAncestry(ancestry, hook, tui, terminal) {
  if (
    !Array.isArray(ancestry) ||
    ancestry.length < 2 ||
    ancestry.length > 8 ||
    ancestry[0] !== hook.identity
  )
    return false
  const seen = new Set([hook.pid, tui.supervisorPid, tui.anchorPid])
  let pid = hook.parent
  for (let i = 1; i < ancestry.length; i++) {
    if (seen.has(pid)) return false
    seen.add(pid)
    const row = processIdentity(ancestry[i], pid)
    if (!row) return false
    if (pid === tui.nativePid)
      return (
        i === ancestry.length - 1 &&
        row.parent === tui.anchorPid &&
        row.group === tui.anchorPid &&
        row.tty === terminal
      )
    pid = row.parent
  }
  return false
}

function validHookCleanup(hooks, nativeEvidence, outputBytes, tui, checkpoints) {
  const { terminal } = checkpoints[0]
  const ownerPid = tui.nativePid
  if (!Array.isArray(hooks) || hooks.length === 0 || hooks.length > 32) return false
  const byPid = new Map()
  for (const hook of hooks) {
    if (hook?.drained !== true || Object.hasOwn(hook, 'failure') || byPid.has(hook.pid))
      return false
    const row = processIdentity(hook.identity, hook.pid)
    if (!row || row.parent === tui.supervisorPid || row.parent === tui.anchorPid) return false
    byPid.set(hook.pid, { pid: hook.pid, ...row })
  }
  if (!Object.hasOwn(nativeEvidence ?? {}, 'hooks')) return true
  const observations = nativeEvidence.hooks
  if (!Array.isArray(observations) || observations.length > 32) return false
  const observed = new Set()
  let vault
  let ownerIdentity
  let previousGeneration = 0
  let previousEpoch = 0
  for (const observation of observations) {
    const hook = byPid.get(observation?.hookPid)
    if (!hook) return false
    if (Object.hasOwn(observation, 'hookParentPid') && observation.hookParentPid !== hook.parent)
      return false
    if (
      Object.hasOwn(observation, 'claudePid') &&
      observation.claudePid !== ownerPid &&
      observation.claudePid !== String(ownerPid)
    )
      return false
    if (!validHookPayload(observation)) return false
    if (Object.hasOwn(observation.native ?? {}, 'cwd')) {
      const { cwd } = observation.native
      if (typeof cwd !== 'string' || !cwd.startsWith('/') || cwd.includes('\0')) return false
      vault ??= cwd
      if (cwd !== vault) return false
    }
    if (Object.hasOwn(observation, 'ancestry')) {
      const { ancestry } = observation
      if (!validAncestry(ancestry, hook, tui, terminal)) return false
      ownerIdentity ??= ancestry.at(-1)
      if (ancestry.at(-1) !== ownerIdentity) return false
    }
    observed.add(observation.hookPid)
    if (Object.hasOwn(observation, 'generation')) {
      const { generation } = observation
      if (
        !Number.isSafeInteger(generation) ||
        generation < previousGeneration ||
        generation > checkpointStages.at(-1).generation
      )
        return false
      previousGeneration = generation
    }
    if (!Object.hasOwn(observation, 'outputEpoch')) continue
    const { outputEpoch } = observation
    if (
      !Number.isSafeInteger(outputEpoch) ||
      outputEpoch < previousEpoch ||
      outputEpoch > outputBytes
    )
      return false
    if (Object.hasOwn(observation, 'generation')) {
      for (const checkpoint of checkpoints) {
        if (observation.generation < checkpoint.generation && outputEpoch > checkpoint.outputEpoch)
          return false
        if (observation.generation > checkpoint.generation && outputEpoch < checkpoint.outputEpoch)
          return false
      }
    }
    previousEpoch = outputEpoch
  }
  if (observed.size !== byPid.size) return false
  return checkpoints.every((checkpoint) =>
    observations.some(
      ({ native, generation, outputEpoch }) =>
        (native?.hook_event_name === undefined || native.hook_event_name === 'SessionStart') &&
        (native?.session_id === undefined || native.session_id === checkpoint.sessionId) &&
        (generation === undefined || generation === checkpoint.generation) &&
        (outputEpoch === undefined || outputEpoch <= checkpoint.outputEpoch),
    ),
  )
}

const darwinJobControlSignals = new Set([17, 18, 19, 21, 22])

function validNativeExit({ label, nativeExit: exit }) {
  if (!exit) return false
  const { code, signal } = exit
  if (label === 'containment' || label === 'version') return code === 0 && signal === null
  return code === null
    ? positive(signal) && signal <= 31 && !darwinJobControlSignals.has(signal)
    : signal === null && Number.isInteger(code) && code >= 0 && code <= 255
}

const listingArgs = ['agents', '--json', '--all']

function validCommands(commands, byLabel, listings) {
  if (!Array.isArray(commands) || commands.length !== listings.length + 3) return false
  const matches = (entry, process, args) =>
    typeof entry?.output === 'string' &&
    isDeepStrictEqual(entry.args, args) &&
    isDeepStrictEqual(entry.exit, process.nativeExit)
  if (
    !matches(commands[0], byLabel.get('help'), launchArgs.help) ||
    !matches(commands[1], byLabel.get('agents-help'), launchArgs['agents-help']) ||
    !commands[1].output.includes('--json') ||
    !commands[1].output.includes('interactive')
  )
    return false
  return listings.some((attempt, index) => {
    if (attempt.nativeExit?.code !== 0) return false
    const remaining = listings.slice(index + 1)
    if (remaining.filter((p) => p.nativeExit?.code === 0).length < 2) return false
    const order = listings.toSpliced(index + 1, 0, byLabel.get('listing-initial'))
    return order.every((process, i) => matches(commands[i + 2], process, listingArgs))
  })
}

function completeProcessCoverage(processes, nativeEvidence) {
  const required = new Set([
    'containment',
    'version',
    'help',
    'tui',
    'agents-help',
    'listing-initial',
  ])
  const listings = processes.length - required.size
  if (listings < checkpointStages.length || listings > 12) return false
  const byLabel = new Map(Array.from(processes, (process) => [process?.label, process]))
  for (const label of required) {
    if (!byLabel.has(label)) return false
  }
  const attempts = []
  for (let i = 1; i <= listings; i++) {
    const listing = byLabel.get('listing-' + i)
    if (!listing) return false
    attempts.push(listing)
  }
  return (
    attempts.at(-1).nativeExit?.code === 0 &&
    attempts.filter((p) => p.nativeExit?.code === 0).length >= checkpointStages.length &&
    (!Object.hasOwn(nativeEvidence ?? {}, 'commands') ||
      validCommands(nativeEvidence.commands, byLabel, attempts))
  )
}

const processPids = ({ supervisorPid, anchorPid, nativePid }) => [
  supervisorPid,
  anchorPid,
  nativePid,
]

export function newestUser(request) {
  const messages = request?.body?.messages
  if (!Array.isArray(messages)) return null
  for (const entry of messages) {
    if (!['user', 'assistant', 'system'].includes(entry?.role)) return null
    if (typeof entry.content !== 'string' && !Array.isArray(entry.content)) return null
  }
  const message = messages.findLast((entry) => entry.role === 'user')
  if (!message) return null
  if (typeof message.content === 'string') return message.content
  let text = ''
  for (const part of message.content) {
    if (part?.type !== 'text' || typeof part.text !== 'string') return null
    if (/^<system-reminder>[\s\S]*<\/system-reminder>\s*$/.test(part.text)) continue
    if (/^\[Request interrupted by user\]\n?$/.test(part.text)) continue
    text += part.text
  }
  return text
}

const secondSessionPrompt = 'f second native session'

function validRequestLedger(fixture, firstPrompt, recovery) {
  if (!Object.hasOwn(fixture, 'requests')) return true
  if (!Array.isArray(fixture.requests) || fixture.requests.length > maximumModelRequests)
    return false
  const messages = []
  let requestBytes = 0
  for (const request of fixture.requests) {
    if (!request || typeof request !== 'object' || Array.isArray(request)) return false
    if (Object.hasOwn(request, 'body')) {
      try {
        requestBytes += Buffer.byteLength(JSON.stringify(request.body))
      } catch {
        return false
      }
      if (requestBytes > maximumModelRequestBytes) return false
    }
    if (
      Object.hasOwn(request.body ?? {}, 'messages') ||
      (typeof request.url === 'string' && request.url.split('?', 1)[0] === '/v1/messages')
    )
      messages.push(request)
  }
  return (
    messages.length === 3 &&
    messages.every(
      (request) =>
        (!Object.hasOwn(request, 'malformed') || request.malformed === false) &&
        (!Object.hasOwn(request, 'status') || request.status === 200) &&
        (!Object.hasOwn(request.body ?? {}, 'model') ||
          (typeof request.body.model === 'string' && request.body.model.length > 0)) &&
        (!Object.hasOwn(request, 'method') || request.method === 'POST') &&
        (!Object.hasOwn(request, 'url') ||
          (typeof request.url === 'string' &&
            /^\/v1\/messages(?:\?[^#\s\p{Cc}]*)?$/u.test(request.url))),
    ) &&
    newestUser(messages[0]) === firstPrompt.text &&
    newestUser(messages[1]) === recovery.text &&
    newestUser(messages[2]) === secondSessionPrompt
  )
}

const readinessReplies = ['\x1b[?0u', '\x1b[?1;2c', '\x1bP>|holi-fixture(1)\x1b\\', '\x1b[I'].map(
  (reply) => [...Buffer.from(reply)],
)

const consentInputs = [
  { action: 'select-native-workspace-consent', bytes: [27, 91, 66] },
  { action: 'confirm-native-workspace-consent', bytes: [13] },
  { action: 'select-native-api-key-consent', bytes: [27, 91, 65] },
  { action: 'confirm-native-api-key-consent', bytes: [13] },
]

const helpInputs = [
  { action: 'discover-native-commands', bytes: [...Buffer.from('/help')] },
  { action: 'submit-native-help', bytes: [13] },
  { action: 'help-commands-tab', bytes: [27, 91, 67] },
  { action: 'help-commands-tab', bytes: [27, 91, 67] },
  { action: 'help-built-in-commands-tab', bytes: [27, 91, 68] },
  { action: 'close-native-help', bytes: [27] },
]

const requiredInputs = [
  ['type-held-open-prompt', 'f held-open cancellation'],
  ['submit-held-open-prompt', '\r'],
  ['cancel-held-open-response', '\x1b'],
  ['type-disposable-draft', 'DISPOSABLE_DRAFT_MUST_BE_CLEARED'],
  ['clear-disposable-draft', '\x03'],
  ['type-recovery-prompt', 'native recovery'],
  ['move-to-recovery-start', '\x01'],
  ['prefix-recovery-prompt', 'f '],
  ['submit-recovery-prompt', '\r'],
].map(([action, text]) => ({ action, bytes: [...Buffer.from(text)] }))

function validInputs(fixture, firstPrompt, cancellation, recovery) {
  if (!Object.hasOwn(fixture, 'inputs')) return true
  const { inputs, output } = fixture
  if (!Array.isArray(inputs)) return false
  const [first, second, resumed] = fixture.ownership.checkpoints
  let consentIndex = 0
  let helpIndex = 0
  let promptTyped = false
  let resumeTyped = false
  let pendingSubmit
  let clearAllowed = true
  let awaitingClearSubmit = false
  let previousOffset = 0
  let index = 0
  for (const input of inputs) {
    if (
      !nonempty(input?.action) ||
      input.delivery !== 'delivered' ||
      !Number.isSafeInteger(input.outputOffset) ||
      input.outputOffset < previousOffset ||
      input.outputOffset > output.bytes ||
      !Array.isArray(input.bytes) ||
      !input.bytes.length ||
      input.bytes.length > maximumBytes
    )
      return false
    for (const byte of input.bytes)
      if (!Number.isInteger(byte) || byte < 0 || byte > 255) return false
    if (input.action === 'submit-native-help' && previousOffset < first.outputEpoch) return false
    previousOffset = input.outputOffset
    if (
      input.action === 'terminal-readiness' &&
      !readinessReplies.some((reply) => isDeepStrictEqual(reply, input.bytes))
    )
      return false
    if (consentInputs.some(({ action }) => action === input.action)) {
      const expected = consentInputs[consentIndex++]
      if (
        index !== 0 ||
        expected?.action !== input.action ||
        !isDeepStrictEqual(input.bytes, expected.bytes)
      )
        return false
      continue
    }
    if (
      consentIndex &&
      consentIndex < consentInputs.length &&
      input.action !== 'terminal-readiness'
    )
      return false
    if (helpInputs.some(({ action }) => action === input.action)) {
      const expected = helpInputs[helpIndex++]
      if (
        !clearAllowed ||
        index !== requiredInputs.length ||
        input.outputOffset > second.outputEpoch ||
        expected?.action !== input.action ||
        !isDeepStrictEqual(input.bytes, expected.bytes)
      )
        return false
      continue
    }
    if (helpIndex > 0 && helpIndex < helpInputs.length) {
      if (helpIndex !== 1) return false
      helpIndex = helpInputs.length
    }
    if (awaitingClearSubmit) {
      if (
        input.action !== 'submit-native-clear' ||
        input.outputOffset > second.outputEpoch ||
        !isDeepStrictEqual(input.bytes, [13])
      )
        return false
      awaitingClearSubmit = false
      continue
    }
    if (input.action === 'submit-native-clear') return false
    if (input.action === 'type-native-clear') {
      if (
        !clearAllowed ||
        index !== requiredInputs.length ||
        input.outputOffset < first.outputEpoch ||
        !isDeepStrictEqual(input.bytes, [...Buffer.from('/clear')])
      )
        return false
      awaitingClearSubmit = true
      clearAllowed = false
      continue
    }
    if (pendingSubmit) {
      if (
        input.action !== pendingSubmit ||
        input.outputOffset > resumed.outputEpoch ||
        !isDeepStrictEqual(input.bytes, [13])
      )
        return false
      pendingSubmit = undefined
      continue
    }
    const prompt = input.action === 'type-second-session-prompt'
    if (prompt || input.action === 'type-native-resume') {
      if (
        resumeTyped ||
        (prompt && promptTyped) ||
        index !== requiredInputs.length ||
        input.outputOffset < second.outputEpoch ||
        !isDeepStrictEqual(input.bytes, [
          ...Buffer.from(prompt ? secondSessionPrompt : '/resume ' + first.sessionId),
        ])
      )
        return false
      clearAllowed = false
      if (prompt) promptTyped = true
      else resumeTyped = true
      pendingSubmit = prompt ? 'submit-second-session-prompt' : 'submit-native-resume'
      continue
    }
    if (input.action === 'terminal-readiness') {
      if (index && index < requiredInputs.length) return false
      continue
    }
    const expected = requiredInputs[index++]
    if (expected?.action !== input.action || !isDeepStrictEqual(input.bytes, expected.bytes))
      return false
    if (input.action === 'submit-held-open-prompt' && input.outputOffset > firstPrompt.outputOffset)
      return false
    if (
      input.action === 'cancel-held-open-response' &&
      (input.outputOffset < firstPrompt.outputOffset ||
        input.outputOffset > cancellation.outputOffset)
    )
      return false
    if (input.action === 'type-disposable-draft' && input.outputOffset < cancellation.outputOffset)
      return false
    if (input.action === 'submit-recovery-prompt' && input.outputOffset > recovery.outputOffset)
      return false
  }
  return (
    (helpIndex <= 1 || helpIndex === helpInputs.length) &&
    !awaitingClearSubmit &&
    index === requiredInputs.length &&
    !pendingSubmit
  )
}

const screenStages = [
  'native-help',
  'native-commands',
  'native-built-in-commands',
  'second-native-session',
  'first-native-session-resumed',
]

function validScreens(screens) {
  if (!Array.isArray(screens) || screens.length !== screenStages.length) return false
  return screenStages.every((stage, index) => {
    const screen = screens[index]
    if (screen?.stage !== stage || !Array.isArray(screen.lines) || screen.lines.length !== 40)
      return false
    for (const line of screen.lines) if (typeof line !== 'string') return false
    return (
      stage !== 'native-built-in-commands' || screen.lines.some((line) => line.includes('/clear'))
    )
  })
}

function validFixture(fixture) {
  const { firstPrompt, cancellation, recovery } = fixture?.postConsent ?? {}
  const cleanup = fixture?.cleanup
  const checkpoints = fixture?.ownership?.checkpoints
  if (
    !validProvenance(fixture?.provenance) ||
    fixture.provenance.origin !==
      'unverified; installed manifests and hashes do not establish registry integrity' ||
    fixture.source?.dirty !== false ||
    typeof fixture.source?.commit !== 'string' ||
    !/^[a-f0-9]{40}$/.test(fixture.source.commit) ||
    fixture.source.commit === '0'.repeat(40) ||
    (Object.hasOwn(fixture, 'outcome') && fixture.outcome !== 'unverified') ||
    (Object.hasOwn(fixture.evidence ?? {}, 'outcome') &&
      fixture.evidence.outcome !== 'unverified') ||
    (Object.hasOwn(fixture, 'remaining') &&
      !isDeepStrictEqual(fixture.remaining, [
        'native link/control provenance and consumed integration',
      ])) ||
    fixture.nativeLaunched !== true ||
    fixture.workspaceConsent?.selected !== 'Yes, I trust this folder' ||
    fixture.workspaceConsent?.confirmed !== true ||
    fixture.workspaceConsent?.apiKeyPromptObserved !== true ||
    fixture.workspaceConsent?.apiKeyApproved !== true ||
    (Object.hasOwn(fixture, 'decisionNeeded') &&
      (fixture.decisionNeeded?.kind !== 'native-api-key-consent' ||
        fixture.decisionNeeded.approved !== true)) ||
    fixture.workspaceConsent?.progressedBeyondApiKeyConsent !== true ||
    fixture.postConsent?.outcome !== 'verified' ||
    fixture.postConsent.stage !== 'complete' ||
    firstPrompt?.text !== 'f held-open cancellation' ||
    firstPrompt.unfinished !== true ||
    cancellation?.closed !== true ||
    recovery?.text !== 'f native recovery' ||
    recovery.completed !== true ||
    !positive(firstPrompt.outputOffset) ||
    !positive(cancellation.outputOffset) ||
    !positive(recovery.outputOffset) ||
    (Object.hasOwn(fixture, 'nativeEvidence') && !validScreens(fixture.nativeEvidence?.screens)) ||
    fixture.navigation?.outcome !== 'verified' ||
    fixture.navigation.stage !== 'complete' ||
    (Object.hasOwn(fixture, 'nativeRequests') && fixture.nativeRequests !== 3) ||
    fixture.containment?.local !== true ||
    !['EPERM', 'EACCES'].includes(fixture.containment?.denied) ||
    cleanup?.runtimeRemoved !== true ||
    cleanup.serverClosed !== true ||
    cleanup.listener?.closed !== true ||
    cleanup.listener.host !== '127.0.0.1' ||
    !positive(cleanup.listener.port) ||
    cleanup.listener.port > 65535 ||
    Object.hasOwn(cleanup, 'error') ||
    Object.hasOwn(cleanup, 'retainedRuntime') ||
    !Array.isArray(cleanup.processes) ||
    !completeProcessCoverage(cleanup.processes, fixture.nativeEvidence) ||
    !cleanup.processes.every((process) => {
      const pids = processPids(process)
      return (
        (!Object.hasOwn(process, 'started') || process.started === true) &&
        process.drained === true &&
        !Object.hasOwn(process, 'failure') &&
        pids.every(validPid) &&
        new Set(pids).size === 3 &&
        validNativeExit(process)
      )
    }) ||
    fixture.ownership?.currentSession !== null ||
    !Array.isArray(fixture.ownership.targets) ||
    fixture.ownership.targets.length !== 0 ||
    !Array.isArray(checkpoints) ||
    checkpoints.length !== checkpointStages.length ||
    checkpointStages.some((expected, index) => !validCheckpoint(checkpoints[index], expected)) ||
    !positive(fixture.output?.bytes) ||
    fixture.output.bytes > maximumBytes ||
    (Object.hasOwn(fixture.output, 'artifact') &&
      fixture.output.artifact !== 'terminal-output.bin') ||
    !hash(fixture.output.sha256)
  )
    return false
  const [a, b, resumed] = checkpoints
  const tui = cleanup.processes.find((process) => process.label === 'tui')
  if (
    !validHookCleanup(cleanup.hooks, fixture.nativeEvidence, fixture.output.bytes, tui, checkpoints)
  )
    return false
  const tuiPids = new Set(processPids(tui))
  if (cleanup.hooks.some((hook) => tuiPids.has(hook.pid))) return false
  let binary
  for (const process of cleanup.processes) {
    if (process.label === 'containment') continue
    if (Object.hasOwn(process, 'command')) {
      const { command } = process
      if (!nonempty(command) || !command.startsWith('/') || command.includes('\0')) return false
      binary ??= command
      if (command !== binary) return false
    }
    const listing = process.label.startsWith('listing-')
    const expected = listing ? listingArgs : launchArgs[process.label]
    if (expected && Object.hasOwn(process, 'args') && !isDeepStrictEqual(process.args, expected))
      return false
    if (!listing && process.label !== 'agents-help') continue
    if (processPids(process).some((pid) => tuiPids.has(pid))) return false
  }
  return (
    firstPrompt.outputOffset <= cancellation.outputOffset &&
    cancellation.outputOffset < recovery.outputOffset &&
    recovery.outputOffset <= a.outputEpoch &&
    validRequestLedger(fixture, firstPrompt, recovery) &&
    validInputs(fixture, firstPrompt, cancellation, recovery) &&
    checkpoints.every(
      (checkpoint, index) =>
        checkpoint.processId === tui.nativePid &&
        checkpoint.terminal === a.terminal &&
        checkpoint.outputEpoch <= fixture.output.bytes &&
        isDeepStrictEqual(checkpoint, fixture.navigation[['first', 'second', 'resumed'][index]]),
    ) &&
    a.sessionId === resumed.sessionId &&
    a.sessionId !== b.sessionId &&
    a.outputEpoch < b.outputEpoch &&
    b.outputEpoch < resumed.outputEpoch
  )
}

function validCapture(receipt) {
  return (
    receipt &&
    typeof receipt === 'object' &&
    receipt.version === 1 &&
    stages.includes(receipt.stage) &&
    receipt.provider === 'claude-code' &&
    nonempty(receipt.ptyId) &&
    positive(receipt.outputEpoch) &&
    receipt.bytes === receipt.outputEpoch &&
    receipt.bytes <= maximumBytes &&
    validCheckpoint(receipt.checkpoint, checkpointStages[stages.indexOf(receipt.stage)]) &&
    receipt.checkpoint.sessionId === receipt.sessionId &&
    receipt.checkpoint.terminal === receipt.ptyId &&
    receipt.checkpoint.generation === receipt.generation &&
    receipt.checkpoint.outputEpoch === receipt.outputEpoch &&
    validProvenance(receipt.provenance) &&
    hash(receipt.outputSha256) &&
    hash(receipt.prefixSha256) &&
    typeof receipt.prefixBase64 === 'string' &&
    receipt.prefixBase64.length <= 5464
  )
}

export function captureNativeTuiEvidence({
  stage,
  bytes,
  provider,
  sessionId,
  ptyId,
  generation,
  outputEpoch,
  provenance,
  checkpoint,
}) {
  if (!Buffer.isBuffer(bytes) || bytes.length > maximumBytes)
    throw new TypeError('Invalid bounded native output capture')
  const capture = {
    version: 1,
    stage,
    provider,
    sessionId,
    ptyId,
    generation,
    outputEpoch,
    provenance: { ...provenance },
    checkpoint: { ...checkpoint },
    bytes: bytes.length,
    prefixBase64: bytes.subarray(0, 4096).toString('base64'),
    prefixSha256: digest(bytes.subarray(0, 4096)),
    outputSha256: digest(bytes),
  }
  if (!validCapture(capture)) throw new TypeError('Native ownership and provenance required')
  return capture
}

function matchesPrefix(receipt, bytes) {
  const length = Math.min(receipt.bytes, 4096)
  const prefix = bytes.subarray(0, length)
  return (
    prefix.length === length &&
    prefix.toString('base64') === receipt.prefixBase64 &&
    digest(prefix) === receipt.prefixSha256 &&
    (length !== receipt.bytes || receipt.prefixSha256 === receipt.outputSha256)
  )
}

export function admitNativeTuiEvidence({ receipt, bytes, fixtureReceipt }) {
  const refuse = (reason) => ({ admitted: false, historical: true, reason })
  if (!validCapture(receipt)) return refuse('invalid-receipt')
  if (
    !Buffer.isBuffer(bytes) ||
    bytes.length !== receipt.bytes ||
    digest(bytes) !== receipt.outputSha256
  )
    return refuse('bytes-mismatch')
  if (!matchesPrefix(receipt, bytes)) return refuse('prefix-mismatch')
  const fixture = fixtureReceipt
  const checkpoints = fixture?.ownership?.checkpoints
  if (!validFixture(fixture) || !isDeepStrictEqual(fixture.provenance, receipt.provenance))
    return refuse('fixture-receipt-invalid')
  if (Object.hasOwn(fixture, 'evidence')) {
    const captures = fixture.evidence?.captures
    if (
      !validateNativeTuiEvidenceSequence(captures, fixture).valid ||
      !isDeepStrictEqual(captures[stages.indexOf(receipt.stage)], receipt)
    )
      return refuse('fixture-receipt-invalid')
  }
  const owner = checkpoints.find((checkpoint) => isDeepStrictEqual(checkpoint, receipt.checkpoint))
  if (!owner) return refuse('ownership-receipt-mismatch')
  if (receipt.bytes === fixture.output.bytes && receipt.outputSha256 !== fixture.output.sha256)
    return refuse('bytes-mismatch')
  return { admitted: true, historical: true, owner: { ...owner } }
}

export function validateNativeTuiEvidenceSequence(receipts, ownershipReceipt) {
  if (
    !Array.isArray(receipts) ||
    receipts.length !== stages.length ||
    stages.some((stage, index) => !validCapture(receipts[index]) || receipts[index].stage !== stage)
  )
    return { valid: false, reason: 'checkpoint-sequence' }
  const [a, b, resumed] = receipts
  const ownership = ownershipReceipt?.ownership?.checkpoints
  if (
    !validFixture(ownershipReceipt) ||
    (Object.hasOwn(ownershipReceipt, 'evidence') &&
      !isDeepStrictEqual(ownershipReceipt.evidence?.captures, receipts)) ||
    receipts.some(
      (receipt, index) =>
        !isDeepStrictEqual(ownership[index], receipt.checkpoint) ||
        !isDeepStrictEqual(receipt.provenance, ownershipReceipt.provenance),
    )
  )
    return { valid: false, reason: 'ownership-receipt-mismatch' }
  if (
    receipts.some(
      (receipt) =>
        receipt.provider !== a.provider ||
        receipt.ptyId !== a.ptyId ||
        receipt.checkpoint.processId !== a.checkpoint.processId ||
        !isDeepStrictEqual(receipt.provenance, a.provenance),
    )
  )
    return { valid: false, reason: 'identity-or-provenance-mismatch' }
  if (
    !(a.generation < b.generation && b.generation < resumed.generation) ||
    !(a.outputEpoch < b.outputEpoch && b.outputEpoch < resumed.outputEpoch)
  )
    return { valid: false, reason: 'non-monotonic-checkpoint' }
  if (a.sessionId !== resumed.sessionId || a.sessionId === b.sessionId)
    return { valid: false, reason: 'session-transition-mismatch' }
  const { output } = ownershipReceipt
  if (resumed.bytes === output.bytes && resumed.outputSha256 !== output.sha256)
    return { valid: false, reason: 'bytes-mismatch' }
  const prefix = Buffer.from(resumed.prefixBase64, 'base64')
  if (!receipts.every((receipt) => matchesPrefix(receipt, prefix)))
    return { valid: false, reason: 'prefix-mismatch' }
  const result = { valid: true }
  const { evidence } = ownershipReceipt
  if (
    evidence &&
    Object.hasOwn(evidence, 'sequence') &&
    !isDeepStrictEqual(evidence.sequence, result)
  )
    return { valid: false, reason: 'sequence-verdict-mismatch' }
  return result
}
