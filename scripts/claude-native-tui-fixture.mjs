import { createHash } from 'node:crypto'
import xterm from '@xterm/headless'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { stripVTControlCharacters } from 'node:util'
import { resolveNativeBinary } from './claude-compatibility.mjs'
import { startModelServer } from './claude-native-model.mjs'
import { publishFixtureArtifacts } from './pi-native-tui-fixture.mjs'
import { startOwnedPty } from './pi-native-tui-process.mjs'
import { createNativeSessionOwnership } from './claude-native-session-ownership.mjs'
import {
  captureNativeTuiEvidence,
  validateNativeTuiEvidenceSequence,
} from './claude-native-tui-evidence.mjs'

const repository = fileURLToPath(new URL('..', import.meta.url))
const { Terminal } = xterm
const terminalSize = { columns: 120, rows: 40 }
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export function isolatedEnvironment({ root, home, config }) {
  return {
    PATH: '/usr/bin:/bin',
    HOME: home,
    CLAUDE_CONFIG_DIR: config,
    XDG_CONFIG_HOME: join(root, 'xdg-config'),
    XDG_DATA_HOME: join(root, 'xdg-data'),
    TMPDIR: root,
    TMP: root,
    TEMP: root,
    TERM: 'xterm-256color',
    LANG: 'en_US.UTF-8',
    LC_ALL: 'en_US.UTF-8',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_AUTOUPDATER: '1',
  }
}

