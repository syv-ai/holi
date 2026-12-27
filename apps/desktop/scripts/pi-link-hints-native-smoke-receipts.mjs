import { posix } from 'node:path'
import {
  fixtureSessionId,
  validFixtureTerminalId,
  validNative,
} from './native-process-identity.mjs'

const fixtureTerminalId = 'native-pi-hint-terminal'
const fixtureUrl = 'https://example.invalid/fixture'
const paths = ['surface', 'agents']
const themes = ['light', 'dark']
const stages = ['initial-a', 'rejected-b', 'rejected-restored-a', 'fresh-activation']
const accounts = [
  'isolated-native-fixture',
  'other',
  'isolated-native-fixture',
  'isolated-native-fixture',
]

import { validatePointerActivationReceipts as validateTerminalPointerActivationReceipts } from './terminal-pointer-receipts.mjs'

const interruptionStages = ['held', 'interrupted', 'recovery']
const isNonemptyString = (value) => typeof value === 'string' && value.trim().length > 0
const sameJson = (left, right) => JSON.stringify(left) === JSON.stringify(right)

export function validateActiveResponseInterruptionReceipts(receipts) {
  if (!Array.isArray(receipts)) throw new TypeError('Interruption receipts must be an array')
  const recoveryReply = 'Native fixture says hello.'
  const maxArrayLength = 2 ** 32 - 1
  const probeAndPi = 2
  const contexts = new Map()
  const policies = new Set()
  const processes = new Set()
  const conversations = new Set()
  const sessions = new Set()
  const terminals = new Set()
  const expected = new Set(paths.flatMap((path) => themes.map((theme) => `${path}:${theme}`)))
  const seen = new Set()
  for (const receipt of receipts) {
    const key = `${receipt?.path}:${receipt?.theme}`
    const stagesForReceipt = interruptionStages.map((name) => receipt?.[name])
    const owner = stagesForReceipt[0]?.owner
    const native = stagesForReceipt[0]?.native
    const launch = stagesForReceipt[0]?.launch
    const argv = launch?.argv
    const validWrites = (writes) =>
      Array.isArray(writes) &&
      writes.every(
        (write) =>
          validFixtureTerminalId(write?.id) &&
          Object.keys(write).length === 2 &&
          Object.hasOwn(write, 'id') &&
          Object.hasOwn(write, 'data') &&
          typeof write.data === 'string' &&
          write.data.length <= 65536,
      )
    const validStage = (stage, ordinal, requestCount, closed, completed) =>
      stage?.stream?.ordinal === ordinal &&
      stage.stream.started === true &&
      stage.stream.closed === closed &&
      stage.stream.completed === completed &&
      stage.requestCount === requestCount &&
      Array.isArray(stage.opened) &&
      stage.opened.every((url) => url === fixtureUrl) &&
      sameJson(stage.opened, stagesForReceipt[0]?.opened) &&
      validWrites(stage.writes) &&
      Array.isArray(stage.recognized) &&
      stage.recognized.length > 0 &&
      stage.recognized.every((line) => isNonemptyString(line) && line.isWellFormed()) &&
      stage.owner?.account === 'isolated-native-fixture' &&
      stage.owner?.remote === 'native-fixture/pi-links' &&
      stage.owner?.provider === 'pi' &&
      isNonemptyString(stage.owner?.sessionId) &&
      isNonemptyString(stage.owner?.terminalId) &&
      validNative(stage.native) &&
      stage.native.pid === stage.launch?.pid &&
      Number.isSafeInteger(stage.launch?.contextIndex) &&
      stage.launch.contextIndex >= 0 &&
      stage.launch.contextIndex < maxArrayLength &&
      Array.isArray(stage.launch?.argv) &&
      stage.launch.argv.every(
        (arg) =>
          typeof arg === 'string' &&
          arg.isWellFormed() &&
          !arg.includes('\0') &&
          !arg.startsWith('--model='),
      ) &&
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
    const recoveryDelta = Array.isArray(recoveryWrites)
      ? recoveryWrites.slice(interruptedWrites?.length)
      : []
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
      typeof owner.sessionId !== 'string' ||
      !fixtureSessionId.test(owner.sessionId) ||
      !validFixtureTerminalId(owner.terminalId) ||
      !Number.isSafeInteger(native?.pid) ||
      !validNative(native) ||
      !Number.isSafeInteger(launch?.pid) ||
      launch.pid !== native.pid ||
      !Array.isArray(argv) ||
      typeof argv[1] !== 'string' ||
      !argv[1].startsWith('/') ||
      !argv[1].endsWith('/policy.sb') ||
      argv[1] === '/policy.sb' ||
      posix.normalize(argv[1]) !== argv[1] ||
      typeof argv[2] !== 'string' ||
      !argv[2].startsWith('/') ||
      !argv[2].endsWith('/dist/bundle/cli.js') ||
      posix.normalize(argv[2]) !== argv[2] ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(argv[16]) ||
      !isNonemptyString(argv[18]) ||
      argv[18].startsWith('-') ||
      !sameJson(argv, [
        '-f',
        argv[1],
        argv[2],
        '--model',
        'openai/fixture-model',
        '--models',
        'openai/fixture-model,openai/fixture-model-two',
        '--no-tools',
        '--no-extensions',
        '--no-skills',
        '--no-prompt-templates',
        '--no-context-files',
        '--no-mcp',
        '--session-dir',
        argv[1].slice(0, -'policy.sb'.length) + 'sessions',
        '--session-id',
        argv[16],
        '--append-system-prompt',
        argv[18],
        '--',
        `Held initial ${receipt.path}-${receipt.theme}`,
      ]) ||
      !Number.isSafeInteger(launch?.contextIndex) ||
      !Number.isSafeInteger(stagesForReceipt[0]?.launchCount) ||
      stagesForReceipt[0].launchCount < probeAndPi ||
      stagesForReceipt[0].launchCount > maxArrayLength ||
      !validStage(stagesForReceipt[0], 1, 1, false, false) ||
      !validStage(stagesForReceipt[1], 1, 1, true, false) ||
      !validStage(stagesForReceipt[2], 2, 2, true, true) ||
      !stagesForReceipt.every(sameIdentity) ||
      !prefix ||
      escapeDelta?.length !== 1 ||
      escapeDelta[0].id !== owner.terminalId ||
      escapeDelta[0].data !== '\u001b' ||
      !validWrites(recoveryWrites) ||
      recoveryWrites.length < interruptedWrites.length ||
      !interruptedWrites.every((write, index) => sameJson(write, recoveryWrites[index])) ||
      recoveryDelta.some((write) => write.id !== owner.terminalId) ||
      recoveryDelta.map((write) => write.data).join('') !== prompt + '\r' ||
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
      recognizedText(stagesForReceipt[0].recognized, recoveryReply) ||
      recognizedText(stagesForReceipt[1].recognized, recoveryReply) ||
      !recognizedText(stagesForReceipt[2].recognized, recoveryReply)
    )
      throw new Error(`Incomplete active-response interruption evidence for ${key}`)
    if (argv[2] !== receipts[0].held.launch.argv[2])
      throw new Error('Inconsistent Pi interruption bundle path')
    if (argv[18] !== receipts[0].held.launch.argv[18])
      throw new Error('Inconsistent Pi interruption system prompt')
    const processKey = `${native.pid}:${native.start.trim()}`
    if (processes.has(processKey)) throw new Error('Reused Pi interruption process')
    processes.add(processKey)
    const conversation = argv[16].toLowerCase()
    if (conversations.has(conversation)) throw new Error('Reused Pi interruption conversation')
    conversations.add(conversation)
    const session = owner.sessionId
    const terminal = owner.terminalId
    if (sessions.has(session) || terminals.has(terminal))
      throw new Error('Reused Pi interruption owner')
    sessions.add(session)
    terminals.add(terminal)
    const policy = argv[1]
    if (contexts.has(launch.contextIndex) || policies.has(policy))
      throw new Error('Reused Pi interruption context')
    contexts.set(launch.contextIndex, receipt)
    policies.add(policy)
    seen.add(key)
  }
  if (seen.size !== expected.size) throw new Error('Missing active-response interruption receipt')
  const ordered = [...contexts.values()].sort(
    (a, b) => a.held.launch.contextIndex - b.held.launch.contextIndex,
  )
  for (let i = 1; i < ordered.length; i++) {
    const previous = ordered[i - 1].recovery
    const current = ordered[i].held
    if (current.launchCount - previous.launchCount < 2 * probeAndPi)
      throw new Error('Inconsistent Pi interruption launch count')
    if (current.opened.length - previous.opened.length < 4)
      throw new Error('Inconsistent Pi interruption opening count')
    for (const field of ['writes', 'opened']) {
      if (!sameJson(previous[field], current[field].slice(0, previous[field].length)))
        throw new Error('Inconsistent Pi interruption history: ' + field)
    }
  }
  return receipts
}

