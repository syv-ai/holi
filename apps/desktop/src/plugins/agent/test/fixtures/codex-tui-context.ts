import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { isAbsolute, join, relative } from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { createBridgeEnv } from '../../../../main/bridge/env-file'
import type { BridgeServer, Route } from '../../../../main/bridge/server'
import { codexProvider, registerCodexRoutes } from '../../main/codex'
import { createPtySessions } from '../../main/host/pty-sessions'
import { startCodexTuiModel } from './codex-tui-model'
import { createCodexTuiTerminals, HOOKS_REVIEW_PROMPT } from './codex-tui-terminal'

type NativeHandle = Awaited<
  ReturnType<NonNullable<NonNullable<Parameters<typeof createCodexTuiTerminals>[0]>['launch']>>
>
const defaultStartOwnedPty = (options: Record<string, unknown>) =>
  (
    createRequire(import.meta.url)('../../../../../../../scripts/pi-native-tui-process.mjs') as {
      startOwnedPty(options: Record<string, unknown>): Promise<NativeHandle>
    }
  ).startOwnedPty(options)

export async function createCodexTuiContext({
  root,
  bin,
  bridge,
  remote,
  mode,
  assistantText,
  inline = false,
  onOwned,
  startOwnedPty = defaultStartOwnedPty,
}: {
  root: string
  bin: string
  bridge: BridgeServer
  remote: string
  mode: 'success' | 'approval' | 'held'
  assistantText?: string
  inline?: boolean
  onOwned(record: { directory: string | null; removed: boolean; nativeDrained: boolean }): void
  startOwnedPty?: (options: Record<string, unknown>) => Promise<NativeHandle>
}) {
  if (process.platform !== 'darwin')
    throw new Error('Native TUI containment requires macOS Seatbelt')
  const ownership = { directory: null as string | null, removed: false, nativeDrained: false }
  onOwned(ownership)
  const directory = await realpath(await mkdtemp(join(root, 'context-')))
  ownership.directory = directory
  const vault = join(directory, 'vault')
  const env: NodeJS.ProcessEnv = {
    HOME: join(directory, 'home'),
    CODEX_HOME: join(directory, 'codex'),
    XDG_CONFIG_HOME: join(directory, 'xdg'),
    XDG_CACHE_HOME: join(directory, 'xdg'),
    TMPDIR: join(directory, 'tmp'),
    PATH: '/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin',
    TERM: 'xterm-256color',
    LANG: 'en_US.UTF-8',
    LC_ALL: 'en_US.UTF-8',
  }
  const model = startCodexTuiModel({ mode, assistantText })
  const bridgeEnv = createBridgeEnv()
  const native: Array<{
    handle: NativeHandle
    argv: string[]
    session: string | undefined
    generation: string | undefined
    inputs: Array<{ hex: string; outputOffset: number }>
    fixtureConsents: Array<{ prompt: string; root: string; input: string; outputOffset: number }>
    receipt?: { drained: boolean }
  }> = []
  const brackets: Array<{ id: string; edge: string }> = []
  const changes: Array<ReturnType<ReturnType<typeof createPtySessions>['sessions']>> = []
  const lifecycleReceived: Array<{ remote: string; session: string | null; body: string }> = []
  const lifecycleAdmitted: Array<{
    remote: string
    id: string
    generation: string
    conversationId: string
    admitted: boolean
    before: unknown
    after: unknown
  }> = []
  const received: Array<{ remote: string; session: string | null; body: string }> = []
  const consumed: Array<{
    remote: string
    id: string
    kind: string
    generation: string
    admitted: boolean
    before: unknown
    after: unknown
  }> = []
  let gate: Promise<void> | undefined
  let release: (() => void) | undefined
  let detachRoutes = () => {}
  let undoVars = () => {}
  let closeWork: Promise<void> | undefined
  let removed = false
  const releaseNotify = () => {
    release?.()
    release = undefined
    gate = undefined
  }
  const terminals = createCodexTuiTerminals({
    fixtureConsent: async (args, prompt, outputOffset) => {
      if (args.cwd !== vault || !args.command)
        throw new Error('Native fixture consent target mismatch')
      const [ownedRoot, ownedDirectory, ownedVault] = await Promise.all([
        realpath(root),
        realpath(directory),
        realpath(vault),
      ])
      const inside = relative(ownedRoot, ownedDirectory)
      if (!inside || inside.startsWith('..') || isAbsolute(inside) || ownedVault !== vault)
        throw new Error('Native fixture consent escaped its disposable root')
      const marker = JSON.parse(await readFile(join(ownedVault, '.holi/vault'), 'utf8')) as {
        remote?: string
      }
      if (marker.remote !== remote || !remote.startsWith('fixture/'))
        throw new Error('Native fixture consent lacks a synthetic vault identity')
      const session = args.command.env.HOLI_AGENT_SESSION
      const generation = args.command.env.HOLI_AGENT_GENERATION
      const launch = native.find(
        (entry) => entry.session === session && entry.generation === generation,
      )
      if (!launch) throw new Error('Native fixture consent has no session owner')
      const input = prompt === HOOKS_REVIEW_PROMPT ? '\x1b[B\r' : '\r'
      if (prompt.startsWith('Hooks need review')) {
        const hooksConfig = await readFile(join(ownedVault, '.codex/hooks.json'))
        const actualHash = createHash('sha256').update(hooksConfig).digest('hex')
        if (!hooksConfigHash || actualHash !== hooksConfigHash)
          throw new Error('Native hook consent does not match verified fixture hooks')
      }
      launch.fixtureConsents.push({ prompt, root: ownedVault, input, outputOffset })
      return { root: ownedVault, input }
    },
    launch: async (args) => {
      if (!args.command) throw new Error(args.notInstalled)
      const argv = [
        '-f',
        join(directory, 'policy.sb'),
        args.command.bin,
        '--no-daemon',
        ...(inline ? ['--no-alt-screen'] : []),
        ...args.command.args,
      ]
      const handle = await startOwnedPty({
        command: '/usr/bin/sandbox-exec',
        args: argv,
        cwd: args.cwd,
        env: args.command.env,
        stateDirectory: join(root, 'pty-state', remote.replaceAll('/', '-'), String(native.length)),
        timeoutMs: 45_000,
        terminalSize: { columns: args.cols ?? 80, rows: args.rows ?? 24 },
        maxOutputBytes: 262_144,
      })
      const entry: (typeof native)[number] = {
        handle,
        argv,
        session: args.command.env.HOLI_AGENT_SESSION,
        generation: args.command.env.HOLI_AGENT_GENERATION,
        inputs: [],
        fixtureConsents: [],
      }
      native.push(entry)
      return {
        get output() {
          return handle.output
        },
        get failure() {
          return handle.failure
        },
        get nativeExit() {
          return handle.nativeExit
        },
        waitForExit: () => handle.waitForExit(),
        write: async (bytes) => {
          entry.inputs.push({
            hex: Buffer.from(bytes).toString('hex'),
            outputOffset: handle.output.length,
          })
          await handle.write(bytes)
        },
        resize: (columns, rows) => handle.resize(columns, rows),
        close: async () => {
          entry.receipt = await handle.close()
          return entry.receipt
        },
      }
    },
  })
  const provider = codexProvider({ base: env, resolveBin: () => bin })
  const providerLaunches: Array<{ session?: string; generation?: string }> = []
  const providerTerminal = provider.terminal.bind(provider)
  provider.terminal = (target, opts) => {
    providerLaunches.push({
      ...(opts?.session === undefined ? {} : { session: opts.session }),
      ...(opts?.generation === undefined ? {} : { generation: opts.generation }),
    })
    return providerTerminal(target, opts)
  }
  let hooksConfigHash: string | undefined
  const sessions = createPtySessions({
    vault: { root: vault, remote },
    providers: () => [provider],
    terminals,
    binDir: () => null,
    idleMs: 120_000,
    bracket: (id, edge) => {
      brackets.push({ id, edge })
    },
    onChange: (rows) => {
      changes.push(structuredClone(rows))
    },
  })
  const close = () =>
    (closeWork ??= (async () => {
      releaseNotify()
      const failures: unknown[] = []
      for (const work of [
        () => sessions.leave(),
        ...terminals.list().map(
          ({ id }) =>
            () =>
              terminals.close(id),
        ),
        async () => {
          detachRoutes()
          undoVars()
          await bridgeEnv.detach(remote)
        },
        () => model.close(),
      ]) {
        try {
          await work()
        } catch (error) {
          failures.push(error)
        }
      }
      ownership.nativeDrained = native.every(({ receipt }) => receipt?.drained === true)
      if (native.some(({ receipt }) => receipt?.drained !== true))
        failures.push(new Error('Native PTY drainage missing'))
      if (failures.length) throw new AggregateError(failures, 'Native context cleanup incomplete')
      await rm(directory, { recursive: true, force: true })
      removed = true
      ownership.removed = true
    })())
  try {
    for (const path of [
      vault,
      env.HOME!,
      env.CODEX_HOME!,
      env.XDG_CONFIG_HOME!,
      env.TMPDIR!,
      join(vault, '.holi'),
    ])
      await mkdir(path, { recursive: true, mode: 0o700 })
    await writeFile(join(vault, '.holi/vault'), JSON.stringify({ remote }), { mode: 0o600 })
    const { execFile } = await import('node:child_process')
    const { promisify } = await import('node:util')
    const git = promisify(execFile)
    await git('git', ['init', '--quiet', vault], { timeout: 5000 })
    await git('git', ['-C', vault, 'config', 'user.name', 'Holi fixture'])
    await git('git', ['-C', vault, 'config', 'user.email', 'fixture@invalid.example'])
    await git('git', ['-C', vault, 'add', '.holi/vault'])
    await git('git', ['-C', vault, 'commit', '--quiet', '-m', 'fixture vault'])
    const configured = await provider.configure({ root: vault, remote })
    if (configured === null) throw new Error('Codex provider did not configure the vault')
    const hooksConfig = await readFile(join(vault, '.codex/hooks.json'), 'utf8')
    hooksConfigHash = createHash('sha256').update(hooksConfig).digest('hex')
    await nativeUntil(() => model.port > 0, 'model listener', 3000)
    const port = bridge.port()
    if (!port) throw new Error('Production bridge is not listening')
    await writeFile(
      join(env.CODEX_HOME!, 'config.toml'),
      `model = "gpt-5.1-codex-mini"
model_provider = "holi-fixture"
approval_policy = "on-request"
sandbox_mode = "workspace-write"
web_search = "disabled"
check_for_update_on_startup = false
[model_providers.holi-fixture]
name = "Holi fixture"
base_url = "http://127.0.0.1:${model.port}/v1"
wire_api = "responses"
requires_openai_auth = false
[sandbox_workspace_write]
network_access = false
[tui]
notifications = ["approval-requested"]
notification_method = "osc9"
notification_condition = "always"
[analytics]
enabled = false
`,
      { mode: 0o600 },
    )
    await writeFile(
      join(directory, 'policy.sb'),
      `(version 1)
(allow default)
(deny network*)
(allow network-outbound (remote ip "localhost:${model.port}") (remote ip "localhost:${port}"))
(deny file-write*)
(allow file-write* (subpath ${JSON.stringify(directory)}))
(allow file-write* (literal "/dev/null") (literal "/dev/tty") (regex #"^/dev/ttys[0-9]+$"))
`,
      { mode: 0o600 },
    )
    undoVars = bridgeEnv.contribute(remote, {
      HOLI_BRIDGE_PORT: String(port),
      HOLI_BRIDGE_TOKEN: bridge.tokenForVault(remote),
    })
    await bridgeEnv.attach(remote, vault)
    detachRoutes = registerCodexRoutes(
      {
        route: (path, route) =>
          bridge.route(
            path,
            {
              body: route.body,
              async handle(...args: Parameters<Route['handle']>) {
                const observation = {
                  remote: args[0],
                  session: args[1].get('session'),
                  body: args[2],
                }
                if (path === '/codex/session-start') lifecycleReceived.push(observation)
                else {
                  received.push(observation)
                  if (gate) await gate
                }
                return route.handle(...args)
              },
            },
            remote,
          ),
      },
      {
        onSessionStart: (origin, id, generation, conversationId) => {
          const before = sessions.sessions()
          if (origin !== remote) throw new Error('Cross-vault native session delivery')
          const admitted = sessions.bindConversation('codex', id, generation, conversationId)
          lifecycleAdmitted.push({
            remote: origin,
            id,
            generation,
            conversationId,
            admitted,
            before,
            after: sessions.sessions(),
          })
        },
        onTurnComplete: (origin, id, generation, about) => {
          const before = sessions.sessions()
          if (origin !== remote) throw new Error('Cross-vault native completion delivery')
          const admitted = sessions.completeTurn('codex', id, generation, about)
          consumed.push({
            remote: origin,
            id,
            kind: 'turn',
            generation,
            admitted,
            before,
            after: sessions.sessions(),
          })
        },
        onTurn: () => {
          throw new Error('Codex turn completion must use native ownership admission')
        },
      },
    )
  } catch (error) {
    try {
      await close()
    } catch (cleanup) {
      throw new AggregateError([error, cleanup], 'Native context setup and cleanup failed')
    }
    throw error
  }
  return {
    sessions,
    terminals,
    model,
    lifecycleReceived,
    lifecycleAdmitted,
    providerLaunches,
    received,
    consumed,
    brackets,
    changes,
    close,
    releaseNotify,
    detachRoutes: () => detachRoutes(),
    holdNotify() {
      if (gate) throw new Error('Native notify gate already held')
      gate = new Promise<void>((resolve) => {
        release = resolve
      })
    },
    snapshot: () => ({
      remote,
      directory,
      removed,
      sessions: sessions.sessions(),
      lifecycleReceived,
      lifecycleAdmitted,
      providerLaunches,
      received,
      consumed,
      brackets,
      changes,
      requestCount: model.requests.length,
      nativeConfigObservation: {
        path: '.codex/hooks.json',
        sha256: hooksConfigHash,
      },
      native: native.map(
        ({ handle, argv, session, generation, inputs, fixtureConsents, receipt }) => {
          const output = stripVTControlCharacters(handle.output.toString('utf8'))
          const diagnostics = output
            .split(/\r?\n/)
            .filter((line) => /hook|trust|warning|review/i.test(line))
            .join('\n')
            .slice(-8192)
          return {
            argv,
            session,
            generation,
            inputs,
            fixtureConsents: [...fixtureConsents],
            receipt,
            failure: handle.failure?.message,
            diagnostics,
            trustDiagnosticsObserved: diagnostics.length > 0,
            rawBase64: handle.output.toString('base64'),
            sha256: createHash('sha256').update(handle.output).digest('hex'),
          }
        },
      ),
    }),
  }
}

export async function nativeUntil(predicate: () => boolean, description: string, timeout = 20_000) {
  const deadline = Date.now() + timeout
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(`Native TUI deadline: ${description}`)
    await delay(20)
  }
}
