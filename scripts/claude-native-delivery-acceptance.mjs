import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createServer } from 'vite'
import { createServer as createHttpServer } from 'node:http'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stripVTControlCharacters } from 'node:util'
import { isolatedEnvironment, consentToSyntheticWorkspace } from './claude-native-tui-fixture.mjs'
import { startOwnedPty } from './pi-native-tui-process.mjs'

const repository = fileURLToPath(new URL('..', import.meta.url))
const desktop = join(repository, 'apps/desktop')
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const digest = (value) => createHash('sha256').update(value).digest('hex')
const limit = 90_000

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

function findBinary(install) {
  const base = join(install, 'node_modules', '@anthropic-ai')
  const wrapper = join(base, 'claude-code', 'package.json')
  const nativeName = `claude-code-darwin-${process.arch}`
  const native = join(base, nativeName, 'package.json')
  assert(existsSync(wrapper) && existsSync(native), 'Expected installed macOS Claude packages')
  const packageRoot = dirname(native)
  const manifest = JSON.parse(requireManifest(native))
  assert(manifest.name === `@anthropic-ai/${nativeName}`, 'Unexpected native package identity')
  return { binary: join(packageRoot, 'claude'), manifest: readFileSync(native), wrapper }
}

function requireManifest(path) {
  return readFileSync(path, 'utf8')
}

function anthropicEvent(response, event, data) {
  response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
}

function startModelServer() {
  const requests = []
  let requestBytes = 0
  let requestCount = 0
  let handlerError
  const server = createHttpServer(async (request, response) => {
    try {
      requestCount += 1
      if (requestCount > 8) throw new Error('Model request count exceeded')
      const chunks = []
      for await (const chunk of request) {
        requestBytes += chunk.length
        if (requestBytes > 2_000_000) throw new Error('Model request body bound exceeded')
        chunks.push(chunk)
      }
      const raw = Buffer.concat(chunks).toString('utf8')
      if (request.url === '/probe') {
        requests.push({ method: request.method, url: request.url, status: 404 })
        response.writeHead(404, { 'content-type': 'application/json' })
        response.end('{}')
        return
      }
      try {
        requests.push({ method: request.method, url: request.url, body: JSON.parse(raw) })
      } catch {
        requests.push({ method: request.method, url: request.url, malformed: true })
      }
      response.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      })
      anthropicEvent(response, 'message_start', {
        type: 'message_start',
        message: {
          id: 'msg_fixture',
          type: 'message',
          role: 'assistant',
          content: [],
          model: 'fixture',
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 0 },
        },
      })
      anthropicEvent(response, 'content_block_start', {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'text', text: '' },
      })
      anthropicEvent(response, 'content_block_delta', {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text: 'Fixture response.' },
      })
      anthropicEvent(response, 'content_block_stop', { type: 'content_block_stop', index: 0 })
      anthropicEvent(response, 'message_delta', {
        type: 'message_delta',
        delta: { stop_reason: 'end_turn', stop_sequence: null },
        usage: { output_tokens: 3 },
      })
      anthropicEvent(response, 'message_stop', { type: 'message_stop' })
      response.end()
    } catch (error) {
      handlerError ??= error
      if (!response.headersSent) response.writeHead(500)
      response.end()
    }
  })
  server.requestTimeout = 5_000
  server.headersTimeout = 5_000
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () =>
      resolve({
        server,
        port: server.address().port,
        requests,
        get handlerError() {
          return handlerError
        },
      }),
    )
  })
}

