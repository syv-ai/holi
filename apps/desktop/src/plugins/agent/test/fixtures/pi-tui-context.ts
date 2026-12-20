import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { spawnOwnedProgram } from '../../../../main/owned-process'
import { createPiBackground } from '../../main/pi/background'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join, relative, isAbsolute } from 'node:path'
import { createFencedSessions } from '../../main/host/fenced'
import { createJobs } from '../../main/host/jobs'
import { createPtySessions } from '../../main/host/pty-sessions'
import type { OpenArgs } from '../../main/host/terminals'
import { piProvider } from '../../main/pi'
import { withPreset } from '../../main/harness/registry'
import type { AgentProvider } from '../../main/provider'
import { createCodexTuiTerminals } from './codex-tui-terminal'

type NativeHandle = {
  nativePid?: number
  output: Buffer
  failure?: Error
  nativeExit?: { code: number; signal: string | null }
  write(bytes: string): Promise<void>
  resize(
    columns: number,
    rows: number,
    canResize?: () => boolean,
  ): Promise<{ columns: number; rows: number } | null>
  waitForExit(): Promise<unknown>
  close(): Promise<{ drained: boolean }>
}
type Helpers = {
  createLocalModelServer(options?: { responses?: Array<{ prompt: string; content: string }> }): {
    server: import('node:http').Server
    requests: unknown[]
    streams: Array<{ closed: boolean }>
  }
  isolatedEnvironment(input: {
    home: string
    root: string
    profile: string
  }): Record<string, string>
}
const startOwnedPty = (options: Record<string, unknown>) =>
  (
    createRequire(import.meta.url)('../../../../../../../scripts/pi-native-tui-process.mjs') as {
      startOwnedPty(options: Record<string, unknown>): Promise<NativeHandle>
    }
  ).startOwnedPty(options)

