import { createHash } from 'node:crypto'
import { posix } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import {
  fixtureSessionId,
  validFixtureTerminalId,
  validNative,
  validProcessText,
} from './native-process-identity.mjs'

const codexNotifyOverrideSha256 = '1bac04b3485b1ea6fd7ab207b12dae6f684aab4fe2c7c0e3289efea63e35720c'
const paths = ['surface', 'agents']
const themes = ['light', 'dark']
const cursorQuery = '\x1b[6n'
const stages = ['initial-a', 'rejected-b', 'rejected-restored-a', 'fresh-activation']
const accounts = [
  'isolated-native-fixture',
  'other',
  'isolated-native-fixture',
  'isolated-native-fixture',
]
const url = 'https://example.invalid/fixture'

const interruptionStages = ['held', 'interrupted', 'recovery']
const isNonemptyString = (value) => typeof value === 'string' && value.trim().length > 0
const sameJson = (left, right) => JSON.stringify(left) === JSON.stringify(right)

const validPreNavigationWrite = (write) =>
  (write.protocol === undefined || write.protocol === null) &&
  (write.applied === undefined || typeof write.applied === 'boolean') &&
  (write.presentationEpoch === undefined ||
    (Number.isSafeInteger(write.presentationEpoch) && write.presentationEpoch > 0)) &&
  typeof write.data === 'string' &&
  write.data.length <= 65536

function validatePresentationOrder(writes) {
  let previous
  for (const write of writes) {
    if (write.presentationEpoch === undefined) continue
    if (previous && write.presentationEpoch < previous.presentationEpoch)
      throw new Error('Decreasing Codex presentation epoch')
    if (write.presentationEpoch === previous?.presentationEpoch && write.id !== previous.id)
      throw new Error('Inconsistent Codex interruption presentation epoch owner')
    previous = write
  }
}

