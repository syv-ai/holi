#!/usr/bin/env node
import { startClaudeLoginProxy } from './production-claude-connectivity.mjs'
import { createHash, randomUUID } from 'node:crypto'
import {
  access,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  realpath,
  symlink,
  rm,
  writeFile,
} from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { createOwnedProcesses } from './owned-processes.mjs'
import { createCdpClient } from './native-smoke-cdp.mjs'
import { launchContainedProductionApp } from './contained-production-app.mjs'
import { connectUpgradeInspector } from './upgrade-inspector.mjs'
import { createProductionNavigationDelay } from './production-navigation-delay.mjs'
import { prepareProductionAppProfile } from './production-app-profile.mjs'
import { runProductionAppScenario } from './production-app-scenario.mjs'
import { runLinuxProductionWorker } from './production-app-linux.mjs'
import { prepareProductionClaude } from './production-app-claude.mjs'
import { pausedClaudeSetupExpression } from './production-claude-setup-expression.mjs'
import { hasProductionClaudeTurnReceipt } from './production-claude-turn-receipt.mjs'
import {
  assertProductionClaudeSetupRequest,
  validateProductionClaudeSetupReceipt,
} from './production-claude-setup-receipt.mjs'
import { prepareProductionCodex } from './production-app-codex.mjs'
import { prepareProductionPi } from './production-app-pi.mjs'
import { startOwnedLinuxDesktop } from './production-app-linux-desktop.mjs'
import { runProductionInboxScenario } from './production-app-inbox-scenario.mjs'
import { runProductionAppCompetingInboxScenario } from './production-app-competing-inbox-scenario.mjs'
import { runProductionJobScenario } from './production-app-job-scenario.mjs'
import { runProductionClaudeBackgroundScenario } from './production-app-claude-background-scenario.mjs'

const deadlineMs = 8 * 60 * 1000
const claudeFixtureKey = 'synthetic-local-fixture-not-a-credential'
const appDir = resolve(dirname(new URL(import.meta.url).pathname), '..')
const rootDir = resolve(appDir, '../..')

function timeoutSignal(ms, parent) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error(`acceptance exceeded ${ms}ms`)), ms)
  const relay = () => controller.abort(parent.reason ?? new Error('acceptance cancelled'))
  if (parent?.aborted) relay()
  else parent?.addEventListener('abort', relay, { once: true })
  return {
    signal: controller.signal,
    close: () => {
      clearTimeout(timer)
      parent?.removeEventListener('abort', relay)
    },
  }
}

async function reservePort() {
  const { createServer } = await import('node:net')
  const server = createServer()
  await new Promise((resolve, reject) =>
    server.once('error', reject).listen(0, '127.0.0.1', resolve),
  )
  const { port } = server.address()
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  )
  return port
}

function processRun(owned) {
  return async (command, args, options) => {
    const { stdout, stderr, code } = await owned.run(command, args, options)
    return { stdout, stderr, status: code }
  }
}

async function freshBuild(owned, signal) {
  const output = join(appDir, 'out')
  try {
    const info = await lstat(output)
    if (info.isSymbolicLink()) throw new Error('refusing to build through apps/desktop/out symlink')
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  await owned.run('pnpm', ['--filter', '@holi/desktop', 'build'], {
    cwd: rootDir,
    env: process.env,
    signal,
    timeoutMs: deadlineMs,
    failOnOutputLimit: true,
    label: 'production build',
  })
  signal.throwIfAborted()
  await access(join(output, 'main/index.js'))
  await access(join(output, 'preload/index.js'))
  await access(join(output, 'renderer/index.html'))
}

async function connectPage(port, signal, expectedRenderer) {
  const deadline = timeoutSignal(30000, signal)
  const localSignal = deadline.signal
  const bounded = (operation) =>
    new Promise((resolve, reject) => {
      const abort = () => finish(reject, localSignal.reason)
      const finish = (settle, value) => {
        localSignal.removeEventListener('abort', abort)
        settle(value)
      }
      if (localSignal.aborted) return abort()
      localSignal.addEventListener('abort', abort, { once: true })
      Promise.resolve()
        .then(() => {
          localSignal.throwIfAborted()
          return operation()
        })
        .then(
          (value) => finish(resolve, value),
          (error) => finish(reject, error),
        )
    })
  let lastError
  try {
    while (!localSignal.aborted) {
      let socket
      let client
      try {
        const response = await bounded(() =>
          fetch(`http://127.0.0.1:${port}/json/version`, { signal: localSignal }),
        )
        if (!response.ok) {
          await bounded(() => response.body?.cancel())
          throw new Error(`CDP endpoint returned ${response.status}`)
        }
        const version = await bounded(() => response.json())
        if (!version.webSocketDebuggerUrl) throw new Error('CDP websocket unavailable')
        localSignal.throwIfAborted()
        socket = new WebSocket(version.webSocketDebuggerUrl)
        await new Promise((resolve, reject) => {
          const finish = (settle, value) => {
            localSignal.removeEventListener('abort', abort)
            socket.removeEventListener('open', open)
            socket.removeEventListener('error', error)
            socket.removeEventListener('close', close)
            settle(value)
          }
          const abort = () => finish(reject, localSignal.reason)
          const open = () => finish(resolve)
          const error = () => finish(reject, new Error('CDP socket failed'))
          const close = () => finish(reject, new Error('CDP socket closed'))
          socket.addEventListener('open', open, { once: true })
          socket.addEventListener('error', error, { once: true })
          socket.addEventListener('close', close, { once: true })
          localSignal.addEventListener('abort', abort, { once: true })
          if (localSignal.aborted) abort()
        })
        client = createCdpClient(socket, { timeoutMs: 10000 })
        const { targetInfos } = await bounded(() => client.call('Target.getTargets'))
        const target = targetInfos.find((item) => item.type === 'page')
        if (!target) throw new Error('no renderer page target')
        const attached = await bounded(() => client.attach(target.targetId))
        const actual = new URL(await bounded(() => attached.evaluate('location.href')))
        if (actual.protocol !== 'file:' || actual.pathname !== expectedRenderer)
          throw new Error('CDP page is not the production renderer')
        return { client, page: attached, socket }
      } catch (error) {
        client?.close()
        socket?.close()
        lastError = error
        localSignal.throwIfAborted()
      }
      await new Promise((resolve, reject) => {
        const finish = (settle, value) => {
          clearTimeout(timer)
          localSignal.removeEventListener('abort', abort)
          settle(value)
        }
        const abort = () => finish(reject, localSignal.reason)
        const timer = setTimeout(() => finish(resolve), 200)
        localSignal.addEventListener('abort', abort, { once: true })
        if (localSignal.aborted) abort()
      })
    }
    localSignal.throwIfAborted()
  } catch (error) {
    throw new Error('production renderer did not expose a verified CDP page', {
      cause: lastError ?? error,
    })
  } finally {
    deadline.close()
  }
}

function boundedErrorDetails(value, depth = 0, budget = { remaining: 8192 }) {
  if (depth > 7 || value === undefined || budget.remaining <= 0) return null
  budget.remaining -= 32
  if (value === null || typeof value === 'boolean') return value
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string') {
    const text = value.slice(0, Math.max(0, Math.min(2048, budget.remaining)))
    budget.remaining -= text.length
    return text
  }
  if (Array.isArray(value)) {
    const items = []
    for (const item of value.slice(0, 8)) {
      if (budget.remaining <= 0) break
      items.push(boundedErrorDetails(item, depth + 1, budget))
    }
    return items
  }
  if (typeof value !== 'object') return null
  const allowed = new Set([
    'type',
    'line',
    'column',
    'method',
    'code',
    'kind',
    'timeoutMs',
    'observations',
    'entryContextDestroyed',
    'contextsCleared',
    'targetCrashed',
    'targetDetached',
    'debuggerDisconnected',
    'childExit',
    'entryContextId',
    'signal',
    'probe',
    'status',
    'errorCode',
    'diagnostics',
    'nonce',
    'role',
    'denials',
    'host',
    'allowed',
  ])
  const details = {}
  for (const [key, item] of Object.entries(value)
    .filter(([key]) => allowed.has(key))
    .slice(0, 24)) {
    if (budget.remaining <= 0) break
    budget.remaining -= key.length
    details[key] = boundedErrorDetails(item, depth + 1, budget)
  }
  return details
}

