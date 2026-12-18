import { randomUUID } from 'node:crypto'
import { execFileSync, spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { build } from 'vite'
import { producerCommandFailure, runProducerCommand } from '../../../scripts/producer-command.mjs'
import { claudeNativeTuiProvenance } from '../../../scripts/claude-native-tui-provenance.mjs'
import { assertClaudeProductionReceipt } from './claude-production-callers-scenarios.mjs'

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const repository = resolve(desktop, '../..')
const timeoutMs = 600_000
const maxOutput = 1_048_576

const exists = async (path) =>
  lstat(path).then(
    () => true,
    (error) => {
      if (error.code === 'ENOENT') return false
      throw error
    },
  )

async function writeJson(path, value) {
  await writeFile(path, JSON.stringify(value, null, 2) + '\n')
}

function boundedLog(path) {
  let bytes = 0
  const chunks = []
  return {
    add(chunk) {
      const remaining = maxOutput - bytes
      if (remaining > 0) {
        const retained = chunk.subarray(0, remaining)
        chunks.push(retained)
        bytes += retained.length
      }
      return chunk.length > remaining
    },
    async save() {
      await writeFile(path, Buffer.concat(chunks))
    },
  }
}

function electronIdentity(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 1) return null
  try {
    const line = execFileSync(
      '/bin/ps',
      ['-p', String(pid), '-o', 'lstart=', '-o', 'pgid=', '-o', 'command='],
      {
        encoding: 'utf8',
        timeout: 1000,
        stdio: ['ignore', 'pipe', 'ignore'],
        env: { ...process.env, LANG: 'C', LC_ALL: 'C' },
      },
    ).trim()
    const rest = /^(\d+)\s+(.*)$/.exec(line.slice(24).trim())
    return rest
      ? { pid, started: line.slice(0, 24), group: Number(rest[1]), command: rest[2] }
      : null
  } catch {
    return null
  }
}

async function proveElectronAbsent(pid) {
  const deadline = Date.now() + 1500
  let pidAbsent = false
  let groupAbsent = false
  let error
  if (!Number.isSafeInteger(pid) || pid <= 0)
    return { pidAbsent: false, groupAbsent: false, error: 'Electron spawn PID unavailable' }
  const absent = (target) => {
    try {
      process.kill(target, 0)
      return false
    } catch (caught) {
      if (caught?.code === 'ESRCH') return true
      error = String(caught)
      return false
    }
  }
  while (Date.now() <= deadline && !(pidAbsent && groupAbsent)) {
    pidAbsent = absent(pid)
    groupAbsent = absent(-pid)
    if (!(pidAbsent && groupAbsent)) await new Promise((resolve) => setTimeout(resolve, 20))
  }
  return { pidAbsent, groupAbsent, ...(error ? { error } : {}) }
}

