import assert from 'node:assert/strict'
import { request as httpRequest } from 'node:http'
import { spawn, spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { observeChild } from './native-smoke-process.mjs'

const started = Date.now()
const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
if (args[0] === '--') args.shift()
const evidenceArg = args[0] === '--evidence' ? args[1] : null
const deadlineArg = args[0] === '--evidence' ? args[2] : args[1]
if (!evidenceArg || !deadlineArg || !/^\d+$/.test(deadlineArg)) {
  console.error(
    'usage: node scripts/run-history-comparison-smoke.mjs --evidence <new-directory> <deadline-ms>',
  )
  process.exit(2)
}
const budget = Number(deadlineArg)
if (budget < 30_000 || budget > 300_000)
  throw new Error('deadline must be between 30000 and 300000 ms')
const ffmpeg = '/opt/homebrew/bin/ffmpeg'
const deadline = started + budget
const cleanupReserve = Math.min(30_000, Math.max(10_000, Math.floor(budget * 0.2)))
const workDeadline = deadline - cleanupReserve
const remaining = (until = workDeadline) => Math.max(1, until - Date.now())
let cancellation
let cancel
let terminatingSignal = null
let cancellationAt = null
const cancellationError = () => {
  const error = new Error(`History comparison smoke cancelled by ${terminatingSignal}`)
  error.name = 'AbortError'
  error.signal = terminatingSignal
  return error
}
cancellation = new Promise((_, reject) => {
  cancel = reject
})
cancellation.catch(() => {})
const onSignal = (signal) => {
  if (terminatingSignal) return
  terminatingSignal = signal
  cancellationAt = Date.now()
  cancel(cancellationError())
}
const onSigint = () => onSignal('SIGINT')
const onSigterm = () => onSignal('SIGTERM')
process.on('SIGINT', onSigint)
process.on('SIGTERM', onSigterm)
const ensureActive = () => {
  if (terminatingSignal) throw cancellationError()
}
const bounded = (promise, label, until = workDeadline) => {
  let timer
  const deadlineReached = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`History comparison smoke exceeded ${budget}ms during ${label}`)),
      remaining(until),
    )
  })
  return Promise.race([promise, cancellation, deadlineReached]).finally(() => clearTimeout(timer))
}

async function canonicalDestination(path) {
  const absolute = resolve(path)
  let ancestor = absolute
  const suffix = []
  while (true) {
    try {
      const real = await realpath(ancestor)
      return resolve(real, ...suffix.reverse())
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      const parent = dirname(ancestor)
      if (parent === ancestor) throw error
      suffix.push(ancestor.slice(parent.length + 1))
      ancestor = parent
    }
  }
}

const evidence = resolve(evidenceArg)
const canonicalEvidence = await canonicalDestination(evidence)
const protectedPaths = [desktop, resolve(desktop, 'out'), resolve(desktop, 'dist')]
for (const path of protectedPaths) {
  const resolved = await realpath(path).catch(() => path)
  if (canonicalEvidence === resolved || canonicalEvidence.startsWith(`${resolved}/`))
    throw new Error('evidence directory overlaps application output or the original checkout')
}
try {
  await lstat(evidence)
  throw new Error('evidence directory must not already exist')
} catch (error) {
  if (error.code !== 'ENOENT') throw error
}
await mkdir(evidence, { mode: 0o700 })
await mkdir(join(evidence, 'recording'), { mode: 0o700 })
await writeFile(join(evidence, 'recording', 'frames.json'), JSON.stringify([], null, 2))
const root = await mkdtemp('/tmp/holi-history-comparison-')
let child
let state
const owned = new Set()
const launched = []
let env
let log = ''
const receipt = {
  runtimeRoot: root,
  naturalExit: null,
  terminatingSignal: null,
  escalation: [],
  ownedGroupAbsent: null,
  openHandlesAbsent: null,
  runtimeRemoved: false,
  evidencePreserved: true,
  cleanupFailures: [],
  remainingResources: [],
  videoEncoding: { status: 'pending' },
  budgetMs: budget,
  cleanupReserveMs: cleanupReserve,
}
const settle = (ms, until = deadline) =>
  new Promise((resolve) => setTimeout(resolve, Math.min(ms, remaining(until))))
