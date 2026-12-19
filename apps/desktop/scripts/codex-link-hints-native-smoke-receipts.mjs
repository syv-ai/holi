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

const interruptionStages = ['held', 'interrupted', 'recovery']
const isNonemptyString = (value) => typeof value === 'string' && value.trim().length > 0
const sameJson = (left, right) => JSON.stringify(left) === JSON.stringify(right)

export function validateActiveResponseInterruptionReceipts(receipts) {
  if (!Array.isArray(receipts)) throw new TypeError('Interruption receipts must be an array')
  const expected = new Set(paths.flatMap((path) => themes.map((theme) => `${path}:${theme}`)))
  const seen = new Set()
  for (const receipt of receipts) {
    const key = `${receipt?.path}:${receipt?.theme}`
    const stagesForReceipt = interruptionStages.map((name) => receipt?.[name])
    const owner = stagesForReceipt[0]?.owner
    const native = stagesForReceipt[0]?.native
    const launch = stagesForReceipt[0]?.launch
    const validNative = (identity) =>
      Number.isSafeInteger(identity?.pid) &&
      identity.pid > 1 &&
      Number.isSafeInteger(identity?.ppid) &&
      identity.ppid > 0 &&
      Number.isSafeInteger(identity?.pgid) &&
      identity.pgid > 0 &&
      isNonemptyString(identity?.start) &&
      isNonemptyString(identity?.command) &&
      identity.alive === true
    const validWrites = (writes) =>
      Array.isArray(writes) &&
      writes.every(
        (write) =>
          typeof write?.id === 'string' &&
          isNonemptyString(write.id) &&
          typeof write.data === 'string',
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
          isNonemptyString(request.threadId),
      ) &&
      Number.isSafeInteger(stage.stream.requestIndex) &&
      stage.stream.requestIndex > 0 &&
      isNonemptyString(stage.stream.threadId) &&
      stage.stream.threadId === stagesForReceipt[0]?.stream?.threadId &&
      stage.requests[stage.stream.requestIndex - 1]?.source === 'user' &&
      stage.requests[stage.stream.requestIndex - 1]?.threadId === stage.stream.threadId &&
      Array.isArray(stage.opened) &&
      stage.opened.every(isNonemptyString) &&
      sameJson(stage.opened, stagesForReceipt[0]?.opened) &&
      validWrites(stage.writes) &&
      Array.isArray(stage.recognized) &&
      stage.recognized.length > 0 &&
      stage.recognized.every(isNonemptyString) &&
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
      stage.launch.argv.length > 0 &&
      stage.launch.argv.every((arg) => typeof arg === 'string') &&
      stage.launchCount === stagesForReceipt[0]?.launchCount
    const sameIdentity = (stage) =>
      sameJson(stage.owner, owner) &&
      sameJson(stage.native, native) &&
      sameJson(stage.launch, launch)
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
    const recognizedText = (strings, expectedText) => {
      const normalize = (text) => text.toLowerCase().replace(/[\s\p{P}]/gu, '')
      return normalize(strings.join(' ')).includes(normalize(expectedText))
    }
    if (
      !expected.has(key) ||
      seen.has(key) ||
      !paths.includes(receipt?.path) ||
      !themes.includes(receipt?.theme) ||
      !owner ||
      !isNonemptyString(owner.sessionId) ||
      !isNonemptyString(owner.terminalId) ||
      !Number.isSafeInteger(native?.pid) ||
      !validNative(native) ||
      !Number.isSafeInteger(launch?.pid) ||
      launch.pid !== native.pid ||
      !Array.isArray(launch?.argv) ||
      !Number.isSafeInteger(launch?.contextIndex) ||
      !Number.isSafeInteger(stagesForReceipt[0]?.launchCount) ||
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
      escapeDelta[0].id !== owner.terminalId ||
      escapeDelta[0].data !== '\u001b' ||
      !validWrites(recoveryWrites) ||
      recoveryWrites.length < interruptedWrites.length ||
      !interruptedWrites.every((write, index) => sameJson(write, recoveryWrites[index])) ||
      recoveryWrites
        .slice(interruptedWrites.length)
        .some((write) => write.id !== owner.terminalId) ||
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
      !recognizedText(stagesForReceipt[0].recognized, 'Held-open synthetic response.') ||
      !recognizedText(stagesForReceipt[2].recognized, 'Allow this tool? Yes No. command example')
    )
      throw new Error(`Incomplete active-response interruption evidence for ${key}`)
    seen.add(key)
  }
  if (seen.size !== expected.size) throw new Error('Missing active-response interruption receipt')
  return receipts
}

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
      !/^p[0-9a-f]{12}$/.test(receipt.sessionId) ||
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
          !/^p[0-9a-f]{12}$/.test(stage.sessionId) ||
          stage.sessionId !== first?.sessionId ||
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