export function validateActiveResponseInterruptionReceipts(receipts) {
  if (!Array.isArray(receipts)) throw new TypeError('Interruption receipts must be an array')
  const policies = new Set()
  const generations = new Set()
  const userThreads = new Set()
  const sessions = new Set()
  const terminalSessions = new Map()
  const expected = new Set(paths.flatMap((path) => themes.map((theme) => `${path}:${theme}`)))
  const seen = new Set()
  for (const receipt of receipts) {
    const key = `${receipt?.path}:${receipt?.theme}`
    const stagesForReceipt = interruptionStages.map((name) => receipt?.[name])
    const owner = stagesForReceipt[0]?.owner
    const native = stagesForReceipt[0]?.native
    const launch = stagesForReceipt[0]?.launch
    const validWrites = (writes) =>
      Array.isArray(writes) &&
      writes.every(
        (write) =>
          validFixtureTerminalId(write?.id) &&
          validPreNavigationWrite(write) &&
          (write.remote === undefined || write.remote === owner.remote) &&
          (write.sessionId === undefined ||
            (write.id === owner.terminalId
              ? write.sessionId === owner.sessionId
              : typeof write.sessionId === 'string' && fixtureSessionId.test(write.sessionId))),
      )
    const validStage = (stage, ordinal, requestCount, closed, completed) =>
      stage?.stream?.ordinal === ordinal &&
      stage.stream.started === true &&
      stage.stream.closed === closed &&
      stage.stream.completed === completed &&
      stage.turnRequestCount === requestCount &&
      Array.isArray(stage.requests) &&
      stage.requests.length <= 128 &&
      stage.requestCount === stage.requests.length &&
      stage.requests.filter((request) => request?.source === 'user').length === requestCount &&
      stage.requests.every(
        (request, index) =>
          request?.index === index + 1 &&
          ['user', 'thread_title'].includes(request.source) &&
          validProcessText(request.threadId),
      ) &&
      Number.isSafeInteger(stage.stream.requestIndex) &&
      stage.stream.requestIndex > 0 &&
      stage.stream.threadId === stagesForReceipt[0]?.stream?.threadId &&
      stage.requests[stage.stream.requestIndex - 1]?.source === 'user' &&
      stage.requests[stage.stream.requestIndex - 1]?.threadId === stage.stream.threadId &&
      Array.isArray(stage.opened) &&
      stage.opened.every((link) => link === url) &&
      sameJson(stage.opened, stagesForReceipt[0]?.opened) &&
      validWrites(stage.writes) &&
      Array.isArray(stage.recognized) &&
      stage.recognized.length > 0 &&
      stage.recognized.every((line) => isNonemptyString(line) && line.isWellFormed()) &&
      stage.owner?.account === 'isolated-native-fixture' &&
      stage.owner?.remote === 'fixture/codex-links' &&
      stage.owner?.provider === 'codex' &&
      isNonemptyString(stage.owner?.sessionId) &&
      isNonemptyString(stage.owner?.terminalId) &&
      validNative(stage.native) &&
      stage.native.pid === stage.launch?.pid &&
      Number.isSafeInteger(stage.launch?.contextIndex) &&
      stage.launch.contextIndex >= 0 &&
      Array.isArray(stage.launch?.argv) &&
      stage.launch.argv.every(
        (arg) => typeof arg === 'string' && !arg.includes('\0') && arg.isWellFormed(),
      ) &&
      stage.launch.argv[0] === '-f' &&
      stage.launch.argv[1]?.startsWith('/') &&
      stage.launch.argv[1].endsWith('/policy.sb') &&
      stage.launch.argv[1] !== '/policy.sb' &&
      posix.normalize(stage.launch.argv[1]) === stage.launch.argv[1] &&
      stage.launch.argv[2]?.startsWith('/') &&
      stage.launch.argv[2].endsWith('/codex') &&
      stage.launch.argv[2] !== '/codex' &&
      posix.normalize(stage.launch.argv[2]) === stage.launch.argv[2] &&
      stage.launch.argv[3] === '--no-daemon' &&
      stage.launch.argv.length === 10 &&
      stage.launch.argv[4] === '-c' &&
      typeof stage.launch.argv[5] === 'string' &&
      createHash('sha256').update(stage.launch.argv[5]).digest('hex') ===
        codexNotifyOverrideSha256 &&
      stage.launch.argv[6] === '-c' &&
      stage.launch.argv[7] === 'tui.notifications=["approval-requested"]' &&
      stage.launch.argv[8] === '--' &&
      stage.launch.argv[9] === 'Reply with a short fixture acknowledgement.' &&
      stage.launchCount === stagesForReceipt[0]?.launchCount
    const sameIdentity = (stage) =>
      sameJson(stage.owner, owner) &&
      sameJson(stage.native, native) &&
      sameJson(stage.launch, launch)
    const validInput = (write) =>
      write.id === owner.terminalId && (write.applied === undefined || write.applied === true)
    const heldWrites = stagesForReceipt[0]?.writes
    const interruptedWrites = stagesForReceipt[1]?.writes
    const recoveryWrites = stagesForReceipt[2]?.writes
    const prefix = heldWrites?.length <= interruptedWrites?.length ? heldWrites : null
    const escapeDelta =
      prefix &&
      interruptedWrites
        .slice(0, prefix.length)
        .every((write, index) => sameJson(write, prefix[index]))
        ? interruptedWrites.slice(prefix.length)
        : null
    const prompt = `Recovery ${receipt?.path}-${receipt?.theme}`
    const escape = receipt?.escape
    const modifiers = escape?.modifiers
    const normalize = (text) => text.toLowerCase().replace(/[\s\p{P}]/gu, '')
    const firstVisibleStage = (expectedText) =>
      stagesForReceipt.findIndex((stage) =>
        normalize(stage.recognized.join(' ')).includes(normalize(expectedText)),
      )
    if (
      !expected.has(key) ||
      seen.has(key) ||
      !paths.includes(receipt?.path) ||
      !themes.includes(receipt?.theme) ||
      !owner ||
      typeof owner.sessionId !== 'string' ||
      !fixtureSessionId.test(owner.sessionId) ||
      !validFixtureTerminalId(owner.terminalId) ||
      !Number.isSafeInteger(native?.pid) ||
      !validNative(native) ||
      !Number.isSafeInteger(launch?.pid) ||
      launch.pid !== native.pid ||
      !Array.isArray(launch?.argv) ||
      !Number.isSafeInteger(launch?.contextIndex) ||
      !Number.isSafeInteger(stagesForReceipt[0]?.launchCount) ||
      stagesForReceipt[0].launchCount < 1 ||
      stagesForReceipt[0].launchCount > 2 ** 32 - 1 ||
      !validStage(stagesForReceipt[0], 1, 1, false, false) ||
      !validStage(stagesForReceipt[1], 1, 1, true, false) ||
      !validStage(stagesForReceipt[2], 2, 2, true, true) ||
      !stagesForReceipt.every(sameIdentity) ||
      stagesForReceipt[1].stream.requestIndex !== stagesForReceipt[0].stream.requestIndex ||
      stagesForReceipt[2].stream.requestIndex <= stagesForReceipt[1].stream.requestIndex ||
      !stagesForReceipt[0].requests.every((request, index) =>
        sameJson(request, stagesForReceipt[1].requests[index]),
      ) ||
      !stagesForReceipt[1].requests.every((request, index) =>
        sameJson(request, stagesForReceipt[2].requests[index]),
      ) ||
      !prefix ||
      escapeDelta?.length !== 1 ||
      !validInput(escapeDelta[0]) ||
      escapeDelta[0].data !== '\u001b' ||
      !validWrites(recoveryWrites) ||
      recoveryWrites.length < interruptedWrites.length ||
      !interruptedWrites.every((write, index) => sameJson(write, recoveryWrites[index])) ||
      !recoveryWrites.slice(interruptedWrites.length).every(validInput) ||
      recoveryWrites
        .slice(interruptedWrites.length)
        .map((write) => write.data)
        .join('') !==
        prompt + '\r' ||
      escape?.key !== 'Escape' ||
      escape.code !== 'Escape' ||
      escape.trusted !== true ||
      !modifiers ||
      ['alt', 'ctrl', 'meta', 'shift'].some((keyName) => modifiers[keyName] !== false) ||
      escape.target !== 'terminal' ||
      escape.terminalId !== owner.terminalId ||
      !isNonemptyString(receipt?.recovery?.prompt) ||
      receipt.recovery.prompt !== prompt ||
      receipt.recovery.receivedPrompt !== prompt ||
      firstVisibleStage('Held-open synthetic response.') !== 0 ||
      firstVisibleStage('Conversation interrupted') !== 1 ||
      firstVisibleStage('Allow this tool? Yes No. command example') !== 2
    )
      throw new Error(`Incomplete active-response interruption evidence for ${key}`)
    const generation = `${native.pid}:${native.start.trim()}`
    if (generations.has(generation)) throw new Error(`Reused Codex process generation for ${key}`)
    generations.add(generation)
    const session = owner.sessionId
    if (sessions.has(session)) throw new Error(`Reused Codex interruption session for ${key}`)
    sessions.add(session)
    const terminal = owner.terminalId
    if (terminalSessions.has(terminal))
      throw new Error(`Reused Codex interruption terminal for ${key}`)
    terminalSessions.set(terminal, session)
    const thread = receipt.held.stream.threadId.trim().toLowerCase()
    if (userThreads.has(thread)) throw new Error(`Reused Codex user thread for ${key}`)
    userThreads.add(thread)
    const policy = launch.argv[1]
    if (policies.has(policy)) throw new Error(`Reused Codex interruption policy for ${key}`)
    policies.add(policy)
    seen.add(key)
  }
  if (seen.size !== expected.size) throw new Error('Missing active-response interruption receipt')
  const ordered = [...receipts].sort(
    (a, b) => a.held.launch.contextIndex - b.held.launch.contextIndex,
  )
  const first = ordered[0].held
  const priorContexts = first.launch.contextIndex
  const priorLaunches = first.launchCount - 1
  if (
    priorLaunches < priorContexts ||
    (priorContexts === 0 && priorLaunches !== 0) ||
    ordered.some(
      ({ held: { launch, launchCount } }, i) =>
        launch.argv[2] !== first.launch.argv[2] ||
        launch.contextIndex !== priorContexts + i ||
        launchCount !== first.launchCount + i,
    )
  )
    throw new Error('Inconsistent Codex interruption launch history')
  for (let i = 1; i < ordered.length; i++) {
    const previous = ordered[i - 1].recovery
    const current = ordered[i].held
    if (!sameJson(previous.writes, current.writes.slice(0, previous.writes.length)))
      throw new Error('Inconsistent Codex interruption history: writes')
    if (!sameJson(previous.opened, current.opened))
      throw new Error('Inconsistent Codex interruption history: opened')
  }
  const history = ordered.at(-1).recovery.writes
  validatePresentationOrder(history)
  for (const { id, sessionId } of history) {
    if (sessionId === undefined) continue
    if (terminalSessions.has(id) && terminalSessions.get(id) !== sessionId)
      throw new Error('Inconsistent Codex interruption terminal session')
    terminalSessions.set(id, sessionId)
  }
  return receipts
}