export async function consentToSyntheticWorkspace({
  tui,
  deadline,
  requestCount,
  sendInput,
  fakeApiKey,
  onDecision = () => {},
}) {
  let terminal,
    terminalOffset = 0
  const flushTerminal = async () => {
    const output = tui?.output
    if (!output || terminalOffset >= output.length) return
    const bytes = output.subarray(terminalOffset)
    terminalOffset = output.length
    await new Promise((resolve) => terminal.write(bytes, resolve))
  }
  const currentScreen = () => {
    const buffer = terminal.buffer.active
    return Array.from({ length: buffer.length }, (_, row) => {
      const line = buffer.getLine(row)
      return line
        ? Array.from(
            { length: line.length },
            (_, column) => line.getCell(column)?.getChars() ?? '',
          ).join('')
        : ''
    }).join('\n')
  }
  try {
    terminal = new Terminal({
      cols: terminalSize.columns,
      rows: terminalSize.rows,
      allowProposedApi: true,
      scrollback: 0,
    })
    for (;;) {
      if (tui.failure) throw tui.failure
      await flushTerminal()
      const plain = currentScreen().replace(/\s/g, '')
      if (plain.includes('DoyouwanttousethisAPIkey?')) {
        onDecision({ kind: 'native-api-key-consent', approved: false })
        throw new Error('API-key consent appeared before workspace selection')
      }
      if (
        plain.includes('Quicksafetycheck:Isthisaprojectyoucreatedoroneyoutrust?') &&
        plain.includes('❯No,exit') &&
        plain.includes('Yes,Itrustthisfolder')
      )
        break
      if (tui.nativeExit)
        throw new Error('Native process exited before the expected trust selector')
      if (Date.now() >= deadline) throw new Error('Native trust selector deadline exceeded')
      await delay(20)
    }
    if (requestCount()) throw new Error('Unexpected request before native trust selection')
    if (currentScreen().replace(/\s/g, '').includes('❯Yes,Itrustthisfolder'))
      throw new Error('Ambiguous native workspace selector before input')
    const readinessStart = tui.output.length
    for (const [query, response] of [
      ['\u001b[?u', '\u001b[?0u'],
      ['\u001b[c', '\u001b[?1;2c'],
      ['\u001b[>0q', '\u001bP>|holi-fixture(1)\u001b\\'],
    ]) {
      if (!tui.output.toString().includes(query))
        throw new Error('Native trust selector terminal readiness query missing')
      await sendInput('terminal-readiness', [...Buffer.from(response)], response)
    }
    for (;;) {
      if (
        tui.output
          .subarray(readinessStart)
          .toString()
          .includes(String.fromCharCode(27) + '[>4;2m')
      )
        break
      if (tui.failure) throw tui.failure
      if (tui.nativeExit) throw new Error('Native process exited before input readiness')
      if (Date.now() >= deadline) throw new Error('Native input readiness deadline exceeded')
      await delay(20)
    }
    await delay(200)
    await flushTerminal()
    const beforeNavigation = currentScreen().replace(/\s/g, '')
    if (beforeNavigation.includes('DoyouwanttousethisAPIkey?')) {
      onDecision({ kind: 'native-api-key-consent', approved: false })
      throw new Error('API-key consent appeared before workspace navigation')
    }
    if (
      !beforeNavigation.includes('❯No,exit') ||
      beforeNavigation.includes('❯Yes,Itrustthisfolder')
    )
      throw new Error('Native workspace selection changed during terminal negotiation')
    const selectionStart = tui.output.length
    await sendInput('select-native-workspace-consent', [27, 91, 66], '\u001b[B')
    for (;;) {
      await flushTerminal()
      const selected = currentScreen().replace(/\s/g, '')
      if (selected.includes('DoyouwanttousethisAPIkey?')) {
        onDecision({ kind: 'native-api-key-consent', approved: false })
        throw new Error('API-key consent appeared after workspace navigation')
      }
      if (
        terminalOffset > selectionStart &&
        selected.includes('Quicksafetycheck:Isthisaprojectyoucreatedoroneyoutrust?') &&
        selected.includes('❯Yes,Itrustthisfolder') &&
        !selected.includes('❯No,exit')
      )
        break
      if (tui.failure) throw tui.failure
      if (tui.nativeExit)
        throw new Error('Native process exited before workspace consent selection')
      if (Date.now() >= deadline)
        throw new Error('Native workspace consent selection deadline exceeded')
      await delay(20)
    }
    if (requestCount()) throw new Error('Unexpected request before native trust confirmation')
    await delay(150)
    await flushTerminal()
    const confirmScreen = currentScreen().replace(/\s/g, '')
    if (confirmScreen.includes('DoyouwanttousethisAPIkey?')) {
      onDecision({ kind: 'native-api-key-consent', approved: false })
      throw new Error('API-key consent appeared before workspace confirmation')
    }
    if (
      !confirmScreen.includes('Quicksafetycheck:Isthisaprojectyoucreatedoroneyoutrust?') ||
      !confirmScreen.includes('❯Yes,Itrustthisfolder') ||
      confirmScreen.includes('❯No,exit') ||
      confirmScreen.includes('DoyouwanttousethisAPIkey?')
    )
      throw new Error('Current native workspace selection is not unambiguous')
    await sendInput('confirm-native-workspace-consent', [13], '\r')
    for (;;) {
      await flushTerminal()
      const output = currentScreen().replace(/\s/g, '')
      if (output.includes('DoyouwanttousethisAPIkey?')) break
      if (tui.failure) throw tui.failure
      if (tui.nativeExit) throw new Error('Native process exited before API-key consent prompt')
      if (Date.now() >= deadline) throw new Error('Native API-key consent prompt deadline exceeded')
      await delay(20)
    }
    if (fakeApiKey === undefined)
      return { selected: 'Yes, I trust this folder', confirmed: true, apiKeyApproved: false }
    if (fakeApiKey !== 'synthetic-local-fixture-not-a-credential')
      throw new Error('Native API-key consent is restricted to the fixture key')
    const expectedKey = 'ANTHROPIC_API_KEY:sk-ant-...' + fakeApiKey.slice(-20)
    const apiSelection = () => {
      const lines = currentScreen()
        .split('\n')
        .map((line) => line.replace(/\s/g, ''))
        .filter((line) => line && !/^[─━-]+$/.test(line))
      if (
        lines.length !== 6 ||
        lines[0] !== 'DetectedacustomAPIkeyinyourenvironment' ||
        lines[1] !== expectedKey ||
        lines[2] !== 'DoyouwanttousethisAPIkey?' ||
        lines[5] !== 'Entertoconfirm·Esctocancel'
      )
        return null
      if (lines[3] === 'Yes' && lines[4] === '❯No(recommended)') return 'no'
      if (lines[3] === '❯Yes' && lines[4] === 'No(recommended)') return 'yes'
      return null
    }
    await flushTerminal()
    if (apiSelection() !== 'no')
      throw new Error('Current native API-key selector is not unambiguous')
    if (requestCount()) throw new Error('Unexpected request before native API-key consent')
    await sendInput('select-native-api-key-consent', [27, 91, 65], '\u001b[A')
    for (;;) {
      if (tui.failure) throw tui.failure
      if (tui.nativeExit) throw new Error('Native process exited before API-key consent selection')
      await flushTerminal()
      const selected = apiSelection()
      if (selected === null) throw new Error('Native API-key consent changed during selection')
      if (selected === 'yes') break
      if (Date.now() >= deadline)
        throw new Error('Native API-key consent selection deadline exceeded')
      await delay(20)
    }
    await delay(150)
    await flushTerminal()
    if (tui.failure) throw tui.failure
    if (tui.nativeExit) throw new Error('Native process exited before API-key consent confirmation')
    if (requestCount()) throw new Error('Unexpected request before native API-key confirmation')
    if (apiSelection() !== 'yes')
      throw new Error('Current native API-key selection is not unambiguous')
    if (Date.now() >= deadline)
      throw new Error('Native API-key consent confirmation deadline exceeded')
    const confirmationOffset = tui.output.length
    await sendInput('confirm-native-api-key-consent', [13], '\r')
    onDecision({ kind: 'native-api-key-consent', approved: true })
    let acknowledgementSince
    for (;;) {
      await flushTerminal()
      if (tui.failure) throw tui.failure
      if (tui.nativeExit)
        throw new Error('Native process exited before API-key consent acknowledgement')
      const observed = currentScreen().replace(/\s/g, '')
      if (
        terminalOffset > confirmationOffset &&
        observed &&
        !observed.includes('DoyouwanttousethisAPIkey?')
      ) {
        acknowledgementSince ??= Date.now()
        if (Date.now() - acknowledgementSince >= 150)
          return {
            selected: 'Yes, I trust this folder',
            confirmed: true,
            apiKeyApproved: true,
            apiKeyPromptObserved: true,
            progressedBeyondApiKeyConsent: true,
          }
      } else acknowledgementSince = undefined
      if (Date.now() >= deadline)
        throw new Error('Native API-key consent acknowledgement deadline exceeded')
      await delay(20)
    }
  } finally {
    terminal?.dispose()
  }
}

