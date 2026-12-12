import { createHash, randomUUID } from 'node:crypto'
import xterm from '@xterm/headless'
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { producerCommandFailure, runProducerCommand } from './producer-command.mjs'
import { reviewedCodexTuiRelease, verifyCodexTuiProvenance } from './codex-tui-provenance.mjs'

const names = ['success', 'approval-cancel', 'closed-session-notify', 'leave-isolation']
const FOLDER_TRUST_PROMPT = 'Trust this folder? 1. Trust and continue 2. Quit'
const HOOKS_REVIEW_PROMPT =
  "Hooks need review <count> hooks are new or changed. Hooks can run outside the sandbox after you trust them. 1. Review hooks 2. Trust all and continue 3. Continue without trusting (hooks won't run) enter confirm esc skip"
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
const normalizedOutput = (bytes) =>
  bytes
    .toString('utf8')
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, '')
    .replace(/\s+/g, '')
    .toLowerCase()
const promptWasObserved = (text, prompt) =>
  prompt === FOLDER_TRUST_PROMPT
    ? text.includes('trustthisfolder?') &&
      text.includes('1.trustandcontinue') &&
      text.includes('2.quit')
    : (text.includes('hooksneedreview') ||
        (text.includes('hooks') && text.includes('eedreview'))) &&
      /\d+hooksareneworchanged/.test(text) &&
      text.includes('1.reviewhooks') &&
      text.includes('2.trustallandcontinue') &&
      text.includes("3.continuewithouttrusting(hookswon'trun)") &&
      text.includes('enterconfirm') &&
      text.includes('escskip')

const codexTuiScreen = async (raw) => {
  const terminal = new xterm.Terminal({
    cols: 120,
    rows: 40,
    allowProposedApi: true,
    scrollback: 0,
  })
  try {
    await new Promise((resolve, reject) => {
      try {
        terminal.write(raw, resolve)
      } catch (error) {
        reject(error)
      }
    })
    const buffer = terminal.buffer.active
    const rows = Array.from({ length: buffer.length }, (_, row) => {
      const line = buffer.getLine(row)
      return line
        ? Array.from(
            { length: line.length },
            (_, column) => line.getCell(column)?.getChars() ?? '',
          ).join('')
        : ''
    })
    return { rows, cursorRow: buffer.cursorY }
  } finally {
    terminal.dispose()
  }
}