export async function runClaudeProductionCallers({
  evidence: evidenceArg,
  installation,
  setupConsent,
} = {}) {
  if (setupConsent !== 'workspace-and-synthetic-api-key')
    return {
      failed: true,
      evidence: {
        ok: false,
        error: 'Explicit --setup-consent workspace-and-synthetic-api-key is required',
      },
    }
  if (typeof installation !== 'string' || !isAbsolute(installation))
    return {
      failed: true,
      evidence: {
        ok: false,
        error: 'An explicit absolute --installation is required; this runner never downloads a CLI',
      },
    }
  let evidence =
    typeof evidenceArg === 'string' && isAbsolute(evidenceArg) ? resolve(evidenceArg) : ''
  if (evidence) {
    try {
      evidence = join(await realpath(dirname(evidence)), basename(evidence))
    } catch {
      return { failed: true, evidence: { ok: false, error: 'Evidence parent must already exist' } }
    }
  }
  const result = {
    ok: false,
    issue: 1208,
    installation,
    setupConsent,
    checks: [],
    evidence: evidence || evidenceArg,
  }
  if (
    !evidence ||
    !relative(await realpath(repository), evidence).startsWith('../') ||
    (await exists(evidence))
  ) {
    result.error = 'Evidence path must be a new absolute directory outside the repository'
    return { failed: true, evidence: result }
  }
  let root
  let child
  let childClosed
  let setupGroupsSettled = true
  let processDrained = true
  let electronPid
  let electronLaunchIdentity
  let electronSpawned = false
  let electronDrainProof = { pidAbsent: false, groupAbsent: false }
  let cancelled = false
  let error
  const nonce = randomUUID()
  const signalOwnedElectron = (signal) => {
    if (!electronSpawned || !Number.isSafeInteger(electronPid) || electronPid <= 0) return
    const current = electronIdentity(electronPid)
    if (
      !electronLaunchIdentity ||
      current?.started !== electronLaunchIdentity.started ||
      current?.group !== electronPid
    )
      return
    try {
      process.kill(-electronPid, signal)
    } catch (caught) {
      if (caught?.code !== 'ESRCH') throw caught
    }
  }
  const ensureNotCancelled = () => {
    if (cancelled) throw new Error('Live Claude callers cancelled')
  }
  const onSignal = () => {
    cancelled = true
    void requestCleanup(root, nonce).catch(() => {})
  }
  process.on('SIGINT', onSignal)
  process.on('SIGTERM', onSignal)
  try {
    await mkdir(evidence, { recursive: false, mode: 0o700 })
    root = await realpath(await mkdtemp(join(tmpdir(), 'holi-claude-production-callers-')))
    Object.assign(result, { nonce, root, platform: process.platform, arch: process.arch })
    ensureNotCancelled()
    const provenance = await claudeNativeTuiProvenance(installation, { requireRegistryLock: true })
    const binary = provenance.executable.path
    result.provenance = provenance
    result.setupConsent = setupConsent
    const source = await sourceIdentity()
    ensureNotCancelled()
    if (source.dirty) throw new Error('Live Claude callers requires a clean committed source tree')
    Object.assign(result, {
      nonce,
      root,
      platform: process.platform,
      arch: process.arch,
      source,
    })
    if (process.platform !== 'darwin')
      throw new Error('Live Claude callers requires macOS Seatbelt')
    if (!['arm64', 'x64'].includes(process.arch)) throw new Error('Unsupported macOS architecture')
    ensureNotCancelled()
    const electron = createRequire(import.meta.url)('electron')
    const [nodeMajor, nodeMinor] = process.versions.node.split('.').map(Number)
    if (!electron || nodeMajor < 20 || (nodeMajor === 20 && nodeMinor < 19))
      throw new Error('Electron or Node runtime unavailable')
    const env = isolatedEnvironment(root)
    await prepareEnvironment(env)
    ensureNotCancelled()
    result.checks.push('pinned-claude-installed-provenance')
    const built = await runProducerCommand(
      process.execPath,
      [join(desktop, 'scripts/build-posix-lease.mjs')],
      { cwd: repository, env, timeout: 30000, maxOutput },
    )
    setupGroupsSettled &&= !built.cleanupError
    if (producerCommandFailure(built, 'Native process lease build') || built.cleanupError)
      throw new Error('Native process lease build failed')
    await mkdir(join(root, 'build/native'), { recursive: true })
    await copyFile(
      join(desktop, 'build/native/holi-posix-lease'),
      join(root, 'build/native/holi-posix-lease'),
    )
    ensureNotCancelled()
    const rendererOut = join(root, 'renderer')
    await build({
      configFile: false,
      root: desktop,
      plugins: [react(), tailwindcss()],
      resolve: { alias: { '@': join(desktop, 'src/renderer/src') } },
      build: {
        outDir: rendererOut,
        emptyOutDir: true,
        rollupOptions: {
          input: join(desktop, 'scripts/claude-production-callers-renderer.tsx'),
          output: { entryFileNames: 'renderer.js', assetFileNames: 'renderer.[ext]' },
        },
      },
    })
    ensureNotCancelled()
    await build({
      configFile: false,
      root: desktop,
      build: {
        ssr: true,
        target: 'node24',
        outDir: root,
        emptyOutDir: false,
        rollupOptions: {
          input: join(desktop, 'scripts/claude-production-callers-main.ts'),
          external: ['electron'],
          output: {
            format: 'cjs',
            entryFileNames: 'main.cjs',
            banner: `module.paths.unshift(${JSON.stringify(join(desktop, 'node_modules'))});`,
          },
        },
      },
    })
    ensureNotCancelled()
    await writeFile(join(root, 'renderer.html'), rendererHtml)
    ensureNotCancelled()
    await build({
      configFile: false,
      root: desktop,
      build: {
        ssr: true,
        target: 'node24',
        outDir: root,
        emptyOutDir: false,
        rollupOptions: {
          input: join(desktop, 'src/preload/index.ts'),
          external: ['electron'],
          output: { format: 'cjs', entryFileNames: 'preload.cjs' },
        },
      },
    })
    ensureNotCancelled()
    await writeFile(
      join(root, 'package.json'),
      JSON.stringify({ name: 'holi-claude-production-callers', main: 'main.cjs' }),
    )
    ensureNotCancelled()
    const envRuntime = {
      ...env,
      HOLI_542_ROOT: root,
      HOLI_542_EVIDENCE: evidence,
      HOLI_928_BIN: binary,
      HOLI_928_NATIVE_HELPER: await realpath(join(repository, 'scripts/pi-native-tui-process.mjs')),
      HOLI_INBOX_CLAUDE_MODEL: await realpath(join(repository, 'scripts/claude-native-model.mjs')),
      HOLI_1208_CONSENT: setupConsent,
      HOLI_INBOX_NATIVE_NODE: process.execPath,
      HOLI_928_NONCE: nonce,
    }
    delete envRuntime.ELECTRON_RUN_AS_NODE
    ensureNotCancelled()
    processDrained = false
    child = spawn(electron, [root], {
      cwd: root,
      env: envRuntime,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    child.once('spawn', () => {
      electronSpawned = true
      electronPid = Number.isSafeInteger(child.pid) && child.pid > 0 ? child.pid : undefined
      electronLaunchIdentity = electronIdentity(electronPid)
    })
    const log = boundedLog(join(evidence, 'electron.log'))
    let exceeded = false
    const receive = (stream) =>
      stream.on('data', (chunk) => {
        if (log.add(chunk) && !exceeded) {
          exceeded = true
          void requestCleanup(root, nonce)
        }
      })
    receive(child.stdout)
    receive(child.stderr)
    childClosed = new Promise((resolveClose, reject) => {
      child.once('error', (caught) => {
        if (!electronSpawned) processDrained = true
        reject(caught)
      })
      child.once('close', (code, signal) => resolveClose({ code, signal }))
    })
    const timer = setTimeout(() => {
      void requestCleanup(root, nonce)
    }, timeoutMs)
    let closed
    try {
      closed = await waitBounded(childClosed, timeoutMs + 5000, null)
    } finally {
      clearTimeout(timer)
    }
    await log.save()
    if (!closed) {
      await requestCleanup(root, nonce)
      signalOwnedElectron('SIGTERM')
      closed = await waitBounded(childClosed, 5000, null)
      if (!closed) {
        signalOwnedElectron('SIGKILL')
        closed = await waitBounded(childClosed, 1500, null)
      }
    }
    if (!closed) throw new Error('Electron did not finish its native cleanup protocol')
    electronDrainProof = await proveElectronAbsent(electronSpawned ? electronPid : undefined)
    processDrained = electronDrainProof.pidAbsent && electronDrainProof.groupAbsent
    if (!processDrained) throw new Error('Electron process or process group absence is unproven')
    if (exceeded) throw new Error('Electron output exceeded the bounded log size')
    if (!electronLaunchIdentity || electronLaunchIdentity.group !== electronPid)
      throw new Error('Electron launch process group identity could not be recorded')
    const report = JSON.parse(await readFile(join(evidence, 'result.json'), 'utf8'))
    result.native = report
    result.checks.push(...(Array.isArray(report.checks) ? report.checks : []))
    if (closed.code !== 0 || report.ok !== true || report.nonce !== nonce || report.issue !== 1208)
      throw new Error(report.error || 'Live production callers did not pass')
    assertClaudeProductionReceipt(report)
    const encoded = await runProducerCommand(
      'ffmpeg',
      [
        '-nostdin',
        '-y',
        '-framerate',
        '1',
        '-i',
        join(evidence, 'frames/frame-%05d.png'),
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        join(evidence, 'live-callers.mp4'),
      ],
      { cwd: root, env, timeout: 30000, maxOutput },
    )
    setupGroupsSettled &&= !encoded.cleanupError
    if (producerCommandFailure(encoded, 'Actual live frame video') || encoded.cleanupError)
      throw new Error('Actual live frame video encoding failed')
    result.video = 'live-callers.mp4'
    result.ok = true
  } catch (caught) {
    setupGroupsSettled &&= !caught?.cleanupUncertain
    error = caught instanceof Error ? caught.message : String(caught)
    result.error = error
  } finally {
    if (child && child.exitCode === null && electronSpawned) {
      await requestCleanup(root, nonce).catch(() => {})
      signalOwnedElectron('SIGTERM')
      let closed =
        childClosed &&
        (await waitBounded(
          childClosed.then(() => true),
          5000,
          false,
        ))
      if (!closed) {
        signalOwnedElectron('SIGKILL')
        closed =
          childClosed &&
          (await waitBounded(
            childClosed.then(() => true),
            1500,
            false,
          ))
      }
      const proof = await proveElectronAbsent(electronPid)
      electronDrainProof = proof
      processDrained = Boolean(closed && proof.pidAbsent && proof.groupAbsent)
      if (!processDrained) {
        child.stdout?.destroy()
        child.stderr?.destroy()
        child.unref()
      }
    } else if (electronSpawned) {
      electronDrainProof = await proveElectronAbsent(electronPid)
      processDrained = electronDrainProof.pidAbsent && electronDrainProof.groupAbsent
    }
    const receipt = root && (await readJson(join(root, 'native-cleanup.json')))
    const nativeSettled = Boolean(
      receipt &&
      receipt.nonce === nonce &&
      receipt.root === root &&
      receipt.settled === true &&
      receipt.processesDrained === true &&
      receipt.contextsRetained === true &&
      receipt.bridgeClosed === true &&
      Array.isArray(receipt.owners) &&
      ((receipt.owners.length > 0 &&
        receipt.owners.every(
          (owner) => owner?.nativeDrained === true && owner?.removed === false,
        )) ||
        (receipt.runSettled === true &&
          receipt.contextCreated === false &&
          receipt.owners.length === 0 &&
          Array.isArray(receipt.processes) &&
          receipt.processes.length === 0)),
    )
    const safeToRemove = processDrained && setupGroupsSettled && (!electronSpawned || nativeSettled)
    let rootRemoved = false
    let cleanupError
    if (root && safeToRemove) {
      try {
        if (electronSpawned) {
          electronDrainProof = await proveElectronAbsent(electronPid)
          processDrained = electronDrainProof.pidAbsent && electronDrainProof.groupAbsent
        }
        if (!processDrained)
          throw new Error('Electron process or process group absence is unproven')
        await rm(root, { recursive: true, force: false })
        rootRemoved = !(await exists(root))
      } catch (caught) {
        cleanupError = caught instanceof Error ? caught.message : String(caught)
      }
    }
    const cleanup = {
      root,
      electron: {
        spawned: electronSpawned,
        pid: electronPid ?? null,
        identity: electronLaunchIdentity,
        ...electronDrainProof,
      },
      rootRemoved,
      processesDrained: processDrained && setupGroupsSettled && (!electronSpawned || nativeSettled),
      ...(root && !rootRemoved ? { retainedRoot: root } : {}),
      ...(error ? { error } : {}),
      ...(cleanupError ? { cleanupError } : {}),
    }
    result.cleanup = cleanup
    if (!rootRemoved || cancelled) result.ok = false
    try {
      await writeJson(join(evidence, 'cleanup.json'), cleanup)
      if (cancelled) result.ok = false
      await writeJson(join(evidence, 'runner-result.json'), result)
      if (cancelled) {
        result.ok = false
        await writeJson(join(evidence, 'runner-result.json'), result)
      }
    } catch (caught) {
      result.ok = false
      result.cleanup = {
        ...cleanup,
        cleanupError: caught instanceof Error ? caught.message : String(caught),
      }
    } finally {
      process.off('SIGINT', onSignal)
      process.off('SIGTERM', onSignal)
    }
  }
  return { failed: !result.ok, evidence: result }
}

function isolatedEnvironment(root) {
  const env = {
    PATH: '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin',
    HOME: join(root, 'home'),
    XDG_CONFIG_HOME: join(root, 'xdg-config'),
    TMPDIR: join(root, 'tmp'),
    TMP: join(root, 'tmp'),
    TEMP: join(root, 'tmp'),
    LANG: 'en_US.UTF-8',
    LC_ALL: 'en_US.UTF-8',
    TERM: 'xterm-256color',
    NODE_PATH: [join(desktop, 'node_modules')].join(delimiter),
  }
  return env
}

async function prepareEnvironment(env) {
  for (const key of ['HOME', 'XDG_CONFIG_HOME', 'TMPDIR'])
    await mkdir(env[key], { recursive: true, mode: 0o700 })
}

async function requestCleanup(root, nonce) {
  if (!root) return
  await writeJson(join(root, 'shutdown.request'), { nonce })
}

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'))
  } catch {
    return null
  }
}