export async function runClaudeNativeTuiFixture({
  install,
  version,
  artifactDirectory,
  timeout = 15000,
} = {}) {
  if (!install || version !== '2.1.319' || !artifactDirectory)
    throw new TypeError('Exact Claude 2.1.319 install and outside-repository artifacts required')
  if (!Number.isFinite(timeout) || timeout <= 0 || timeout > 15000)
    throw new TypeError('timeout must be between 1 and 15000 milliseconds')
  const source = {
    commit: execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: repository,
      encoding: 'utf8',
    }).trim(),
    dirty: Boolean(
      execFileSync('git', ['status', '--porcelain'], { cwd: repository, encoding: 'utf8' }).trim(),
    ),
  }
  publishFixtureArtifacts({ artifactDirectory, result: { outcome: 'unverified', source } })
  const processes = [],
    processLabels = [],
    processReceipts = [],
    inputs = []
  let sessionOwnership
  const nativeEvidence = { commands: [], hooks: [], screens: [] }
  const navigation = { outcome: 'unverified' }
  const evidence = { outcome: 'unverified', captures: [] }
  const deadline = Date.now() + timeout
  let root,
    server,
    model,
    terminal,
    postConsent,
    tui,
    detail,
    provenance,
    containment,
    workspaceConsent,
    decisionNeeded,
    cleanupError,
    hookCleanup
  let containmentRequests = 0
  const nativeRequestCount = () => (model?.requestCount ?? 0) - containmentRequests
  const sendInput = async (action, bytes, text) => {
    const outputOffset = tui.output.length
    try {
      await tui.write(text)
      inputs.push({ action, bytes, outputOffset, delivery: 'delivered' })
    } catch (error) {
      inputs.push({ action, bytes, outputOffset, delivery: 'uncertain' })
      throw error
    }
  }
  const launch = async (command, args, env, label) => {
    const remaining = deadline - Date.now()
    if (remaining <= 0) throw new Error('Overall native fixture deadline exceeded')
    const handle = await startOwnedPty({
      command: '/usr/bin/sandbox-exec',
      args: ['-f', join(root, 'policy.sb'), '--', command, ...args],
      cwd: join(root, 'vault'),
      env,
      stateDirectory: join(root, label),
      timeoutMs: remaining,
      terminalSize,
      maxOutputBytes: 262144,
    })
    processes.push(handle)
    processLabels.push({ label, command, args })
    return handle
  }
  try {
    if (process.platform !== 'darwin' || !existsSync('/usr/bin/sandbox-exec'))
      throw new Error('Verified macOS Seatbelt containment required')
    const binary = await resolveNativeBinary(resolve(install), version)
    const manifest = await readFile(join(dirname(binary), 'package.json'))
    provenance = {
      package: JSON.parse(manifest).name,
      version,
      packageManifestSha256: digest(manifest),
      binarySha256: digest(await readFile(binary)),
      expectedRegistry: 'https://registry.npmjs.org/',
      origin: 'unverified; installed manifests and hashes do not establish registry integrity',
    }
    root = await realpath(await mkdtemp(join(tmpdir(), 'holi-1168-runtime-')))
    const home = join(root, 'home'),
      config = join(root, 'config')
    for (const directory of [home, config, join(root, 'vault')])
      await mkdir(directory, { mode: 0o700 })
    await writeFile(
      join(config, '.claude.json'),
      JSON.stringify({
        hasCompletedOnboarding: true,
        theme: 'dark',
        autoUpdates: false,
      }),
      { mode: 0o600, flag: 'wx' },
    )
    const hookFile = join(root, 'identity-hook.mjs')
    await writeFile(
      hookFile,
      await readFile(new URL('./claude-native-identity-hook.mjs', import.meta.url)),
      { mode: 0o600 },
    )
    model = await startModelServer({
      holdFirstResponse: true,
      responseScenario: 'native-link-hint',
      onIdentity(observation) {
        if (nativeEvidence.hooks.length >= 32) throw new Error('Identity count bound exceeded')
        nativeEvidence.hooks.push(sessionOwnership.capture(observation))
      },
    })
    server = model.server
    await writeFile(
      join(config, 'settings.json'),
      JSON.stringify({
        hooks: Object.fromEntries(
          ['SessionStart', 'UserPromptSubmit'].map((event) => [
            event,
            [
              {
                hooks: [
                  {
                    type: 'command',
                    command: [
                      process.execPath,
                      hookFile,
                      `http://127.0.0.1:${model.port}/fixture/identity`,
                    ]
                      .map((value) => JSON.stringify(value))
                      .join(' '),
                  },
                ],
              },
            ],
          ]),
        ),
      }),
      { mode: 0o600 },
    )
    const port = model.port
    await writeFile(
      join(root, 'policy.sb'),
      `(version 1)
(allow default)
(deny network*)
(allow network-outbound (remote tcp "localhost:${port}"))
(deny file-read* (subpath "/Users") (subpath "/Library/Keychains"))
(deny mach-lookup (global-name "com.apple.securityd") (global-name "com.apple.securityd.xpc"))
`,
      { mode: 0o600, flag: 'wx' },
    )
    const env = isolatedEnvironment({ root, home, config })
    const probe = await launch(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
import net from 'node:net';
const local=(await fetch('http://127.0.0.1:${port}/probe')).status===404;
const denied=await new Promise(resolve=>{const s=net.connect({host:'192.0.2.1',port:80});const done=value=>{s.destroy();resolve(value)};s.once('error',e=>done(e.code));s.once('connect',()=>done('CONNECTED'));setTimeout(()=>done('TIMEOUT'),1000).unref()});
console.log(JSON.stringify({local,denied}));`,
      ],
      env,
      'containment',
    )
    const probeExit = await probe.waitForExit()
    await probe.close()
    containment = JSON.parse(stripVTControlCharacters(probe.output.toString()).trim())
    if (
      probeExit.code !== 0 ||
      !containment.local ||
      !['EPERM', 'EACCES'].includes(containment.denied)
    )
      throw new Error('Network containment not positively established')
    containmentRequests = model.requestCount
    let listingSerial = 0
    const nativeListing = async () => {
      if (listingSerial >= 12) throw new Error('Native listing observation bound exceeded')
      const args = ['agents', '--json', '--all']
      const handle = await launch(binary, args, env, 'listing-' + ++listingSerial)
      const exit = await handle.waitForExit()
      await handle.close()
      nativeEvidence.commands.push({ args, exit, output: handle.output.toString() })
      if (exit.code !== 0) throw new Error('Native session listing failed')
      return JSON.parse(stripVTControlCharacters(handle.output.toString()))
    }
    sessionOwnership = createNativeSessionOwnership({
      journalPath: join(root, 'tui', 'owned-pty.json'),
      vault: join(root, 'vault'),
      output: () => tui?.output ?? Buffer.alloc(0),
      exited: () => !tui || Boolean(tui.failure || tui.nativeExit),
      listing: nativeListing,
    })
    const versionProbe = await launch(binary, ['--version'], env, 'version')
    const versionExit = await versionProbe.waitForExit()
    await versionProbe.close()
    provenance.observedVersion = stripVTControlCharacters(versionProbe.output.toString()).trim()
    if (versionExit.code !== 0 || provenance.observedVersion !== `${version} (Claude Code)`)
      throw new Error('Native version does not match the fixture contract')
    const help = await launch(binary, ['--help'], env, 'help')
    const helpExit = await help.waitForExit()
    await help.close()
    nativeEvidence.commands.push({
      args: ['--help'],
      exit: helpExit,
      output: help.output.toString(),
    })
    tui = await launch(
      binary,
      [],
      {
        ...env,
        ANTHROPIC_API_KEY: 'synthetic-local-fixture-not-a-credential',
        ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`,
      },
      'tui',
    )
    workspaceConsent = await consentToSyntheticWorkspace({
      tui,
      deadline,
      requestCount: nativeRequestCount,
      sendInput,
      fakeApiKey: 'synthetic-local-fixture-not-a-credential',
      onDecision: (decision) => {
        decisionNeeded = decision
      },
    })
    decisionNeeded = { kind: 'native-api-key-consent', approved: true }
    postConsent = { outcome: 'unverified', stage: 'editor' }
    terminal = new Terminal({
      cols: terminalSize.columns,
      rows: terminalSize.rows,
      allowProposedApi: true,
      scrollback: 0,
    })
    let terminalOffset = 0
    const screen = async () => {
      if (tui.failure) throw tui.failure
      if (tui.nativeExit) throw new Error('Native process exited during post-consent interaction')
      if (model.handlerError) throw model.handlerError
      if (Date.now() >= deadline) throw new Error('Native post-consent deadline exceeded')
      const output = tui.output
      if (terminalOffset < output.length) {
        const bytes = output.subarray(terminalOffset)
        terminalOffset = output.length
        await new Promise((resolve) => terminal.write(bytes, resolve))
      }
      const buffer = terminal.buffer.active
      const lines = Array.from(
        { length: terminalSize.rows },
        (_, row) => buffer.getLine(buffer.baseY + row)?.translateToString(true) ?? '',
      )
      const text = lines.join('\n')
      if (
        /(?:do you want|allow .+\?|enter to confirm|yes,? i trust|no,? exit)/i.test(text) ||
        lines.some((line) => /^\s*❯\s*(?:(?:\d+[.)]\s*)?(?:yes|no)\b|\d+[.)]\s)/i.test(line))
      ) {
        decisionNeeded = { kind: 'unrelated-native-selector', approved: false }
        throw new Error('Unrelated native permission selector; no post-consent input authorized')
      }
      return lines
    }
    const editor = (lines, expected) => {
      const row = lines.findLastIndex((line) => /^\s*❯/.test(line))
      return (
        row > 0 &&
        /^[─━-]{10,}\s*$/.test(lines[row - 1].trim()) &&
        lines.slice(row + 1).some((line) => /^[─━-]{10,}\s*$/.test(line.trim())) &&
        /(?:\? for shortcuts|esc to interrupt|ctrl\+c to interrupt|auto mode on \(shift\+tab to cycle\))/i.test(
          lines.join('\n'),
        ) &&
        (expected === undefined || lines[row].replace(/^\s*❯\s?/, '').trimEnd() === expected)
      )
    }
    const wait = async (label, predicate) => {
      postConsent.stage = label
      for (;;) {
        const lines = await screen()
        if (await predicate(lines)) return
        await delay(20)
      }
    }
    const input = async (action, text, expected, requireEditor = true) => {
      const lines = await screen()
      if (requireEditor && !editor(lines, expected))
        throw new Error('Native editor changed before ' + action)
      await sendInput(action, [...Buffer.from(text)], text)
    }
    const newestUser = (request) => {
      const message = request?.body?.messages?.findLast((entry) => entry.role === 'user')
      if (message?.role !== 'user') return null
      if (typeof message.content === 'string') return message.content
      if (
        Array.isArray(message.content) &&
        message.content.every((part) => part.type === 'text' && typeof part.text === 'string')
      )
        return message.content
          .filter(
            (part) =>
              !/^<system-reminder>[\s\S]*<\/system-reminder>\s*$/.test(part.text) &&
              !/^\[Request interrupted by user\]\n?$/.test(part.text),
          )
          .map((part) => part.text)
          .join('')
      return null
    }
    const messageRequests = () => model.requests.filter((request) => request.body?.messages)
    await wait('editor', (lines) => editor(lines, ''))
    if (nativeRequestCount()) throw new Error('Unexpected request before ordinary submission')
    await input('type-held-open-prompt', 'f held-open cancellation', '')
    await wait('first-prompt-visible', (lines) => editor(lines, 'f held-open cancellation'))
    if (nativeRequestCount()) throw new Error('Unexpected request before ordinary submission')
    await input('submit-held-open-prompt', '\r', 'f held-open cancellation')
    await wait(
      'held-open-response',
      (lines) =>
        model.streams[0]?.started && lines.join('\n').includes('Synthetic response underway.'),
    )
    if (
      messageRequests().length !== 1 ||
      newestUser(messageRequests()[0]) !== 'f held-open cancellation' ||
      model.streams[0].closed ||
      model.streams[0].completed
    )
      throw new Error('First ordinary prompt did not produce the expected unfinished response')
    postConsent.firstPrompt = {
      text: newestUser(messageRequests()[0]),
      outputOffset: terminalOffset,
      unfinished: true,
    }
    await input('cancel-held-open-response', '\x1b', undefined, false)
    await wait(
      'cancellation-closed-and-editor',
      (lines) => model.streams[0].closed && !model.streams[0].completed && editor(lines, ''),
    )
    postConsent.cancellation = { closed: true, outputOffset: terminalOffset }
    await input('type-disposable-draft', 'DISPOSABLE_DRAFT_MUST_BE_CLEARED', '')
    await wait('draft-visible', (lines) => editor(lines, 'DISPOSABLE_DRAFT_MUST_BE_CLEARED'))
    await input('clear-disposable-draft', '\x03', 'DISPOSABLE_DRAFT_MUST_BE_CLEARED')
    await wait('draft-cleared', (lines) => editor(lines, ''))
    await input('type-recovery-prompt', 'native recovery', '')
    await wait('recovery-visible', (lines) => editor(lines, 'native recovery'))
    await input('move-to-recovery-start', '\x01', 'native recovery')
    await input('prefix-recovery-prompt', 'f ', 'native recovery')
    await wait('prefixed-recovery-visible', (lines) => editor(lines, 'f native recovery'))
    if (messageRequests().length !== 1 || nativeRequestCount() !== 1)
      throw new Error('Unexpected request before recovery submission')
    await input('submit-recovery-prompt', '\r', 'f native recovery')
    await wait(
      'recovery-completed',
      (lines) =>
        model.streams[1]?.completed &&
        lines.join('\n').includes('Fixture response.') &&
        editor(lines, ''),
    )
    if (
      messageRequests().length !== 2 ||
      nativeRequestCount() !== 2 ||
      newestUser(messageRequests()[1]) !== 'f native recovery' ||
      !model.streams[0].closed ||
      model.streams[0].completed
    )
      throw new Error('Recovery request did not preserve the edited newest user prompt')
    postConsent.recovery = {
      text: newestUser(messageRequests()[1]),
      completed: true,
      outputOffset: terminalOffset,
    }
    postConsent.stage = 'cleanup'
    const observeOwnership = async (stage) => {
      for (;;) {
        const lines = await screen()
        if (!editor(lines, ''))
          throw new Error('Native editor is not ready for ownership observation')
        const observation = await sessionOwnership.observe(stage)
        if (observation.currentSession) return observation.currentSession
        await delay(50)
      }
    }
    if (!nativeEvidence.hooks.length) throw new Error('Native identity hook was not observed')
    const agentsHelp = await launch(binary, ['agents', '--help'], env, 'agents-help')
    const agentsHelpExit = await agentsHelp.waitForExit()
    await agentsHelp.close()
    nativeEvidence.commands.push({
      args: ['agents', '--help'],
      exit: agentsHelpExit,
      output: agentsHelp.output.toString(),
    })
    if (
      !agentsHelp.output.toString().includes('--json') ||
      !agentsHelp.output.toString().includes('interactive')
    )
      throw new Error('Native listing protocol was not discovered')
    navigation.first = await observeOwnership('initial-session')
    evidence.captures.push(
      captureNativeTuiEvidence({
        stage: 'settled-a',
        bytes: tui.output.subarray(0, navigation.first.outputEpoch),
        provider: 'claude-code',
        sessionId: navigation.first.sessionId,
        ptyId: navigation.first.terminal,
        generation: navigation.first.generation,
        outputEpoch: navigation.first.outputEpoch,
        provenance,
        checkpoint: navigation.first,
      }),
    )
    await sessionOwnership.navigate(async () => {
      await input('discover-native-commands', '/help', '')
      await wait('help-command-visible', (lines) => editor(lines, '/help'))
      await input('submit-native-help', '\r', '/help')
      await delay(250)
      nativeEvidence.screens.push({ stage: 'native-help', lines: await screen() })
      await input('help-commands-tab', '\x1b[C', undefined, false)
      await input('help-commands-tab', '\x1b[C', undefined, false)
      await delay(200)
      nativeEvidence.screens.push({ stage: 'native-commands', lines: await screen() })
      await input('help-built-in-commands-tab', '\x1b[D', undefined, false)
      await delay(200)
      const commandsScreen = await screen()
      nativeEvidence.screens.push({ stage: 'native-built-in-commands', lines: commandsScreen })
      const listing = await launch(binary, ['agents', '--json', '--all'], env, 'listing-initial')
      const listingExit = await listing.waitForExit()
      await listing.close()
      nativeEvidence.commands.push({
        args: ['agents', '--json', '--all'],
        exit: listingExit,
        output: listing.output.toString(),
      })
      await input('close-native-help', '\x1b', undefined, false)
      await wait('editor-after-help', (lines) => editor(lines, ''))
    })
    await sessionOwnership.navigate(async () => {
      if (
        !nativeEvidence.screens
          .find((entry) => entry.stage === 'native-built-in-commands')
          ?.lines.join('\n')
          .includes('/clear')
      )
        throw new Error('Native command discovery did not expose /clear')
      await input('type-native-clear', '/clear', '')
      await wait('native-clear-visible', (lines) => editor(lines, '/clear'))
      await input('submit-native-clear', '\r', '/clear')
      await wait(
        'second-native-session',
        (lines) =>
          editor(lines, '') && nativeEvidence.hooks.some((hook) => hook.native.source === 'clear'),
      )
    })
    navigation.second = await observeOwnership('new-session')
    evidence.captures.push(
      captureNativeTuiEvidence({
        stage: 'owned-b',
        bytes: tui.output.subarray(0, navigation.second.outputEpoch),
        provider: 'claude-code',
        sessionId: navigation.second.sessionId,
        ptyId: navigation.second.terminal,
        generation: navigation.second.generation,
        outputEpoch: navigation.second.outputEpoch,
        provenance,
        checkpoint: navigation.second,
      }),
    )
    if (navigation.first.sessionId === navigation.second.sessionId)
      throw new Error('Native new session did not change identity')
    nativeEvidence.screens.push({ stage: 'second-native-session', lines: await screen() })
    await input('type-second-session-prompt', 'f second native session', '')
    await wait('second-session-prompt-visible', (lines) => editor(lines, 'f second native session'))
    await input('submit-second-session-prompt', '\r', 'f second native session')
    await wait(
      'second-session-completed',
      (lines) => model.streams[2]?.completed && editor(lines, ''),
    )
    const firstId = navigation.first.sessionId
    await sessionOwnership.navigate(async () => {
      await input('type-native-resume', '/resume ' + firstId, '')
      await wait('native-resume-visible', (lines) => editor(lines, '/resume ' + firstId))
      await input('submit-native-resume', '\r', '/resume ' + firstId)
      await wait(
        'first-native-session-resumed',
        (lines) =>
          editor(lines, '') &&
          lines.join('\n').includes('f native recovery') &&
          !lines.join('\n').includes('f second native session') &&
          nativeEvidence.hooks.some((hook) => hook.native.source === 'resume'),
      )
    })
    navigation.resumed = await observeOwnership('resumed-session')
    evidence.captures.push(
      captureNativeTuiEvidence({
        stage: 'resumed-a',
        bytes: tui.output.subarray(0, navigation.resumed.outputEpoch),
        provider: 'claude-code',
        sessionId: navigation.resumed.sessionId,
        ptyId: navigation.resumed.terminal,
        generation: navigation.resumed.generation,
        outputEpoch: navigation.resumed.outputEpoch,
        provenance,
        checkpoint: navigation.resumed,
      }),
    )
    if (navigation.resumed.sessionId !== navigation.first.sessionId)
      throw new Error('Native resume did not restore the first session')
    evidence.sequence = validateNativeTuiEvidenceSequence(evidence.captures, {
      ownership: sessionOwnership.snapshot(),
    })
    navigation.stage = 'cleanup'
    nativeEvidence.screens.push({ stage: 'first-native-session-resumed', lines: await screen() })
    postConsent.stage = 'cleanup'
    detail = 'Native post-consent interruption and editor recovery observed; cleanup pending.'
  } catch (error) {
    detail = error.message.slice(0, 1000)
  } finally {
    sessionOwnership?.close()
    try {
      hookCleanup = await sessionOwnership?.teardown()
    } catch (error) {
      cleanupError ??= error
    }
    terminal?.dispose()
    for (const handle of [...processes].reverse()) {
      try {
        processReceipts.push({
          ...processLabels[processes.indexOf(handle)],
          ...(await handle.close()),
        })
      } catch (error) {
        cleanupError ??= error
      }
    }
    if (server?.listening) {
      try {
        await new Promise((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()))
          server.closeAllConnections()
        })
      } catch (error) {
        cleanupError ??= error
      }
    }
    if (root && !cleanupError) {
      try {
        await rm(root, { recursive: true, force: true })
      } catch (error) {
        cleanupError = error
      }
    }
  }
  if (
    postConsent?.recovery?.completed &&
    !cleanupError &&
    processReceipts.length === processes.length &&
    processReceipts.every((receipt) => receipt.drained && !receipt.failure) &&
    !existsSync(root) &&
    !server?.listening &&
    !model.handlerError &&
    nativeRequestCount() >= 2
  ) {
    postConsent.outcome = 'verified'
    postConsent.stage = 'complete'
    if (navigation.stage === 'cleanup' && nativeRequestCount() === 3) {
      navigation.outcome = 'verified'
      navigation.stage = 'complete'
      detail =
        'Native two-session navigation/resume and physical ownership verified with owned cleanup; link/control provenance remains unverified.'
    } else if (!navigation.first) {
      detail =
        'Native post-consent interruption and editor recovery verified with owned cleanup; ' +
        detail
    }
  }
  for (const [index, handle] of processes.entries()) {
    await writeFile(join(resolve(artifactDirectory), `process-${index}.bin`), handle.output)
  }
  await writeFile(
    join(resolve(artifactDirectory), 'native-evidence.json'),
    JSON.stringify(nativeEvidence, null, 2),
  )
  const output = tui?.output ?? Buffer.alloc(0)
  const result = {
    outcome: 'unverified',
    source,
    detail,
    provenance,
    containment,
    workspaceConsent,
    decisionNeeded,
    postConsent,
    navigation,
    nativeEvidence,
    evidence,
    nativeLaunched: Boolean(tui),
    inputs,
    requests: model?.requests ?? [],
    nativeRequests: nativeRequestCount(),
    ownership: {
      ...(sessionOwnership?.snapshot() ?? { currentSession: null, checkpoints: [] }),
      targets: [],
    },
    remaining: [
      ...(postConsent?.outcome === 'verified'
        ? []
        : ['post-trust typing, cancellation and shortcuts']),
      ...(navigation.outcome === 'verified'
        ? []
        : ['native session identity through navigation/resume']),
      'native link/control provenance and consumed integration',
    ],
    output: { bytes: output.length, sha256: digest(output), artifact: 'terminal-output.bin' },
    cleanup: {
      processes: processReceipts,
      hooks: hookCleanup?.hooks ?? [],
      runtimeDirectory: root,
      runtimeRemoved: !root || !existsSync(root),
      listener: model ? { host: '127.0.0.1', port: model.port, closed: !server?.listening } : null,
      serverClosed: !server?.listening,
      ...(cleanupError ? { error: cleanupError.message, retainedRuntime: root } : {}),
    },
  }
  publishFixtureArtifacts({ artifactDirectory, result, terminalOutput: output })
  return result
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [install, version, artifactDirectory] = process.argv.slice(2)
  try {
    const receipt = await runClaudeNativeTuiFixture({ install, version, artifactDirectory })
    process.stdout.write(`${JSON.stringify(receipt)}\n`)
  } catch (error) {
    process.stderr.write(`${error.message.slice(0, 1000)}\n`)
  }
  process.exitCode = 1
}
