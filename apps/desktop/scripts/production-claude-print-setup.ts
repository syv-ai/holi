import { createServer } from 'vite'
import { mkdir, realpath, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { assertProductionClaudeSetupRequest } from './production-claude-setup-receipt.mjs'
import { readBoundedJson } from './read-bounded-json.mjs'

const fixtureKey = 'synthetic-local-fixture-not-a-credential'
const timeoutMs = 30_000

type SetupRequest = {
  executable: string
  userData: string
  profile: string
  evidence: string
  runtime: string
  repository: string
  port: number
  alpha: { remote: string; clone: string }
  beta: { remote: string; clone: string }
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

export async function runProductionClaudePrintSetup(request: SetupRequest) {
  assert(request && typeof request === 'object', 'Invalid setup request')
  for (const path of [
    request.executable,
    request.userData,
    request.profile,
    request.evidence,
    request.runtime,
    request.repository,
  ])
    assert(typeof path === 'string' && path.length > 0, 'Setup paths are required')
  for (const path of [request.repository, request.evidence, request.executable])
    assert(!/[\0\uD800-\uDFFF]/u.test(path), 'Invalid setup path')
  assert(isAbsolute(request.repository), 'Repository path must be absolute')
  assert(isAbsolute(request.executable), 'Executable path must be absolute')
  assert(isAbsolute(request.evidence), 'Evidence path must be absolute')
  assertProductionClaudeSetupRequest(request)
  const evidence = resolve(request.evidence)
  const runtime = resolve(request.runtime)
  const fromRuntime = relative(runtime, evidence)
  assert(
    fromRuntime === '..' || fromRuntime.startsWith('..' + sep) || isAbsolute(fromRuntime),
    'Evidence must be outside the disposable runtime',
  )
  const repository = await realpath(request.repository)
  const desktop = join(repository, 'apps/desktop')
  const userData = resolve(request.userData)
  const profile = resolve(request.profile)
  await mkdir(evidence, { recursive: true, mode: 0o700 })
  await mkdir(runtime, { recursive: true, mode: 0o700 })
  await mkdir(userData, { recursive: true, mode: 0o700 })
  await mkdir(profile, { recursive: true, mode: 0o700 })
  const transportModule = await import(
    pathToFileURL(join(repository, 'apps/desktop/scripts/production-model-transport.mjs')).href
  )
  const transport = await transportModule.prepareProductionModelTransport({ port: request.port })
  let loader: Awaited<ReturnType<typeof createServer>> | undefined
  const receipts: unknown[] = []
  let failure: { error: unknown } | undefined
  try {
    loader = await createServer({
      configFile: false,
      root: desktop,
      server: { middlewareMode: true, watch: null, ws: false },
      appType: 'custom',
      optimizeDeps: { noDiscovery: true },
    })
    const configModule = await loader.ssrLoadModule('/src/plugins/agent/main/claude/config-dir.ts')
    type ConsentPty = {
      output: Buffer
      failure?: Error
      nativeExit?: unknown
      close: () => Promise<{ drained: boolean; [key: string]: unknown }>
      write: (text: string) => Promise<void>
    }
    const { startOwnedPty } = (await import(
      pathToFileURL(join(repository, 'scripts/pi-native-tui-process.mjs')).href
    )) as {
      startOwnedPty: (options: {
        command: string
        args: string[]
        cwd: string
        env: NodeJS.ProcessEnv
        stateDirectory: string
        timeoutMs: number
        terminalSize: { columns: number; rows: number }
        maxOutputBytes: number
      }) => Promise<ConsentPty>
    }
    const { consentToSyntheticWorkspace } = (await import(
      pathToFileURL(join(repository, 'scripts/claude-native-tui-fixture.mjs')).href
    )) as {
      consentToSyntheticWorkspace: (options: {
        tui: ConsentPty
        deadline: number
        requestCount: () => number
        fakeApiKey: string
        onDecision: (decision: unknown) => void
        sendInput: (action: string, bytes: number[], text: string) => Promise<void>
      }) => Promise<{ confirmed: boolean; apiKeyApproved: boolean }>
    }
    for (const [label, vault] of [
      ['alpha', request.alpha],
      ['beta', request.beta],
    ] as const) {
      assert(
        vault && typeof vault.remote === 'string' && typeof vault.clone === 'string',
        `Invalid ${label} vault`,
      )
      const clone = resolve(vault.clone)
      await mkdir(clone, { recursive: true, mode: 0o700 })
      const configDir = await configModule.ensureAgentConfigDir(userData, vault.remote, {
        theme: 'dark',
      })
      await writeFile(
        join(configDir, '.claude.json'),
        JSON.stringify({ hasCompletedOnboarding: true, theme: 'dark', autoUpdates: false }),
        { mode: 0o600 },
      )
      const env = {
        ...process.env,
        HOME: profile,
        USERPROFILE: profile,
        CLAUDE_CONFIG_DIR: configDir,
        ANTHROPIC_API_KEY: fixtureKey,
        ANTHROPIC_BASE_URL: transport.endpoint,
        NO_COLOR: '1',
        CI: '0',
      }
      const tui = await startOwnedPty({
        command: request.executable,
        args: ['--model', 'claude-3-7-sonnet-latest'],
        cwd: clone,
        env,
        stateDirectory: join(runtime, `${label}-pty`),
        timeoutMs,
        terminalSize: { columns: 120, rows: 40 },
        maxOutputBytes: 262144,
      })
      const inputs: unknown[] = []
      const decisions: unknown[] = []
      try {
        const consent = await consentToSyntheticWorkspace({
          tui,
          deadline: Date.now() + timeoutMs,
          requestCount: () => transport.requests.length,
          fakeApiKey: fixtureKey,
          onDecision: (decision: unknown) => decisions.push(decision),
          sendInput: async (action: string, bytes: number[], text: string) => {
            const outputOffset = tui.output.length
            await tui.write(text)
            inputs.push({ action, bytes, outputOffset, delivery: 'delivered' })
          },
        })
        assert(transport.requests.length === 0, 'Model traffic occurred during consent')
        const consentOutputBytes = tui.output.length
        const receipt = await tui.close()
        if (Object.hasOwn(receipt, 'failure')) throw new Error('Claude setup PTY failed')
        assert(transport.requests.length === 0, 'Model traffic occurred during consent')
        const transcript = Buffer.from(tui.output).toString('base64')
        const result = {
          label,
          remote: vault.remote,
          clone,
          configDir,
          consent,
          consentOutputBytes,
          decisions,
          inputs,
          ownership: receipt,
        }
        await writeFile(join(evidence, `${label}-transcript.base64`), transcript, { mode: 0o600 })
        await writeFile(join(evidence, `${label}-consent.json`), JSON.stringify(result, null, 2), {
          mode: 0o600,
        })
        receipts.push(result)
      } catch (error) {
        const receipt = await tui
          .close()
          .catch((closeError: unknown) => ({ cleanupError: String(closeError) }))
        await Promise.allSettled([
          writeFile(
            join(evidence, `${label}-transcript.base64`),
            Buffer.from(tui.output).toString('base64'),
            { mode: 0o600 },
          ),
          writeFile(
            join(evidence, `${label}-failed.json`),
            JSON.stringify(
              { label, decisions, inputs, ownership: receipt, error: String(error) },
              null,
              2,
            ),
            { mode: 0o600 },
          ),
        ])
        throw error
      }
    }
  } catch (error) {
    failure = { error }
  } finally {
    await loader?.close().catch((error: unknown) => {
      failure ??= { error }
    })
    const consentRequestCount = transport.requests.length
    await transport.close().catch((error: unknown) => {
      failure ??= { error }
    })
    if (consentRequestCount !== 0)
      failure ??= { error: new Error('Unexpected model requests during setup') }
  }
  if (failure) throw failure.error
  const receipt = {
    outcome: 'complete',
    endpoint: transport.endpoint,
    consentRequestCount: transport.requests.length,
    consentTraffic: 'none',
    receipts,
  }
  process.stdout.write(`${JSON.stringify(receipt)}\n`)
  return receipt
}

if (process.argv[1]) {
  const invoked = await realpath(process.argv[1]).catch(() => '')
  const entry = await realpath(fileURLToPath(import.meta.url)).catch(() => '')
  if (invoked && invoked === entry) {
    try {
      await runProductionClaudePrintSetup(await readBoundedJson(process.stdin))
    } catch (error) {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
      process.exitCode = 1
    }
  }
}