function groupExists(pid) {
  try {
    process.kill(-pid, 0)
    return true
  } catch (error) {
    return error.code === 'EPERM'
  }
}
function launch(command, args, options = {}) {
  ensureActive()
  const proc = spawn(command, args, { ...options, detached: process.platform !== 'win32' })
  const promise = new Promise((resolve, reject) => {
    proc.once('error', reject)
    proc.once('close', (code, signal) => resolve({ code, signal }))
  })
  const item = { proc, promise, label: options.label ?? command }
  owned.add(item)
  launched.push(item)
  promise.finally(() => owned.delete(item)).catch(() => {})
  return item
}
async function stopOwned(item, gracefulMs = 2500) {
  const pid = item.proc.pid
  if (!pid) return true
  const groupAlive = () =>
    process.platform !== 'win32' && typeof pid === 'number'
      ? groupExists(pid)
      : item.proc.exitCode === null && item.proc.signalCode === null
  if (!groupAlive()) return true
  try {
    if (process.platform === 'win32') item.proc.kill('SIGTERM')
    else process.kill(-pid, 'SIGTERM')
  } catch (error) {
    if (error.code !== 'ESRCH')
      receipt.cleanupFailures.push(`${item.label} SIGTERM: ${error.message}`)
  }
  const gracefulUntil = Math.min(Date.now() + gracefulMs, deadline)
  while (groupAlive() && Date.now() < gracefulUntil) await settle(50, gracefulUntil)
  if (!groupAlive()) return true
  try {
    if (process.platform === 'win32') item.proc.kill('SIGKILL')
    else process.kill(-pid, 'SIGKILL')
    receipt.escalation.push(`${item.label}:SIGKILL`)
  } catch (error) {
    if (error.code !== 'ESRCH')
      receipt.cleanupFailures.push(`${item.label} SIGKILL: ${error.message}`)
  }
  const killUntil = Math.min(Date.now() + 2000, deadline)
  while (groupAlive() && Date.now() < killUntil) await settle(50, killUntil)
  return !groupAlive()
}
async function encodeRecordingBestEffort() {
  const framesDir = join(evidence, 'recording')
  const outcomesPath = join(evidence, 'outcomes.json')
  let encoding
  let outcomes
  try {
    const frameList = JSON.parse(await readFile(join(framesDir, 'frames.json'), 'utf8'))
    outcomes = await readFile(outcomesPath, 'utf8')
      .then(JSON.parse)
      .catch(() => ({ value: { ok: false }, metadataUnavailable: true }))
    if (outcomes.value?.ok)
      assert(frameList.length >= 2, 'Electron screencast did not record enough viewport frames')
    assert(frameList.length > 0, 'Electron screencast did not record viewport frames')
    const concat =
      frameList
        .map((frame, index) => {
          const path = join(framesDir, frame.file).replaceAll("'", "'\\''")
          const next = frameList[index + 1]
          const duration = next ? Math.max(0.001, next.timestamp - frame.timestamp) : 0.125
          return `file '${path}'\nduration ${duration.toFixed(6)}`
        })
        .join('\n') +
      `\nfile '${join(framesDir, frameList.at(-1).file).replaceAll("'", "'\\''")}'\n`
    await writeFile(join(root, 'frames.txt'), concat)
    encoding = launch(
      ffmpeg,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        '-f',
        'concat',
        '-safe',
        '0',
        '-i',
        join(root, 'frames.txt'),
        '-fps_mode',
        'vfr',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart',
        join(evidence, 'history-journey.mp4'),
      ],
      { env, stdio: ['ignore', 'pipe', 'pipe'], label: 'video encoding' },
    )
    let encodingError = ''
    encoding.proc.stderr.on('data', (chunk) => {
      encodingError += chunk.toString()
    })
    const encoded = await bounded(
      encoding.promise,
      'video encoding',
      Math.min(workDeadline, Date.now() + Math.min(10_000, remaining(workDeadline))),
    )
    if (encoded.code !== 0)
      throw new Error(encodingError || `ffmpeg exited ${JSON.stringify(encoded)}`)
    assert((await stat(join(evidence, 'history-journey.mp4'))).size > 0)
    outcomes.videoEncoding = { status: 'succeeded', file: 'history-journey.mp4' }
    if (outcomes.value?.ok) outcomes.value.video = 'history-journey.mp4'
    receipt.videoEncoding = outcomes.videoEncoding
    await writeFile(outcomesPath, JSON.stringify(outcomes, null, 2))
    return
  } catch (error) {
    if (encoding) await stopOwned(encoding, Math.min(1500, remaining()))
    const timedOut =
      error.message?.includes('exceeded') && error.message?.includes('video encoding')
    const result = {
      status: timedOut ? 'TIMEOUT' : terminatingSignal ? 'cancelled' : 'failed',
      error: error.message ?? String(error),
    }
    receipt.videoEncoding = result
    outcomes ??= await readFile(outcomesPath, 'utf8')
      .then(JSON.parse)
      .catch(() => null)
    if (outcomes) {
      outcomes.videoEncoding = result
      if (outcomes.value) delete outcomes.value.video
      await writeFile(outcomesPath, JSON.stringify(outcomes, null, 2)).catch((writeError) => {
        receipt.cleanupFailures.push(`write video encoding outcome: ${writeError.message}`)
      })
    }
    console.error(
      `Video encoding ${result.status}; raw frames remain in ${framesDir}: ${error.stack ?? error}`,
    )
  }
}

