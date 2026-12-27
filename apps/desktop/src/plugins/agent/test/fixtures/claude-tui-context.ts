import { createHash, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { basename, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { stripVTControlCharacters } from 'node:util'
import type { BridgeServer } from '../../../../main/bridge/server'
import { execProgram } from '../../../../main/launch'
import { ensureSeeded } from '../../../../main/vault/seed/seed'
import { coreSeed } from '../../../../main/vault/seed/core'
import { claudeProvider } from '../../main/claude'
import { createClaudeCli } from '../../main/claude/cli'
import { ensureAgentConfigDir } from '../../main/claude/config-dir'
import { parseListing } from '../../main/claude/listing'
import { claudeSeed } from '../../main/claude/seed'
import { createAgentSessions } from '../../main/host/sessions'
import { createAgentTerminals } from '../../main/host/terminals'
import { createPtySessions } from '../../main/host/pty-sessions'
import { activationOwnership } from '../../main/host/ownership'
import { withPtyOwnership } from '../../main/host/pty'
import { inspectPosixOwnership } from '../../../../main/posix-ownership-journal'
import { assertNoProfileProcesses, drainCommandWork, trackCommandWork } from './claude-command-work'

export type ClaudeIdentityObservation = {
  event: 'SessionStart' | 'UserPromptSubmit'
  sessionId: string
  cwd: string
  observedAt: number
  pid?: number
  job?: string
  holiSession?: string
  prompt?: string
}

export function observeClaudeIdentity(
  observation: ClaudeIdentityObservation,
  expectedRoot: string,
) {
  if (
    !observation ||
    !['SessionStart', 'UserPromptSubmit'].includes(observation.event) ||
    typeof observation.sessionId !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      observation.sessionId,
    ) ||
    typeof observation.cwd !== 'string' ||
    resolve(observation.cwd) !== resolve(expectedRoot) ||
    !Number.isFinite(observation.observedAt) ||
    Date.now() - observation.observedAt > 30_000 ||
    observation.observedAt > Date.now()
  )
    return null
  return { ...observation, cwd: resolve(observation.cwd) }
}

type NativeHandle = {
  output: Buffer
  failure?: Error
  nativeExit?: { code: number; signal: string | null }
  write(bytes: string): Promise<void>
  waitForExit(): Promise<{ code: number; signal: string | null }>
  close(): Promise<{
    drained: boolean
    started?: boolean
    nativeExit?: { code: number; signal: string | null }
    failure?: string
    nativePid?: number
    anchorPid?: number
    supervisorPid?: number
  }>
}
type NativeReceipt = Awaited<ReturnType<NativeHandle['close']>>

function launchFailed(receipt: NativeReceipt) {
  return (
    receipt.failure !== undefined || (receipt.started !== undefined && receipt.started !== true)
  )
}

function probeSucceeded(exit: NonNullable<NativeHandle['nativeExit']>, receipt: NativeReceipt) {
  return (
    receipt.drained === true &&
    !launchFailed(receipt) &&
    exit?.code === 0 &&
    exit.signal == null &&
    (receipt.nativeExit === undefined ||
      (receipt.nativeExit?.code === 0 && receipt.nativeExit.signal == null))
  )
}

type SetupConsentReceipt = {
  selected: string
  confirmed: boolean
  apiKeyApproved: boolean
  apiKeyPromptObserved?: boolean
  progressedBeyondApiKeyConsent?: boolean
}
type NativeModel = {
  port: number
  server: import('node:http').Server
  requestCount: number
  requests: Array<{ method: string; url: string; body?: unknown; status?: number }>
  handlerError?: Error
  streams?: Array<{ started: boolean; closed: boolean; completed: boolean }>
}
type Helpers = {
  startOwnedPty(options: Record<string, unknown>): Promise<NativeHandle>
  startModelServer(options?: {
    responseScenario?: string
    holdFirstResponse?: boolean
    scopedPrompt?: string
  }): Promise<NativeModel>
}

type ProcessIdentity = { pid: number; started: string; command: string }
export function processIdentity(pid: number): ProcessIdentity | null {
  if (!Number.isSafeInteger(pid) || pid <= 1) return null
  try {
    const result = execFileSync('/bin/ps', ['-p', String(pid), '-o', 'lstart=', '-o', 'command='], {
      env: { ...process.env, LC_ALL: 'C' },
      encoding: 'utf8',
      timeout: 1000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    return result
      ? { pid, started: result.slice(0, 24), command: result.slice(24).trimStart() }
      : null
  } catch (error) {
    if ((error as { status?: number }).status === 1) return null
    throw error
  }
}

function ownWorker(workers: ProcessIdentity[], identity: ProcessIdentity) {
  if (!workers.some((worker) => worker.pid === identity.pid && worker.started === identity.started))
    workers.push(identity)
}

export function admitClaudeIdentity(
  observation: ClaudeIdentityObservation,
  identities: ClaudeIdentityObservation[],
  workers: ProcessIdentity[],
  lookup = processIdentity,
) {
  const { pid } = observation
  if (pid === undefined || !Number.isSafeInteger(pid) || pid <= 1) return false
  const identity = lookup(pid)
  if (!identity) return false
  ownWorker(workers, identity)
  identities.push(observation)
  return true
}

export function snapshotWorkers(workers: readonly ProcessIdentity[]) {
  const starts = new Map<number, string | undefined>()
  return workers.map((worker) => {
    const { pid, started } = worker
    if (!starts.has(pid)) starts.set(pid, processIdentity(pid)?.started)
    return { ...worker, present: starts.get(pid) === started }
  })
}

export async function createClaudeTuiContext({
  root,
  bin,
  bridge,
  remote,
  onOwned,
  emit = () => {},
  nodeBin = process.execPath,
  helpers,
  signal,
  responseScenario = 'default',
  theme = 'dark',
  holdFirstResponse = false,
  scopedPrompt,
  retainDirectoryOnClose = false,
  setupConsent,
}: {
  root: string
  bin: string
  bridge: BridgeServer
  remote: string
  onOwned(owner: { directory: string | null; removed: boolean; nativeDrained: boolean }): void
  emit?: Parameters<typeof createAgentTerminals>[0]['emit']
  nodeBin?: string
  helpers?: Helpers
  signal?: AbortSignal
  responseScenario?: 'default' | 'native-link-hint' | 'bash-tool-use'
  theme?: 'dark' | 'light'
  holdFirstResponse?: boolean
  scopedPrompt?: string
  retainDirectoryOnClose?: boolean
  setupConsent?: 'workspace-and-synthetic-api-key'
}) {
  if (!['default', 'native-link-hint', 'bash-tool-use'].includes(responseScenario))
    throw new TypeError('Unknown response scenario')
  if (setupConsent !== undefined && setupConsent !== 'workspace-and-synthetic-api-key')
    throw new TypeError('Unknown setup consent')
  if (process.platform !== 'darwin' || !remote.startsWith('fixture/'))
    throw new Error('Native Claude context requires macOS and a synthetic vault')
  const throwIfAborted = () => {
    if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError')
  }
  throwIfAborted()
  const require = createRequire(join(root, 'package.json'))
  const nativeHelpers =
    helpers ??
    ({
      ...require(
        process.env.HOLI_928_NATIVE_HELPER ??
          '../../../../../../../scripts/pi-native-tui-process.mjs',
      ),
      ...require(
        process.env.HOLI_INBOX_CLAUDE_MODEL ??
          '../../../../../../../scripts/claude-native-model.mjs',
      ),
    } as Helpers)
  if (!['dark', 'light'].includes(theme)) throw new TypeError('Unknown Claude theme')
  const owner: {
    directory: string | null
    removed: boolean
    nativeDrained: boolean
    diagnostics?: unknown
  } = { directory: null, removed: false, nativeDrained: false }
  onOwned(owner)
  const directory = await realpath(await mkdtemp(join(root, 'claude-context-')))
  owner.directory = directory
  const vault = join(directory, 'vault')
  const userData = join(directory, 'user-data')
  const home = join(directory, 'home')
  const policy = join(directory, 'policy.sb')
  const identities: ClaudeIdentityObservation[] = []
  const workers: ProcessIdentity[] = []
  const spares: ProcessIdentity[] = []
  const supervisors: ProcessIdentity[] = []
  let pendingLine = ''
  const observeDaemon = (chunk: Buffer) => {
    const lines = (pendingLine + chunk.toString()).split('\n')
    pendingLine = lines.pop()!
    for (const line of lines) {
      const spare = /bg spare spawned host pid=([1-9][0-9]*)/.exec(line)
      const pid =
        spare?.[1] ?? /daemon start .* pid=([1-9][0-9]*) origin=foreground/.exec(line)?.[1]
      if (!pid) continue
      const identity = processIdentity(Number(pid))
      if (identity) ownWorker(spare ? spares : supervisors, identity)
    }
  }
  const terminalOwners: Array<{
    sessionId: string | null
    path: string
    journal?: string
    nativePid?: number
    retired: boolean
  }> = []
  const activation = new AbortController()
  const terminalIdentity = async (sessionId: string) => {
    const record = [...terminalOwners]
      .reverse()
      .find((entry) => entry.sessionId === sessionId && !entry.retired)
    if (!record) throw new Error('No production terminal ownership for ' + sessionId)
    const journal = await readFile(join(record.path, 'journal'), 'utf8')
    const lines = journal.trimEnd().split(String.fromCharCode(10))
    if (lines[0] !== 'HOLI-POSIX-1 ' + basename(record.path) || !lines.includes('COMPLETE'))
      throw new Error('Production terminal journal is incomplete')
    const nativePid = Number(/^ROOT ([1-9][0-9]*)$/.exec(lines[1] ?? '')?.[1])
    if (!Number.isSafeInteger(nativePid) || !processIdentity(nativePid))
      throw new Error('Production native terminal identity is absent')
    record.journal = journal
    record.nativePid = nativePid
    return { ...record, process: processIdentity(nativePid) }
  }
  const commands: Array<{ args: string[]; stdout?: string; error?: string }> = []
  const commandWork = new Set<Promise<void>>()
  const native: Array<{
    kind: string
    handle: NativeHandle
    receipt?: NativeReceipt
  }> = []
  const setupInputs: Array<{
    action: string
    bytes: number[]
    outputOffset: number
    delivery: 'delivered' | 'uncertain'
  }> = []
  let workspaceConsent: SetupConsentReceipt | undefined
  let executableVersion: string | undefined
  let model: NativeModel | undefined
  let detachIdentity = () => {}
  let removed = false
  let closing = false
  let closeWork: Promise<void> | undefined
  const revokeAdmission = () => activation.abort()
  signal?.addEventListener('abort', revokeAdmission, { once: true })
  let sessions: ReturnType<typeof createAgentSessions> | undefined
  let ptySessions: ReturnType<typeof createPtySessions> | undefined
  let terminals: ReturnType<typeof createAgentTerminals> | undefined
  let configDir = ''
  const remainingWorkers = () =>
    [...workers, ...spares, ...supervisors].filter((owned) => {
      const current = processIdentity(owned.pid)
      return current?.started === owned.started
    })
  const close = () =>
    (closeWork ??= (async () => {
      closing = true
      activation.abort()
      signal?.removeEventListener('abort', revokeAdmission)
      const failures: unknown[] = []
      for (const work of [
        async () => {
          await ptySessions?.leave()
        },
        async () => {
          await sessions?.leave({ stopSessions: true })
        },
        async () => {
          await terminals?.closeAll()
          await terminals?.joinFailedStarts()
        },
        async () => {
          await drainCommandWork(commandWork)
        },
        ...[...native].reverse().map((entry) => async () => {
          entry.receipt = await entry.handle.close()
        }),
        async () => {
          for (const { pid, started } of spares) {
            try {
              if (processIdentity(pid)?.started !== started) continue
              const census = execFileSync(
                '/bin/ps',
                ['-Eww', '-p', String(pid), '-o', 'command='],
                {
                  encoding: 'utf8',
                  timeout: 1000,
                  stdio: ['ignore', 'pipe', 'ignore'],
                },
              )
              if (
                !census.split(/\s+/).includes('HOME=' + home) ||
                !census.split(/\s+/).includes('CLAUDE_CONFIG_DIR=' + configDir)
              )
                throw new Error(
                  'Observed native spare identity does not match the isolated profile',
                )
              if (processIdentity(pid)?.started !== started) continue
              process.kill(pid, 'SIGTERM')
              const deadline = Date.now() + 5000
              while (processIdentity(pid)?.started === started && Date.now() < deadline)
                await delay(50)
              if (processIdentity(pid)?.started === started) {
                process.kill(pid, 'SIGKILL')
                const forcedDeadline = Date.now() + 1500
                while (processIdentity(pid)?.started === started && Date.now() < forcedDeadline)
                  await delay(50)
              }
              if (processIdentity(pid)?.started === started)
                throw new Error('Observed native spare did not drain')
            } catch (error) {
              failures.push(error)
            }
          }
        },
        async () => {
          const deadline = Date.now() + 5000
          for (;;) {
            const result = execFileSync('/bin/ps', ['-Eww', '-axo', 'pid=,lstart=,command='], {
              encoding: 'utf8',
              maxBuffer: 16 * 1024 * 1024,
              timeout: 2000,
              stdio: ['ignore', 'pipe', 'ignore'],
            })
            try {
              assertNoProfileProcesses(result, [directory, home, configDir, vault])
              break
            } catch (error) {
              if (Date.now() >= deadline) {
                const survivors = result
                  .split(/\r?\n/)
                  .filter((line) =>
                    [directory, home, configDir, vault].some((path) => line.includes(path)),
                  )
                  .map((line) => line.trim().split(/\s+/)[0])
                throw new Error(String(error) + '; profile PIDs: ' + survivors.join(','))
              }
              await delay(50)
            }
          }
        },
        async () => {
          const deadline = Date.now() + 5000
          while (remainingWorkers().length && Date.now() < deadline) await delay(50)
          if (remainingWorkers().length)
            throw new Error('Native detached worker absence is unconfirmed')
        },
        async () => {
          detachIdentity()
        },
        async () => {
          if (!model) return
          await new Promise<void>((done, reject) => {
            model!.server.close((error) => (error ? reject(error) : done()))
            model!.server.closeAllConnections()
          })
          if (model.handlerError) throw model.handlerError
        },
      ]) {
        try {
          await work()
        } catch (error) {
          failures.push(error)
        }
      }
      owner.diagnostics = {
        failures: failures.map((error) => String(error)),
        setupConsent: workspaceConsent,
        setupInputs: [...setupInputs],
        executableVersion,
        streams: model?.streams?.map((stream) => ({ ...stream })) ?? [],
        identities: [...identities],
        terminalOwners: [...terminalOwners],
        workers: [...workers],
        spares: snapshotWorkers(spares),
        supervisors: snapshotWorkers(supervisors),
        native: native.map((entry) => ({
          kind: entry.kind,
          output: stripVTControlCharacters(entry.handle.output.toString()).slice(-8192),
          rawOutput: entry.handle.output.toString('base64'),
          exit: entry.handle.nativeExit,
          failure: entry.handle.failure?.message,
          receipt: entry.receipt,
        })),
      }
      owner.nativeDrained =
        failures.length === 0 &&
        native.every((entry) => entry.receipt?.drained === true) &&
        !remainingWorkers().length
      if (!owner.nativeDrained)
        throw new AggregateError(failures, 'Native Claude cleanup is incomplete')
      if (!retainDirectoryOnClose) {
        await rm(directory, { recursive: true, force: true })
        removed = owner.removed = true
      }
    })())
  try {
    throwIfAborted()
    for (const path of [vault, home, userData, join(directory, 'tmp')]) {
      throwIfAborted()
      await mkdir(path, { recursive: true, mode: 0o700 })
      throwIfAborted()
    }
    configDir = await ensureAgentConfigDir(userData, remote, { theme })
    throwIfAborted()
    await writeFile(
      join(configDir, '.claude.json'),
      JSON.stringify({ hasCompletedOnboarding: true, theme, autoUpdates: false }),
      { mode: 0o600, flag: 'wx' },
    )
    await ensureSeeded(vault, [coreSeed([]), claudeSeed])
    throwIfAborted()
    await new Promise<void>((resolve, reject) => {
      trackCommandWork(
        commandWork,
        (done) =>
          execProgram(
            '/usr/bin/git',
            ['init', '--quiet'],
            {
              cwd: vault,
              env: {
                PATH: '/usr/bin:/bin',
                HOME: home,
                GIT_CONFIG_NOSYSTEM: '1',
                GIT_CONFIG_GLOBAL: '/dev/null',
                GIT_CONFIG_COUNT: '0',
              },
              timeoutMs: 5000,
              maxBuffer: 65536,
              encoding: 'utf8',
            },
            done,
          ),
        (error) => (error ? reject(error) : resolve()),
      )
    })
    const repository = join(vault, '.git')
    if (
      (await realpath(repository)) !== repository ||
      (await realpath(join(repository, 'HEAD'))) !== join(repository, 'HEAD')
    )
      throw new Error('Synthetic repository is outside its Claude vault')
    throwIfAborted()
    model = await nativeHelpers.startModelServer({
      responseScenario,
      holdFirstResponse,
      scopedPrompt,
    })
    throwIfAborted()
    const port = bridge.port()
    if (!port) throw new Error('Production bridge is not listening')
    const environment = (extra: Record<string, string> = {}) => ({
      HOME: home,
      CLAUDE_CONFIG_DIR: configDir,
      XDG_CONFIG_HOME: join(directory, 'xdg'),
      XDG_CACHE_HOME: join(directory, 'cache'),
      TMPDIR: join(directory, 'tmp'),
      PATH: '/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin',
      TERM: 'xterm-256color',
      LANG: 'en_US.UTF-8',
      LC_ALL: 'en_US.UTF-8',
      ANTHROPIC_API_KEY: setupConsent
        ? 'synthetic-local-fixture-not-a-credential'
        : 'synthetic-only-key',
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:' + model!.port,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      DISABLE_AUTOUPDATER: '1',
      ...extra,
    })
    await writeFile(
      policy,
      [
        '(version 1)',
        '(allow default)',
        '(deny network*)',
        '(allow network-outbound (remote tcp "localhost:' +
          model.port +
          '") (remote tcp "localhost:' +
          port +
          '"))',
        '(allow network* (local unix-socket) (remote unix-socket))',
        '(deny file-read* (subpath "/Users") (subpath "/Library/Keychains"))',
        '(deny mach-lookup (global-name "com.apple.securityd") (global-name "com.apple.securityd.xpc"))',
      ].join(String.fromCharCode(10)),
      { mode: 0o600 },
    )
    const launch = async (kind: string, args: string[], executable = bin) => {
      if (closing) throw new Error('Native fixture is closing')
      throwIfAborted()
      const handle = await nativeHelpers.startOwnedPty({
        command: '/usr/bin/sandbox-exec',
        args: ['-f', policy, '--', executable, ...args],
        cwd: vault,
        env: environment(),
        stateDirectory: join(directory, 'native', String(native.length)),
        timeoutMs: 120_000,
        maxOutputBytes: 524288,
        terminalSize: { columns: 120, rows: 40 },
        ...(kind === 'foreground-supervisor' ? { onOutput: observeDaemon } : {}),
      })
      const entry = { kind, handle } as (typeof native)[number]
      native.push(entry)
      throwIfAborted()
      return entry
    }
    const probe = await launch(
      'containment',
      [
        '-e',
        'const net=require("node:net");const loopback="http://127.0.0.1:' +
          model.port +
          '/probe";const denied=()=>new Promise(resolve=>{const s=net.connect(9,"1.1.1.1");s.once("error",e=>resolve(e.code));s.setTimeout(3000,()=>{s.destroy();resolve("TIMEOUT")})});const request=async()=>{const r=await fetch(loopback);return r.status};const child="const net=require(\\\"node:net\\\");(async()=>{const r=await fetch("+JSON.stringify(loopback)+");const s=net.connect(9,\\\"1.1.1.1\\\");const d=await new Promise(resolve=>{s.once(\\\"error\\\",e=>resolve(e.code));s.setTimeout(3000,()=>{s.destroy();resolve(\\\"TIMEOUT\\\")})});process.stdout.write(JSON.stringify({loopback:r.status,denied:d}))})()";(async()=>{const direct={loopback:await request(),denied:await denied()};const {spawn}=require("node:child_process");const childProcess=spawn(process.execPath,["-e",child],{stdio:["ignore","pipe","inherit"]});let output="";childProcess.stdout.setEncoding("utf8");childProcess.stdout.on("data",chunk=>output+=chunk);const exit=await new Promise((resolve,reject)=>{childProcess.once("error",reject);childProcess.once("exit",resolve)});let descendant;try{descendant=JSON.parse(output)}catch{};console.log(JSON.stringify({direct,descendant,childExit:exit}));process.exit(direct.loopback===404&&["EPERM","EACCES"].includes(direct.denied)&&descendant?.loopback===404&&["EPERM","EACCES"].includes(descendant.denied)&&exit===0?0:2)})()',
      ],
      nodeBin,
    )
    const probeExit = await probe.handle.waitForExit()
    probe.receipt = await probe.handle.close()
    let containment: {
      direct?: { loopback?: number; denied?: string }
      descendant?: { loopback?: number; denied?: string }
      childExit?: number
    }
    try {
      containment = JSON.parse(stripVTControlCharacters(probe.handle.output.toString()))
    } catch {
      throw new Error('Loopback-only containment proof was malformed')
    }
    const allowedErrors = ['EPERM', 'EACCES']
    const validObservation = (value: { loopback?: number; denied?: string } | undefined) =>
      value?.loopback === 404 && allowedErrors.includes(value.denied ?? '')
    if (
      !probeSucceeded(probeExit, probe.receipt) ||
      !validObservation(containment.direct) ||
      !validObservation(containment.descendant) ||
      containment.childExit !== 0 ||
      model.handlerError !== undefined ||
      model.requestCount !== 2 ||
      model.requests.length !== 2 ||
      !model.requests.every(
        (request) => request.method === 'GET' && request.url === '/probe' && request.status === 404,
      )
    )
      throw new Error('Loopback-only containment was not physically established')
    const containmentRequests = model.requestCount
    const hookFile = join(directory, 'identity-hook.mjs')
    const endpoint =
      'http://127.0.0.1:' + port + '/fixture/claude-identity?t=' + bridge.tokenForVault(remote)
    await writeFile(
      hookFile,
      'import {basename} from "node:path";let raw="";for await(const chunk of process.stdin){raw+=chunk;if(raw.length>65536)process.exit(2)};const native=JSON.parse(raw);const body={event:native.hook_event_name,sessionId:native.session_id,cwd:native.cwd,observedAt:Date.now(),pid:Number(process.env.CLAUDE_PID),job:process.env.CLAUDE_JOB_DIR?basename(process.env.CLAUDE_JOB_DIR):undefined,holiSession:process.env.HOLI_942_SESSION,prompt:native.prompt};await fetch(' +
        JSON.stringify(endpoint) +
        ',{method:"POST",body:JSON.stringify(body),signal:AbortSignal.timeout(2000)});',
      { mode: 0o600 },
    )
    const settingsPath = join(vault, '.claude/settings.json')
    const settings = JSON.parse(await readFile(settingsPath, 'utf8'))
    settings.hooks ??= {}
    for (const event of ['SessionStart', 'UserPromptSubmit']) {
      settings.hooks[event] ??= []
      settings.hooks[event].push({
        hooks: [
          { type: 'command', command: JSON.stringify(nodeBin) + ' ' + JSON.stringify(hookFile) },
        ],
      })
    }
    await writeFile(settingsPath, JSON.stringify(settings, null, 2), { mode: 0o600 })
    detachIdentity = bridge.route(
      '/fixture/claude-identity',
      {
        body: 'text',
        handle(origin, _query, raw) {
          if (closing || origin !== remote || identities.length >= 100) return { status: 409 }
          let observation: ClaudeIdentityObservation
          try {
            observation = JSON.parse(raw)
          } catch {
            return { status: 400 }
          }
          const admitted = observeClaudeIdentity(observation, vault)
          if (!admitted || !admitClaudeIdentity(admitted, identities, workers))
            return { status: 400 }
          return { status: 204 }
        },
      },
      remote,
    )
    if (responseScenario === 'bash-tool-use') {
      settings.permissions ??= {}
      settings.permissions.ask ??= []
      settings.permissions.ask.push('Bash')
      await writeFile(settingsPath, JSON.stringify(settings, null, 2), { mode: 0o600 })
    }
    if (setupConsent) {
      const version = await launch('version', ['--version'])
      const exit = await version.handle.waitForExit()
      version.receipt = await version.handle.close()
      executableVersion = stripVTControlCharacters(version.handle.output.toString()).trim()
      if (!probeSucceeded(exit, version.receipt) || !executableVersion)
        throw new Error('Native Claude version observation failed')
      const setup = await launch('setup-consent', [])
      const controllerUrl = pathToFileURL(
        process.env.HOLI_INBOX_CLAUDE_MODEL
          ? resolve(process.env.HOLI_INBOX_CLAUDE_MODEL, '../claude-native-tui-fixture.mjs')
          : createRequire(import.meta.url).resolve(
              '../../../../../../../scripts/claude-native-tui-fixture.mjs',
            ),
      ).href
      const { consentToSyntheticWorkspace } = (await import(controllerUrl)) as {
        consentToSyntheticWorkspace(options: {
          tui: NativeHandle
          deadline: number
          requestCount(): number
          fakeApiKey: string
          sendInput(action: string, bytes: number[], text: string): Promise<void>
        }): Promise<SetupConsentReceipt>
      }
      const consentTui: NativeHandle = {
        get output() {
          return setup.handle.output
        },
        get failure() {
          if (activation.signal.aborted)
            return signal?.reason ?? new DOMException('Aborted', 'AbortError')
          return setup.handle.failure
        },
        get nativeExit() {
          return setup.handle.nativeExit
        },
        write: (bytes) => setup.handle.write(bytes),
        waitForExit: () => setup.handle.waitForExit(),
        close: () => setup.handle.close(),
      }
      workspaceConsent = await consentToSyntheticWorkspace({
        tui: consentTui,
        deadline: Date.now() + 20_000,
        requestCount: () => model!.requestCount - containmentRequests,
        fakeApiKey: 'synthetic-local-fixture-not-a-credential',
        async sendInput(action, bytes, text) {
          throwIfAborted()
          if (closing || activation.signal.aborted) throw new Error('Native fixture is closing')
          const input: (typeof setupInputs)[number] = {
            action,
            bytes: [...bytes],
            outputOffset: setup.handle.output.length,
            delivery: 'uncertain',
          }
          setupInputs.push(input)
          await setup.handle.write(text)
          input.delivery = 'delivered'
          throwIfAborted()
        },
      })
      throwIfAborted()
      setup.receipt = await setup.handle.close()
      if (setup.receipt.drained !== true) throw new Error('Native setup consent PTY did not drain')
      if (launchFailed(setup.receipt)) throw new Error('Native setup consent PTY failed')
      if (model.requestCount !== containmentRequests)
        throw new Error('Unexpected request during native setup consent')
    }
    const provider = claudeProvider({
      userData,
      holiBin: () => nodeBin,
      systemPrefersDark: () => theme === 'dark',
      resolveBin: () => bin,
    })
    provider.configure = async () => ({ dir: configDir })
    const originalTerminal = provider.terminal
    provider.terminal = (target, options) => {
      const command = originalTerminal(target, options)
      if (!command) return null
      return {
        bin: '/usr/bin/sandbox-exec',
        args: ['-f', policy, '--', command.bin, ...command.args],
        env: environment(options?.session ? { HOLI_942_SESSION: options.session } : {}),
      }
    }
    const cli = createClaudeCli({
      resolveBin: () => bin,
      execProgram(executable, args, options, done) {
        const observation: (typeof commands)[number] = { args: [...args] }
        commands.push(observation)
        return trackCommandWork(
          commandWork,
          (complete: typeof done) =>
            execProgram(
              '/usr/bin/sandbox-exec',
              ['-f', policy, '--', executable, ...args],
              { ...options, env: environment() },
              complete,
            ),
          (error, stdout, stderr, ownership) => {
            observation.stdout = stdout.slice(0, 65536)
            if (error) observation.error = String(error)
            if (args[0] === 'agents' && !error) {
              try {
                for (const row of parseListing(stdout, vault)) {
                  const identity = row.pid && processIdentity(row.pid)
                  if (identity) ownWorker(workers, identity)
                }
              } catch {}
            }
            done(error, stdout, stderr, ownership)
          },
        )
      },
    })
    provider.capabilities.background.cli = cli
    terminals = createAgentTerminals({ emit, activationSignal: activation.signal })
    const ownership = activationOwnership(userData, { root: vault, remote }, activation.signal)!
    ownership.recover('pty')
    const open = terminals.open
    terminals.open = (args) =>
      withPtyOwnership(
        {
          cwd: args.cwd,
          allocate(proof) {
            const owned = ownership.allocate('pty', args.attach ?? randomUUID(), proof)
            if (!owned.ownershipRecordPath)
              throw new Error('Native terminal has no physical ownership journal')
            const record = {
              sessionId: args.attach ?? null,
              path: owned.ownershipRecordPath,
              retired: false,
            }
            terminalOwners.push(record)
            return {
              ...owned,
              retire() {
                if (inspectPosixOwnership(record.path).state !== 'confirmed')
                  throw new Error('Native terminal physical retirement is unconfirmed')
                owned.retire()
                record.retired = true
              },
            }
          },
        },
        () => open(args),
      )
    sessions = createAgentSessions({
      provider,
      terminals,
      binDir: () => null,
      emit,
      activationSignal: activation.signal,
    })
    ptySessions = createPtySessions({
      vault: { root: vault, remote },
      providers: () => [provider],
      terminals,
      binDir: () => null,
      bracket: (id, edge) => sessions!.bracket(id, edge),
      onChange: () =>
        emit(remote, 'sessions', [...sessions!.sessions(), ...ptySessions!.sessions()]),
    })
    const daemon = await launch('foreground-supervisor', ['daemon', 'run'])
    await nativeUntil(() => {
      throwIfAborted()
      return /control socket bound at \/tmp\/cc-daemon-[0-9]+\/[0-9a-f]{8}\/control\.sock/.test(
        stripVTControlCharacters(daemon.handle.output.toString()),
      )
    }, 'foreground Claude supervisor')
    const configObservation = await observedClaudeConfig(vault)
    await sessions.ensure({
      root: vault,
      remote,
      commitNow: async () => null,
      head: async () => null,
      pauseSync: () => () => {},
    })
    const target = { root: vault, configDir, binDir: null }
    return {
      sessions,
      terminalIdentity,
      ptySessions,
      terminals,
      model,
      provider,
      vault,
      target,
      identities,
      cli,
      close,
      async listing() {
        return parseListing(await cli.list(target), vault)
      },
      snapshot: () => ({
        remote,
        directory,
        removed,
        setupConsent: workspaceConsent,
        setupInputs: setupInputs.map((input) => ({ ...input, bytes: [...input.bytes] })),
        executableVersion,
        streams: model!.streams?.map((stream) => ({ ...stream })) ?? [],
        identities: [...identities],
        commands: [...commands],
        terminalOwners: terminalOwners.map((record) => ({ ...record })),
        workers: snapshotWorkers(workers),
        spares: snapshotWorkers(spares),
        supervisors: snapshotWorkers(supervisors),
        configObservation,
        containment: JSON.stringify({
          loopback: containment.direct!.loopback,
          denied: containment.direct!.denied,
          descendant: containment.descendant,
        }),
        native: native.map((entry) => ({
          kind: entry.kind,
          receipt: entry.receipt,
          output: stripVTControlCharacters(entry.handle.output.toString()),
          rawOutput: entry.handle.output.toString('base64'),
          failure: entry.handle.failure?.message,
        })),
        requestCount: model!.requests.length,
      }),
    }
  } catch (error) {
    try {
      await close()
    } catch (cleanup) {
      throw new AggregateError([error, cleanup], 'Native setup and cleanup failed')
    }
    throw error
  }
}

async function nativeUntil(predicate: () => boolean, description: string, timeout = 20_000) {
  const deadline = Date.now() + timeout
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error('Native Claude deadline: ' + description)
    await delay(25)
  }
}

async function observedClaudeConfig(root: string) {
  const bytes = await readFile(join(root, '.claude/settings.json'))
  return { path: '.claude/settings.json', sha256: createHash('sha256').update(bytes).digest('hex') }
}