export { validatePointerActivationReceipts } from './terminal-pointer-receipts.mjs'

export function validateAccountTransitionReceipts(receipts) {
  if (!Array.isArray(receipts)) throw new TypeError('Transition receipts must be an array')
  const first = receipts[0]?.stages?.[0]
  const stagesByCase = new Map()
  for (const receipt of receipts) {
    if (!paths.includes(receipt?.path) || !themes.includes(receipt?.theme))
      throw new Error('Unexpected transition caller or theme')
    const key = `${receipt.path}:${receipt.theme}`
    if (stagesByCase.has(key)) throw new Error('Duplicate transition receipt')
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
          !fixtureSessionId.test(stage.sessionId) ||
          stage.sessionId !== first?.sessionId ||
          !validFixtureTerminalId(stage.terminalId) ||
          stage.terminalId !== first?.terminalId ||
          !validNative(native) ||
          !sameProcess ||
          !Array.isArray(stage.opened) ||
          !Array.isArray(stage.writes) ||
          (index < 3 && stage.opened.length !== 0) ||
          (index === 3 && (stage.opened.length !== 1 || stage.opened[0] !== url)) ||
          !Array.isArray(stage.writesBefore) ||
          stage.writesBefore.some(
            (write) =>
              write?.id !== stage.terminalId ||
              (write.sessionId !== undefined && write.sessionId !== stage.sessionId) ||
              (write.remote !== undefined && write.remote !== 'fixture/codex-links') ||
              !validPreNavigationWrite(write),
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
    stagesByCase.set(key, receipt.stages)
  }
  let previous = []
  for (const path of paths) {
    for (const theme of themes) {
      const observations = stagesByCase.get(`${path}:${theme}`)
      if (!observations) throw new Error('Missing account transition receipt')
      for (const stage of observations) {
        if (!isDeepStrictEqual(stage.writesBefore.slice(0, previous.length), previous))
          throw new Error('Inconsistent Codex account input history')
        previous = stage.writes
      }
    }
  }
  validatePresentationOrder(previous)
  return receipts
}

function recoveryHintRevision(token) {
  if (typeof token !== 'string' || !token.endsWith(':' + url)) return NaN
  const fields = token.slice(0, -url.length - 1).split(':', 6)
  if (fields.length !== 5) return NaN
  const values = fields.map(Number)
  if (values.some((value, i) => !Number.isSafeInteger(value) || String(value) !== fields[i]))
    return NaN
  const [revision, startRow, startColumn, endRow, endColumn] = values
  if (revision < 0 || startRow < 1 || startColumn < 1 || endColumn < 1) return NaN
  if (endRow < startRow || (endRow === startRow && endColumn < startColumn)) return NaN
  return revision
}

function validRendererRecovery(recovery, restored, rendererEpoch) {
  if (!Array.isArray(recovery.rendererDeliveries)) return false
  let previousRevision = recovery.before.revision
  let previousOrder = 0
  let recovered = false
  for (const observation of recovery.rendererDeliveries) {
    const before = recoveryHintRevision(observation?.beforeToken)
    if (
      !Number.isSafeInteger(before) ||
      before < previousRevision ||
      before > recovery.after.revision ||
      typeof observation.invalidatedDuringDispatch !== 'boolean' ||
      observation.order <= previousOrder ||
      !recovery.deliveries.some(
        (delivery) => delivery.order === observation.order && delivery.bytes === observation.bytes,
      ) ||
      observation.remote !== restored.remote ||
      observation.terminalId !== restored.terminalId ||
      observation.displayedTerminalId !== restored.terminalId ||
      observation.selectedSessionId !== restored.sessionId ||
      observation.rendererEpoch !== rendererEpoch
    )
      return false
    previousRevision = before
    previousOrder = observation.order
    if (observation.afterToken === null) continue
    const after = recoveryHintRevision(observation.afterToken)
    if (
      !Number.isSafeInteger(after) ||
      after < before ||
      after > recovery.after.revision ||
      (observation.invalidatedDuringDispatch && after === before)
    )
      return false
    if (observation.invalidatedDuringDispatch) recovered = true
  }
  return recovered
}

function validCursorPosition(reply) {
  const match = /^\x1b\[([1-9]\d*);([1-9]\d*)R$/.exec(reply)
  return (
    match !== null &&
    Number.isSafeInteger(Number(match[1])) &&
    Number.isSafeInteger(Number(match[2]))
  )
}

function validAdmissionProtocol({ protocol, data }, previousReplay) {
  if (protocol === undefined || protocol === null) return true
  if (!Number.isSafeInteger(protocol.replay) || protocol.replay <= previousReplay) return false
  if (protocol.kind === 'focus-out') return protocol.queryIndex === null && data === '\x1b[O'
  return (
    protocol.kind === 'cursor-position' &&
    Number.isSafeInteger(protocol.queryIndex) &&
    protocol.queryIndex >= 0 &&
    validCursorPosition(data)
  )
}

function validCursorReplies({ outputBytes, focusMode, queries }) {
  const protocolBytes = (focusMode?.length ?? 0) + queries.length * cursorQuery.length
  let previous = '\x1b[1;1R'
  let movements = 0
  for (const entry of queries) {
    if (
      entry?.query !== cursorQuery ||
      typeof entry.reply !== 'string' ||
      !validCursorPosition(entry.reply)
    )
      return false
    if (entry.reply !== previous) movements++
    previous = entry.reply
  }
  return outputBytes >= protocolBytes + movements
}

export function validateVaultNavigationReceipts(evidence, adapter) {
  const receipts = evidence?.receipts
  if (!Array.isArray(receipts)) throw new TypeError('Navigation receipts must be an array')
  if (evidence.cancelled !== undefined && typeof evidence.cancelled !== 'boolean')
    throw new TypeError('Navigation cancellation flag must be a boolean')
  const expected = new Set(paths.flatMap((path) => themes.map((theme) => `${path}:${theme}`)))
  const seen = new Set()
  const remotes = adapter?.remotes ?? ['fixture/codex-links', 'fixture/codex-links-other']
  const names = [
    'initial-a',
    'rejected-b',
    'rejected-restored-a',
    'rejected-after-fresh-discovery',
    'fresh-activation',
  ]
  const firstOwners =
    evidence.cancelled === true || evidence.owners !== undefined
      ? evidence.owners
      : receipts[0]?.stages?.[0]?.owners
  const validTerminal = (id) =>
    typeof id === 'string' &&
    (adapter
      ? adapter.validTerminal(id)
      : /^codex-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))
  const validBinding = (binding) =>
    Number.isSafeInteger(binding.epoch) &&
    binding.epoch > 0 &&
    binding.leaseId === `presentation-${binding.epoch}` &&
    Number.isSafeInteger(binding.attachmentEpoch) &&
    binding.attachmentEpoch > 0
  const validOwner = (owner, index) => {
    const physical = owner?.physicalIds?.[0]
    const native = owner?.native
    return (
      owner?.remote === remotes[index] &&
      fixtureSessionId.test(owner.sessionId) &&
      validTerminal(owner.terminalId) &&
      owner.registered === true &&
      owner.ready === true &&
      Array.isArray(owner.physicalIds) &&
      owner.physicalIds.length === 1 &&
      physical?.remote === owner.remote &&
      physical.sessionId === owner.sessionId &&
      physical.terminalId === owner.terminalId &&
      (adapter ? adapter.validPhysical(owner) : isNonemptyString(physical.generation)) &&
      physical.receipt === null &&
      validNative(native) &&
      native.pid === physical.nativePid &&
      Array.isArray(owner.writes) &&
      owner.writes.every(
        (write) =>
          write?.id === owner.terminalId &&
          write.remote === owner.remote &&
          write.sessionId === owner.sessionId &&
          typeof write.data === 'string' &&
          write.data.length <= 65536,
      )
    )
  }
  if (
    !Array.isArray(firstOwners) ||
    firstOwners.length !== 2 ||
    !firstOwners.every(validOwner) ||
    (adapter?.distinctOwners && !adapter.distinctOwners(firstOwners[0], firstOwners[1])) ||
    ['sessionId', 'terminalId'].some((field) => firstOwners[0][field] === firstOwners[1][field]) ||
    firstOwners[0].native.pid === firstOwners[1].native.pid
  )
    throw new Error('Missing distinct retained native owners')
  const identity = (owner) => ({
    remote: owner.remote,
    sessionId: owner.sessionId,
    terminalId: owner.terminalId,
    physicalIds: owner.physicalIds,
    native: owner.native,
    ...(adapter?.identity?.(owner) ?? {}),
  })
  const admissionWrites = evidence.writesAtAdmission
  if (!Array.isArray(admissionWrites))
    throw new Error('Missing immutable pre-navigation input history')
  let previousPresentationEpoch = 1
  let previousReplay = -1
  for (const write of admissionWrites) {
    if (
      !validTerminal(write?.id) ||
      (adapter?.validAdmissionWrite && !adapter.validAdmissionWrite(write)) ||
      (Object.hasOwn(write, 'remote') && !remotes.includes(write.remote)) ||
      (Object.hasOwn(write, 'applied') && typeof write.applied !== 'boolean') ||
      (Object.hasOwn(write, 'presentationEpoch') &&
        (!Number.isSafeInteger(write.presentationEpoch) ||
          write.presentationEpoch < previousPresentationEpoch)) ||
      (Object.hasOwn(write, 'sessionId') &&
        (typeof write.sessionId !== 'string' || !fixtureSessionId.test(write.sessionId))) ||
      typeof write.data !== 'string' ||
      write.data.length > 65536 ||
      !validAdmissionProtocol(write, previousReplay) ||
      firstOwners.some(
        (owner) => owner.sessionId === write.sessionId || owner.terminalId === write.id,
      )
    )
      throw new Error('Missing immutable pre-navigation input history')
    previousPresentationEpoch = write.presentationEpoch ?? previousPresentationEpoch
    previousReplay = write.protocol?.replay ?? previousReplay
  }
  let allWrites = admissionWrites
  const terminalByEpoch = new Map()
  const presentationByRendererEpoch = new Map()
  let previousReplays = []
  let lastRendererEpoch = 0
  let lastMainEpoch = 0
  let lastDeliveryOrder = 0
  let previousFreshActions = []
  for (const receipt of receipts) {
    const key = `${receipt?.path}:${receipt?.theme}`
    const first = receipt?.stages?.[0]
    if (
      !expected.has(key) ||
      seen.has(key) ||
      receipt.action !== 'vault-a-b-a-fresh-activation' ||
      receipt.status !== 'pass' ||
      receipt.stages?.length !== names.length
    )
      throw new Error('Incomplete vault navigation matrix')
    let previousEpoch = lastRendererEpoch
    let previousMainEpoch = lastMainEpoch
    for (const [index, stage] of receipt.stages.entries()) {
      const owner = firstOwners[index === 1 ? 1 : 0]
      const presentation = stage?.presentation
      const main = stage?.mainPresentation
      const epochAdvanced = index < 3
      const consumedByAttachment = new Map()
      if (
        stage?.stage !== names[index] ||
        !Array.isArray(stage.owners) ||
        stage.owners.length !== 2 ||
        !sameJson(stage.owners, stage.ownersBefore) ||
        !stage.owners.every(
          (current, ownerIndex) =>
            validOwner(current, ownerIndex) &&
            sameJson(identity(current), identity(firstOwners[ownerIndex])) &&
            sameJson(
              current.writes,
              stage.writes.filter((write) => write.sessionId === current.sessionId),
            ),
        ) ||
        !presentation ||
        !main ||
        ['remote', 'sessionId', 'terminalId'].some(
          (field) => presentation[field] !== owner[field] || main[field] !== owner[field],
        ) ||
        (adapter?.validPresentation && !adapter.validPresentation(presentation, receipt.path)) ||
        presentation.path !== receipt.path ||
        presentation.theme !== receipt.theme ||
        presentation.account !== 'isolated-native-fixture' ||
        presentation.visible !== true ||
        main.live !== true ||
        !Number.isSafeInteger(presentation.epoch) ||
        !validBinding(main) ||
        (epochAdvanced
          ? presentation.epoch <= previousEpoch || main.epoch <= previousMainEpoch
          : presentation.epoch < previousEpoch || main.epoch < previousMainEpoch) ||
        stage.displayedTerminalId !== owner.terminalId ||
        stage.selectedSessionId !== owner.sessionId ||
        stage.staleAccepted !== (index === 0 ? null : false) ||
        stage.freshDiscovered !== index >= 3 ||
        stage.freshUrl !== (index >= 3 ? url : null) ||
        !sameJson(stage.opened, index === 4 ? [url] : []) ||
        !Array.isArray(stage.writesBefore) ||
        !sameJson(stage.writes, stage.writesBefore) ||
        !sameJson(stage.writesBefore.slice(0, allWrites.length), allWrites) ||
        !sameJson(stage.navigationWrites, stage.writesBefore.slice(allWrites.length)) ||
        !Array.isArray(stage.protocolReplays) ||
        stage.protocolReplays.some(
          (replay) =>
            typeof replay?.live !== 'boolean' ||
            !firstOwners.some(
              (owner) =>
                replay.remote === owner.remote &&
                replay.sessionId === owner.sessionId &&
                replay.terminalId === owner.terminalId,
            ) ||
            !validBinding(replay) ||
            replay.epoch > main.epoch ||
            !Number.isSafeInteger(replay.outputBytes) ||
            replay.outputBytes < 0 ||
            (replay.focusMode !== null && replay.focusMode !== '[?1004h') ||
            !Array.isArray(replay.queries) ||
            !validCursorReplies(replay),
        ) ||
        !isDeepStrictEqual(
          stage.protocolReplays.slice(0, previousReplays.length),
          previousReplays,
        ) ||
        !sameJson(stage.writes.slice(0, admissionWrites.length), admissionWrites) ||
        !stage.writes.slice(admissionWrites.length).every((write, index, writes) => {
          if (!Number.isSafeInteger(write.protocol?.replay) || write.protocol.replay < 0)
            return false
          const replay = stage.protocolReplays[write.protocol.replay]
          if (!replay) return false
          const attachment = replay.epoch + ':' + replay.attachmentEpoch
          const consumed = consumedByAttachment.get(attachment) ?? new Set()
          const query = replay.queries[write.protocol.queryIndex]
          const writeOwner = firstOwners.find((owner) => owner.sessionId === write.sessionId)
          const valid =
            writeOwner &&
            write.applied === true &&
            Number.isSafeInteger(write.presentationEpoch) &&
            write.presentationEpoch > 0 &&
            (index === 0 || write.protocol.replay > writes[index - 1].protocol.replay) &&
            write.id === writeOwner.terminalId &&
            write.remote === writeOwner.remote &&
            replay.remote === write.remote &&
            replay.sessionId === write.sessionId &&
            replay.terminalId === write.id &&
            replay.epoch === write.presentationEpoch &&
            replay.live === true &&
            (!adapter?.validWrite || adapter.validWrite(write, replay)) &&
            replay.outputBytes > 0 &&
            (write.protocol.kind === 'focus-out'
              ? write.data === '\x1b[O' &&
                replay.focusMode === '\x1b[?1004h' &&
                write.protocol.queryIndex === null &&
                !consumed.has(null)
              : write.protocol.kind === 'cursor-position' &&
                Number.isSafeInteger(write.protocol.queryIndex) &&
                write.protocol.queryIndex >= 0 &&
                query?.query === cursorQuery &&
                replay.queries.findIndex(
                  (entry, i) => entry.reply === write.data && !consumed.has(i),
                ) === write.protocol.queryIndex)
          if (!valid) return false
          consumed.add(write.protocol.queryIndex)
          consumedByAttachment.set(attachment, consumed)
          return true
        }) ||
        !stage.navigationWrites.every((write) =>
          seen.size === 0 && index === 0
            ? write.presentationEpoch <= main.epoch
            : write.presentationEpoch === main.epoch &&
              write.id === owner.terminalId &&
              stage.protocolReplays[write.protocol.replay].attachmentEpoch === main.attachmentEpoch,
        ) ||
        !stage.actionBefore ||
        !stage.actionAfter ||
        !sameJson(stage.actionBefore.writes, stage.writesBefore) ||
        !sameJson(stage.actionAfter.writes, stage.writes) ||
        [stage.actionBefore, stage.actionAfter].some(
          (boundary) =>
            !Number.isSafeInteger(boundary.order) ||
            !Number.isSafeInteger(boundary.at) ||
            boundary.at <= 0 ||
            [
              'remote',
              'sessionId',
              'terminalId',
              'epoch',
              'leaseId',
              'attachmentEpoch',
              'live',
            ].some((field) => boundary[field] !== main[field]),
        ) ||
        stage.actionBefore.order <= stage.commit?.order ||
        stage.actionAfter.order <= stage.actionBefore.order ||
        stage.actionAfter.at < stage.actionBefore.at ||
        stage.actionBefore.at < stage.commit?.at ||
        !stage.commit ||
        !Number.isSafeInteger(stage.commit.order) ||
        stage.commit.order <= 0 ||
        !Number.isSafeInteger(stage.commit.at) ||
        stage.commit.at <= 0 ||
        stage.commit.rendererEpoch !== presentation.epoch ||
        ['remote', 'sessionId', 'terminalId', 'epoch', 'leaseId', 'attachmentEpoch', 'live'].some(
          (field) => stage.commit[field] !== main[field],
        )
      )
        throw new Error(`Incomplete committed vault navigation evidence for ${key}:${names[index]}`)
      presentationByRendererEpoch.set(presentation.epoch, presentation)
      allWrites = stage.writes
      const newReplays = stage.protocolReplays.slice(previousReplays.length)
      for (const { epoch, terminalId } of [main, ...newReplays]) {
        const terminal = terminalByEpoch.get(epoch)
        if (terminal !== undefined && terminal !== terminalId)
          throw new Error(
            `Incomplete committed vault navigation evidence for ${key}:${names[index]}`,
          )
        terminalByEpoch.set(epoch, terminalId)
      }
      previousReplays = stage.protocolReplays
      previousEpoch = presentation.epoch
      previousMainEpoch = main.epoch
    }
    const delayed = receipt.delayedAttachment
    const recovery = receipt.recovery
    const initial = first.mainPresentation
    const restored = receipt.stages[2].mainPresentation
    const fields = [
      'remote',
      'sessionId',
      'terminalId',
      'epoch',
      'leaseId',
      'attachmentEpoch',
      'live',
    ]
    const sameBinding = (left, right) =>
      left && right && fields.every((field) => left[field] === right[field])
    const validOutput = (output) =>
      output &&
      sameBinding(output.binding, restored) &&
      recoveryHintRevision(output.token) === output.revision &&
      Number.isSafeInteger(output.nativeBytes) &&
      output.nativeBytes > 0 &&
      Number.isSafeInteger(output.deliveryOrder) &&
      output.deliveryOrder >= 0
    const freshActions = [
      receipt.stages[3].actionBefore,
      receipt.stages[3].actionAfter,
      receipt.stages[4].actionBefore,
      receipt.stages[4].actionAfter,
    ]
    const events = [
      ...previousFreshActions,
      first.commit,
      first.actionBefore,
      first.actionAfter,
      delayed?.captured,
      receipt.stages[1].commit,
      receipt.stages[1].actionBefore,
      receipt.stages[1].actionAfter,
      receipt.stages[2].commit,
      receipt.stages[2].actionBefore,
      receipt.stages[2].actionAfter,
      delayed?.released,
      delayed?.disposed,
      recovery?.probe,
      ...(Array.isArray(recovery?.deliveries) ? recovery.deliveries : []),
      ...freshActions,
    ]
    if (
      !delayed ||
      delayed.id !== `held-${initial.epoch}` ||
      ['remote', 'sessionId', 'terminalId', 'epoch', 'leaseId'].some(
        (field) => delayed[field] !== initial[field],
      ) ||
      delayed.leaseId !== `presentation-${initial.epoch}` ||
      !Number.isSafeInteger(delayed.attachmentEpoch) ||
      delayed.attachmentEpoch !== initial.attachmentEpoch + 1 ||
      !sameJson(delayed.physicalIds, firstOwners[0].physicalIds) ||
      (Object.hasOwn(delayed, 'live') && delayed.live !== true) ||
      delayed.leaseLiveAtCapture !== true ||
      delayed.releaseReason !== 'restored' ||
      delayed.leaseLiveAtRelease !== false ||
      delayed.staleRefused !== true ||
      delayed.detached !== true ||
      !sameBinding(delayed.currentBefore, restored) ||
      !sameBinding(delayed.currentAfter, restored) ||
      receipt.stages
        .slice(3)
        .some(
          (stage) =>
            !sameBinding(stage.mainPresentation, restored) ||
            stage.presentation.epoch !== receipt.stages[2].presentation.epoch ||
            !sameJson(stage.commit, receipt.stages[2].commit),
        ) ||
      events.some(
        (event, index) =>
          !event ||
          !Number.isSafeInteger(event.order) ||
          event.order <= 0 ||
          !Number.isSafeInteger(event.at) ||
          event.at <= 0 ||
          (index > 0 &&
            (event.order <= events[index - 1].order || event.at < events[index - 1].at)),
      ) ||
      delayed.released.at - delayed.captured.at >= 10000 ||
      !validOutput(recovery?.before) ||
      !validOutput(recovery?.after) ||
      recovery.after.revision <= recovery.before.revision ||
      recovery.after.token === recovery.before.token ||
      recovery.after.nativeBytes <= recovery.before.nativeBytes ||
      !sameBinding(recovery.probe, restored) ||
      recovery.probe.input !== 'f' ||
      recovery.probe.applied !== true ||
      recovery.probe.provenance !== 'owned-native-editor-redraw' ||
      recovery.probe.outputBefore !== recovery.before.nativeBytes ||
      recovery.probe.deliveryBefore !== recovery.before.deliveryOrder ||
      recovery.before.deliveryOrder < lastDeliveryOrder ||
      events.some((event) => event.order === recovery.before.deliveryOrder) ||
      recovery.before.deliveryOrder >= recovery.probe.order ||
      !Array.isArray(recovery.deliveries) ||
      recovery.deliveries.length === 0 ||
      recovery.deliveries.some(
        (delivery, index) =>
          !sameBinding(delivery, restored) ||
          !Number.isSafeInteger(delivery.bytes) ||
          delivery.bytes <= 0 ||
          !Number.isSafeInteger(delivery.nativeBytes) ||
          delivery.nativeBytes - delivery.bytes !==
            (index === 0
              ? recovery.before.nativeBytes
              : recovery.deliveries[index - 1].nativeBytes),
      ) ||
      !validRendererRecovery(recovery, restored, receipt.stages[2].presentation.epoch) ||
      recovery.after.deliveryOrder !== recovery.deliveries.at(-1)?.order ||
      recovery.after.nativeBytes !== recovery.deliveries.at(-1)?.nativeBytes
    )
      throw new Error(`Missing delayed native attachment or renderer recovery evidence for ${key}`)
    lastRendererEpoch = previousEpoch
    lastMainEpoch = previousMainEpoch
    lastDeliveryOrder = recovery.after.deliveryOrder
    previousFreshActions = freshActions
    seen.add(key)
  }
  for (const { recovery } of receipts) {
    const order = recovery.before.deliveryOrder
    if (order > 0 && allWrites.some((write) => write.order === order))
      throw new Error('Recovery delivery order already used by a terminal write')
  }
  if (evidence.cancelled === true || evidence.readiness !== undefined) {
    if (
      (evidence.cancelled === true && receipts.length !== 0) ||
      !Array.isArray(evidence.readiness) ||
      evidence.readiness.length !== 2 ||
      evidence.readiness.some((stage, index) => {
        const owner = firstOwners[index]
        const presentation = stage?.presentation
        const main = stage?.mainPresentation
        const prior = evidence.readiness[index - 1]
        const observed = presentationByRendererEpoch.get(presentation?.epoch)
        return (
          stage?.ready !== true ||
          !presentation ||
          !main ||
          main.live !== true ||
          ['remote', 'sessionId', 'terminalId'].some(
            (key) => presentation[key] !== owner[key] || main[key] !== owner[key],
          ) ||
          (adapter?.validPresentation && !adapter.validPresentation(presentation, 'surface')) ||
          presentation.path !== 'surface' ||
          presentation.theme !== 'light' ||
          presentation.account !== 'isolated-native-fixture' ||
          presentation.visible !== true ||
          !Number.isSafeInteger(presentation.epoch) ||
          presentation.epoch <= (prior?.presentation.epoch ?? 0) ||
          (observed &&
            ['terminalId', 'path', 'theme'].some((key) => observed[key] !== presentation[key])) ||
          !validBinding(main) ||
          main.epoch <= (prior?.mainPresentation.epoch ?? 0) ||
          (terminalByEpoch.has(main.epoch) &&
            terminalByEpoch.get(main.epoch) !== main.terminalId) ||
          stage.displayedTerminalId !== owner.terminalId ||
          stage.selectedSessionId !== owner.sessionId
        )
      })
    )
      throw new Error(
        evidence.cancelled === true
          ? 'Cancellation did not observe both committed native owners'
          : 'Incomplete committed vault navigation evidence for readiness',
      )
  }
  if (evidence.cancelled !== true && seen.size !== expected.size)
    throw new Error('Missing vault navigation receipt')
  const cleanup = evidence.cleanup
  if (
    !cleanup ||
    ['electronClosed', 'bridgeClosed', 'listenersAbsent', 'rootRemoved'].some(
      (key) => cleanup[key] !== true,
    ) ||
    !Array.isArray(cleanup.owners) ||
    cleanup.owners.length !== 2 ||
    cleanup.owners.some(
      (owner, index) =>
        ['remote', 'sessionId', 'terminalId', 'physicalIds'].some(
          (key) => !sameJson(owner?.[key], firstOwners[index][key]),
        ) ||
        ['drained', 'processesAbsent', 'groupAbsent', 'profileRemoved'].some(
          (key) => owner[key] !== true,
        ),
    )
  )
    throw new Error('Incomplete retained native owner cleanup')
  return evidence
}
