#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { access, lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { createOwnedProcesses } from './owned-processes.mjs'
import { createCdpClient } from './native-smoke-cdp.mjs'
import { launchContainedProductionApp } from './contained-production-app.mjs'
import { prepareProductionAppProfile } from './production-app-profile.mjs'
import { runProductionAppScenario } from './production-app-scenario.mjs'
import { runLinuxProductionWorker } from './production-app-linux.mjs'

const deadlineMs = 8 * 60 * 1000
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
    const done = await owned.run(command, args, { ...options, signal: options?.signal })
    return { stdout: done.output, stderr: '' }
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
} = {}) {
  if (process.platform === 'linux' && process.env.HOLI_LINUX_WORKER !== '1') {
    if (typeof evidence !== 'string' || !isAbsolute(evidence))
      throw new TypeError('evidence must be an absolute directory path')
    signal?.throwIfAborted()
    return runLinuxProductionWorker({ evidence, signal, timeoutMs })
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
  }
  if (typeof evidence !== 'string' || !evidence || !resolve(evidence))
    throw new TypeError('evidence must be an absolute directory path')
  const destination = resolve(evidence)
  if (!isAbsolute(evidence)) throw new TypeError('evidence must be an absolute directory path')
  const deadline = timeoutSignal(timeoutMs, signal)
  const { signal: runSignal } = deadline
  const owned = createOwnedProcesses({ signal: runSignal })
  let runtime
  let app
  let client
  let primaryError
  let cleanupError
  let quitError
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
    const bridgePort = await reservePort()
    const rendererPort = await reservePort()
    const launched = await launchContainedProductionApp({
      executable,
      appDir,
      fixtureEnv: {
        ...profile.env,
        HOLI_DEMO_BRIDGE_PORT: String(bridgePort),
        ...(process.platform === 'linux'
          ? { DISPLAY: process.env.DISPLAY, XAUTHORITY: process.env.XAUTHORITY }
          : {}),
      },
      ...(process.platform === 'linux'
        ? { linuxPolicyExecutable: process.env.HOLI_LINUX_POLICY }
        : {}),
      cwd: appDir,
      requestedBridgePort: bridgePort,
      rendererPort,
      signal: runSignal,
      timeoutMs: Math.min(30000, timeoutMs),
      ownedProcesses: owned,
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
      },
    })
    app = launched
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
    receipt.interaction = await runProductionAppScenario({
      page: client.page,
      inspector: launched.inspector,
      profile,
      evidence: destination,
      signal: runSignal,
      root: runtime,
    })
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
      if (app) await app.inspector.evaluate('require("electron").app.quit()')
    } catch (error) {
      quitError = error
    }
    try {
      client?.client.close()
      client?.socket.close()
    } catch (error) {
      cleanupError = error
    }
    let drained = false
    try {
      await owned.stopAll()
      drained = owned.size === 0
      if (!drained) throw new Error('owned processes remain after cleanup')
    } catch (error) {
      cleanupError ??= error
    }
    if (primaryError?.applicationOutput) receipt.applicationOutput = primaryError.applicationOutput
    if (app && drained) {
      receipt.applicationOutput = app.output()
      try {
        await app.inspector.close()
      } catch (error) {
        cleanupError ??= error
      }
    } else if (app) receipt.applicationOutput = app.output()
    if (runtime && drained) {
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
  if (primaryError) throw primaryError
  if (cleanupError)
    throw new Error(`acceptance cleanup failed: ${cleanupError.message}`, { cause: cleanupError })
  if (receipt.status !== 'passed') throw new Error('production acceptance did not pass')
  return receipt
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname)) {
  const args = process.argv.slice(2).filter((value) => value !== '--')
  const evidence =
    args.length === 2 && args[0] === '--evidence' ? args[1] : args.length === 1 ? args[0] : null
  if (!evidence || !isAbsolute(evidence)) {
    console.error('usage: pnpm smoke:production-app --evidence /absolute/new/directory')
    process.exitCode = 2
  } else {
    const controller = new AbortController()
    const abort = () => controller.abort(new Error('acceptance interrupted'))
    process.once('SIGINT', abort)
    process.once('SIGTERM', abort)
    runProductionAppAcceptance({ evidence, signal: controller.signal })
      .then((receipt) => console.log(JSON.stringify(receipt, null, 2)))
      .catch((error) => {
        console.error(error.message)
        process.exitCode = 1
      })
  }
}
