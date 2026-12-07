#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { access, lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { createOwnedProcesses } from './owned-processes.mjs'
import { createCdpClient } from './native-smoke-cdp.mjs'
import { launchContainedProductionApp } from './contained-production-app.mjs'
import { prepareProductionAppProfile } from './production-app-profile.mjs'
import { runProductionAppScenario } from './production-app-scenario.mjs'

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
  const until = Date.now() + 30000
  while (Date.now() < until) {
    signal.throwIfAborted()
    let socket
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`, { signal })
      if (!response.ok) throw new Error(`CDP endpoint returned ${response.status}`)
      const version = await response.json()
      if (!version.webSocketDebuggerUrl) throw new Error('CDP websocket unavailable')
      socket = new WebSocket(version.webSocketDebuggerUrl)
      await new Promise((resolve, reject) => {
        const abort = () => reject(signal.reason ?? new Error('acceptance cancelled'))
        signal.addEventListener('abort', abort, { once: true })
        socket.addEventListener('open', resolve, { once: true })
        socket.addEventListener('error', reject, { once: true })
        socket.addEventListener('close', () => reject(new Error('CDP socket closed')), {
          once: true,
        })
      })
      const client = createCdpClient(socket, { timeoutMs: 10000 })
      const { targetInfos } = await client.call('Target.getTargets')
      const target = targetInfos.find((item) => item.type === 'page')
      if (!target) throw new Error('no renderer page target')
      const attached = await client.attach(target.targetId)
      const actual = new URL(await attached.evaluate('location.href'))
      if (actual.protocol !== 'file:' || actual.pathname !== expectedRenderer)
        throw new Error('CDP page is not the production renderer')
      return { client, page: attached, socket }
    } catch (error) {
      socket?.close()
      if (signal.aborted) throw signal.reason ?? error
    }
    await new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, 200)
      const abort = () => {
        clearTimeout(timer)
        reject(signal.reason ?? new Error('acceptance cancelled'))
      }
      signal.addEventListener('abort', abort, { once: true })
      timer.unref?.()
    })
  }
  throw new Error('production renderer did not expose a verified CDP page')
}

export async function runProductionAppAcceptance({
  evidence,
  signal,
  timeoutMs = deadlineMs,
} = {}) {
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
  let evidenceCreated = false
  const receipt = { schema: 1, startedAt: new Date().toISOString(), status: 'running' }
  try {
    runSignal.throwIfAborted()
    await mkdir(dirname(destination), { recursive: true })
    await mkdir(destination, { recursive: false })
    evidenceCreated = true
    runtime = await mkdtemp(join(tmpdir(), 'holi-production-acceptance-'))
    await mkdir(join(runtime, 'fixture'))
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
      root: join(runtime, 'fixture'),
      run: processRun(owned),
    })
    const bridgePort = await reservePort()
    const rendererPort = await reservePort()
    const launched = await launchContainedProductionApp({
      executable,
      appDir,
      fixtureEnv: { ...profile.env, HOLI_DEMO_BRIDGE_PORT: String(bridgePort) },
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
    receipt.status = 'failed'
    receipt.error = error.message
  } finally {
    try {
      if (app) await app.inspector.evaluate('require("electron").app.quit()')
    } catch (error) {
      cleanupError = error
    }
    try {
      client?.socket.close()
    } catch (error) {
      cleanupError ??= error
    }
    if (app) {
      try {
        await app.stop()
      } catch (error) {
        cleanupError ??= error
      }
      try {
        app.inspector.close()
      } catch (error) {
        cleanupError ??= error
      }
    }
    try {
      await owned.stopAll()
    } catch (error) {
      cleanupError ??= error
    }
    if (runtime && owned.size === 0 && !cleanupError) {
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
      } catch (error) {
        cleanupError ??= error
      }
    }
    deadline.close()
    receipt.finishedAt = new Date().toISOString()
    receipt.cleanup = {
      confirmed: !cleanupError && owned.size === 0,
      error: cleanupError?.message ?? null,
      runtimeRemoved: !runtime || (!cleanupError && owned.size === 0),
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