/** Runs Claude Code itself against a synthetic loopback Anthropic endpoint. */
export async function runClaudeNativeDeliveryAcceptance({
  install,
  artifactDirectory,
  mode = 'baseline',
  timeout = mode === 'document-session' ? limit : 30_000,
} = {}) {
  if (!['baseline', 'document-session'].includes(mode))
    throw new TypeError('Unknown acceptance mode')
  if (process.platform !== 'darwin' || !existsSync('/usr/bin/sandbox-exec'))
    throw new Error('Verified macOS Seatbelt containment is required')
  if (!install || !artifactDirectory || !Number.isFinite(timeout) || timeout < 1 || timeout > limit)
    throw new TypeError(
      'An installed Claude package, output directory and bounded timeout are required',
    )
  const out = resolve(artifactDirectory)
  const repo = await realpath(repository)
  await mkdir(out, { recursive: true })
  const canonicalOut = await realpath(out)
  assert(
    canonicalOut !== repo && !canonicalOut.startsWith(`${repo}/`),
    'Artifacts must be outside the checkout',
  )
  const { binary, manifest, wrapper } = findBinary(resolve(install))
  const binarySha256 = digest(await readFile(binary))
  const version = JSON.parse(requireManifest(wrapper)).version
  const packageVersion = JSON.parse(manifest).version
  assert(
    version === packageVersion && version === '2.1.319',
    'Expected pinned Claude 2.1.319 packages',
  )

  const runtime = await realpath(await mkdtemp(join(tmpdir(), 'holi-claude-delivery-')))
  const processes = []
  const receipts = []
  let server, model, loader, cleanupError, stopDaemon, nativeBackground
  const deadline = Date.now() + timeout
  const result = {
    outcome: 'unverified',
    mode,
    source: {
      dirty: Boolean(
        execFileSync('git', ['status', '--porcelain'], {
          cwd: repository,
          encoding: 'utf8',
        }).trim(),
      ),
      commit: execFileSync('git', ['rev-parse', 'HEAD'], {
        cwd: repository,
        encoding: 'utf8',
      }).trim(),
    },
    version,
    binarySha256,
    packageManifestSha256: digest(manifest),
    wrapperManifestSha256: digest(await readFile(wrapper)),
    fixtureSha256: digest(await readFile(fileURLToPath(import.meta.url))),
    requests: [],
  }
  try {
    const home = join(runtime, 'home'),
      config = join(runtime, 'config'),
      vault = join(runtime, 'vault')
    for (const dir of [home, config, vault]) await mkdir(dir, { mode: 0o700 })
    await writeFile(
      join(config, '.claude.json'),
      JSON.stringify({ hasCompletedOnboarding: true, theme: 'dark', autoUpdates: false }),
      { mode: 0o600, flag: 'wx' },
    )
    model = await startModelServer()
    server = model.server
    result.requests = model.requests
    const port = model.port
    const policy = join(runtime, 'policy.sb')
    await writeFile(
      policy,
      `(version 1)\n(allow default)\n(deny network*)\n(allow network-outbound (remote tcp "localhost:${port}"))\n${mode === 'document-session' ? '(allow network* (local unix-socket) (remote unix-socket))\n' : ''}(deny file-read* (subpath "/Users") (subpath "/Library/Keychains"))\n`,
      { mode: 0o600, flag: 'wx' },
    )
    const env = isolatedEnvironment({ root: runtime, home, config })
    const containment = await startOwnedPty({
      command: '/usr/bin/sandbox-exec',
      args: [
        '-f',
        policy,
        '--',
        process.execPath,
        '-e',
        `const net=require('node:net');(async()=>{const r=await fetch('http://127.0.0.1:${port}/probe');const external=await new Promise(resolve=>{const s=net.connect(9,'1.1.1.1');s.once('error',e=>resolve(e.code));s.setTimeout(3000,()=>{s.destroy();resolve('TIMEOUT')})});console.log(JSON.stringify({loopbackStatus:r.status,external}));process.exit(r.status===404&&(external==='EPERM'||external==='EACCES')?0:2)})()`,
      ],
      cwd: vault,
      env: { ...env, PATH: `${dirname(process.execPath)}:/usr/bin:/bin` },
      stateDirectory: join(runtime, 'containment'),
      timeoutMs: Math.max(1, deadline - Date.now()),
      maxOutputBytes: 32768,
    })
    processes.push(containment)
    const probeExit = await containment.waitForExit()
    const probeReceipt = await containment.close()
    receipts.push(probeReceipt)
    const probeOutput = containment.output
      .toString()
      .match(/\{"loopbackStatus":\d+,"external":"[A-Z]+"\}/)
    const containmentProof = probeOutput ? JSON.parse(probeOutput[0]) : null
    assert(
      probeExit.code === 0 &&
        containmentProof?.loopbackStatus === 404 &&
        ['EPERM', 'EACCES'].includes(containmentProof.external) &&
        probeReceipt.drained &&
        model.requests.some((r) => r.url === '/probe' && r.status === 404),
      'Seatbelt did not establish loopback-only connectivity and drainage',
    )

    loader = await createServer({
      configFile: false,
      root: desktop,
      server: { middlewareMode: true, watch: null, ws: false },
      appType: 'custom',
      optimizeDeps: { noDiscovery: true },
    })
    const { claudeSeed } = await loader.ssrLoadModule('/src/plugins/agent/main/claude/seed.ts')
    const { ensureSeeded } = await loader.ssrLoadModule('/src/main/vault/seed/seed.ts')
    const { coreSeed } = await loader.ssrLoadModule('/src/main/vault/seed/core.ts')
    await ensureSeeded(vault, [coreSeed([]), claudeSeed])
    const settingsPath = join(vault, '.claude/settings.json')
    const settings = JSON.parse(await readFile(settingsPath, 'utf8'))
    const contextMarker = 'HOLI_NATIVE_CONTEXT_SENTINEL'
    const startupMarker = 'HOLI_NATIVE_STARTUP_SESSION'
    const resumeMarker = 'HOLI_NATIVE_RESUME_SESSION'
    const hookScript = `let input='';process.stdin.setEncoding('utf8');process.stdin.on('data',x=>input+=x);process.stdin.on('end',()=>{const source=JSON.parse(input).source;if(!['startup','resume'].includes(source))process.exit(2);const marker=source==='startup'?${JSON.stringify(startupMarker)}:${JSON.stringify(resumeMarker)};process.stdout.write(JSON.stringify({hookSpecificOutput:{hookEventName:'SessionStart',additionalContext:${JSON.stringify(contextMarker)}+' '+marker}}))})`
    const customHookPath = join(runtime, 'custom-hook.mjs')
    await writeFile(customHookPath, hookScript, { flag: 'wx', mode: 0o600 })
    const custom = {
      type: 'command',
      command: `${JSON.stringify(process.execPath)} ${JSON.stringify(customHookPath)}`,
    }
    settings.hooks ??= {}
    settings.hooks.SessionStart ??= []
    settings.hooks.SessionStart.push({ hooks: [custom] })
    await writeFile(settingsPath, JSON.stringify(settings, null, 2))
    const { SCRATCHPAD_GUIDANCE } = await loader.ssrLoadModule(
      '/src/plugins/agent/shared/scratchpad-guidance.ts',
    )
    if (mode === 'document-session') {
      result.containment = containmentProof
      result.actions = []
      result.nativeOutputs = []
      const documentPath = 'notes/Native-session.md'
      await mkdir(join(vault, 'notes'))
      await writeFile(join(vault, documentPath), 'Synthetic fixture document only.', { flag: 'wx' })
      const { documentContextFor } = await loader.ssrLoadModule(
        '/src/plugins/agent/main/host/document-context.ts',
      )
      const context = documentContextFor(vault, documentPath)
      assert(context, 'Production document context unavailable')
      const caller = 'HOLI_CLAUDE_DOCUMENT_CALLER_SUPPLEMENT'
      const system = `${caller}\n\n${context.appendSystemPrompt}`
      const prompt = 'HOLI_CLAUDE_DOCUMENT_USER_PROMPT'
      const resumePrompt = 'HOLI_CLAUDE_DOCUMENT_RESUME_PROMPT'
      const launch = async (args, label, eof = false, extraEnv = {}) => {
        const handle = await startOwnedPty({
          command: '/usr/bin/sandbox-exec',
          args: [
            '-f',
            policy,
            '--',
            ...(eof ? ['/bin/sh', '-c', 'exec "$@" </dev/null', 'fixture'] : []),
            binary,
            ...args,
          ],
          cwd: vault,
          env: {
            ...env,
            ...extraEnv,
            PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
            ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`,
          },
          terminalSize: { columns: 120, rows: 40 },
          stateDirectory: join(runtime, label),
          timeoutMs: Math.max(1, deadline - Date.now()),
          maxOutputBytes: 262144,
        })
        processes.push(handle)
        result.actions.push({ label, args, stdin: eof ? 'closed' : 'pty' })
        result.nativeOutputs.push({ label, handle })
        return handle
      }
      const wait = async (handle, predicate, label) => {
        const phaseDeadline = Math.min(deadline, Date.now() + 10000)
        while (!predicate()) {
          if (handle.failure) throw handle.failure
          if (handle.nativeExit || Date.now() >= phaseDeadline)
            throw new Error(
              `${label}: ${stripVTControlCharacters(handle.output.toString()).slice(-1800)}`,
            )
          // Only answer terminal device/status queries, never a permission prompt.
          if (handle.output.toString().includes('\u001b[6n') && !handle.fixtureDsrAnswered) {
            handle.fixtureDsrAnswered = true
            await handle.write('\u001b[1;1R')
          }
          await delay(50)
        }
      }
      const command = async (args, label) => {
        const handle = await launch(args, label, true)
        const exit = await handle.waitForExit()
        const receipt = await handle.close()
        assert(
          exit.code === 0 && receipt.drained,
          `${label}: ${stripVTControlCharacters(handle.output.toString()).slice(-1800)}`,
        )
        return stripVTControlCharacters(handle.output.toString())
      }
      result.observedVersion = (await command(['--version'], 'document-version')).trim()
      assert(
        result.observedVersion === `${version} (Claude Code)`,
        'Native version probe did not match pinned package',
      )
      stopDaemon = async () => {
        const handle = await startOwnedPty({
          command: '/usr/bin/sandbox-exec',
          args: ['-f', policy, '--', binary, 'daemon', 'stop', '--any'],
          cwd: vault,
          env,
          stateDirectory: join(runtime, 'daemon-stop'),
          timeoutMs: 15000,
        })
        processes.push(handle)
        result.nativeOutputs.push({ label: 'daemon-stop', handle })
        const exit = await handle.waitForExit()
        const receipt = await handle.close()
        assert(
          exit.code === 0 && receipt.drained,
          `Native daemon shutdown failed: ${handle.output}`,
        )
      }
      // Keep the supervisor in our unreaped PTY group. Its detached native
      // PTY hosts/spares are joined separately after the supported daemon stop.
      const daemon = await launch(['daemon', 'run'], 'document-daemon')
      await wait(
        daemon,
        () =>
          /control socket bound at \/tmp\/cc-daemon-\d+\/[0-9a-f]{8}\/control\.sock/.test(
            daemon.output.toString(),
          ),
        'owned foreground supervisor readiness',
      )
      const consent = await launch([], 'document-workspace-consent', false, {
        ANTHROPIC_API_KEY: 'synthetic-only-key',
      })
      result.inputs = []
      result.workspaceConsent = await consentToSyntheticWorkspace({
        tui: consent,
        deadline,
        requestCount: () => model.requests.filter((r) => r.url?.includes('/messages')).length,
        sendInput: async (action, bytes, text) => {
          result.inputs.push({ action, bytes, outputOffset: consent.output.length })
          await consent.write(text)
        },
      })
      await consent.close()
      await writeFile(
        join(config, 'settings.json'),
        JSON.stringify({
          ...JSON.parse(await readFile(join(config, 'settings.json'), 'utf8')),
          apiKeyHelper: 'printf synthetic-only-key',
        }),
        { mode: 0o600 },
      )
      const hasUserPrompt = (entry, text) =>
        entry.body?.messages?.some(
          (message) =>
            message.role === 'user' &&
            (typeof message.content === 'string'
              ? message.content === text
              : message.content?.some((part) => part.type === 'text' && part.text === text)),
        )
      const initialCount = model.requests.length
      const output = await command(
        [
          '--bg',
          '--append-system-prompt',
          system,
          '--permission-mode',
          'default',
          '--name',
          'Synthetic document acceptance',
          '--',
          prompt,
        ],
        'document-start',
      )
      const short = /^backgrounded\s+·\s+([0-9a-f]{8})\b/m.exec(output)?.[1]
      assert(short, `Missing background receipt: ${output.slice(-1200)}`)
      result.sessionId = short
      await wait(
        daemon,
        () => model.requests.slice(initialCount).some((r) => hasUserPrompt(r, prompt)),
        'initial background request',
      )
      const initial = model.requests.slice(initialCount).filter((r) => hasUserPrompt(r, prompt))
      await command(['stop', short], 'document-stop')
      const resumedCount = model.requests.length
      await command(['respawn', short], 'document-id-only-respawn')
      const attached = await launch(['attach', short], 'document-attach')
      await wait(
        attached,
        () => stripVTControlCharacters(attached.output.toString()).includes('manual mode on'),
        'native manual-mode editor',
      )
      await delay(500)
      for (const [action, input] of [
        ['paste-resume-prompt', `\u001b[200~${resumePrompt}\u001b[201~`],
        ['submit-resume-prompt', '\r'],
      ]) {
        result.inputs.push({
          action,
          bytes: [...Buffer.from(input)],
          outputOffset: attached.output.length,
        })
        await attached.write(input)
        await delay(200)
      }
      await wait(
        attached,
        () =>
          model.requests
            .slice(resumedCount)
            .some((r) => r.url?.includes('/messages') && hasUserPrompt(r, resumePrompt)),
        'ID-only respawn model request',
      )
      const resumed = model.requests
        .slice(resumedCount)
        .filter((r) => r.url?.includes('/messages') && hasUserPrompt(r, resumePrompt))
      await command(['stop', short], 'document-final-stop')
      result.captures = { initial, resumed }
      for (const [phase, entries] of [
        ['initial', initial],
        ['respawn', resumed],
      ]) {
        assert(entries.length === 1, `${phase}: expected exactly one native model request`)
        const body = entries[0].body
        const effectiveSystem =
          typeof body.system === 'string'
            ? body.system
            : body.system?.map((part) => part.text).join('\n')
        assert(
          effectiveSystem?.includes(system),
          `${phase}: effective SYSTEM omitted original document guidance`,
        )
        assert(hasUserPrompt(entries[0], prompt), `${phase}: original user prompt changed`)
        assert(
          JSON.stringify(body).includes(SCRATCHPAD_GUIDANCE),
          `${phase}: missing canonical hook guidance`,
        )
        assert(
          !JSON.stringify(body.messages.filter((message) => message.role === 'user')).includes(
            context.appendSystemPrompt,
          ),
          `${phase}: document SYSTEM guidance leaked into user prompt`,
        )
        if (phase === 'respawn')
          assert(hasUserPrompt(entries[0], resumePrompt), 'Resumed user prompt changed')
      }
      result.outcome = 'PASS'
    } else {
      const prompt = 'HOLI_NATIVE_USER_PROMPT'
      const caller = 'HOLI_CALLER_SYSTEM_PROMPT'
      const requestCount = model.requests.length
      const args = ['-p', prompt, '--append-system-prompt', caller, '--output-format', 'json']
      const remaining = deadline - Date.now()
      assert(remaining > 0, 'Overall native delivery deadline exceeded')
      const child = await startOwnedPty({
        command: '/usr/bin/sandbox-exec',
        args: ['-f', policy, '--', binary, ...args],
        cwd: vault,
        env: {
          ...env,
          PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
          ANTHROPIC_API_KEY: 'synthetic-only-key',
          ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`,
        },
        stateDirectory: join(runtime, 'claude'),
        timeoutMs: remaining,
        maxOutputBytes: 262144,
      })
      processes.push(child)
      const exit = await child.waitForExit()
      const receipt = await child.close()
      assert(
        exit.code === 0 && receipt.drained,
        'Claude did not exit successfully with verified drainage',
      )
      const initialRequests = model.requests
        .slice(requestCount)
        .filter((entry) => entry.url?.includes('/messages'))
      assert(
        initialRequests.length === 1 &&
          initialRequests[0].method === 'POST' &&
          !initialRequests[0].malformed,
        'Expected exactly one captured initial Anthropic Messages request',
      )
      const initialText = stripVTControlCharacters(child.output.toString())
      const initialJson = initialText
        .trim()
        .split('\n')
        .map((line) => {
          try {
            return JSON.parse(line)
          } catch {
            return null
          }
        })
        .find((value) => value?.type === 'result' && typeof value.session_id === 'string')
      assert(
        initialJson &&
          /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
            initialJson.session_id,
          ),
        'Native Claude output did not expose a valid session UUID',
      )
      const resumePrompt = 'HOLI_NATIVE_DISTINCT_RESUME_PROMPT'
      const resumeCount = model.requests.length
      const resume = await startOwnedPty({
        command: '/usr/bin/sandbox-exec',
        args: [
          '-f',
          policy,
          '--',
          binary,
          '--resume',
          initialJson.session_id,
          '-p',
          resumePrompt,
          '--append-system-prompt',
          caller,
          '--output-format',
          'json',
        ],
        cwd: vault,
        env: {
          ...env,
          PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
          ANTHROPIC_API_KEY: 'synthetic-only-key',
          ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`,
        },
        stateDirectory: join(runtime, 'claude-resume'),
        timeoutMs: Math.max(1, deadline - Date.now()),
        maxOutputBytes: 262144,
      })
      processes.push(resume)
      const resumeExit = await resume.waitForExit()
      const resumeReceipt = await resume.close()
      receipts.push(resumeReceipt)
      const resumedRequests = model.requests
        .slice(resumeCount)
        .filter((entry) => entry.url?.includes('/messages'))
      assert(
        resumeExit.code === 0 &&
          resumeReceipt.drained &&
          resumedRequests.length === 1 &&
          resumedRequests[0].method === 'POST' &&
          !resumedRequests[0].malformed,
        'Claude resume did not make exactly one drained model request',
      )
      const body = initialRequests[0].body
      for (const [label, entry, required] of [
        [
          'initial',
          initialRequests[0],
          [SCRATCHPAD_GUIDANCE, caller, contextMarker, startupMarker, prompt],
        ],
        [
          'resume',
          resumedRequests[0],
          [SCRATCHPAD_GUIDANCE, caller, contextMarker, resumeMarker, prompt, resumePrompt],
        ],
      ]) {
        const serialized = JSON.stringify(entry.body)
        for (const value of required)
          assert(
            serialized.includes(value),
            `${label} native request omitted required context: ${value.slice(0, 40)}`,
          )
      }
      result.outcome = 'PASS'
      result.containment = containmentProof
      receipts.push(receipt)
      result.capture = { method: initialRequests[0].method, url: initialRequests[0].url, body }
      result.resume = {
        sessionId: initialJson.session_id,
        capture: {
          method: resumedRequests[0].method,
          url: resumedRequests[0].url,
          body: resumedRequests[0].body,
        },
      }
      result.cleanup = {
        processes: [...receipts],
        runtimeRemoved: false,
        serverClosed: false,
      }
    }
  } catch (error) {
    result.detail = String(error?.message ?? error).slice(0, 1000)
  } finally {
    try {
      if (mode === 'document-session') {
        result.runtimeDiagnostics = []
        let diagnosticBytes = 0
        const collect = async (directory) => {
          for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
            const path = join(directory, entry.name)
            if (entry.isDirectory()) await collect(path)
            else if (
              entry.isFile() &&
              /\.(json|log|jsonl)$/.test(entry.name) &&
              diagnosticBytes < 262144
            ) {
              const bytes = await readFile(path).catch((error) => {
                cleanupError ??= error
                return null
              })
              if (bytes === null) continue
              if (bytes.length > 65536) continue
              diagnosticBytes += bytes.length
              result.runtimeDiagnostics.push({
                path: path.slice(runtime.length + 1),
                content: bytes.toString().slice(-32768),
              })
            }
          }
        }
        try {
          await collect(runtime)
        } catch (error) {
          cleanupError ??= error
        }
        const daemon = result.nativeOutputs?.find(
          (entry) => entry.label === 'document-daemon',
        )?.handle
        const endpoint =
          /control socket bound at (\/tmp\/cc-daemon-\d+\/[0-9a-f]{8})\/control\.sock/.exec(
            daemon?.output.toString() ?? '',
          )?.[1]
        const ownedProcesses = () =>
          execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,lstart=,command='], {
            encoding: 'utf8',
            maxBuffer: 8 * 1024 * 1024,
          })
            .split('\n')
            .filter(
              (line) =>
                endpoint &&
                line.includes(`${endpoint}/`) &&
                /claude (bg-pty-host|bg-spare)/.test(line),
            )
            .map((line) => line.trim())
        nativeBackground = { endpoint }
        try {
          nativeBackground.before = ownedProcesses()
        } catch (error) {
          cleanupError ??= error
        } finally {
          try {
            await stopDaemon?.()
          } catch (error) {
            cleanupError ??= error
          }
        }
        try {
          const stopDeadline = Date.now() + 15000
          while (ownedProcesses().length && Date.now() < stopDeadline) await delay(50)
          nativeBackground.after = ownedProcesses()
          assert(
            nativeBackground.after.length === 0,
            'Native detached workers did not drain after daemon stop',
          )
          if (endpoint) {
            await rm(endpoint, { recursive: true, force: true })
            nativeBackground.endpointRemoved = !existsSync(endpoint)
          }
        } catch (error) {
          cleanupError ??= error
        }
      }
    } catch (error) {
      cleanupError ??= error
    } finally {
      for (const process of processes.reverse()) {
        try {
          const receipt = await process.close()
          if (!receipts.includes(receipt)) receipts.push(receipt)
        } catch (error) {
          cleanupError ??= error
        }
      }
      try {
        if (result.nativeOutputs)
          result.nativeOutputs = result.nativeOutputs.map(({ label, handle }) => ({
            label,
            bytes: handle.output.length,
            tailBase64: handle.output.subarray(-32768).toString('base64'),
            sha256: digest(handle.output),
            tail: stripVTControlCharacters(handle.output.toString()).slice(-8192),
          }))
      } catch (error) {
        cleanupError ??= error
      } finally {
        try {
          await loader?.close()
        } catch (error) {
          cleanupError ??= error
        } finally {
          try {
            if (server?.listening)
              await new Promise((resolve) => {
                server.close(() => resolve())
                server.closeAllConnections()
              })
          } catch (error) {
            cleanupError ??= error
          }
        }
      }
    }
    result.cleanup ??= {}
    result.cleanup.processes = receipts
    if (nativeBackground) result.cleanup.nativeBackground = nativeBackground
    result.cleanup.serverClosed = !server?.listening
    if (model?.handlerError) cleanupError ??= model.handlerError
    if (!cleanupError)
      await rm(runtime, { recursive: true, force: true }).catch((error) => {
        cleanupError = error
      })
    result.cleanup.runtimeRemoved = !existsSync(runtime)
    if (cleanupError) {
      result.cleanup.error = cleanupError.message
      result.outcome = 'unverified'
      result.detail ??= cleanupError.message
    }
  }
  const artifact = join(out, 'claude-native-delivery.json')
  await writeFile(artifact, JSON.stringify(result, null, 2), { flag: 'wx', mode: 0o600 })
  assert(
    result.outcome === 'PASS' &&
      result.cleanup.runtimeRemoved &&
      result.cleanup.serverClosed &&
      result.cleanup.processes?.length === processes.length &&
      result.cleanup.processes.every((entry) => entry.drained),
    `Acceptance did not pass cleanly: ${JSON.stringify(result.detail ?? result.cleanup)}`,
  )
  return { outcome: result.outcome, artifact, version }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [install, artifactDirectory, mode = 'baseline'] = process.argv.slice(2)
  runClaudeNativeDeliveryAcceptance({ install, artifactDirectory, mode }).then(
    (result) => console.log(JSON.stringify(result)),
    (error) => {
      console.error(error.message)
      process.exitCode = 1
    },
  )
}