export async function inspectCodexTuiEvidence(bytes, receipt, identity) {
  if (!Buffer.isBuffer(bytes) || bytes.length > 4 * 1024 * 1024)
    throw new Error('Native evidence size exceeded')
  const proof = JSON.parse(bytes)
  if (
    proof.schema !== 'holi.codex-tui-producer.v1' ||
    proof.runId !== identity.runId ||
    proof.nonce !== identity.nonce ||
    !Number.isSafeInteger(proof.workerPid) ||
    proof.workerPid <= 1
  )
    throw new Error('Native worker identity mismatch')
  const scenarios = Array.isArray(proof.scenarios) ? proof.scenarios : []
  const contexts = scenarios.flatMap((scenario) =>
    Array.isArray(scenario?.contexts) ? scenario.contexts : [],
  )
  const protocolShape =
    Array.isArray(proof.scenarios) &&
    proof.scenarios.length <= names.length &&
    proof.scenarios.every(
      (scenario) =>
        scenario !== null &&
        typeof scenario === 'object' &&
        !Array.isArray(scenario) &&
        Array.isArray(scenario.contexts) &&
        scenario.contexts.length <= 2 &&
        scenario.contexts.every(
          (context) =>
            context !== null &&
            typeof context === 'object' &&
            !Array.isArray(context) &&
            Number.isSafeInteger(context.requestCount) &&
            context.requestCount > 0 &&
            context.requestCount <= 10_000 &&
            Array.isArray(context.native) &&
            context.native.length <= 2 &&
            context.native.every(
              (entry) =>
                entry !== null &&
                typeof entry === 'object' &&
                !Array.isArray(entry) &&
                Array.isArray(entry.argv) &&
                entry.argv.length <= 64 &&
                Array.isArray(entry.inputs) &&
                entry.inputs.length <= 32 &&
                Array.isArray(entry.fixtureConsents) &&
                entry.fixtureConsents.length <= 2 &&
                entry.fixtureConsents.every(
                  (consent) =>
                    consent !== null &&
                    typeof consent === 'object' &&
                    [FOLDER_TRUST_PROMPT, HOOKS_REVIEW_PROMPT].includes(consent.prompt) &&
                    typeof consent.root === 'string' &&
                    typeof consent.input === 'string' &&
                    Number.isSafeInteger(consent.outputOffset) &&
                    consent.outputOffset > 0,
                ) &&
                entry.inputs.every(
                  (input) =>
                    input !== null &&
                    typeof input === 'object' &&
                    typeof input.hex === 'string' &&
                    Number.isSafeInteger(input.outputOffset) &&
                    input.outputOffset >= 0,
                ),
            ) &&
            Array.isArray(context.consumed) &&
            context.consumed.length <= 100 &&
            context.consumed.every(
              (event) => event !== null && typeof event === 'object' && !Array.isArray(event),
            ) &&
            Array.isArray(context.changes) &&
            context.changes.length <= 100 &&
            context.changes.every((rows) => Array.isArray(rows) && rows.length <= 100) &&
            Array.isArray(context.received) &&
            context.received.length <= 100,
        ),
    )
  const native = contexts.flatMap((context) =>
    Array.isArray(context.native) ? context.native : [],
  )
  const settled =
    Array.isArray(proof.owners) &&
    proof.owners.every((owner) => owner.removed === true && owner.nativeDrained === true) &&
    receipt?.settled === true &&
    receipt.runId === identity.runId &&
    receipt.nonce === identity.nonce &&
    receipt.workerPid === proof.workerPid &&
    receipt.sha256 === digest(bytes) &&
    proof.cleanup?.bridgeClosed === true &&
    proof.cleanup?.contextsRemoved === true &&
    proof.cleanup?.nativeDrained === true &&
    contexts.every((context) => context.removed === true) &&
    native.every(
      (entry) =>
        entry.receipt?.drained === true &&
        ['supervisorPid', 'anchorPid', 'nativePid'].every(
          (key) => Number.isSafeInteger(entry.receipt[key]) && entry.receipt[key] > 1,
        ),
    )
  const submissionObserved = await Promise.all(
    native.map(async (entry) => {
      const returns = entry.inputs?.filter((input) => input.hex === '0d') ?? []
      if (returns.length < 3) return true
      const raw = Buffer.from(entry.rawBase64 ?? '', 'base64')
      const offset = returns[2].outputOffset
      if (!Number.isSafeInteger(offset) || offset > raw.length) return false
      const { rows, cursorRow } = await codexTuiScreen(raw.subarray(0, offset))
      const composer = normalizedOutput(Buffer.from(rows[cursorRow] ?? ''))
      const screen = normalizedOutput(Buffer.from(rows.join(' ')))
      return (
        cursorRow >= rows.length - 6 &&
        composer.startsWith('›replywithashortfixtureacknowledgement.') &&
        screen.includes('askcodextodoanything') &&
        !screen.includes('esctointerrupt') &&
        !screen.includes('working') &&
        !screen.includes('workedfor')
      )
    }),
  )
  const complete =
    settled &&
    protocolShape &&
    proof.classification === 'pass' &&
    scenarios.length === names.length &&
    names.every(
      (name, index) =>
        scenarios[index]?.name === name &&
        scenarios[index].status === 'pass' &&
        scenarios[index].contexts.length === (index < 2 ? 1 : 2),
    ) &&
    native.length === 6 &&
    native.every((entry, entryIndex) => {
      const raw = Buffer.from(entry.rawBase64 ?? '', 'base64')
      const returns = entry.inputs.flatMap((input, index) =>
        input.hex === '0d' ? [{ ...input, index }] : [],
      )
      const submittedPrompt = returns[2]
      return (
        !entry.failure &&
        raw.length > 0 &&
        raw.length <= 262144 &&
        digest(raw) === entry.sha256 &&
        Array.isArray(entry.argv) &&
        entry.argv.includes('--no-daemon') &&
        Array.isArray(entry.inputs) &&
        Array.isArray(entry.fixtureConsents) &&
        entry.fixtureConsents.length === 2 &&
        entry.fixtureConsents[0]?.prompt === FOLDER_TRUST_PROMPT &&
        entry.fixtureConsents[1]?.prompt === HOOKS_REVIEW_PROMPT &&
        typeof identity.root === 'string' &&
        entry.fixtureConsents.every((consent) => {
          if (typeof consent?.root !== 'string') return false
          const rel = relative(identity.root, consent.root)
          return /^context-[^/]+\/vault$/.test(rel) && !rel.startsWith('..') && !isAbsolute(rel)
        }) &&
        entry.fixtureConsents[0].root === entry.fixtureConsents[1].root &&
        entry.fixtureConsents.every((consent) => {
          const raw = Buffer.from(entry.rawBase64 ?? '', 'base64')
          return (
            consent.outputOffset <= raw.length &&
            promptWasObserved(
              normalizedOutput(raw.subarray(0, consent.outputOffset)),
              consent.prompt,
            )
          )
        }) &&
        entry.inputs.every(({ hex }) =>
          ['1b5b313b3152', '1b5b3f3075', '1b5b3f313b3263', '1b5b42', '1b', '0d'].includes(hex),
        ) &&
        entry.fixtureConsents[0].input === '\r' &&
        entry.fixtureConsents[1].input === '\x1b[B\r' &&
        entry.inputs.findIndex(
          ({ hex, outputOffset }) =>
            hex === '0d' && outputOffset >= entry.fixtureConsents[0].outputOffset,
        ) >= 0 &&
        entry.inputs.findIndex(
          ({ hex, outputOffset }) =>
            hex === '0d' && outputOffset >= entry.fixtureConsents[0].outputOffset,
        ) <
          entry.inputs.findIndex(
            ({ hex, outputOffset }) =>
              hex === '1b5b42' && outputOffset >= entry.fixtureConsents[1].outputOffset,
          ) &&
        entry.inputs.findIndex(
          ({ hex, outputOffset }) =>
            hex === '1b5b42' && outputOffset >= entry.fixtureConsents[1].outputOffset,
        ) <
          entry.inputs.findIndex(
            ({ hex, outputOffset }, index) =>
              hex === '0d' &&
              outputOffset >= entry.fixtureConsents[1].outputOffset &&
              index >
                entry.inputs.findIndex(
                  (candidate) =>
                    candidate.hex === '1b5b42' &&
                    candidate.outputOffset >= entry.fixtureConsents[1].outputOffset,
                ),
          ) &&
        (returns.length === 2 ||
          (returns.length === 3 &&
            returns[2].index > returns[1].index &&
            submissionObserved[entryIndex]))
      )
    }) &&
    scenarios[0].contexts[0].consumed?.some(
      (event) =>
        event.kind === 'turn' &&
        event.after?.some((row) => row.state === 'idle' && row.conversationId),
    ) &&
    scenarios[1].contexts[0].changes?.some((rows) =>
      rows.some((row) => row.state === 'needs-you'),
    ) &&
    scenarios[1].contexts[0].native[0].inputs.some(({ hex }) => hex === '1b')
  return { proof, native, settled, complete }
}

