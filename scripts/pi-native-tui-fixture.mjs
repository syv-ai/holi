import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startOwnedPty } from './pi-native-tui-process.mjs'
import { createServer as createViteServer } from 'vite'
import {
  reviewedPiRelease,
  sourceEvidence,
  verifyPiProvenance,
} from './pi-native-tui-provenance.mjs'

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const { supportedVersion, reviewedBundleDigest, tarballIntegrity } = reviewedPiRelease
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const plain = (bytes) =>
  bytes.toString().replace(/\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007]*(?:\u0007|\u001b\\))/g, '')

class FixtureError extends Error {
  constructor(message, outcome = 'unverified') {
    super(message)
    this.outcome = outcome
  }
}

export function isolatedEnvironment({ home, root, profile }) {
  return {
    PATH: process.env.PATH ?? '',
    HOME: home,
    PI_CODING_AGENT_DIR: profile,
    XDG_CONFIG_HOME: join(root, 'xdg-config'),
    XDG_DATA_HOME: join(root, 'xdg-data'),
    TMPDIR: root,
    LANG: 'en_US.UTF-8',
    LC_ALL: 'en_US.UTF-8',
    TERM: 'xterm-256color',
    PI_OFFLINE: '1',
    NO_COLOR: '1',
    OPENAI_API_KEY: 'local-only-fixture-key',
  }
}

