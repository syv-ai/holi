import { posix } from 'node:path'
import { runVaultNavigation } from './codex-link-hints-native-smoke-navigation.mjs'
import { validateVaultNavigationReceipts } from './codex-link-hints-native-smoke-receipts.mjs'

const remotes = ['native-fixture/pi-links', 'native-fixture/pi-links-other']
const valueOptions = new Set([
  '--append-system-prompt',
  '--system-prompt',
  '--model',
  '--provider',
  '--thinking',
  '--mode',
  '--session',
  '--session-id',
  '--fork',
  '--name',
  '--export',
  '--extension',
  '--skill',
  '--theme',
  '--tools',
  '--session-dir',
  '--api-key',
  '--models',
  '--exclude-tools',
  '--prompt-template',
  '--use-theme',
  '--tui-mode',
  '-n',
  '-e',
  '-t',
  '-xt',
])
const hasEffectiveLaunchOptions = (argv, model, sessionId) => {
  const missingIsolation = new Set([
    '--no-tools',
    '--no-extensions',
    '--no-skills',
    '--no-prompt-templates',
    '--no-context-files',
    '--no-mcp',
  ])
  let hasModelList = false
  let selectedModel
  let selectedSession
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]
    if (argument === '--') break
    missingIsolation.delete(argument)
    if (argument === '--models') {
      if (hasModelList || argv[index + 1] !== 'openai/fixture-model,openai/fixture-model-two')
        return false
      hasModelList = true
    }
    if (argument === '--model') selectedModel = argv[index + 1]
    if (argument === '--session-id') selectedSession = argv[index + 1]
    if (
      ['--no-session', '--session', '--fork', '--resume', '-r', '--continue', '-c'].includes(
        argument,
      )
    )
      return false
    if (valueOptions.has(argument)) index += 1
  }
  return (
    hasModelList &&
    missingIsolation.size === 0 &&
    selectedModel === model &&
    selectedSession === sessionId
  )
}
const ready = (context) => {
  const native = context?.snapshot?.native
  const owners = native?.filter((item) => item.hostSession === context.sessionId)
  const probes = native?.filter((item) => !item.hostSession)
  return Boolean(
    context?.registered === true &&
    owners?.length === 1 &&
    probes?.length === 1 &&
    probes[0].receipt?.drained === true &&
    !probes[0].failure &&
    !owners[0].receipt &&
    !owners[0].failure &&
    context.snapshot.trustObservations.denied === true &&
    context.snapshot.trustObservations.launches.length === 1 &&
    !context.snapshot.trustObservations.launches[0].error &&
    context.modelRequests.length > 0 &&
    context.modelStreams.length > 0 &&
    context.modelStreams.every((stream) => stream.completed && stream.closed) &&
    context.output.includes('https://example.invalid/fixture'),
  )
}
const ownerEvidence = (context) => ({
  pi: {
    conversationId: context.sessions.find((session) => session.id === context.sessionId)
      ?.conversationId,
    trustDenied: context.snapshot.trustObservations.denied,
    modelCompleted: context.modelStreams.every((stream) => stream.completed && stream.closed),
    containment: context.snapshot.native
      .filter((item) => !item.hostSession)
      .map((item) => ({
        nativePid: item.nativePid,
        stateDirectory: item.stateDirectory,
        receipt: item.receipt,
        failure: item.failure ?? null,
      })),
  },
})
const adapter = {
  remotes,
  provider: 'pi',
  settleQuietMs: 600,
  ready,
  ownerEvidence,
  state: 'piHintFixtureState',
  remember: 'piHintRemember',
  activateRemembered: 'piHintActivateRemembered',
  validTerminal: (id) =>
    /^pi-[0-9a-f]{12}:codex-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      id,
    ),
  distinctOwners: (a, b) =>
    a.physicalIds[0].stateDirectory !== b.physicalIds[0].stateDirectory &&
    a.pi.conversationId.toLowerCase() !== b.pi.conversationId.toLowerCase(),
  validPhysical: (owner) => {
    const physical = owner.physicalIds[0]
    const probe = owner.pi?.containment?.[0]
    return Boolean(
      typeof physical.stateDirectory === 'string' &&
      posix.isAbsolute(physical.stateDirectory) &&
      !physical.stateDirectory.includes('\0') &&
      posix.normalize(physical.stateDirectory) === physical.stateDirectory &&
      physical.stateDirectory.endsWith('/pty-state-1') &&
      Array.isArray(physical.argv) &&
      physical.argv.every((arg) => typeof arg === 'string' && !arg.includes('\0')) &&
      physical.argv.filter((arg) => arg === '--model').length === 1 &&
      physical.argv.filter((arg) => arg === '--session-id').length === 1 &&
      hasEffectiveLaunchOptions(physical.argv, 'openai/fixture-model', owner.pi?.conversationId) &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        owner.pi?.conversationId,
      ) &&
      physical.failure === null &&
      owner.pi?.trustDenied === true &&
      owner.pi.modelCompleted === true &&
      Array.isArray(owner.pi.containment) &&
      owner.pi.containment.length === 1 &&
      Number.isSafeInteger(probe?.nativePid) &&
      probe.nativePid > 1 &&
      probe.nativePid !== physical.nativePid &&
      probe.receipt?.drained === true &&
      probe.failure === null &&
      probe.stateDirectory === physical.stateDirectory.replace(/pty-state-1$/, 'probe-state-1'),
    )
  },
  validPresentation: (presentation, path) =>
    presentation.provider === 'pi' && presentation.caller === path,
  validAdmissionWrite(write) {
    if (
      Object.hasOwn(write, 'attachmentEpoch') &&
      (!Number.isSafeInteger(write.attachmentEpoch) || write.attachmentEpoch <= 0)
    )
      return false
    if (!Object.hasOwn(write, 'leaseId')) return true
    if (typeof write.leaseId !== 'string') return false
    const epoch = Number(/^presentation-([1-9][0-9]*)$/.exec(write.leaseId)?.[1])
    return (
      Number.isSafeInteger(epoch) &&
      (!Object.hasOwn(write, 'presentationEpoch') || write.presentationEpoch === epoch)
    )
  },
  validWrite: (write, replay) =>
    write.leaseId === replay.leaseId && write.attachmentEpoch === replay.attachmentEpoch,
  identity: (owner) => ({ pi: owner.pi }),
}

export function runPiVaultNavigation(options) {
  return runVaultNavigation({ ...options, adapter })
}

export function validatePiVaultNavigationReceipts(evidence) {
  return validateVaultNavigationReceipts(evidence, adapter)
}
