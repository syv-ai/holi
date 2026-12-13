import { createHash } from 'node:crypto'
import xterm from '@xterm/headless'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { stripVTControlCharacters } from 'node:util'
import { resolveNativeBinary } from './claude-compatibility.mjs'
import { publishFixtureArtifacts } from './pi-native-tui-fixture.mjs'
import { startOwnedPty } from './pi-native-tui-process.mjs'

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
    processReceipts = [],
    inputs = [],
    requests = []
  const deadline = Date.now() + timeout
  let root,
    server,
    tui,
    detail,
    provenance,
    containment,
    workspaceConsent,
    decisionNeeded,
    cleanupError
  let phase = 'containment',
    nativeRequests = 0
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
    root = await realpath(await mkdtemp(join(tmpdir(), 'holi-661-runtime-')))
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
    server = createServer((request, response) => {
      request.resume()
      if (phase !== 'containment') nativeRequests++
      if (requests.length < 16)
        requests.push({ phase, method: request.method, url: request.url?.slice(0, 256) })
      response.writeHead(404, { 'content-type': 'application/json' })
      response.end('{}')
      if (nativeRequests > 16) server.closeAllConnections()
    })
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    const port = server.address().port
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
    phase = 'version'
    const versionProbe = await launch(binary, ['--version'], env, 'version')
    const versionExit = await versionProbe.waitForExit()
    await versionProbe.close()
    provenance.observedVersion = stripVTControlCharacters(versionProbe.output.toString()).trim()
    if (versionExit.code !== 0 || provenance.observedVersion !== `${version} (Claude Code)`)
      throw new Error('Native version does not match the fixture contract')
    phase = 'tui'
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
      requestCount: () => nativeRequests,
      sendInput,
      fakeApiKey: 'synthetic-local-fixture-not-a-credential',
      onDecision: (decision) => {
        decisionNeeded = decision
      },
    })
    decisionNeeded = { kind: 'native-api-key-consent', approved: true }
    detail =
      'Native workspace and synthetic API-key consent progressed beyond the confirmation screen.'
  } catch (error) {
    detail = error.message.slice(0, 1000)
  } finally {
    for (const handle of processes.reverse()) {
      try {
        processReceipts.push(await handle.close())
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
  const output = tui?.output ?? Buffer.alloc(0)
  const result = {
    outcome: 'unverified',
    source,
    detail,
    provenance,
    containment,
    workspaceConsent,
    decisionNeeded,
    nativeLaunched: Boolean(tui),
    inputs,
    requests,
    nativeRequests,
    ownership: { currentSession: null, targets: [] },
    remaining: [
      'post-trust typing, cancellation and shortcuts',
      'native session identity through navigation/resume',
      'native link/control provenance and consumed integration',
    ],
    output: { bytes: output.length, sha256: digest(output), artifact: 'terminal-output.bin' },
    cleanup: {
      processes: processReceipts,
      runtimeRemoved: !root || !existsSync(root),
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