async function inspectOwnedDevTools(rootPath) {
  const markers = []
  const visit = async (directory, relative = '') => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue
      const path = join(directory, entry.name)
      const name = relative ? `${relative}/${entry.name}` : entry.name
      if (entry.isDirectory()) await visit(path, name)
      else if (entry.name === 'DevToolsActivePort') {
        markers.push({ path: name, contents: await readFile(path, 'utf8') })
      }
    }
  }
  await visit(rootPath)
  return markers
}

function queryOwnDevTools(endpoint) {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      { host: '127.0.0.1', port: endpoint.port, path: '/json/version', method: 'GET' },
      (response) => {
        let body = ''
        response.setEncoding('utf8')
        response.on('data', (chunk) => (body += chunk))
        response.on('end', () => resolve({ status: response.statusCode, body }))
      },
    )
    request.setTimeout(500, () => request.destroy(new Error('loopback probe timed out')))
    request.on('error', reject)
    request.end()
  })
}

async function waitForDevToolsPort(portFile, electronProcess) {
  const observation = { markers: [], announcedEndpoint: null, endpointProof: null }
  let markersObserved = false
  while (electronProcess.exitCode === null && electronProcess.signalCode === null) {
    if (!markersObserved) {
      observation.markers = await inspectOwnedDevTools(root)
      markersObserved = true
    }
    try {
      const port = await readFile(portFile, 'utf8')
      const marker = /^(\d+)\n(\/devtools\/browser\/[\w-]+)\s*$/.exec(port)
      if (marker) {
        const portNumber = Number(marker[1])
        assert(Number.isInteger(portNumber) && portNumber > 0 && portNumber <= 65535)
        const response = await queryOwnDevTools({ host: '127.0.0.1', port: portNumber })
        const payload = JSON.parse(response.body)
        const endpoint = new URL(payload.webSocketDebuggerUrl)
        const endpointProof = {
          status: response.status,
          webSocketDebuggerUrl: payload.webSocketDebuggerUrl,
          matchesMarker:
            response.status === 200 &&
            endpoint.protocol === 'ws:' &&
            endpoint.hostname === '127.0.0.1' &&
            Number(endpoint.port) === portNumber &&
            endpoint.pathname === marker[2],
        }
        observation.endpointProof = endpointProof
        assert(endpointProof.matchesMarker, 'DevTools endpoint did not match its profile marker')
        observation.markers = await inspectOwnedDevTools(root)
        await writeFile(
          join(evidence, 'port-observation.json'),
          JSON.stringify(observation, null, 2),
        )
        return { port, observation }
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    const match = log.match(/ws:\/\/127\.0\.0\.1:(\d+)\/devtools\/browser\/([\w-]+)/)
    if (match && !observation.endpointProof) {
      const port = Number(match[1])
      if (Number.isInteger(port) && port > 0 && port <= 65535) {
        observation.announcedEndpoint = { host: '127.0.0.1', port, browserId: match[2] }
        try {
          const response = await queryOwnDevTools(observation.announcedEndpoint)
          const payload = JSON.parse(response.body)
          const ws = new URL(payload.webSocketDebuggerUrl)
          observation.endpointProof = {
            status: response.status,
            webSocketDebuggerUrl: payload.webSocketDebuggerUrl,
            matchesAnnouncement:
              response.status === 200 &&
              ws.hostname === '127.0.0.1' &&
              Number(ws.port) === port &&
              ws.pathname === `/devtools/browser/${match[2]}`,
          }
        } catch (error) {
          observation.endpointProof = { error: error.message, matchesAnnouncement: false }
        }
      }
    }
    await settle(25)
  }
  observation.markers = await inspectOwnedDevTools(root)
  await writeFile(join(evidence, 'port-observation.json'), JSON.stringify(observation, null, 2))
  throw new Error('Electron exited before publishing DevToolsActivePort')
}

async function runBuild(kind) {
  ensureActive()
  const item = launch(
    process.execPath,
    [join(desktop, 'scripts/history-comparison-smoke-build.mjs'), kind, root],
    {
      cwd: desktop,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      label: `${kind} build`,
    },
  )
  for (const stream of [item.proc.stdout, item.proc.stderr])
    stream.on('data', (chunk) => process.stdout.write(chunk))
  const result = await bounded(item.promise, `${kind} build`)
  assert.equal(result.code, 0, `${kind} build exited ${JSON.stringify(result)}`)
}

let primaryError
try {
  const vault = join(root, 'vault')
  for (const name of ['home', 'user-data', 'app-data', 'session-data', 'tmp'])
    await mkdir(join(root, name), { mode: 0o700 })
  await mkdir(vault)
  env = {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    HOME: join(root, 'home'),
    USERPROFILE: join(root, 'home'),
    APPDATA: join(root, 'app-data'),
    XDG_CONFIG_HOME: join(root, 'home', '.config'),
    XDG_CACHE_HOME: join(root, 'home', '.cache'),
    XDG_DATA_HOME: join(root, 'home', '.local', 'share'),
    TMPDIR: join(root, 'tmp'),
    TEMP: join(root, 'tmp'),
    TMP: join(root, 'tmp'),
    LANG: process.env.LANG ?? 'C.UTF-8',
    LC_ALL: process.env.LC_ALL ?? 'C.UTF-8',
    GIT_CONFIG_GLOBAL: join(root, 'gitconfig'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'commit.gpgsign',
    GIT_CONFIG_VALUE_0: 'false',
    GIT_OPTIONAL_LOCKS: '0',
    NODE_PATH: [join(desktop, 'node_modules')].join(delimiter),
    HOLI_HISTORY_ROOT: root,
    HOLI_HISTORY_EVIDENCE: evidence,
  }
  for (const key of ['SystemRoot', 'WINDIR', 'DISPLAY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR'])
    if (process.env[key]) env[key] = process.env[key]
  await writeFile(
    env.GIT_CONFIG_GLOBAL,
    '[user]\n\tname = Smoke User\n\temail = smoke@example.invalid\n[commit]\n\tgpgsign = false\n[tag]\n\tgpgsign = false\n',
  )
  const git = (gitArgs) => {
    ensureActive()
    const result = spawnSync('git', gitArgs, {
      cwd: vault,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: remaining(),
    })
    assert.equal(result.status, 0, result.stderr || result.error?.message)
    return result.stdout.trim()
  }
  git(['init', '-q'])
  git(['config', 'user.name', 'Smoke User'])
  git(['config', 'user.email', 'smoke@example.invalid'])
  git(['config', 'commit.gpgsign', 'false'])
  const commit = (subject) => {
    git(['add', '-A'])
    git(['commit', '-qm', subject])
    return git(['rev-parse', 'HEAD'])
  }
  await writeFile(join(vault, 'note.md'), '# A\nFirst version\n')
  await writeFile(join(vault, 'archived.md'), 'Present in A\n')
  const a = commit('revision A')
  await writeFile(join(vault, 'note.md'), '# B\nSecond version\n')
  await rm(join(vault, 'archived.md'))
  const b = commit('revision B')
  await writeFile(join(vault, 'note.md'), '# C\nThird version\n')
  const c = commit('revision C')
  await writeFile(join(vault, 'note.md'), '# D\nLater HEAD differs\n')
  const d = commit('later HEAD D')
  assert.notEqual(a, b)
  assert.notEqual(b, c)
  assert.notEqual(c, d)
  env.HOLI_HISTORY_REVISIONS = JSON.stringify({ a, b, c, d })
  await writeFile(
    join(root, 'package.json'),
    JSON.stringify({ name: 'holi-history-comparison-smoke', main: 'main.cjs' }),
  )
  await writeFile(
    join(root, 'renderer.html'),
    '<!doctype html><html data-theme="light"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'self\'; style-src \'self\' \'unsafe-inline\'; img-src data:; font-src \'self\'; connect-src \'none\'"><link rel="stylesheet" href="renderer/renderer.css"></head><body><div id="root"></div><script type="module" src="renderer/renderer.js"></script></body></html>',
  )
  await writeFile(
    join(root, 'preload.cjs'),
    `const {contextBridge,ipcRenderer}=require('electron');contextBridge.exposeInMainWorld('holi',{trpc:op=>ipcRenderer.invoke('holi:trpc',op)});contextBridge.exposeInMainWorld('historySmoke',{remote:'smoke/history-comparison',path:'note.md'});`,
  )
  await runBuild('renderer')
  await runBuild('main')
  const electron = createRequire(import.meta.url)('electron')
  const electronProcess = launch(
    electron,
    [
      '--use-mock-keychain',
      '--password-store=basic',
      '--remote-debugging-address=127.0.0.1',
      '--remote-debugging-port=0',
      `--user-data-dir=${join(root, 'user-data')}`,
      root,
    ],
    { env, stdio: ['ignore', 'pipe', 'pipe'], label: 'Electron' },
  )
  child = electronProcess.proc
  state = observeChild(child)
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', (chunk) => {
      log += chunk.toString()
      process.stdout.write(chunk)
    })
  const portFile = join(root, 'session-data', 'DevToolsActivePort')
  const { port: activePort } = await bounded(
    waitForDevToolsPort(portFile, child),
    'DevTools active port',
  )
  assert.match(activePort, /^\d+\n\/devtools\/browser\//)
  const result = await bounded(state.closed, 'Electron journey')
  ensureActive()
  receipt.naturalExit = typeof result.code === 'number'
  receipt.terminatingSignal = result.signal
  assert.equal(result.code, 0, JSON.stringify(result))
  const outcomes = JSON.parse(await readFile(join(evidence, 'outcomes.json'), 'utf8'))
  assert.equal(outcomes.value.ok, true)
  assert.deepEqual(outcomes.denied, [])
  assert.deepEqual(outcomes.errors, [])
  for (const name of outcomes.value.captures) assert((await stat(join(evidence, name))).size > 0)
  assert.deepEqual(outcomes.value.revisions, { a, b, c, d })
  const frameList = JSON.parse(await readFile(join(evidence, 'recording', 'frames.json'), 'utf8'))
  assert(frameList.length >= 2, 'Electron screencast did not record enough viewport frames')
  await writeFile(join(evidence, 'outcomes.json'), JSON.stringify(outcomes, null, 2))
  receipt.journeyCompleted = true
  console.log(`History comparison smoke completed; evidence: ${evidence}`)
} catch (error) {
  primaryError = error
} finally {
  const cleanupUntil = Math.min(deadline, Date.now() + cleanupReserve)
  for (const item of launched) {
    const pid = item.proc.pid
    if (
      !owned.has(item) &&
      (process.platform === 'win32' || typeof pid !== 'number' || !groupExists(pid))
    )
      continue
    if (item === undefined) continue
    if (
      item.label === 'Electron' &&
      child &&
      child.exitCode === null &&
      child.signalCode === null
    ) {
      try {
        child.kill('SIGTERM')
        receipt.escalation.push('Electron:graceful-SIGTERM')
      } catch (error) {
        if (error.code !== 'ESRCH')
          receipt.cleanupFailures.push(`Electron graceful quit: ${error.message}`)
      }
      await Promise.race([
        item.promise,
        settle(Math.min(5000, remaining(cleanupUntil)), cleanupUntil),
      ])
    }
    const stopped = await stopOwned(item, Math.min(2500, remaining(cleanupUntil)))
    if (!stopped)
      receipt.remainingResources.push(`${item.label} process group ${item.proc.pid ?? 'unknown'}`)
  }
  if (!terminatingSignal && Date.now() < workDeadline) {
    await encodeRecordingBestEffort()
  } else {
    receipt.videoEncoding = {
      status: terminatingSignal ? 'cancelled' : 'TIMEOUT',
      error: 'Video encoding was skipped; raw frames remain',
    }
    const outcomesPath = join(evidence, 'outcomes.json')
    const outcomes = await readFile(outcomesPath, 'utf8')
      .then(JSON.parse)
      .catch(() => null)
    if (outcomes) {
      outcomes.videoEncoding = receipt.videoEncoding
      delete outcomes.value?.video
      await writeFile(outcomesPath, JSON.stringify(outcomes, null, 2)).catch((error) =>
        receipt.cleanupFailures.push(`write video encoding outcome: ${error.message}`),
      )
    }
    console.error(
      'Video encoding skipped; raw frames remain because work was cancelled or the work deadline expired',
    )
  }
  receipt.ownedGroupAbsent = launched.every((item) => {
    const pid = item.proc.pid
    return typeof pid !== 'number' || process.platform === 'win32'
      ? item.proc.exitCode !== null || item.proc.signalCode !== null
      : !groupExists(pid)
  })
  if (!receipt.ownedGroupAbsent)
    receipt.remainingResources.push('one or more owned process groups remain')
  if (child) {
    receipt.naturalExit = typeof child.exitCode === 'number'
    receipt.terminatingSignal = child.signalCode
  }

  const verificationUntil = terminatingSignal
    ? Math.min(deadline, cancellationAt + cleanupReserve)
    : deadline
  const lsofBudget = Math.min(3000, remaining(verificationUntil))
  if (lsofBudget > 1) {
    const lsof = spawnSync('/usr/sbin/lsof', ['-nP', '+D', root], {
      env: env ?? { PATH: process.env.PATH ?? '/usr/bin:/bin' },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: lsofBudget,
    })
    receipt.openHandlesAbsent = lsof.status === 1 && !lsof.stdout.trim() && !lsof.stderr.trim()
    if (lsof.error) receipt.cleanupFailures.push(`lsof: ${lsof.error.message}`)
    if (!receipt.openHandlesAbsent)
      receipt.remainingResources.push('open runtime file handles or lsof verification unavailable')
  } else {
    receipt.openHandlesAbsent = false
    receipt.cleanupFailures.push('no remaining budget for lsof verification')
  }
  await writeFile(join(evidence, 'electron-smoke.log'), log).catch((error) =>
    receipt.cleanupFailures.push(`write log: ${error.message}`),
  )
  const recordingManifest = join(evidence, 'recording', 'frames.json')
  if (!(await stat(recordingManifest).catch(() => null))) {
    await writeFile(recordingManifest, JSON.stringify([], null, 2)).catch((error) =>
      receipt.cleanupFailures.push(`preserve recording manifest: ${error.message}`),
    )
  }
  if (receipt.ownedGroupAbsent && receipt.openHandlesAbsent) {
    await rm(root, { recursive: true, force: true }).catch((error) =>
      receipt.cleanupFailures.push(`remove runtime: ${error.message}`),
    )
    receipt.runtimeRemoved = !(await lstat(root).then(
      () => true,
      () => false,
    ))
  }
  receipt.cancellation = terminatingSignal
    ? { signal: terminatingSignal, outcome: 'cancelled', passingClaim: false }
    : null
  receipt.passingClaim = Boolean(
    receipt.journeyCompleted &&
    receipt.videoEncoding.status === 'succeeded' &&
    !terminatingSignal &&
    receipt.ownedGroupAbsent &&
    receipt.runtimeRemoved &&
    receipt.openHandlesAbsent &&
    receipt.cleanupFailures.length === 0,
  )
  await writeFile(join(evidence, 'cleanup-receipt.json'), JSON.stringify(receipt, null, 2)).catch(
    (error) => receipt.cleanupFailures.push(`write cleanup receipt: ${error.message}`),
  )
  process.removeListener('SIGINT', onSigint)
  process.removeListener('SIGTERM', onSigterm)
}
if (terminatingSignal && !primaryError) primaryError = cancellationError()
if (primaryError) {
  console.error(`Primary failure: ${primaryError.stack ?? primaryError}`)
  if (
    receipt.cleanupFailures.length ||
    receipt.remainingResources.length ||
    !receipt.runtimeRemoved
  ) {
    console.error(`Cleanup failures: ${JSON.stringify(receipt.cleanupFailures)}`)
    console.error(`Remaining resources: ${JSON.stringify(receipt.remainingResources)}`)
  }
  process.exitCode = 1
} else if (
  receipt.videoEncoding.status !== 'succeeded' ||
  !receipt.journeyCompleted ||
  !receipt.ownedGroupAbsent ||
  !receipt.runtimeRemoved ||
  !receipt.openHandlesAbsent ||
  receipt.cleanupFailures.length
) {
  console.error(`Cleanup incomplete: ${JSON.stringify(receipt)}`)
  process.exitCode = 1
}