export function validateVaultNavigationReceipts(evidence) {
  const receipts = evidence?.receipts
  if (!Array.isArray(receipts)) throw new TypeError('Navigation receipts must be an array')
  const expected = new Set(paths.flatMap((path) => themes.map((theme) => `${path}:${theme}`)))
  const seen = new Set()
  const remotes = ['fixture/codex-links', 'fixture/codex-links-other']
  const names = [
    'initial-a',
    'rejected-b',
    'rejected-restored-a',
    'rejected-after-fresh-discovery',
    'fresh-activation',
  ]
  const firstOwners =
    evidence.cancelled === true ? evidence.owners : receipts[0]?.stages?.[0]?.owners
  const validOwner = (owner, index) => {
    const physical = owner?.physicalIds?.[0]
    const native = owner?.native
    return (
      owner?.remote === remotes[index] &&
      /^p[0-9a-f]{12}$/.test(owner.sessionId) &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(owner.terminalId) &&
      owner.registered === true &&
      owner.ready === true &&
      owner.physicalIds.length === 1 &&
      physical.remote === owner.remote &&
      physical.sessionId === owner.sessionId &&
      physical.terminalId === owner.terminalId &&
      isNonemptyString(physical.generation) &&
      physical.receipt === null &&
      Number.isSafeInteger(native?.pid) &&
      native.pid > 1 &&
      native.pid === physical.nativePid &&
      Number.isSafeInteger(native.ppid) &&
      native.ppid > 0 &&
      Number.isSafeInteger(native.pgid) &&
      native.pgid > 0 &&
      isNonemptyString(native.start) &&
      isNonemptyString(native.command) &&
      native.alive === true &&
      Array.isArray(owner.writes)
    )
  }
  if (
    !Array.isArray(firstOwners) ||
    firstOwners.length !== 2 ||
    !firstOwners.every(validOwner) ||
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
  })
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
    let previousEpoch = 0
    let previousMainEpoch = 0
    for (const [index, stage] of receipt.stages.entries()) {
      const owner = firstOwners[index === 1 ? 1 : 0]
      const presentation = stage?.presentation
      const main = stage?.mainPresentation
      const epochAdvanced = index < 3
      if (
        stage?.stage !== names[index] ||
        !Array.isArray(stage.owners) ||
        stage.owners.length !== 2 ||
        !stage.owners.every(
          (current, ownerIndex) =>
            validOwner(current, ownerIndex) &&
            sameJson(identity(current), identity(firstOwners[ownerIndex])) &&
            sameJson(current.writes, first.owners[ownerIndex].writes),
        ) ||
        !presentation ||
        !main ||
        ['remote', 'sessionId', 'terminalId'].some(
          (field) => presentation[field] !== owner[field] || main[field] !== owner[field],
        ) ||
        presentation.path !== receipt.path ||
        presentation.theme !== receipt.theme ||
        presentation.account !== 'isolated-native-fixture' ||
        presentation.visible !== true ||
        main.live !== true ||
        !Number.isSafeInteger(presentation.epoch) ||
        !Number.isSafeInteger(main.epoch) ||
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
        !sameJson(stage.writesBefore, first.writesBefore)
      )
        throw new Error(`Incomplete committed vault navigation evidence for ${key}:${names[index]}`)
      previousEpoch = presentation.epoch
      previousMainEpoch = main.epoch
    }
    seen.add(key)
  }
  if (evidence.cancelled === true) {
    if (
      receipts.length !== 0 ||
      !Array.isArray(evidence.readiness) ||
      evidence.readiness.length !== 2 ||
      evidence.readiness.some((stage, index) => {
        const owner = firstOwners[index]
        const presentation = stage?.presentation
        const main = stage?.mainPresentation
        const prior = evidence.readiness[index - 1]
        return (
          stage?.ready !== true ||
          !presentation ||
          !main ||
          main.live !== true ||
          ['remote', 'sessionId', 'terminalId'].some(
            (key) => presentation[key] !== owner[key] || main[key] !== owner[key],
          ) ||
          presentation.path !== 'surface' ||
          presentation.theme !== 'light' ||
          presentation.account !== 'isolated-native-fixture' ||
          presentation.visible !== true ||
          !Number.isSafeInteger(presentation.epoch) ||
          presentation.epoch <= (prior?.presentation.epoch ?? 0) ||
          !Number.isSafeInteger(main.epoch) ||
          main.epoch <= (prior?.mainPresentation.epoch ?? 0) ||
          stage.displayedTerminalId !== owner.terminalId ||
          stage.selectedSessionId !== owner.sessionId
        )
      })
    )
      throw new Error('Cancellation did not observe both committed native owners')
  } else if (seen.size !== expected.size) throw new Error('Missing vault navigation receipt')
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