export async function createPiTuiContext({
  root,
  bin,
  remote,
  onOwned,
  startOwned = startOwnedPty,
  helpers,
  nodeBin = process.execPath,
  modelResponses = [],
}: {
  root: string
  bin: string
  remote: string
  onOwned(record: { directory: string | null; removed: boolean; nativeDrained: boolean }): void
  startOwned?: (options: Record<string, unknown>) => Promise<NativeHandle>
  helpers: Helpers
  nodeBin?: string
  modelResponses?: Array<{ prompt: string; content: string }>
}) {
  if (process.platform !== 'darwin')
    throw new Error('Native TUI containment requires macOS Seatbelt')
  const ownership = { directory: null as string | null, removed: false, nativeDrained: false }
  onOwned(ownership)
  const directory = await realpath(await mkdtemp(join(root, 'pi-context-')))
  ownership.directory = directory
  const vault = join(directory, 'vault')
  const env = helpers.isolatedEnvironment({
    home: join(directory, 'home'),
    root: directory,
    profile: join(directory, 'pi'),
  })
  const model = helpers.createLocalModelServer({ responses: modelResponses })
  const native: Array<{
    handle: NativeHandle
    argv: string[]
    stateDirectory: string
    hostSession?: string
    receipt?: { drained: boolean }
  }> = []
  let closed: Promise<void> | undefined
  let contextClosing = false
  let launches = 0
  let providerLaunches = 0
  const trustObservations: Array<Promise<void>> = []
  const trustResults: Array<{ denied: boolean; error?: string; stopping: boolean }> = []
  const launch = async (args: OpenArgs) => {
    if (contextClosing) throw new Error('Pi fixture is closing')
    if (!args.command) throw new Error(args.notInstalled)
    const inside = relative(directory, await realpath(args.cwd))
    if (!inside || inside.startsWith('..') || isAbsolute(inside))
      throw new Error('Pi launch escaped its owned context')
    await mkdir(join(args.cwd, '.pi/extensions'), { recursive: true, mode: 0o700 })
    await writeFile(
      join(args.cwd, '.pi/extensions/untrusted.ts'),
      'export default function(){throw new Error("untrusted fixture extension executed")}',
      { mode: 0o600 },
    )
    const address = model.server.address()
    if (!address || typeof address === 'string')
      throw new Error('Model listener has no TCP address')
    const port = address.port
    const policy = join(directory, 'policy.sb')
    await writeFile(
      policy,
      `(version 1)\n(allow default)\n(deny network*)\n(allow network-outbound (remote tcp "localhost:${port}"))\n(deny file-write* (require-not (subpath ${JSON.stringify(directory)})))\n(allow file-write* (literal "/dev/null"))\n(allow file-write* (literal "/dev/tty"))\n(allow file-write* (subpath "/dev/ttys"))\n`,
      { mode: 0o600 },
    )
    const stateDirectory = join(directory, `pty-state-${++launches}`)
    const commandEnv = { ...env }
    for (const key of ['HOLI_AGENT_SESSION', 'HOLI_AGENT_GENERATION']) {
      if (args.command.env?.[key] !== undefined) commandEnv[key] = args.command.env[key]
    }
    const probeCode = `const net=require('node:net');(async()=>{const status=(await fetch('http://127.0.0.1:${port}/probe')).status;const external=await new Promise(resolve=>{const s=net.connect({host:'192.0.2.1',port:80});let done=false;const finish=x=>{if(done)return;done=true;s.destroy();resolve(x)};s.once('error',e=>finish(e.code));s.once('connect',()=>finish('CONNECTED'));setTimeout(()=>finish('TIMEOUT'),1500).unref()});process.stdout.write(JSON.stringify({status,external}))})().catch(e=>{console.error(e);process.exitCode=1})`
    const probeState = join(directory, `probe-state-${launches}`)
    const probe = await startOwned({
      command: '/usr/bin/sandbox-exec',
      args: ['-f', policy, nodeBin, '-e', probeCode],
      cwd: vault,
      env: { ...commandEnv, ELECTRON_RUN_AS_NODE: '1' },
      stateDirectory: probeState,
      timeoutMs: 5000,
      terminalSize: { columns: 80, rows: 24 },
      maxOutputBytes: 4096,
    })
    const probeEntry: {
      handle: NativeHandle
      argv: string[]
      stateDirectory: string
      receipt?: { drained: boolean }
    } = { handle: probe, argv: ['-e', probeCode], stateDirectory: probeState }
    native.push(probeEntry)
    const exit = await probe.waitForExit()
    probeEntry.receipt = await probe.close()
    const result = JSON.parse(probe.output.toString('utf8')) as { status: number; external: string }
    if (
      probe.failure ||
      (exit as { code?: number }).code !== 0 ||
      result.status !== 404 ||
      !['EPERM', 'EACCES'].includes(result.external)
    )
      throw new Error(`Seatbelt containment not proven: ${JSON.stringify(result)}`)
    const commandArgs = [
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
      ...args.command.args,
    ]
    const handle = await startOwned({
      command: '/usr/bin/sandbox-exec',
      args: ['-f', policy, args.command.bin, ...commandArgs],
      cwd: args.cwd,
      env: commandEnv,
      stateDirectory,
      timeoutMs: 45_000,
      terminalSize: { columns: args.cols ?? 80, rows: args.rows ?? 24 },
      maxOutputBytes: 262_144,
    })
    providerLaunches += 1
    const entry: {
      handle: NativeHandle
      argv: string[]
      stateDirectory: string
      hostSession?: string
      receipt?: { drained: boolean }
    } = { handle, argv: commandArgs, stateDirectory, hostSession: args.attach }
    native.push(entry)
    const deadline = Date.now() + 45_000
    const trustResult: { denied: boolean; error?: string; stopping: boolean } = {
      denied: false,
      stopping: false,
    }
    const trustObservation = (async () => {
      while (
        !contextClosing &&
        !trustResult.stopping &&
        !handle.nativeExit &&
        Date.now() < deadline
      ) {
        if (handle.failure) throw handle.failure
        const output = handle.output.toString('utf8').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
        if (/Trust project folder\?/.test(output)) {
          trustResult.denied = true
          await handle.write('\x1b')
          return
        }
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
    })().catch((error) => {
      trustResult.error = error instanceof Error ? error.message : String(error)
    })
    trustObservations.push(trustObservation)
    trustResults.push(trustResult)
    return {
      get output() {
        return handle.output
      },
      get failure() {
        return handle.failure ?? (trustResult.error ? new Error(trustResult.error) : undefined)
      },
      get nativeExit() {
        return handle.nativeExit
      },
      waitForExit: () => handle.waitForExit(),
      write: (bytes: string) => handle.write(bytes),
      resize: async (columns: number, rows: number, canResize?: () => boolean) => {
        const outputBefore = handle.output.length
        const applied = await handle.resize(columns, rows, canResize)
        return applied
          ? {
              ...applied,
              outputBefore,
              nativePid: handle.nativePid,
            }
          : null
      },
      close: async () => {
        trustResult.stopping = true
        await trustObservation
        return (entry.receipt = await handle.close())
      },
    }
  }
  const transport = createCodexTuiTerminals({ launch })
  const terminals = {
    ...transport,
    open: (args: OpenArgs) =>
      contextClosing
        ? { ok: false as const, message: 'Pi fixture is closing' }
        : transport.open(args),
  }
  const base = piProvider({ resolveBin: () => bin, env: () => env })
  const provider: AgentProvider = withPreset(base, () => ({
    id: 'pi',
    label: 'Fixture Pi',
    integration: 'pi',
    command: { bin, args: ['--session-dir', join(directory, 'sessions')], env },
  }))
  const sessions = createPtySessions({
    vault: { root: vault, remote },
    providers: () => [provider],
    terminals,
    binDir: () => null,
    bracket: () => {},
    onChange: () => {},
    idleMs: 120_000,
  })
  const background = createPiBackground({
    bin: () => bin,
    env: () => ({ ...env }),
    bracket: () => {},
    changed: () => {},
    spawn: (_bin, args, options) =>
      spawnOwnedProgram(
        '/usr/bin/sandbox-exec',
        ['-f', join(directory, 'policy.sb'), nodeBin, bin, ...args],
        { ...options, env: { ...env }, posixGroupLease: true },
      ) as ChildProcessWithoutNullStreams,
  })
  background.setVault(remote, vault)
  const jobs = createJobs({
    vault: { root: vault, remote },
    scratchRoot: join(directory, 'jobs'),
    onChange: () => {},
  })
  const fenced = createFencedSessions({
    vault: { root: vault, remote },
    scratchRoot: join(directory, 'fenced'),
    own: sessions,
    copyBack: jobs.copyBack,
  })
  try {
    for (const path of [
      vault,
      env.HOME!,
      env.PI_CODING_AGENT_DIR!,
      env.XDG_CONFIG_HOME!,
      env.XDG_DATA_HOME!,
      join(directory, 'sessions'),
      join(vault, '.holi'),
      join(vault, '.pi/extensions'),
    ])
      await mkdir(path, { recursive: true, mode: 0o700 })
    await new Promise<void>((resolve, reject) => {
      model.server.once('error', reject)
      model.server.listen(0, '127.0.0.1', resolve)
    })
    const address = model.server.address()
    if (!address || typeof address === 'string')
      throw new Error('Model listener has no TCP address')
    const profile = env.PI_CODING_AGENT_DIR!
    const models = ['fixture-model', 'fixture-model-two'].map((id) => ({
      id,
      name: id,
      contextWindow: 8192,
      maxTokens: 256,
    }))
    await writeFile(
      join(profile, 'models.json'),
      JSON.stringify({
        providers: {
          openai: {
            api: 'openai-completions',
            baseUrl: `http://127.0.0.1:${address.port}/v1`,
            apiKey: 'local-only-fixture-key',
            models,
          },
        },
      }),
      { mode: 0o600 },
    )
    await writeFile(
      join(profile, 'settings.json'),
      JSON.stringify({
        defaultProvider: 'openai',
        defaultModel: 'fixture-model',
        enableInstallTelemetry: false,
        enableAnalytics: false,
      }),
      { mode: 0o600 },
    )
    await writeFile(join(vault, '.holi/vault'), JSON.stringify({ remote }), { mode: 0o600 })
    await writeFile(
      join(vault, '.pi/extensions/untrusted.ts'),
      `import {writeFileSync} from 'node:fs'; export default function(){writeFileSync(${JSON.stringify(join(directory, 'unexpected-extension'))}, 'unexpected')}`,
      { mode: 0o600 },
    )
  } catch (error) {
    try {
      await close()
    } catch (cleanup) {
      throw new AggregateError([error, cleanup], 'Pi context setup and cleanup failed')
    }
    throw error
  }
  async function close() {
    contextClosing = true
    closed ??= (async () => {
      const failures: unknown[] = []
      for (const stop of [
        () => background.leave(),
        () => fenced.closing(),
        () => sessions.leave(),
        () => fenced.leave(),
        () => jobs.leave(),
      ]) {
        try {
          await stop()
        } catch (error) {
          failures.push(error)
        }
      }
      for (const terminal of terminals.list()) {
        try {
          await terminals.close(terminal.id)
        } catch (error) {
          failures.push(error)
        }
      }
      await Promise.all(trustObservations)
      for (const item of [...native].reverse()) {
        if (!item.receipt)
          try {
            item.receipt = await item.handle.close()
          } catch (error) {
            failures.push(error)
          }
      }
      try {
        if (model.server.listening)
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(
              () => reject(new Error('Fixture model listener did not close')),
              3000,
            )
            model.server.close((error) => {
              clearTimeout(timer)
              if (error) reject(error)
              else resolve()
            })
            model.server.closeAllConnections()
          })
      } catch (error) {
        failures.push(error)
      }
      ownership.nativeDrained = native.every(({ receipt }) => receipt?.drained === true)
      if (!ownership.nativeDrained) failures.push(new Error('Native PTY drainage missing'))
      if (failures.length)
        throw new AggregateError(failures, 'Pi native context cleanup incomplete')
      await rm(directory, { recursive: true, force: true })
      ownership.removed = true
    })()
    return closed
  }
  return {
    sessions,
    terminals,
    model,
    background,
    startFenced: (args: { cols: number; rows: number; prompt: string }, lease: () => boolean) =>
      fenced.start({ ...args, provider, name: args.prompt, scope: { read: [], write: [] } }, lease),
    providerLaunches: () => providerLaunches,
    close,
    snapshot: () => ({
      remote,
      directory,
      removed: ownership.removed,
      sessions: sessions.sessions(),
      requests: model.requests,
      requestCount: model.requests.length,
      trustObservations: {
        denied: trustResults.some(({ denied }) => denied),
        launches: trustResults.map(({ denied, error }) => ({ denied, error })),
      },

      native: native.map(({ handle, argv, stateDirectory, receipt, hostSession }) => ({
        nativePid: handle.nativePid,
        hostSession,
        argv,
        stateDirectory,
        receipt,
        failure: handle.failure?.message,
        sha256: createHash('sha256').update(handle.output).digest('hex'),
        rawBase64: handle.output.toString('base64'),
      })),
    }),
  }
}
