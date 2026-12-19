import { createServer } from 'vite'
import { mkdir, realpath, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repository = fileURLToPath(new URL('../../..', import.meta.url))
const desktop = join(repository, 'apps/desktop')
const fixtureKey = 'synthetic-local-fixture-not-a-credential'
const timeoutMs = 30_000

type SetupRequest = {
  executable: string
  userData: string
  profile: string
  evidence: string
  runtime: string
  alpha: { remote: string; clone: string }
  beta: { remote: string; clone: string }
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

async function run(request: SetupRequest) {
  assert(request && typeof request === 'object', 'Invalid setup request')
  for (const path of [
    request.executable,
    request.userData,
    request.profile,
    request.evidence,
    request.runtime,
  ])
    assert(typeof path === 'string' && path.length > 0, 'Setup paths are required')
  const evidence = resolve(request.evidence)
  const runtime = resolve(request.runtime)
  const userData = resolve(request.userData)
  const profile = resolve(request.profile)
  await mkdir(evidence, { recursive: true, mode: 0o700 })
  await mkdir(runtime, { recursive: true, mode: 0o700 })
  await mkdir(userData, { recursive: true, mode: 0o700 })
  await mkdir(profile, { recursive: true, mode: 0o700 })
  const transport = await (
    await import('./production-model-transport.mjs')
  ).prepareProductionModelTransport({ port: 0 })
  let loader: Awaited<ReturnType<typeof createServer>> | undefined
  const receipts: unknown[] = []
  let failure: unknown
  try {
    loader = await createServer({
      configFile: false,
      root: desktop,
      server: { middlewareMode: true, watch: null, ws: false },
      appType: 'custom',
      optimizeDeps: { noDiscovery: true },
    })
    const configModule = await loader.ssrLoadModule('/src/plugins/agent/main/claude/config-dir.ts')
    const { startOwnedPty } = await import('../../../scripts/pi-native-tui-process.mjs')
    const { consentToSyntheticWorkspace } =
      await import('../../../scripts/claude-native-tui-fixture.mjs')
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
        terminalSize: { columns: 100, rows: 30 },
        maxOutputBytes: 262144,
      })
      const inputs: unknown[] = []
      const decisions: unknown[] = []
      let receipt: unknown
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
        receipt = await tui.close()
        const transcript = Buffer.from(tui.output).toString('base64')
        await writeFile(
          join(evidence, `${label}-consent.json`),
          JSON.stringify(
            {
              label,
              remote: vault.remote,
              clone,
              configDir,
              consent,
              decisions,
              inputs,
              ownership: receipt,
            },
            null,
            2,
          ),
          { mode: 0o600 },
        )
        await writeFile(join(evidence, `${label}-transcript.base64`), transcript, { mode: 0o600 })
        receipts.push({
          label,
          remote: vault.remote,
          clone,
          configDir,
          decisions,
          inputs,
          ownership: receipt,
        })
      } catch (error) {
        receipt = await tui
          .close()
          .catch((closeError: unknown) => ({ cleanupError: String(closeError) }))
        await writeFile(
          join(evidence, `${label}-failed.json`),
          JSON.stringify(
            { label, decisions, inputs, ownership: receipt, error: String(error) },
            null,
            2,
          ),
          { mode: 0o600 },
        )
        throw error
      }
    }
  } catch (error) {
    failure = error
  } finally {
    await loader?.close().catch((error) => {
      failure ??= error
    })
    const consentRequestCount = transport.requests.length
    await transport.close().catch((error) => {
      failure ??= error
    })
    if (consentRequestCount !== 0) failure ??= new Error('Unexpected model requests during setup')
  }
  if (failure) throw failure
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
      const chunks: Buffer[] = []
      for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk))
      await run(JSON.parse(Buffer.concat(chunks).toString('utf8')))
    } catch (error) {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
      process.exitCode = 1
    }
  }
}