async function sourceIdentity() {
  const run = async (args) => {
    const value = await runProducerCommand('git', args, {
      cwd: repository,
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: tmpdir() },
      timeout: 5000,
      maxOutput: 8192,
    })
    if (producerCommandFailure(value, 'Git source identity') || value.cleanupError) {
      const error = new Error('Unable to record source identity')
      error.cleanupUncertain = Boolean(value.cleanupError)
      throw error
    }
    return value.stdout.trim()
  }
  const dirty = (await run(['status', '--porcelain'])).length > 0
  if (dirty) throw new Error('Live Claude callers requires a clean committed source tree')
  return { commit: await run(['rev-parse', 'HEAD']), dirty }
}

function waitBounded(promise, ms, fallback) {
  let timer
  return Promise.race([
    promise,
    new Promise((resolveWait) => {
      timer = setTimeout(() => resolveWait(fallback), ms)
    }),
  ]).finally(() => clearTimeout(timer))
}
const rendererHtml =
  '<!doctype html><html><head><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;; script-src &#39;self&#39;; style-src &#39;self&#39; &#39;unsafe-inline&#39;; img-src data:; font-src &#39;self&#39;; connect-src &#39;none&#39;"><style>html,body,#root{height:100%;margin:0}body{font-family:system-ui,sans-serif}[hidden]{display:none!important}</style><title>Holi #1208 live Claude production callers</title><link rel="stylesheet" href="renderer/renderer.css"></head><body><div id="root"></div><script type="module" src="renderer/renderer.js"></script></body></html>'

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  const keys = ['--installation', '--evidence', '--setup-consent']
  if (
    args.length !== 6 ||
    args.some((value, index) => index % 2 === 0 && !keys.includes(value)) ||
    new Set(args.filter((_, index) => index % 2 === 0)).size !== 3
  ) {
    console.error(
      'usage: node apps/desktop/scripts/run-claude-production-callers.mjs --installation /absolute/pinned-install --evidence /absolute/new-evidence --setup-consent workspace-and-synthetic-api-key',
    )
    process.exitCode = 1
  } else {
    const options = Object.fromEntries(
      [0, 2, 4].map((index) => [
        args[index].slice(2).replace('setup-consent', 'setupConsent'),
        args[index + 1],
      ]),
    )
    const outcome = await runClaudeProductionCallers(options)
    console.log(JSON.stringify(outcome, null, 2))
    process.exitCode = outcome.failed ? 1 : 0
  }
}
