import { posix } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import {
  hasClaudeSetupInputs,
  hasWorkspaceAndKeyConsent,
  validNativeExit,
} from './production-claude-setup-receipt.mjs'

const MAX_OUTPUT_BYTES = 524288
const MAX_BASE64_LENGTH = 4 * Math.ceil(MAX_OUTPUT_BYTES / 3)
const LAUNCH_KINDS = new Set(['containment', 'version', 'setup-consent', 'foreground-supervisor'])
const JOB_ID = /^[0-9a-f]{8}$/
const CONVERSATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const HOOK_SESSION_ID = new RegExp(CONVERSATION_ID, 'i')
const STARTED =
  /^([A-Z][a-z]{2}) ([A-Z][a-z]{2}) ( [1-9]|[12][0-9]|3[01]) (?:[01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9] ([0-9]{4})$/
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

function canonicalStarted(value) {
  const match = STARTED.exec(value)
  if (!match) return false
  const [, weekday, month, day, year] = match
  const date = new Date(0)
  date.setUTCFullYear(Number(year), MONTHS.indexOf(month), Number(day))
  return MONTHS[date.getUTCMonth()] === month && WEEKDAYS[date.getUTCDay()] === weekday
}

function workerGenerations(entries, snapshot = false) {
  const generations = new Set()
  const livePids = new Set()
  for (const entry of entries) {
    const { pid, started } = entry ?? {}
    if (
      !Number.isInteger(pid) ||
      pid < 2 ||
      pid > 0x7fffffff ||
      typeof started !== 'string' ||
      !canonicalStarted(started)
    )
      throw new Error('Invalid Claude worker generation')
    if (snapshot && typeof entry.present !== 'boolean')
      throw new Error('Invalid Claude worker presence')
    const key = `${pid}:${started}`
    if (generations.has(key)) throw new Error('Duplicate Claude worker generation')
    if (snapshot && entry.present) {
      if (livePids.has(pid)) throw new Error('Duplicate live Claude worker PID')
      livePids.add(pid)
    }
    generations.add(key)
  }
  return generations
}

function assertHookWorkers(observations, workers, vault, now) {
  if (observations.length > 100) throw new Error('Too many Claude hook observations')
  const pids = new Set(workers.map((worker) => worker.pid))
  for (const entry of observations) {
    if (
      (entry?.event !== 'SessionStart' && entry?.event !== 'UserPromptSubmit') ||
      typeof entry.sessionId !== 'string' ||
      !HOOK_SESSION_ID.test(entry.sessionId) ||
      entry.cwd !== vault ||
      !Number.isSafeInteger(entry.observedAt) ||
      entry.observedAt <= 0 ||
      entry.observedAt > now ||
      !pids.has(entry.pid)
    )
      throw new Error('Invalid Claude hook or missing worker')
  }
}

function preservesRawOutput(before, after) {
  if (typeof before !== 'string' || typeof after !== 'string') return false
  if (before.length > after.length || after.length > MAX_BASE64_LENGTH) return false
  const prefix = Buffer.from(before, 'base64')
  const output = Buffer.from(after, 'base64')
  return (
    output.length <= MAX_OUTPUT_BYTES &&
    prefix.toString('base64') === before &&
    output.toString('base64') === after &&
    output.subarray(0, prefix.length).equals(prefix)
  )
}

export function assertClaudeBackgroundIdentity(report) {
  const identity = report?.identity
  const job = identity?.nativeJob
  const conversationId = identity?.conversationId
  const worker = identity?.nativeWorker
  const resumed = identity?.resumed
  const observations = report?.context?.identities
  const owners = identity?.processOwners
  const workers = report?.context?.workers
  if (
    identity?.nativeConversation !== true ||
    typeof job !== 'string' ||
    !JOB_ID.test(job) ||
    identity.sessionId !== job ||
    typeof conversationId !== 'string' ||
    !CONVERSATION_ID.test(conversationId) ||
    conversationId === identity.sessionId ||
    worker?.job !== job ||
    worker?.conversationId !== conversationId ||
    resumed?.id !== job ||
    resumed.sessionId !== conversationId ||
    resumed.pid === worker.pid ||
    !Array.isArray(observations) ||
    !observations.some(
      (entry) =>
        entry?.event === 'SessionStart' &&
        entry.pid === worker.pid &&
        entry.job === job &&
        entry.sessionId === conversationId,
    ) ||
    !Array.isArray(owners) ||
    !Array.isArray(workers) ||
    !owners.some((owner) => owner?.pid === worker.pid) ||
    !owners.some((owner) => owner?.pid === resumed.pid)
  )
    throw new Error('Native Claude conversation or job/worker ownership proof is incomplete')
  const owner = report.owners?.[0]
  const diagnostics = owner?.diagnostics
  if (
    !Array.isArray(report.owners) ||
    report.owners.length !== 1 ||
    owner?.nativeDrained !== true ||
    owner.removed !== true ||
    !Array.isArray(diagnostics?.failures) ||
    diagnostics.failures.length !== 0 ||
    !Array.isArray(diagnostics.workers)
  )
    throw new Error('Incomplete Claude worker cleanup diagnostics')
  if (identity.remote !== 'fixture/942-inbox' || report.context.remote !== identity.remote)
    throw new Error('Invalid Claude Inbox vault remote')
  const directory = report.context.directory
  if (
    typeof directory !== 'string' ||
    directory !== owner.directory ||
    directory.includes('\0') ||
    !posix.isAbsolute(directory) ||
    directory === '/' ||
    posix.resolve(directory) !== directory
  )
    throw new Error('Invalid Claude context directory')
  const vault = posix.join(directory, 'vault')
  const launches = diagnostics.native
  if (!Array.isArray(launches)) throw new Error('Missing native Claude launches')
  if (launches[0]?.kind !== 'containment')
    throw new Error('Claude containment must precede all other native launches')
  const snapshot = report.context.native
  for (const [index, launch] of launches.entries()) {
    if (
      !LAUNCH_KINDS.has(launch?.kind) ||
      launch.failure !== undefined ||
      launch.receipt?.drained !== true ||
      launch.receipt.failure !== undefined ||
      Object.hasOwn(launch.receipt, 'cleanupError') ||
      (launch.receipt.started !== undefined && launch.receipt.started !== true)
    )
      throw new Error('Incomplete native Claude launch cleanup')
    const priorOutput = snapshot?.[index]?.rawOutput
    if (
      (launch.rawOutput !== undefined || priorOutput !== undefined) &&
      !preservesRawOutput(priorOutput === undefined ? '' : priorOutput, launch.rawOutput)
    )
      throw new Error('Invalid native Claude PTY output')
    const { nativeExit, supervisorPid, anchorPid, nativePid } = launch.receipt
    const pids = [supervisorPid, anchorPid, nativePid]
    if (
      pids.some((pid) => pid !== undefined) &&
      (!pids.every((pid) => Number.isInteger(pid) && pid > 1 && pid <= 0x7fffffff) ||
        new Set(pids).size !== 3)
    )
      throw new Error('Invalid native Claude launch process IDs')
    if (
      launch.exit !== undefined &&
      nativeExit !== undefined &&
      (launch.exit?.code !== nativeExit?.code || launch.exit?.signal !== nativeExit?.signal)
    )
      throw new Error('Contradictory native Claude launch exits')
    if (launch.kind === 'containment' || launch.kind === 'version') {
      if (launch.exit === undefined && launch.receipt.nativeExit === undefined)
        throw new Error('Missing native Claude probe exit')
      for (const exit of [launch.exit, launch.receipt.nativeExit]) {
        if (exit !== undefined && (exit?.code !== 0 || exit.signal != null))
          throw new Error('Unsuccessful native Claude probe')
      }
    } else if (
      [launch.exit, nativeExit].some((exit) => exit !== undefined && !validNativeExit(exit))
    ) {
      throw new Error('Invalid native Claude launch exit')
    }
  }
  if (
    snapshot !== undefined &&
    (!Array.isArray(snapshot) ||
      snapshot.length !== launches.length ||
      launches.some((launch, index) => {
        const prior = snapshot[index]
        return (
          prior?.kind !== launch.kind ||
          prior.failure !== undefined ||
          (prior.receipt !== undefined && !isDeepStrictEqual(prior.receipt, launch.receipt))
        )
      }))
  )
    throw new Error('Claude native launch history changed at cleanup')
  const kinds = launches.map((launch) => launch.kind)
  for (const kind of ['containment', 'foreground-supervisor']) {
    if (!kinds.includes(kind) || kinds.indexOf(kind) !== kinds.lastIndexOf(kind))
      throw new Error('Missing or duplicate native Claude launch')
  }
  const version = kinds.indexOf('version')
  if (
    version === -1 &&
    (report.context.executableVersion !== undefined || diagnostics.executableVersion !== undefined)
  )
    throw new Error('Claude executable version requires a version probe')
  const consent = kinds.indexOf('setup-consent')
  const contextInputs = report.context.setupInputs
  const finalInputs = diagnostics.setupInputs
  if (!isDeepStrictEqual(contextInputs, finalInputs))
    throw new Error('Claude setup input history changed at cleanup')
  if (contextInputs !== undefined) {
    if (consent === -1) {
      if (!Array.isArray(contextInputs) || contextInputs.length !== 0)
        throw new Error('Claude setup inputs require a setup-consent launch')
    } else {
      const rawOutput = snapshot?.[consent].rawOutput ?? launches[consent].rawOutput
      let outputBytes = MAX_OUTPUT_BYTES
      if (rawOutput !== undefined) {
        if (typeof rawOutput !== 'string') throw new Error('Invalid Claude setup PTY output')
        const output = Buffer.from(rawOutput, 'base64')
        if (output.length > outputBytes || output.toString('base64') !== rawOutput)
          throw new Error('Invalid Claude setup PTY output')
        outputBytes = output.length
      }
      if (!hasClaudeSetupInputs(contextInputs, outputBytes))
        throw new Error('Invalid Claude setup input history')
    }
  }
  if (consent === -1) {
    if (report.context.setupConsent !== undefined || diagnostics.setupConsent !== undefined)
      throw new Error('Claude consent receipts require a setup-consent launch')
  } else {
    if (
      version === -1 ||
      version !== kinds.lastIndexOf('version') ||
      version > consent ||
      consent > kinds.indexOf('foreground-supervisor') ||
      consent !== kinds.lastIndexOf('setup-consent')
    )
      throw new Error(
        'Claude setup consent requires one version probe followed by one consent before supervisor launch',
      )
    const { executableVersion } = report.context
    if (
      typeof executableVersion !== 'string' ||
      !executableVersion.trim() ||
      executableVersion !== diagnostics.executableVersion
    )
      throw new Error('Missing or inconsistent Claude setup executable version')
    if (
      !hasWorkspaceAndKeyConsent(report.context.setupConsent) ||
      !hasWorkspaceAndKeyConsent(diagnostics.setupConsent)
    )
      throw new Error('Incomplete Claude workspace or synthetic-key consent')
  }
  const observed = workerGenerations(workers, true)
  const now = Date.now()
  assertHookWorkers(observations, workers, vault, now)
  for (const generation of workerGenerations(owners, true)) {
    if (!observed.has(generation)) throw new Error('Missing Claude worker generation')
  }
  const final = workerGenerations(diagnostics.workers)
  if (
    !Array.isArray(diagnostics.identities) ||
    !isDeepStrictEqual(diagnostics.identities.slice(0, observations.length), observations)
  )
    throw new Error('Claude hook history changed at cleanup')
  assertHookWorkers(diagnostics.identities, diagnostics.workers, vault, now)
  const isMarker = (entry) =>
    entry.event === 'UserPromptSubmit' && entry.prompt === 'HOLI_942_OWNED_INPUT'
  if (
    !observations.some(isMarker) ||
    diagnostics.identities.some(
      (entry) =>
        isMarker(entry) &&
        (entry.pid !== worker.pid || entry.job !== job || entry.sessionId !== conversationId),
    )
  )
    throw new Error('Native Claude input ownership proof is missing or contradictory')
  for (const generation of observed) {
    if (!final.has(generation)) throw new Error('Missing Claude worker generation at cleanup')
  }
}