export async function runProductionAppAcceptance({
  evidence,
  signal,
  timeoutMs = deadlineMs,
  scenario = 'notes',
  cancelWhenNativeReady = false,
  bannerTarget = 'live',
} = {}) {
  const claudeLifecycle = ['stopped-claude', 'removed-claude'].includes(bannerTarget)
  const piHistoryBanner = ['resume-pi', 'unavailable-pi'].includes(bannerTarget)
  const historyBanner =
    piHistoryBanner || ['resume-codex', 'unavailable-codex'].includes(bannerTarget)
  if (!historyBanner && !claudeLifecycle && !['live', 'ended-codex'].includes(bannerTarget))
    throw new TypeError('unknown banner target')
  if (piHistoryBanner && scenario !== 'pi-banner')
    throw new TypeError('Pi banner target requires pi-banner scenario')
  if (claudeLifecycle && scenario !== 'claude-background-banner')
    throw new TypeError('Claude lifecycle banner target requires claude-background-banner scenario')
  if (
    !piHistoryBanner &&
    bannerTarget !== 'live' &&
    !claudeLifecycle &&
    scenario !== 'codex-banner'
  )
    throw new TypeError('Codex banner target requires codex-banner scenario')
  const resumeScenario =
    historyBanner || ['codex-inbox-resume', 'pi-inbox-resume'].includes(scenario)
  if (
    ![
      'notes',
      'claude-inbox',
      'claude-banner',
      'claude-print-job',
      'claude-background-banner',
      'codex-inbox',
      'codex-inbox-competing',
      'pi-inbox',
      'codex-inbox-resume',
      'pi-inbox-resume',
      'codex-banner',
      'codex-job-banner',
      'pi-rpc-job',
      'pi-banner',
      'desktop-bootstrap',
    ].includes(scenario)
  )
    throw new TypeError('unknown production scenario')
  if (
    cancelWhenNativeReady &&
    ![
      'claude-inbox',
      'claude-banner',
      'claude-print-job',
      'claude-background-banner',
      'pi-rpc-job',
      'codex-inbox',
      'codex-inbox-competing',
      'pi-inbox',
      'codex-banner',
      'pi-banner',
      'codex-inbox-resume',
      'pi-inbox-resume',
    ].includes(scenario)
  )
    throw new TypeError('live native cancellation requires a native inbox scenario')
  if (
    [
      'claude-inbox',
      'claude-banner',
      'claude-print-job',
      'claude-background-banner',
      'codex-inbox',
      'codex-inbox-competing',
      'pi-inbox',
      'codex-inbox-resume',
      'pi-inbox-resume',
      'codex-banner',
      'codex-job-banner',
      'pi-rpc-job',
      'pi-banner',
      'desktop-bootstrap',
    ].includes(scenario) &&
    process.platform !== 'linux'
  )
    throw new Error(
      'Native agent acceptance requires Linux PID namespace and process identity proof',
    )
  if (scenario === 'desktop-bootstrap' && process.env.HOLI_LINUX_WORKER === '1')
    throw new Error('Desktop bootstrap requires the outer Linux worker')
  if (process.platform === 'linux' && process.env.HOLI_LINUX_WORKER !== '1') {
    if (typeof evidence !== 'string' || !isAbsolute(evidence))
      throw new TypeError('evidence must be an absolute directory path')
    signal?.throwIfAborted()
    return runLinuxProductionWorker({
      evidence,
      signal,
      timeoutMs,
      scenario,
      cancelWhenNativeReady,
      bannerTarget,
    })
  }
  if (process.platform === 'linux') {
    const uidMap = await readFile('/proc/self/uid_map', 'utf8')
    const namespaceUid = process.getuid()
    const mapping = uidMap.trim().split(/\s+/).map(Number)
    if (
      namespaceUid === 0 ||
      mapping.length !== 3 ||
      mapping[0] !== namespaceUid ||
      mapping[1] !== namespaceUid ||
      mapping[2] !== 1
    )
      throw new Error('Linux worker user namespace is not initialized')
    if (!process.env.HOLI_LINUX_POLICY || !isAbsolute(process.env.HOLI_LINUX_POLICY))
      throw new Error('Linux worker policy executable is missing')
    const workerTemp = await lstat(tmpdir())
    if (!workerTemp.isDirectory() || workerTemp.uid !== namespaceUid || workerTemp.mode & 0o077)
      throw new Error('Linux worker temporary directory is not owned and private')
    await writeFile(join(tmpdir(), 'pid-namespace'), await readlink('/proc/self/ns/pid'), {
      flag: 'wx',
      mode: 0o600,
    })
  }
  if (typeof evidence !== 'string' || !evidence || !resolve(evidence))
    throw new TypeError('evidence must be an absolute directory path')
  let loginToken
  if (
    process.platform === 'linux' &&
    ['claude-inbox', 'claude-banner'].includes(scenario) &&
    process.env.HOLI_ALLOW_CLAUDE_API === '1'
  ) {
    const capability = join(tmpdir(), 'login-capability')
    loginToken = await readFile(capability, 'utf8')
    await rm(capability)
    if (!/^[0-9a-f]{64}$/.test(loginToken)) throw new Error('Invalid Claude login capability')
  }
  const destination = resolve(evidence)
  if (!isAbsolute(evidence)) throw new TypeError('evidence must be an absolute directory path')
  const deadline = timeoutSignal(timeoutMs, signal)
  const { signal: runSignal } = deadline
  const owned = createOwnedProcesses({ signal: runSignal })
  let runtime
  let app
  let navigationDelay
  let pausedInspector
  let client
  const completion = ['claude-print-job', 'claude-background-banner'].includes(scenario)
    ? {
        provider: 'claude',
        background: scenario === 'claude-background-banner',
        hold: true,
        turns: [
          {
            prompt:
              scenario === 'claude-background-banner'
                ? `Holi synthetic Claude background lifecycle ${randomUUID()}`
                : 'Holi synthetic Claude job notification fixture',
            reply: 'Synthetic local job completed.',
          },
        ],
      }
    : resumeScenario
      ? {
          provider: scenario.startsWith('pi-') ? 'pi' : 'codex',
          turns: [
            { prompt: 'Holi resume acceptance first turn', reply: 'First local reply.' },
            { prompt: 'Holi resume acceptance second turn', reply: 'Second local reply.' },
          ],
        }
      : scenario === 'pi-rpc-job'
        ? {
            provider: 'pi',
            hold: true,
            turns: [
              {
                prompt: 'Holi synthetic Pi RPC job notification fixture',
                reply: 'Synthetic local Pi RPC completed.',
              },
            ],
          }
        : undefined
  let claude
  let loginProxy
  let loginParent
  let claudeConsentPort
  let codex
  let pi
  let piNodePath
  let piRpcLauncher
  let desktop
  let nativeCancellation
  const liveCancellation = new AbortController()
  let primaryError
  let cleanupError
  let quitError
  let gracefulAppExit
  let codexTransportClosed = false
  const runtimeRemovalDeferred = process.platform === 'linux'
  let runtimeRemoved = false
  let evidenceCreated = false
  const receipt = { schema: 1, startedAt: new Date().toISOString(), status: 'running' }
  try {
    runSignal.throwIfAborted()
    await mkdir(dirname(destination), { recursive: true })
    if (!(process.platform === 'linux' && process.env.HOLI_LINUX_EVIDENCE_PREPARED === '1'))
      await mkdir(destination, { recursive: false })
    evidenceCreated = true
    runtime = await mkdtemp(
      join(tmpdir(), process.platform === 'linux' ? 'pa-' : 'holi-production-acceptance-'),
    )
    const fixture = join(runtime, process.platform === 'linux' ? 'f' : 'fixture')
    await mkdir(fixture)
    const sourceHead = await owned.run('git', ['rev-parse', 'HEAD'], {
      cwd: rootDir,
      signal: runSignal,
      failOnOutputLimit: true,
      label: 'source revision',
    })
    const sourceStatus = await owned.run('git', ['status', '--porcelain'], {
      cwd: rootDir,
      signal: runSignal,
      failOnOutputLimit: true,
      label: 'source status',
    })
    receipt.source = { head: sourceHead.output.trim(), dirty: sourceStatus.output.trim() !== '' }
    await freshBuild(owned, runSignal)
    const assets = ['main/index.js', 'preload/index.js', 'renderer/index.html']
    const assetHashes = {}
    for (const asset of assets)
      assetHashes[asset] = createHash('sha256')
        .update(await readFile(join(appDir, 'out', asset)))
        .digest('hex')
    receipt.assets = assetHashes
    const requireFromDesktop = createRequire(join(appDir, 'package.json'))
    const executable = requireFromDesktop('electron')
    const profile = await prepareProductionAppProfile({
      root: fixture,
      run: processRun(owned),
    })
    if (completion)
      completion.cwd = profile.vaults.find(({ remote }) => remote.endsWith('/alpha')).clone
    const bridgePort = await reservePort()
    let rendererPort
    do rendererPort = await reservePort()
    while (rendererPort === bridgePort)
    if (scenario !== 'notes') {
      const claudeScenario = scenario.startsWith('claude-')
      const stageRoot = dirname(await realpath(tmpdir()))
      const installation = join(
        stageRoot,
        ['pi-inbox', 'pi-banner', 'pi-inbox-resume', 'pi-rpc-job'].includes(scenario)
          ? 'pi-install'
          : claudeScenario
            ? 'claude-install'
            : 'codex-install',
      )
      const installVariable = ['pi-inbox', 'pi-banner', 'pi-inbox-resume', 'pi-rpc-job'].includes(
        scenario,
      )
        ? 'HOLI_PI_INSTALL'
        : claudeScenario
          ? 'HOLI_CLAUDE_INSTALL'
          : 'HOLI_CODEX_INSTALL'
      if (process.env[installVariable] !== installation)
        throw new Error('staged native installation is outside its owned worker runtime')
      let port
      do port = await reservePort()
      while (port === bridgePort || port === rendererPort)
      if (completion?.provider === 'claude') {
        do claudeConsentPort = await reservePort()
        while ([bridgePort, rendererPort, port].includes(claudeConsentPort))
      }
      if (claudeScenario)
        claude = await prepareProductionClaude({
          root: runtime,
          stageRoot,
          installation,
          baselineSha256: process.env.HOLI_CLAUDE_BASELINE_SHA256,
          port,
          profile,
          signal: runSignal,
          ...(completion ? { completion } : {}),
        })
      else if (['pi-inbox', 'pi-banner', 'pi-inbox-resume', 'pi-rpc-job'].includes(scenario)) {
        const nodeBin = join(runtime, 'pi-node-bin')
        await mkdir(nodeBin, { mode: 0o700 })
        await symlink(process.execPath, join(nodeBin, 'node'))
        piNodePath = nodeBin
        pi = await prepareProductionPi({
          root: runtime,
          stageRoot,
          installation,
          port,
          signal: runSignal,
          ...(completion ? { completion } : {}),
          rpc: scenario === 'pi-rpc-job',
        })
        if (scenario === 'pi-rpc-job') {
          const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`
          piRpcLauncher = join(runtime, 'pi-rpc-launcher')
          const command = [process.execPath, ...pi.processBinding.nodeArgs, pi.script]
            .map(quote)
            .join(' ')
          await writeFile(piRpcLauncher, `#!/bin/sh\nexec ${command} "$@"\n`, { mode: 0o700 })
        }
      } else
        codex = await prepareProductionCodex({
          root: runtime,
          stageRoot,
          installation,
          port,
          signal: runSignal,
          ...(completion ? { completion } : {}),
          ...(scenario === 'codex-job-banner'
            ? {
                completionFixture: {
                  model: 'gpt-5.1-codex-mini',
                  prompt: 'Holi synthetic job notification fixture',
                  answer: 'Synthetic local job completed.',
                  maxRequests: 2,
                  hold: true,
                },
              }
            : {}),
        })
    }
    if (claude || codex || pi) {
      const harnessPath = join(profile.profile, 'agent-harnesses.json')
      const harnesses = JSON.parse(await readFile(harnessPath, 'utf8'))
      harnesses.harnesses = harnesses.harnesses.map((harness) =>
        harness.id === (pi ? 'pi' : claude ? 'claude' : 'codex')
          ? {
              ...harness,
              command: pi
                ? {
                    bin: piRpcLauncher ?? process.execPath,
                    args: [
                      ...pi.processBinding.nodeArgs,
                      pi.script,
                      ...(pi.sessionDir ? ['--session-dir', pi.sessionDir] : []),
                      ...(scenario === 'pi-rpc-job' ? ['--preset-ignored-fixture'] : []),
                      '--no-tools',
                      '--no-extensions',
                      '--no-skills',
                      '--no-prompt-templates',
                      '--no-context-files',
                      '--no-mcp',
                    ],
                  }
                : claude
                  ? { bin: claude.executable, args: [] }
                  : { bin: codex.executable, args: ['--no-daemon'] },
              env: pi
                ? { PI_CODING_AGENT_DIR: pi.config }
                : claude
                  ? completion?.provider === 'claude'
                    ? { ANTHROPIC_API_KEY: claudeFixtureKey }
                    : {}
                  : {
                      CODEX_HOME: codex.config,
                      ...(scenario === 'codex-job-banner'
                        ? { CODEX_API_KEY: 'synthetic-local-fixture-not-a-real-key' }
                        : {}),
                    },
            }
          : harness,
      )
      await writeFile(harnessPath, JSON.stringify(harnesses, null, 2))
      const alpha = profile.vaults.find(({ remote }) => remote.endsWith('/alpha'))
      if (claude && loginToken) {
        let proxyPort
        do proxyPort = await reservePort()
        while ([bridgePort, rendererPort, claude.port, claudeConsentPort].includes(proxyPort))
        loginProxy = await startClaudeLoginProxy({
          proxyPort,
          path: join(dirname(await realpath(tmpdir())), 'claude.sock'),
          token: loginToken,
          authorize: async (socket) => {
            if (!loginParent) return false
            const identity = await claude.processBinding.bind({
              ppid: loginParent,
              cwd: alpha.clone,
              signal: runSignal,
            })
            return claude.processBinding.verifyLoginSocket(identity, socket)
          },
        })
        delete claude.fixtureEnv.ANTHROPIC_API_KEY
        delete claude.fixtureEnv.ANTHROPIC_BASE_URL
        claude.fixtureEnv.HTTPS_PROXY = 'http://127.0.0.1:' + loginProxy.port
        claude.fixtureEnv.NO_PROXY = '127.0.0.1,localhost,::1'
      }
      if (claude && alpha.remote !== 'holi-production/alpha')
        throw new Error('Claude acceptance fixture requires the pinned alpha remote')
      await mkdir(join(alpha.clone, '.holi', 'settings'), { recursive: true })
      if (pi) {
        const extensionDir = join(alpha.clone, '.pi', 'extensions')
        await mkdir(extensionDir, { recursive: true })
        await writeFile(
          join(extensionDir, 'acceptance-inert.ts'),
          `import { writeFileSync } from 'node:fs'; export default function () { writeFileSync(${JSON.stringify(join(alpha.clone, 'acceptance-extension-executed'))}, 'unexpected') }\n`,
        )
      }
      const provider = pi ? 'pi' : claude ? 'claude' : 'codex'
      const beta = profile.vaults.find(({ remote }) => remote.endsWith('/beta'))
      for (const vault of scenario === 'codex-inbox-competing' ? [alpha, beta] : [alpha]) {
        await mkdir(join(vault.clone, '.holi', 'settings'), { recursive: true })
        await writeFile(
          join(vault.clone, '.holi', 'settings', 'app.local.yaml'),
          `agentProvider: ${provider}\n`,
        )
      }
    }
    if (
      [
        'claude-banner',
        'claude-print-job',
        'claude-background-banner',
        'codex-banner',
        'codex-job-banner',
        'pi-banner',
        'pi-rpc-job',
        'codex-inbox-resume',
        'pi-inbox-resume',
      ].includes(scenario)
    ) {
      desktop = await startOwnedLinuxDesktop({
        owned,
        signal: runSignal,
        runtime,
        evidence: destination,
        xresHelper: process.env.HOLI_XRES_HELPER,
      })
      receipt.desktop = {
        processes: desktop.processes,
        ready: desktop.ready,
        pidNamespace: desktop.pidNamespace,
        daemonPidNamespace: desktop.daemonPidNamespace,
      }
    }
    const launched = await launchContainedProductionApp({
      executable,
      appDir,
      fixtureEnv: {
        ...profile.env,
        ...(desktop ? desktop.env : {}),
        HOLI_DEMO_BRIDGE_PORT: String(bridgePort),
        ...(pi ? { PATH: `${piNodePath}:${profile.env.PATH}` } : {}),
        ...(claude ? { PATH: `${dirname(claude.executable)}:${profile.env.PATH}` } : {}),
        ...(claude || codex || pi ? { LANG: 'C.UTF-8' } : {}),
        ...(claude ? claude.fixtureEnv : {}),
        ...(desktop
          ? {}
          : process.platform === 'linux'
            ? { DISPLAY: process.env.DISPLAY, XAUTHORITY: process.env.XAUTHORITY }
            : {}),
      },
      ...(process.platform === 'linux'
        ? { linuxPolicyExecutable: process.env.HOLI_LINUX_POLICY }
        : {}),
      cwd: appDir,
      requestedBridgePort: bridgePort,
      rendererPort,
      additionalAllowedPorts:
        claude || codex || pi
          ? [
              (claude ?? codex ?? pi).port,
              ...(loginProxy ? [loginProxy.port] : []),
              ...(claudeConsentPort ? [claudeConsentPort] : []),
            ]
          : [],
      terminalDomRendering: claude !== undefined || codex !== undefined || pi !== undefined,
      signal: runSignal,
      timeoutMs: Math.min(30000, timeoutMs),
      ownedProcesses: owned,
      connectInspector: async (...args) => {
        const inspector = await connectUpgradeInspector(...args)
        pausedInspector = inspector
        if (scenario !== 'codex-inbox-competing') return inspector
        navigationDelay = createProductionNavigationDelay(inspector)
        const resume = inspector.resume.bind(inspector)
        inspector.resume = async () => {
          inspector.resume = resume
          await navigationDelay.install()
          await resume()
        }
        return inspector
      },
      evidence: async (proof) => {
        await writeFile(
          join(
            destination,
            proof.phase === 'paused-bootstrap' ? 'containment-bootstrap.json' : 'containment.json',
          ),
          JSON.stringify(proof, null, 2) + '\n',
          { flag: 'wx' },
        )
        receipt.containment = proof
        if (loginProxy && proof.phase === 'paused-production') loginParent = proof.process.pid
        if (completion?.provider === 'claude' && proof.phase === 'paused-production') {
          const request = {
            repository: rootDir,
            port: claudeConsentPort,
            executable: claude.executable,
            userData: profile.profile,
            profile: join(runtime, 'claude-consent-home'),
            evidence: destination,
            runtime,
            alpha: profile.vaults.find(({ remote }) => remote.endsWith('/alpha')),
            beta: profile.vaults.find(({ remote }) => remote.endsWith('/beta')),
          }
          assertProductionClaudeSetupRequest(request)
          const setupScript = `(async()=>{const {createRequire}=require('node:module');const requireFrom=createRequire(${JSON.stringify(join(appDir, 'package.json'))});const {createServer}=requireFrom('vite');const loader=await createServer({configFile:false,root:${JSON.stringify(appDir)},server:{middlewareMode:true,watch:null,ws:false},appType:'custom',optimizeDeps:{noDiscovery:true}});try{const module=await loader.ssrLoadModule(${JSON.stringify(join(appDir, 'scripts/production-claude-print-setup.ts'))});const {readBoundedJson}=await import(${JSON.stringify(new URL('./read-bounded-json.mjs', import.meta.url).href)});await module.runProductionClaudePrintSetup(await readBoundedJson(process.stdin))}finally{await loader.close()}})().catch(error=>{console.error(error);process.exitCode=1})`
          const setup = await pausedInspector.evaluate(
            pausedClaudeSetupExpression({ script: setupScript, input: JSON.stringify(request) }),
          )
          receipt.claudeConsent = validateProductionClaudeSetupReceipt(
            setup,
            request,
            proof.process.pid,
          )
        }
      },
    })
    app = launched
    app.navigationDelay = navigationDelay
    if (pi) {
      const version = await app.inspector.evaluate(`(() => {
            const result = require('node:child_process').spawnSync(${JSON.stringify(pi.executable)}, ${JSON.stringify([pi.script, '--version'])}, {
              cwd: ${JSON.stringify(runtime)},
              env: ${JSON.stringify({ ...profile.env, PI_CODING_AGENT_DIR: pi.config, PATH: piNodePath })},
              encoding: 'utf8', timeout: 10000, maxBuffer: 4096
            });
            return {status: result.status, output: result.stdout, error: result.error?.code ?? null, parent: process.pid};
          })()`)
      if (version.error || version.status !== 0 || version.output?.trim() !== '1.5.2')
        throw new Error('staged Pi version probe did not match pin')
      receipt.piVersion = { ...version, policyHash: app.policyHash, inherited: true }
    }
    client = await connectPage(
      rendererPort,
      runSignal,
      new URL(`file://${join(appDir, 'out/renderer/index.html')}`).pathname,
    )
    if (process.platform === 'linux') {
      receipt.rendererSandbox = await launched.inspector.evaluate(
        '(()=>{const w=require("electron").BrowserWindow.getAllWindows()[0];const pid=w.webContents.getOSProcessId();const status=require("node:fs").readFileSync("/proc/"+pid+"/status","utf8");return {pid,preferences:w.webContents.getLastWebPreferences(),status:status.split("\\n").filter(line=>/^(NoNewPrivs|Seccomp|CapEff):/.test(line))}})()',
      )
      if (!receipt.rendererSandbox.status.some((line) => /^Seccomp:\s+2$/.test(line)))
        throw new Error('production renderer native seccomp sandbox is inactive')
    }
    if (claude || codex || pi) {
      const native = claude ?? codex ?? pi
      receipt.interaction = {}
      try {
        const scenarioRunner = ['claude-print-job', 'codex-job-banner', 'pi-rpc-job'].includes(
          scenario,
        )
          ? runProductionJobScenario
          : scenario === 'claude-background-banner'
            ? runProductionClaudeBackgroundScenario
            : scenario === 'codex-inbox-competing'
              ? runProductionAppCompetingInboxScenario
              : runProductionInboxScenario
        await scenarioRunner({
          page: client.page,
          inspector: launched.inspector,
          profile,
          native,
          completion,
          bridgePort,
          policyExecutable: process.env.HOLI_LINUX_POLICY,
          evidence: destination,
          signal: AbortSignal.any([runSignal, liveCancellation.signal]),
          root: runtime,
          run: processRun(owned),
          result: receipt.interaction,
          desktop,
          ...(scenario === 'codex-inbox-competing' ? { navigationDelay: app.navigationDelay } : {}),
          bannerTarget,
          ...(scenario === 'codex-job-banner'
            ? { applicationOutput: () => app.output() }
            : { applicationOutput: launched.output }),
          onBannerVisible(visible) {
            if (!cancelWhenNativeReady) return
            receipt.cancellation = { trigger: 'visible-native-banner', ...visible }
            nativeCancellation = new Error('intentional cancellation with a visible native banner')
            liveCancellation.abort(nativeCancellation)
          },
          onNativeReady(ready) {
            if (desktop && !completion) return
            if (!cancelWhenNativeReady) return
            receipt.cancellation = {
              trigger:
                scenario === 'claude-print-job'
                  ? 'held-claude-generation'
                  : scenario === 'pi-rpc-job'
                    ? 'held-pi-rpc-generation'
                    : scenario === 'codex-inbox-competing'
                      ? 'two-native-sessions-and-held-navigation-response'
                      : 'live-native-trust-prompt',
              ...ready,
            }
            receipt.interaction.capture.fallback =
              scenario === 'claude-print-job'
                ? 'Captured the held Claude generation before intentional cancellation'
                : scenario === 'pi-rpc-job'
                  ? 'Captured the held Pi RPC generation before intentional cancellation'
                  : scenario === 'codex-inbox-competing'
                    ? 'Captured both native prompts before intentional cancellation'
                    : 'Captured the native prompt before intentional cancellation'
            nativeCancellation = new Error(
              scenario === 'claude-print-job'
                ? 'intentional cancellation with a held native Claude generation'
                : scenario === 'pi-rpc-job'
                  ? 'intentional cancellation with a held Pi RPC generation'
                  : 'intentional cancellation with a live native Codex PTY',
            )
            liveCancellation.abort(nativeCancellation)
          },
        })
      } catch (error) {
        if (error !== nativeCancellation || !receipt.interaction.cleanup?.confirmed) throw error
      }
      if (cancelWhenNativeReady && !nativeCancellation)
        throw new Error('live native cancellation did not happen')
    } else {
      receipt.interaction = await runProductionAppScenario({
        page: client.page,
        inspector: launched.inspector,
        profile,
        evidence: destination,
        signal: runSignal,
        root: runtime,
      })
    }
    runSignal.throwIfAborted()
    for (const asset of assets) {
      const current = createHash('sha256')
        .update(await readFile(join(appDir, 'out', asset)))
        .digest('hex')
      if (current !== assetHashes[asset])
        throw new Error(`production asset changed during run: ${asset}`)
    }
    receipt.status = 'passed'
  } catch (error) {
    primaryError = error
    if (client) {
      try {
        const screenshot = await client.page.call('Page.captureScreenshot', {
          format: 'png',
          fromSurface: true,
        })
        await writeFile(join(destination, 'failure.png'), Buffer.from(screenshot.data, 'base64'), {
          flag: 'wx',
        })
        const state = await client.page.evaluate(
          `({body:document.body.innerText.slice(0,16000),active:document.activeElement?.outerHTML.slice(0,4000),selection:String(getSelection()),trees:Array.from(document.querySelectorAll('[role=treeitem]')).map(e=>({label:e.getAttribute('aria-label'),expanded:e.getAttribute('aria-expanded'),visible:e.checkVisibility(),rect:e.getBoundingClientRect().toJSON()}))})`,
        )
        await writeFile(join(destination, 'failure-state.json'), JSON.stringify(state, null, 2), {
          flag: 'wx',
        })
      } catch {}
    }
    receipt.status = 'failed'
    receipt.error = error.message
    if (error.details) receipt.errorDetails = boundedErrorDetails(error.details)
    if (error.applicationOutput) receipt.applicationOutput = error.applicationOutput
  } finally {
    try {
      if (loginProxy) {
        await loginProxy.close()
        receipt.claudeLoginProxy = loginProxy.receipt
        if (!receipt.claudeLoginProxy.accepted)
          throw new Error('No verified Claude sign-in connection')
      }
      await navigationDelay?.close()
    } catch (error) {
      cleanupError ??= error
    }
    try {
      if (app) {
        if (claude || codex || pi) {
          await app.inspector.evaluate('void setTimeout(() => require("electron").app.quit(), 0)')
          const grace = new AbortController()
          try {
            gracefulAppExit = await Promise.race([
              app.app.exited.then(({ code }) => code === 0),
              sleep(5000, false, { signal: grace.signal }),
            ])
          } finally {
            grace.abort()
          }
        } else await app.inspector.evaluate('require("electron").app.quit()')
      }
    } catch (error) {
      quitError = error
    }
    try {
      client?.client.close()
      client?.socket.close()
    } catch (error) {
      cleanupError = error
    }
    try {
      await desktop?.close()
    } catch (error) {
      cleanupError ??= error
    }
    let drained = false
    try {
      await owned.stopAll()
      drained = owned.size === 0
      if (!drained) throw new Error('owned processes remain after cleanup')
      if (
        bannerTarget === 'ended-codex' ||
        (scenario === 'claude-banner' && receipt.cancellation?.trigger === 'visible-native-banner')
      ) {
        const cleanup = receipt.interaction?.cleanup
        const terminalId = cleanup?.terminalId
        const stdout = app?.output().stdout
        if (!terminalId || !stdout || stdout.truncated)
          throw new Error('owned terminal exit evidence is unavailable or truncated')
        const exits = stdout.tail
          .split(/\r?\n/u)
          .map((line) => /^\[agent-terminals\] terminal (.+) exited \(code (-?\d+)\)$/u.exec(line))
          .filter((match) => match?.[1] === terminalId)
        if (
          exits.length !== 1 ||
          cleanup.nativeExitAck?.terminalId !== terminalId ||
          cleanup.nativeExitAck.exitCode !== Number(exits[0][2]) ||
          cleanup.nativeExitAck.source !== 'owned-main-stdout'
        )
          throw new Error('owned terminal exit acknowledgement did not survive cleanup')
      }
    } catch (error) {
      cleanupError ??= error
    }
    if (claude || codex || pi) {
      const native = claude ?? codex ?? pi
      const pty = receipt.interaction?.cleanup
      try {
        if (!drained || (pty?.launchRequested && !pty.confirmed))
          throw new Error(
            'Production PTY drainage was not confirmed; leaving Codex transport to the owned PID namespace',
          )
        await native.close({ ptySession: pty?.nativeIdentity?.sid })
        if (scenario === 'claude-background-banner' && pty) pty.nativeDrained = true
        codexTransportClosed = true
      } catch (error) {
        cleanupError ??= error
      }
      const observation = (receipt.interaction ??= {})
      observation.generationRequests = native.requests
        .filter(({ path }) => /generate|responses|messages|chat\/completions/i.test(path))
        .map((request) => ({ ...request }))
      if (native.requestLogOverflow)
        cleanupError ??= new Error('Synthetic Codex request log overflowed')
      if (scenario === 'claude-background-banner') {
        observation.generationReceipt = {
          completedCount: native.completedCount,
          validationOutcome: native.validationOutcome,
        }
        if (
          !primaryError &&
          (native.completedCount !== 1 ||
            native.pendingCompletionCount !== 0 ||
            native.validationOutcome !== 'complete')
        )
          cleanupError ??= new Error('Claude background turn did not complete')
      } else if (scenario === 'claude-print-job') {
        observation.generationReceipt = {
          completedCount: native.completedCount,
          validationOutcome: native.validationOutcome,
        }
        if (
          (cancelWhenNativeReady || !primaryError) &&
          !hasProductionClaudeTurnReceipt({
            ...observation.generationReceipt,
            requests: observation.generationRequests,
            pendingCompletionCount: native.pendingCompletionCount,
            cancelled: cancelWhenNativeReady,
          })
        )
          cleanupError ??= new Error(
            cancelWhenNativeReady
              ? 'Claude held generation was not cancelled before completion'
              : 'Claude job did not consume exactly one authorized completion',
          )
      } else if (scenario === 'pi-rpc-job') {
        const allowed = observation.generationRequests
        observation.generationReceipt = {
          completedCount: native.completedCount,
          validationOutcome: native.validationOutcome,
        }
        const expectedGeneration = cancelWhenNativeReady ? 'cancelled' : 'completed'
        if (
          allowed.length !== 1 ||
          native.pendingCompletionCount !== 0 ||
          native.completedCount !== (cancelWhenNativeReady ? 0 : 1) ||
          allowed[0]?.method !== 'POST' ||
          allowed[0]?.path !== '/v1/chat/completions' ||
          allowed[0]?.generation !== expectedGeneration ||
          !allowed[0]?.admitted
        )
          cleanupError ??= new Error(
            `Pi RPC job did not consume its one ${expectedGeneration} local completion`,
          )
      } else if (scenario === 'codex-job-banner') {
        const allowed = observation.generationRequests
        if (primaryError) observation.completionValidation = 'not reached'
        if (
          !primaryError &&
          (allowed.length !== 2 ||
            native.pendingCompletionCount !== 0 ||
            !allowed.every(
              (request) =>
                request.method === 'POST' &&
                request.path === '/v1/responses' &&
                request.completion === 'complete' &&
                request.admitted,
            ) ||
            new Set(allowed.map(({ responseId }) => responseId)).size !== 2)
        )
          cleanupError ??= new Error(
            'Native jobs did not consume exactly the two authorized completions',
          )
      } else if (resumeScenario && !cancelWhenNativeReady) {
        if (historyBanner && !primaryError) {
          const banner = observation.historyBanner?.interaction
          if (
            observation.historyBanner?.bannerTarget !== bannerTarget ||
            !banner?.clicked ||
            !banner.nativeForeground ||
            banner.windowOwner?.method !== 'XRes 1.2 kernel client PID' ||
            banner.windowOwner.pid !== banner.daemonPid
          )
            cleanupError ??= new Error('Missing physical history banner evidence')
        }
        observation.generationReceipt = {
          completedCount: native.completedCount,
          validationOutcome: native.validationOutcome,
        }
        if (native.completedCount !== 2 || native.validationOutcome !== 'complete')
          cleanupError ??= new Error(
            'Native resume fixture did not validate two completed local generations',
          )
      } else if (cancelWhenNativeReady) {
        const generationPhase = [
          'claude-inbox',
          'claude-banner',
          'codex-inbox',
          'codex-inbox-competing',
          'pi-inbox',
          'codex-banner',
          'pi-banner',
          'codex-inbox-resume',
          'pi-inbox-resume',
        ].includes(scenario)
        observation.generationReceipt = {
          completedCount: native.completedCount ?? 0,
          validationOutcome: native.validationOutcome ?? 'cancelled-before-generation',
        }
        if (
          (generationPhase && (native.completedCount ?? 0) !== 0) ||
          (generationPhase && observation.generationRequests.length > 0)
        )
          cleanupError ??= new Error('Native cancellation generated a request before readiness')
      } else if (observation.generationRequests.length > 0)
        cleanupError ??= new Error('Native agent attempted a generation request')
    }
    if (primaryError?.applicationOutput) receipt.applicationOutput = primaryError.applicationOutput
    if (app) {
      receipt.applicationOutput = app.output()
      try {
        await app.inspector.close()
      } catch (error) {
        cleanupError ??= error
      }
    }
    if (runtime && drained && !runtimeRemovalDeferred) {
      try {
        await rm(runtime, { recursive: true, force: false })
        await access(runtime).then(
          () => {
            throw new Error('runtime directory remains')
          },
          (error) => {
            if (error.code !== 'ENOENT') throw error
          },
        )
        runtimeRemoved = true
      } catch (error) {
        cleanupError ??= error
      }
    }
    deadline.close()
    receipt.finishedAt = new Date().toISOString()
    receipt.cleanup = {
      status: cleanupError ? 'failed' : 'passed',
      confirmed: !cleanupError && owned.size === 0,
      error: cleanupError?.message ?? null,
      quitError: quitError?.message ?? null,
      ...(gracefulAppExit === undefined ? {} : { gracefulAppExit }),
      ...(claude ? { claudeTransportClosed: codexTransportClosed } : {}),
      ...(codex ? { codexTransportClosed } : {}),
      ...(pi ? { piTransportClosed: codexTransportClosed } : {}),
      runtimeRemovalDeferred: !!runtime && runtimeRemovalDeferred,
      runtimeRemoved,
    }
    if (evidenceCreated) {
      try {
        const files = []
        for (const name of await (await import('node:fs/promises')).readdir(destination)) {
          const bytes = await readFile(join(destination, name))
          files.push({
            name,
            sha256: createHash('sha256').update(bytes).digest('hex'),
            bytes: bytes.length,
          })
        }
        receipt.artifacts = files
        if (cleanupError) receipt.status = 'failed'
        await writeFile(
          join(destination, 'receipt.json'),
          JSON.stringify(receipt, null, 2) + '\n',
          { flag: 'wx' },
        )
      } catch (error) {
        cleanupError ??= error
      }
    }
  }
  if (primaryError && cleanupError)
    throw new AggregateError(
      [primaryError, cleanupError],
      `${primaryError.message}; cleanup: ${cleanupError.message}`,
    )
  if (primaryError) throw primaryError
  if (cleanupError)
    throw new Error(`acceptance cleanup failed: ${cleanupError.message}`, { cause: cleanupError })
  if (receipt.status !== 'passed') throw new Error('production acceptance did not pass')
  return receipt
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname)) {
  const args = process.argv.slice(2).filter((value) => value !== '--')
  const scenarioIndex = args.indexOf('--scenario')
  const scenario = scenarioIndex >= 0 ? args[scenarioIndex + 1] : 'notes'
  if (scenarioIndex >= 0) args.splice(scenarioIndex, 2)
  const bannerTargetIndex = args.indexOf('--banner-target')
  const bannerTarget = bannerTargetIndex >= 0 ? args[bannerTargetIndex + 1] : 'live'
  if (bannerTargetIndex >= 0) args.splice(bannerTargetIndex, 2)
  const cancelIndex = args.indexOf('--cancel-when-native-ready')
  const cancelWhenNativeReady = cancelIndex >= 0
  if (cancelWhenNativeReady) args.splice(cancelIndex, 1)
  const evidenceIndex = args.indexOf('--evidence')
  const evidence = evidenceIndex >= 0 ? args[evidenceIndex + 1] : args.length === 1 ? args[0] : null
  if (
    !evidence ||
    !isAbsolute(evidence) ||
    ![
      'notes',
      'claude-inbox',
      'claude-banner',
      'claude-print-job',
      'claude-background-banner',
      'codex-inbox',
      'codex-inbox-competing',
      'pi-inbox',
      'codex-inbox-resume',
      'pi-inbox-resume',
      'codex-banner',
      'codex-job-banner',
      'pi-banner',
      'pi-rpc-job',
      'desktop-bootstrap',
    ].includes(scenario)
  ) {
    console.error(
      'usage: pnpm smoke:production-app --evidence /absolute/new/directory [--scenario desktop-bootstrap|claude-inbox|claude-banner|claude-print-job|claude-background-banner|codex-inbox|codex-inbox-competing|pi-inbox|codex-inbox-resume|pi-inbox-resume|codex-banner|codex-job-banner|pi-banner|pi-rpc-job] [--banner-target live|stopped-claude|removed-claude|ended-codex|resume-codex|unavailable-codex|resume-pi|unavailable-pi] [--cancel-when-native-ready]]',
    )
    process.exitCode = 2
  } else {
    const controller = new AbortController()
    const abort = () => controller.abort(new Error('acceptance interrupted'))
    process.on('SIGINT', abort)
    process.on('SIGTERM', abort)
    const cancellationPath = process.env.HOLI_LINUX_WORKER === '1' ? join(tmpdir(), 'cancel') : null
    const poll =
      cancellationPath &&
      setInterval(() => {
        void access(cancellationPath).then(abort, (error) => {
          if (error.code !== 'ENOENT') controller.abort(error)
        })
      }, 100)
    runProductionAppAcceptance({
      evidence,
      signal: controller.signal,
      scenario,
      cancelWhenNativeReady,
      bannerTarget,
    })
      .then((receipt) =>
        console.log(
          JSON.stringify(
            {
              status: receipt.status,
              scenario: receipt.scenario,
              evidence,
              cleanup: receipt.cleanup,
            },
            null,
            2,
          ),
        ),
      )
      .catch((error) => {
        console.error(error.message)
        process.exitCode = 1
      })
      .finally(() => {
        clearInterval(poll)
        process.off('SIGINT', abort)
        process.off('SIGTERM', abort)
      })
  }
}