export async function runCodexTuiProducer({
  npm = 'npm',
  pnpm = 'pnpm',
  timeout = 300_000,
  adapter,
  evidencePath = process.env.HOLI_CODEX_TUI_EVIDENCE,
} = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'holi-codex-tui-proof-')))
  const artifact = resolve(
    evidencePath ??
      join(await mkdtemp(join(tmpdir(), 'holi-codex-tui-evidence-')), 'evidence.json'),
  )
  const identity = { runId: randomUUID(), nonce: randomUUID() }
  const evidence = {
    ...reviewedCodexTuiRelease,
    classification: 'setup-unavailable',
    provenance: null,
    native: null,
    cleanup: { rootRemoved: false, processesDrained: true },
    artifact,
  }
  const result = {
    get failed() {
      return evidence.classification !== 'pass'
    },
    evidence,
  }
  const deadline = Date.now() + timeout
  let unsettled
  let stage = 'setup'
  const env = {
    PATH: process.env.PATH,
    HOME: join(root, 'home'),
    CODEX_HOME: join(root, 'empty-codex'),
    TMPDIR: join(root, 'tmp'),
    TMP: join(root, 'tmp'),
    TEMP: join(root, 'tmp'),
    LANG: 'en_US.UTF-8',
    LC_ALL: 'en_US.UTF-8',
    TERM: 'xterm-256color',
    COREPACK_HOME: join(root, 'corepack'),
    npm_config_cache: join(root, 'npm-cache'),
    npm_config_userconfig: join(root, 'npmrc'),
    npm_config_globalconfig: join(root, 'global-npmrc'),
    npm_config_ignore_scripts: 'true',
    npm_config_audit: 'false',
    npm_config_fund: 'false',
  }
  const run = async (command, args, limit, extra = {}, worker = false) => {
    unsettled = 'Runner settlement missing'
    const value = await runProducerCommand(command, args, {
      cwd: worker ? resolve(import.meta.dirname, '..') : root,
      env: { ...env, ...extra },
      timeout: Math.min(limit, deadline - Date.now()),
      maxOutput: 1_048_576,
      adapter,
    })
    unsettled =
      value.cleanupError ??
      (worker && !value.notStarted ? 'Native worker settlement missing' : undefined)
    return value
  }
  try {
    if (process.platform !== 'darwin')
      throw new Error('Native TUI containment requires macOS Seatbelt')
    for (const directory of [
      env.HOME,
      env.CODEX_HOME,
      env.TMPDIR,
      env.COREPACK_HOME,
      env.npm_config_cache,
    ])
      await mkdir(directory, { mode: 0o700 })
    await writeFile(env.npm_config_userconfig, '', { mode: 0o600 })
    await writeFile(env.npm_config_globalconfig, '', { mode: 0o600 })
    await writeFile(
      join(env.COREPACK_HOME, 'lastKnownGood.json'),
      JSON.stringify({ pnpm: '10.8.1' }),
    )
    const installation = join(root, 'install')
    const installed = await run(
      npm,
      [
        'install',
        '--prefix',
        installation,
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
        `${reviewedCodexTuiRelease.package}@${reviewedCodexTuiRelease.version}`,
      ],
      60_000,
    )
    const installFailure = producerCommandFailure(installed, 'Pinned TUI installation')
    if (installFailure || unsettled) {
      evidence.detail = installFailure ?? unsettled
      evidence.diagnostics = installed.stderr
      return result
    }
    stage = 'provenance'
    evidence.provenance = verifyCodexTuiProvenance(installation)
    for (const [label, args] of [
      ['sourceHead', ['rev-parse', 'HEAD']],
      ['sourceDirty', ['status', '--porcelain']],
    ]) {
      const source = await runProducerCommand('git', args, {
        cwd: resolve(import.meta.dirname, '..'),
        env,
        timeout: Math.min(5000, deadline - Date.now()),
        maxOutput: 8192,
        adapter,
      })
      unsettled = source.cleanupError
      if (producerCommandFailure(source, 'Source provenance') || unsettled)
        throw new Error('Source provenance unavailable')
      evidence[label] = source.stdout.trim()
    }
    if (evidence.sourceDirty)
      throw new Error('Native acceptance requires a committed, clean source tree')
    const versionPolicy = join(root, 'version.sb')
    await writeFile(
      versionPolicy,
      `(version 1) (allow default) (deny network*) (deny file-write*) (allow file-write* (subpath ${JSON.stringify(root)}) (literal "/dev/null"))`,
    )
    const version = await run(
      '/usr/bin/sandbox-exec',
      ['-f', versionPolicy, evidence.provenance.executable, '--version'],
      10_000,
    )
    evidence.observedVersion = version.stdout.trim()
    if (
      producerCommandFailure(version, 'Native version probe') ||
      unsettled ||
      evidence.observedVersion !== `codex-cli ${reviewedCodexTuiRelease.version}`
    )
      throw new Error(
        `Unexpected native version probe: ${evidence.observedVersion}; ${version.stderr}`,
      )
    stage = 'native'
    const proofPath = join(root, 'native-evidence.json')
    const worker = await run(
      pnpm,
      [
        '--filter',
        '@holi/desktop',
        'exec',
        'vitest',
        'run',
        'src/plugins/agent/test/codex-tui-producer.test.ts',
        '--project',
        'node',
        '--reporter=verbose',
      ],
      170_000,
      {
        HOLI_CODEX_TUI_ROOT: root,
        HOLI_CODEX_TUI_BIN: evidence.provenance.executable,
        HOLI_CODEX_TUI_PROOF_OUTPUT: proofPath,
        HOLI_CODEX_TUI_RUN_ID: identity.runId,
        HOLI_CODEX_TUI_NONCE: identity.nonce,
      },
      true,
    )
    evidence.worker = worker
    const stat = await lstat(proofPath)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4 * 1024 * 1024)
      throw new Error('Invalid native evidence file')
    const receiptPath = join(root, 'tui-settlement.json')
    const receiptStat = await lstat(receiptPath)
    if (!receiptStat.isFile() || receiptStat.isSymbolicLink() || receiptStat.size > 8192)
      throw new Error('Invalid native settlement file')
    const bytes = await readFile(proofPath)
    const receipt = JSON.parse(await readFile(receiptPath, 'utf8'))
    const inspected = await inspectCodexTuiEvidence(bytes, receipt, { ...identity, root })
    evidence.native = inspected.proof
    evidence.settlement = receipt
    const absent = (pid) => {
      try {
        process.kill(pid, 0)
        return false
      } catch (error) {
        return error.code === 'ESRCH'
      }
    }
    if (
      !worker.cleanupError &&
      inspected.settled &&
      inspected.native.every(
        ({ receipt: owned }) =>
          absent(owned.supervisorPid) && absent(-owned.anchorPid) && absent(owned.nativePid),
      )
    )
      unsettled = undefined
    const failure = producerCommandFailure(worker, 'Native TUI worker')
    evidence.classification =
      !unsettled && inspected.complete && !failure
        ? 'pass'
        : worker.timedOut || worker.outputLimited || unsettled
          ? 'incomplete-proof'
          : inspected.proof.classification === 'observed-contract-error'
            ? 'observed-contract-error'
            : 'incomplete-proof'
    evidence.detail =
      failure ??
      (inspected.complete
        ? undefined
        : (inspected.proof.error ?? 'Native consumer proof incomplete'))
  } catch (error) {
    evidence.detail = String(error)
    evidence.classification =
      stage === 'setup'
        ? 'setup-unavailable'
        : stage === 'provenance'
          ? 'observed-contract-error'
          : 'incomplete-proof'
  } finally {
    try {
      await mkdir(dirname(artifact), { recursive: true, mode: 0o700 })
      const parent = await realpath(dirname(artifact))
      const rel = relative(root, parent)
      if (!rel || (!rel.startsWith('..') && !isAbsolute(rel)))
        throw new Error('Evidence must be outside runtime root')
      await writeFile(artifact, JSON.stringify(evidence, null, 2), { mode: 0o600 })
    } catch (error) {
      unsettled ??= `Evidence persistence failed: ${error}`
    }
    evidence.cleanup.processesDrained = !unsettled
    if (!unsettled) {
      try {
        await rm(root, { recursive: true, force: true })
        evidence.cleanup.rootRemoved = true
      } catch (error) {
        unsettled = String(error)
      }
    }
    if (unsettled) {
      evidence.firstFailure = evidence.classification
      evidence.classification = 'incomplete-proof'
      evidence.cleanup.retainedRoot = root
      evidence.cleanup.error = unsettled
    }
    try {
      await writeFile(artifact, JSON.stringify(evidence, null, 2), { mode: 0o600 })
    } catch (error) {
      evidence.classification = 'incomplete-proof'
      evidence.detail = `Final evidence persistence failed: ${error}`
    }
  }
  return result
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { failed, evidence } = await runCodexTuiProducer()
  console.log(
    JSON.stringify(
      {
        classification: evidence.classification,
        detail: evidence.detail,
        cleanup: evidence.cleanup,
        artifact: evidence.artifact,
      },
      null,
      2,
    ),
  )
  process.exitCode = failed ? 1 : 0
}