const validBridgeWrite = (data) =>
  typeof data === 'string' && data.length <= 65536 && JSON.stringify({ data }).length <= 65536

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
        return (
          stage.stage !== stages[index] ||
          stage.account !== accounts[index] ||
          stage.sessionId !== 'native-pi-hint-session' ||
          stage.terminalId !== fixtureTerminalId ||
          !validNative(native) ||
          native.pid !== first.native?.pid ||
          native.ppid !== first.native?.ppid ||
          native?.pgid !== first.native?.pgid ||
          native?.start !== first.native?.start ||
          native?.command !== first.native?.command ||
          !Array.isArray(stage.opened) ||
          !Array.isArray(stage.writes) ||
          (index < 3 && stage.opened.length !== 0) ||
          (index === 3 && (stage.opened.length !== 1 || stage.opened[0] !== fixtureUrl)) ||
          !Array.isArray(stage.writesBefore) ||
          !stage.writesBefore.every(validBridgeWrite) ||
          stage.writes.length !== stage.writesBefore.length ||
          stage.writes.some((write, writeIndex) => write !== stage.writesBefore[writeIndex])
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
        if (previous.some((write, index) => stage.writesBefore[index] !== write))
          throw new Error('Inconsistent Pi account input history')
        previous = stage.writes
      }
    }
  }
  return receipts
}

function pointerWrite(data) {
  if (!validBridgeWrite(data)) throw new Error('Invalid Pi pointer input')
  return { id: fixtureTerminalId, data }
}

export function validatePointerActivationReceipts(receipts) {
  if (receipts.some((receipt) => receipt.terminalId !== fixtureTerminalId))
    throw new Error('Unexpected Pi pointer terminal')
  return validateTerminalPointerActivationReceipts(
    receipts.map((receipt) => ({
      ...receipt,
      activations: receipt.activations.map((activation) => ({
        ...activation,
        writesBefore: activation.writesBefore.map(pointerWrite),
        writes: activation.writes.map(pointerWrite),
      })),
    })),
    {
      account: 'isolated-native-fixture',
      remote: 'native-fixture/pi-links',
      provider: 'pi',
      sessionId: 'native-pi-hint-session',
    },
  )
}