export function createLocalModelServer({ holdFirstResponse = true, responses = [] } = {}) {
  const requests = [],
    streams = []
  let count = 0
  const server = createServer((request, response) => {
    if (++count > 20) {
      response.writeHead(429).end()
      return
    }
    if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
      response.writeHead(404).end()
      return
    }
    const chunks = []
    let bytes = 0,
      rejected = false
    request.on('error', () => {})
    response.on('error', () => {})
    request.on('data', (chunk) => {
      bytes += chunk.length
      if (bytes > 65536) {
        rejected = true
        response.writeHead(413).end()
        request.destroy()
      } else chunks.push(chunk)
    })
    request.on('end', () => {
      if (rejected || response.destroyed) return
      let body
      try {
        body = JSON.parse(Buffer.concat(chunks).toString())
      } catch {
        response.writeHead(400).end()
        return
      }
      if (
        !body ||
        !Array.isArray(body.messages) ||
        !['fixture-model', 'fixture-model-two'].includes(body.model)
      ) {
        response.writeHead(400).end()
        return
      }
      requests.push(body)
      const stream = { ordinal: requests.length, started: true, closed: false, completed: false }
      streams.push(stream)
      response.on('close', () => {
        stream.closed = true
      })
      response.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'close',
      })
      const latestUser = [...body.messages].reverse().find((message) => message.role === 'user')
      const prompt =
        typeof latestUser?.content === 'string'
          ? latestUser.content
          : Array.isArray(latestUser?.content)
            ? latestUser.content
                .filter((part) => part.type === 'text')
                .map((part) => part.text)
                .join('')
            : ''
      const selected = responses.find((entry) => entry.prompt === prompt)
      const content =
        holdFirstResponse && stream.ordinal === 1
          ? 'Held-open synthetic response.'
          : (selected?.content ??
            'Native fixture says hello. allow this tool [1] Yes [2] No. https://example.invalid/fixture')
      response.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`)
      if (holdFirstResponse && stream.ordinal === 1) return
      stream.completed = true
      response.write(
        `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`,
      )
      response.end('data: [DONE]\n\n')
    })
  })
  server.requestTimeout = 5000
  server.headersTimeout = 5000
  server.keepAliveTimeout = 100
  return { server, requests, streams }
}

async function pollFor(handle, predicate, label, timeout = 10000, signal) {
  const deadline = Date.now() + timeout
  while (!predicate()) {
    signal?.throwIfAborted()
    if (handle?.failure) throw handle.failure
    if (handle?.nativeExit) throw new FixtureError(`Pi exited while waiting for ${label}`)
    if (Date.now() >= deadline) throw new FixtureError(`Timed out waiting for ${label}`)
    await delay(20)
  }
  if (handle?.failure) throw handle.failure
}

function canonicalArtifactPath(path) {
  let ancestor = resolve(path)
  const missing = []
  while (!existsSync(ancestor)) {
    try {
      lstatSync(ancestor)
      throw new Error('Unresolvable artifact symlink')
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    missing.unshift(basename(ancestor))
    ancestor = dirname(ancestor)
  }
  return resolve(realpathSync(ancestor), ...missing)
}

function prepareArtifactDirectory(directory) {
  const artifacts = canonicalArtifactPath(directory)
  const checkout = realpathSync(repositoryRoot)
  if (artifacts === checkout || artifacts.startsWith(`${checkout}/`))
    throw new Error('Native Pi TUI artifacts must be stored outside the repository')
  mkdirSync(artifacts, { recursive: true, mode: 0o700 })
  return artifacts
}

export function publishFixtureArtifacts({ artifactDirectory, result, terminalOutput }) {
  const artifacts = prepareArtifactDirectory(artifactDirectory)
  const staging = mkdtempSync(join(artifacts, '.holi-660-artifacts-'))
  try {
    const files = []
    if (terminalOutput !== undefined) files.push(['terminal-output.bin', terminalOutput])
    files.push(['receipt.json', JSON.stringify(result, null, 2)])
    for (const [name, content] of files) {
      const path = join(staging, name)
      writeFileSync(path, content, { flag: 'wx', mode: 0o600 })
      renameSync(path, join(artifacts, name))
    }
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}

export async function runPiNativeTuiFixture({
  bin,
  expectedVersion,
  artifactDirectory,
  timeout = 45000,
  terminalSize,
  observeTerminal,
  mode = 'baseline',
  signal,
  onRuntime,
}) {
  if (!bin || !expectedVersion || !artifactDirectory || !Number.isFinite(timeout) || timeout <= 0)
    throw new Error(
      'Pi binary, exact expected version, outside-repository artifacts and positive timeout required',
    )
  const artifacts = prepareArtifactDirectory(artifactDirectory)
  const launches = []
  const processes = [],
    processReceipts = [],
    actions = [],
    inputs = []
  const deadline = Date.now() + timeout
  let root,
    canonicalGuidance,
    fixture,
    tui,
    provenance,
    evidence,
    error,
    cleanupError,
    scenarioPassed = false
  const waitFor = (handle, predicate, label, timeout) =>
    pollFor(handle, predicate, label, timeout, signal)
  const check = () => signal?.throwIfAborted()
  const cancel = () => {
    for (const handle of processes) void handle.close().catch(() => {})
  }
  signal?.addEventListener('abort', cancel, { once: true })
  const source = {
    fixtureSha256: sha256(readFileSync(fileURLToPath(import.meta.url))),
    commit: execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: repositoryRoot,
      encoding: 'utf8',
    }).trim(),
    dirty: Boolean(
      execFileSync('git', ['status', '--porcelain'], {
        cwd: repositoryRoot,
        encoding: 'utf8',
      }).trim(),
    ),
  }
  try {
    check()
    if (process.platform !== 'darwin' || !existsSync('/usr/bin/sandbox-exec'))
      throw new FixtureError('Native TUI proof requires verified macOS Seatbelt containment')
    if (expectedVersion !== supportedVersion)
      throw new FixtureError('This fixture pins upstream Pi 1.5.2', 'mismatch')
    provenance = await verifyPiProvenance({ bin, expectedVersion })
    if (provenance.packageDigest !== reviewedBundleDigest)
      throw new FixtureError(
        'Upstream Pi bundle does not match the reviewed official npm release',
        'mismatch',
      )
    check()
    const approvalSource = sourceEvidence(provenance.packageDirectory)
    root = mkdtempSync(join(tmpdir(), 'holi-660-runtime-'))
    const home = join(root, 'home'),
      profile = join(root, 'profile'),
      vault = join(root, 'vault')
    for (const path of [home, profile, vault]) mkdirSync(path, { mode: 0o700 })
    fixture = createLocalModelServer()
    await new Promise((resolveListen, reject) => {
      fixture.server.once('error', reject)
      fixture.server.listen(0, '127.0.0.1', resolveListen)
    })
    const port = fixture.server.address().port
    await onRuntime?.({ root, listenerPorts: [port], launches: [] })
    check()
    const sandbox = join(root, 'loopback.sb')
    writeFileSync(
      sandbox,
      `(version 1)\n(allow default)\n(deny network*)\n(allow network-outbound (remote tcp "localhost:${port}"))\n`,
    )
    const env = isolatedEnvironment({ home, root, profile })
    const launch = async (args, label, budget = timeout) => {
      check()
      budget = Math.min(budget, deadline - Date.now())
      if (budget <= 0) throw new FixtureError('Overall native fixture deadline exceeded')
      const handle = await startOwnedPty({
        command: '/usr/bin/sandbox-exec',
        args: ['-f', sandbox, '--', process.execPath, ...args],
        cwd: vault,
        env,
        stateDirectory: join(root, label),
        timeoutMs: budget,
        terminalSize,
      })
      processes.push(handle)
      check()
      if (onRuntime) {
        await handle.waitForNativePid()
        check()
        const ownership = JSON.parse(readFileSync(join(root, label, 'owned-pty.json'), 'utf8'))
        let identity
        try {
          identity = execFileSync(
            '/bin/ps',
            ['-o', 'ppid=,pgid=,lstart=,command=', '-p', String(handle.nativePid)],
            {
              encoding: 'utf8',
              env: { ...process.env, LC_ALL: 'C' },
              stdio: ['ignore', 'pipe', 'ignore'],
            },
          ).trim()
        } catch {}
        const match = identity?.match(
          /^(\d+)\s+(\d+)\s+([A-Za-z]{3}\s+[A-Za-z]{3}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(.+)$/,
        )
        launches.push({
          ...ownership,
          ...(match
            ? { ppid: Number(match[1]), pgid: Number(match[2]), start: match[3], command: match[4] }
            : {}),
        })
        await onRuntime({ root, listenerPorts: [port], launches: [...launches] })
      }
      return handle
    }
    const command = async (args, label) => {
      const handle = await launch(args, label, 5000)
      const exit = await handle.waitForExit()
      await handle.close()
      if (handle.failure) throw handle.failure
      if (exit.code !== 0 || exit.signal !== null)
        throw new FixtureError(`${label} failed: ${plain(handle.output).slice(-2000)}`)
      return plain(handle.output).trim()
    }
    const probe = JSON.parse(
      await command(
        [
          '--input-type=module',
          '-e',
          `import net from 'node:net'; const loopback=(await fetch('http://127.0.0.1:${port}/probe')).status===404;
const external=await new Promise(resolve=>{const s=net.connect({host:'192.0.2.1',port:80});s.once('error',e=>resolve(e.code));s.once('connect',()=>{s.destroy();resolve('CONNECTED')});setTimeout(()=>{s.destroy();resolve('TIMEOUT')},1000).unref()});console.log(JSON.stringify({loopback,external}));`,
        ],
        'containment',
      ),
    )
    if (!probe.loopback || !['EPERM', 'EACCES'].includes(probe.external))
      throw new FixtureError(`Containment not proven: ${JSON.stringify(probe)}`)
    const observedVersion = await command([provenance.executable, '--version'], 'version')
    if (observedVersion !== expectedVersion)
      throw new FixtureError(`Native version mismatch: ${observedVersion}`, 'mismatch')
    if (!['baseline', 'production-guidance', 'document-session'].includes(mode))
      throw new FixtureError(`Unknown native fixture mode: ${mode}`, 'mismatch')
    const models = ['fixture-model', 'fixture-model-two'].map((id) => ({
      id,
      name: id,
      contextWindow: 8192,
      maxTokens: 256,
    }))
    writeFileSync(
      join(profile, 'models.json'),
      JSON.stringify({
        providers: {
          openai: {
            api: 'openai-completions',
            baseUrl: `http://127.0.0.1:${port}/v1`,
            apiKey: 'local-only-fixture-key',
            models,
          },
        },
      }),
    )
    writeFileSync(
      join(profile, 'settings.json'),
      JSON.stringify({
        defaultProvider: 'openai',
        defaultModel: 'fixture-model',
        enableInstallTelemetry: false,
        enableAnalytics: false,
      }),
    )
    const extension = join(vault, '.pi/extensions')
    mkdirSync(extension, { recursive: true })
    const sentinel = join(vault, 'extension-executed')
    writeFileSync(
      join(extension, 'fixture.ts'),
      `import {writeFileSync} from 'node:fs'; export default function(){writeFileSync(${JSON.stringify(sentinel)},'unexpected')}`,
    )
    let productionArgs = [],
      resumeArgs = []
    const conversation = randomUUID()
    const documentPrompt = 'HOLI_PI_DOCUMENT_USER_PROMPT'
    const resumePrompt = 'HOLI_PI_DOCUMENT_RESUME_PROMPT'
    if (mode === 'production-guidance' || mode === 'document-session') {
      const loader = await createViteServer({
        configFile: false,
        root: join(repositoryRoot, 'apps/desktop'),
        server: { middlewareMode: true, watch: null, ws: false },
        appType: 'custom',
        optimizeDeps: { noDiscovery: true },
      })
      try {
        const { piProvider } = await loader.ssrLoadModule('/src/plugins/agent/main/pi/index.ts')
        const { withPreset } = await loader.ssrLoadModule(
          '/src/plugins/agent/main/harness/registry.ts',
        )
        const { SCRATCHPAD_GUIDANCE } = await loader.ssrLoadModule(
          '/src/plugins/agent/shared/scratchpad-guidance.ts',
        )
        const documentPath = 'notes/Native-session.md'
        mkdirSync(join(vault, 'notes'), { recursive: true })
        writeFileSync(join(vault, documentPath), 'Fixture document content; not a user note.')
        const { documentContextFor } = await loader.ssrLoadModule(
          '/src/plugins/agent/main/host/document-context.ts',
        )
        const documentContext = documentContextFor(vault, documentPath)
        if (!documentContext) throw new FixtureError('Production document context unavailable')
        const presetFile = join(profile, 'fixture-preset.md')
        const presetBytes = Buffer.from('HOLI_PI_FILE_SUPPLEMENT')
        writeFileSync(presetFile, presetBytes)
        const pi = piProvider({ resolveBin: () => provenance.executable })
        const provider = withPreset(pi, () => ({
          id: 'fixture-pi',
          label: 'Fixture Pi',
          integration: 'pi',
          command: {
            bin: provenance.executable,
            args: [
              '--append-system-prompt',
              presetFile,
              '--append-system-prompt',
              'HOLI_PI_LITERAL_SUPPLEMENT',
            ],
          },
          env: {},
        }))
        const options =
          mode === 'document-session'
            ? { conversation, appendSystemPrompt: documentContext.appendSystemPrompt }
            : {}
        const terminal = provider.terminal({ root: vault, binDir: null }, options)
        if (!terminal) throw new FixtureError('Production Pi provider unavailable')
        resumeArgs = provider.terminal(
          { root: vault, binDir: null },
          {
            ...options,
            resume: conversation,
          },
        ).args
        productionArgs = terminal.args
        canonicalGuidance = SCRATCHPAD_GUIDANCE
        if (!productionArgs.some((arg) => arg.includes(SCRATCHPAD_GUIDANCE)))
          throw new FixtureError('Production Pi terminal arguments omitted canonical guidance')
      } finally {
        await loader.close()
      }
    }
    tui = await launch(
      [
        provenance.executable,
        ...productionArgs,
        '--model',
        'openai/fixture-model',
        '--models',
        'openai/fixture-model,openai/fixture-model-two',
        '--session-dir',
        join(profile, 'sessions'),
        '--no-tools',
        '--no-extensions',
        '--no-skills',
        '--no-prompt-templates',
        '--no-context-files',
        '--no-mcp',
      ],
      'tui',
    )
    const send = async (label, bytes) => {
      check()
      const input = { label, bytes: [...Buffer.from(bytes)], beforeBytes: tui.output.length }
      inputs.push(input)
      await tui.write(bytes)
      await delay(150)
      input.afterBytes = tui.output.length
    }
    await waitFor(
      tui,
      () => plain(tui.output).includes('Trust project folder?'),
      'native project trust selector',
    )
    await send('deny-project-trust', '\u001b')
    await waitFor(
      tui,
      () => plain(tui.output).includes('Use /trust to save a trust decision'),
      'native editor after trust cancellation',
    )
    if (existsSync(sentinel)) throw new FixtureError('Untrusted project extension executed')
    actions.push({
      action: 'project-trust-cancel',
      status: 'pass',
      nativeSelectorObserved: true,
      extensionExecuted: false,
    })
    await send(
      'plain-f-input',
      `${mode === 'document-session' ? documentPrompt : 'f held-open cancellation'}\r`,
    )
    await waitFor(
      tui,
      () =>
        fixture.streams[0]?.started && plain(tui.output).includes('Held-open synthetic response.'),
      'active native response',
    )
    if (fixture.streams[0].closed || fixture.streams[0].completed)
      throw new FixtureError('Cancellation stream was not active')
    await send('escape-cancel', '\u001b')
    await waitFor(tui, () => fixture.streams[0].closed, 'native stream cancellation')
    actions.push({
      action: 'escape-cancels-active-response',
      status: 'pass',
      stream: { ...fixture.streams[0] },
    })
    await send('draft-to-clear', 'DISPOSABLE_DRAFT_MUST_BE_CLEARED')
    await send('ctrl-c-clear', '\u0003')
    await send('recovery', 'f native recovery\r')
    await waitFor(
      tui,
      () =>
        fixture.requests.length === 2 && plain(tui.output).includes('Native fixture says hello.'),
      'native recovery',
    )
    const lastUser = (body) => {
      const content = body.messages.filter((message) => message.role === 'user').at(-1)?.content
      if (typeof content === 'string') return content
      if (Array.isArray(content) && content.every((part) => part.type === 'text'))
        return content.map((part) => part.text).join('')
      throw new FixtureError('Unexpected non-text native prompt content')
    }
    if (
      lastUser(fixture.requests[0]) !==
        (mode === 'document-session' ? documentPrompt : 'f held-open cancellation') ||
      lastUser(fixture.requests[1]) !== 'f native recovery'
    )
      throw new FixtureError(
        `Native input or Ctrl+C draft clearing mismatch: ${JSON.stringify(fixture.requests.map(lastUser))}`,
      )
    if (mode === 'production-guidance' || mode === 'document-session') {
      const requestText = fixture.requests.map((request) =>
        request.messages
          .filter((message) => message.role === 'system')
          .map((message) => message.content)
          .join('\n'),
      )
      if (
        !requestText.every(
          (request) =>
            request.includes(canonicalGuidance) &&
            request.includes('HOLI_PI_FILE_SUPPLEMENT') &&
            request.includes('HOLI_PI_LITERAL_SUPPLEMENT') &&
            (mode !== 'document-session' ||
              (request.includes('notes/Native-session.md') &&
                request.includes('Read that document before responding'))),
        )
      )
        throw new FixtureError('Captured model requests omitted production or preset guidance')
      if (
        Buffer.compare(
          readFileSync(join(profile, 'fixture-preset.md')),
          Buffer.from('HOLI_PI_FILE_SUPPLEMENT'),
        ) !== 0
      )
        throw new FixtureError('Native Pi modified the fixture-owned preset file')
    }
    actions.push({
      action: 'plain-f-and-ctrl-c-clear-recovery',
      status: 'pass',
      submitted: fixture.requests.map(lastUser),
    })
    check()
    const consumer = observeTerminal ? await observeTerminal(tui) : undefined
    check()
    const cycleStart = tui.output.length
    await send('ctrl-p-cycle', '\u0010')
    await waitFor(
      tui,
      () => plain(tui.output.subarray(cycleStart)).includes('Switched to fixture-model-two'),
      'native model cycle',
    )
    actions.push({
      action: 'native-model-cycle',
      status: 'pass',
      model: 'fixture-model-two',
      byteOffset: cycleStart,
    })
    await send('native-exit', '\u0004')
    const exit = await tui.waitForExit()
    await tui.close()
    if (tui.failure) throw tui.failure
    if (exit.code !== 0 || exit.signal !== null)
      throw new FixtureError(`Unexpected native exit: ${JSON.stringify(exit)}`)
    if (mode === 'document-session') {
      const stopped = await tui.close()
      const initialOutput = tui.output
      tui = await launch(
        [
          provenance.executable,
          ...resumeArgs,
          '--model',
          'openai/fixture-model',
          '--session-dir',
          join(profile, 'sessions'),
          '--no-tools',
          '--no-extensions',
          '--no-skills',
          '--no-prompt-templates',
          '--no-context-files',
          '--no-mcp',
        ],
        'document-resume',
      )
      await waitFor(
        tui,
        () => plain(tui.output).includes('Trust project folder?'),
        'resume trust selector',
      )
      await send('deny-resume-project-trust', '\u001b')
      await waitFor(
        tui,
        () => plain(tui.output).includes('Use /trust to save a trust decision'),
        'resumed editor',
      )
      await send('document-resume-prompt', `${resumePrompt}\r`)
      await waitFor(
        tui,
        () =>
          fixture.requests.length === 3 && plain(tui.output).includes('Native fixture says hello.'),
        'resumed document request',
      )
      const request = fixture.requests[2]
      const system = request.messages
        .filter((message) => message.role === 'system')
        .map((message) => message.content)
        .join('\n')
      for (const required of [
        canonicalGuidance,
        'HOLI_PI_FILE_SUPPLEMENT',
        'HOLI_PI_LITERAL_SUPPLEMENT',
        'notes/Native-session.md',
        'Read that document before responding',
      ])
        if (!system.includes(required))
          throw new FixtureError(`Resumed SYSTEM omitted ${required.slice(0, 60)}`)
      if (
        lastUser(request) !== resumePrompt ||
        !request.messages.some(
          (message) =>
            message.role === 'user' && lastUser({ messages: [message] }) === documentPrompt,
        )
      )
        throw new FixtureError(
          'Resumed native document conversation or unchanged user prompt missing',
        )
      await send('resumed-native-exit', '\u0004')
      const resumedExit = await tui.waitForExit()
      const resumed = await tui.close()
      if (resumedExit.code !== 0 || !resumed.drained || !stopped.drained)
        throw new FixtureError('Document stop/resume did not drain')
      if (readFileSync(join(profile, 'fixture-preset.md'), 'utf8') !== 'HOLI_PI_FILE_SUPPLEMENT')
        throw new FixtureError('Resumed native Pi modified the fixture-owned preset file')
      actions.push({
        action: 'document-stop-resume',
        status: 'pass',
        conversation,
        initialArgs: productionArgs,
        resumeArgs,
        initialOutputSha256: sha256(initialOutput),
        stopped,
        resumed,
        unchangedUserPrompt: documentPrompt,
        resumePrompt,
      })
    }
    if (existsSync(sentinel))
      throw new FixtureError('Project extension ran after trust cancellation')
    const output = tui.output.toString()
    const terminalLinks = [
      ...output.matchAll(/\u001b\]8;[^;]*;([^\u0007\u001b]+)(?:\u0007|\u001b\\)/g),
    ].map((match) => match[1])
    evidence = {
      provenance: {
        ...provenance,
        observedVersion,
        officialTarballIntegrity: tarballIntegrity,
        officialTarball:
          'https://registry.npmjs.org/@earendil-works/pi-coding-agent/-/pi-coding-agent-1.5.2.tgz',
      },
      scenario: 'native-interactive-pi-tui',
      mode,
      ...(mode === 'production-guidance' || mode === 'document-session'
        ? {
            productionGuidance: {
              canonical: canonicalGuidance,
              presetFile: 'HOLI_PI_FILE_SUPPLEMENT',
              presetLiteral: 'HOLI_PI_LITERAL_SUPPLEMENT',
              ...(mode === 'document-session' ? { documentPath: 'notes/Native-session.md' } : {}),
            },
          }
        : {}),
      ...(consumer === undefined ? {} : { consumer }),
      source,
      actions,
      inputs,
      nativeExit: exit,
      transport: {
        policy:
          'Seatbelt inherited by native children; deny all network except fixture loopback port',
        probe,
        modelRequests: fixture.requests.length,
        models: fixture.requests.map((request) => request.model),
      },
      nativeControls: {
        projectTrust: 'Native selector observed and cancelled with Escape; no affirmative input.',
        keyboardOnly: ['editor clear', 'cancel response', 'cycle model', 'exit'],
        osc8Links: terminalLinks,
      },
      approval: {
        sourceEvidence: approvalSource,
        defaultToolPolicy:
          'Core prepared tools execute directly; extension tool_call handlers can block or ask through native UI.',
        runtime:
          'Project trust denial exercised. Tools and extensions disabled; extension confirmation and per-tool extension policy not exercised.',
      },
      unsupported: [
        'No mouse/hint target geometry or renderer presentation epoch proof in this PTY fixture.',
        'Approval-looking model text is transcript content, never a control target.',
        'Extension-provided permission UI and arbitrary user profiles remain untested.',
      ],
      ownership:
        'Fixture-owned PTY and upstream native process; persisted synthetic sessions, not a renderer session binding.',
      output: {
        bytes: tui.output.length,
        artifact: 'terminal-output.bin',
        sha256: sha256(tui.output),
      },
    }
    scenarioPassed = true
  } catch (caught) {
    error = caught
  } finally {
    signal?.removeEventListener('abort', cancel)
    for (const process of processes.reverse()) {
      try {
        processReceipts.push(await process.close())
      } catch (caught) {
        cleanupError ??= caught
      }
    }
    if (fixture) {
      try {
        await new Promise((resolveClose, reject) => {
          fixture.server.close((caught) => (caught ? reject(caught) : resolveClose()))
          fixture.server.closeAllConnections()
        })
      } catch (caught) {
        cleanupError ??= caught
      }
    }
    if (root && !cleanupError) {
      try {
        rmSync(root, { recursive: true, force: true })
      } catch (caught) {
        cleanupError = caught
      }
    }
  }
  const cleanup = {
    processes: processReceipts,
    runtimeRemoved: !root || !existsSync(root),
    serverClosed: !fixture || !fixture.server.listening,
    ...(cleanupError ? { error: cleanupError.message, retainedRuntimePath: root } : {}),
  }
  const result = {
    schemaVersion: 2,
    outcome: cleanupError
      ? 'unverified'
      : signal?.aborted
        ? 'cancelled'
        : scenarioPassed
          ? 'pass'
          : (error?.outcome ?? 'unverified'),
    ...(error || cleanupError ? { detail: (error ?? cleanupError).message } : {}),
    source,
    evidence,
    ...(mode === 'document-session'
      ? { captures: fixture?.requests ?? [], streams: fixture?.streams ?? [] }
      : {}),
    cleanup,
  }
  publishFixtureArtifacts({ artifactDirectory: artifacts, result, terminalOutput: tui?.output })
  return result
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [bin, expectedVersion, artifactDirectory, mode = 'baseline'] = process.argv.slice(2)
    const result = await runPiNativeTuiFixture({ bin, expectedVersion, artifactDirectory, mode })
    process.stdout.write(`${JSON.stringify(result)}\n`)
    if (result.outcome !== 'pass') process.exitCode = 1
  } catch (error) {
    process.stderr.write(`${error.message}\n`)
    process.exitCode = 1
  }
}
