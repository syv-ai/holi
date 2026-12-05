import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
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
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { build } from 'vite'
import { producerCommandFailure, runProducerCommand } from '../../../scripts/producer-command.mjs'
import { verifyCodexTuiProvenance } from '../../../scripts/codex-tui-provenance.mjs'
import {
  verifyPiProvenance,
  reviewedPiRelease,
} from '../../../scripts/pi-native-tui-provenance.mjs'
import { claudeNativeTuiProvenance } from '../../../scripts/claude-native-tui-provenance.mjs'

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const repository = resolve(desktop, '../..')
const nativeMainFor = (provider) =>
  join(desktop, `scripts/agent-inbox-${provider === 'claude' ? 'claude' : 'codex'}-native-main.ts`)
const codexHelper = join(repository, 'scripts/pi-native-tui-process.mjs')
const piHelper = join(repository, 'scripts/pi-native-tui-fixture.mjs')
const releases = {
  codex: '@openai/codex@0.166.0',
  pi: '@earendil-works/pi-coding-agent@1.5.2',
  claude: '@anthropic-ai/claude-code@2.1.319',
}
const timeoutMs = 120_000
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

export async function runNativeCodexInbox(evidenceArg) {
  return runNativeAgentInbox(evidenceArg, 'codex')
}

export async function runNativeAgentInbox(evidenceArg, provider = 'codex', mode = 'ordinary') {
  if (!['codex', 'pi', 'claude'].includes(provider))
    return { failed: true, evidence: { ok: false, error: 'Unsupported native provider' } }
  if (!['ordinary', 'fenced'].includes(mode) || (provider !== 'pi' && mode !== 'ordinary'))
    return { failed: true, evidence: { ok: false, error: 'Unsupported native session mode' } }
  const helper = codexHelper
  const evidence =
    typeof evidenceArg === 'string' && isAbsolute(evidenceArg) ? resolve(evidenceArg) : ''
  const result = {
    ok: false,
    issue: provider === 'pi' ? 941 : provider === 'claude' ? 942 : 928,
    checks: [],
    evidence: evidence || evidenceArg,
  }
  if (!evidence || (await exists(evidence))) {
    result.error = 'Evidence path must be a new absolute directory'
    return { failed: true, evidence: result }
  }
  let root
  let child
  let childClosed
  let setupGroupsSettled = true
  let processDrained = true
  let electronPid
  let electronSpawned = false
  let electronDrainProof = { pidAbsent: false, groupAbsent: false }
  let cancelled = false
  let error
  const nonce = randomUUID()
  const signalOwnedElectron = (signal) => {
    if (!electronSpawned || !Number.isSafeInteger(electronPid) || electronPid <= 0) return
    try {
      process.kill(-electronPid, signal)
    } catch (caught) {
      if (caught?.code !== 'ESRCH') throw caught
    }
  }
  const ensureNotCancelled = () => {
    if (cancelled) throw new Error('Native inbox smoke cancelled')
  }
  const onSignal = () => {
    cancelled = true
    void requestCleanup(root, nonce).catch(() => {})
  }
  process.on('SIGINT', onSignal)
  process.on('SIGTERM', onSignal)
  try {
    await mkdir(evidence, { recursive: false, mode: 0o700 })
    root = await realpath(await mkdtemp(join(tmpdir(), 'holi-928-codex-')))
    ensureNotCancelled()
    const source = await sourceIdentity()
    ensureNotCancelled()
    if (source.dirty) throw new Error('Native Codex smoke requires a clean committed source tree')
    Object.assign(result, {
      nonce,
      root,
      platform: process.platform,
      arch: process.arch,
      source,
    })
    if (process.platform !== 'darwin') throw new Error('Native Codex smoke requires macOS Seatbelt')
    if (!['arm64', 'x64'].includes(process.arch)) throw new Error('Unsupported macOS architecture')
    ensureNotCancelled()
    const electron = createRequire(import.meta.url)('electron')
    const [nodeMajor, nodeMinor] = process.versions.node.split('.').map(Number)
    if (!electron || nodeMajor < 20 || (nodeMajor === 20 && nodeMinor < 19))
      throw new Error('Electron or Node runtime unavailable')
    const installation = join(root, 'install')
    const env = isolatedEnvironment(root)
    await prepareEnvironment(env)
    ensureNotCancelled()
    const installed = await runProducerCommand(
      'npm',
      [
        'install',
        '--prefix',
        installation,
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
        ...(provider === 'claude' ? ['--registry', 'https://registry.npmjs.org/'] : []),
        releases[provider],
      ],
      { cwd: root, env, timeout: 60_000, maxOutput },
    )
    setupGroupsSettled = !installed.cleanupError
    ensureNotCancelled()
    const installFailure = producerCommandFailure(installed, 'Pinned Codex installation')
    if (installFailure || installed.cleanupError)
      throw new Error(installFailure ?? installed.cleanupError)
    ensureNotCancelled()
    const provenance =
      provider === 'claude'
        ? await claudeNativeTuiProvenance(installation, { requireRegistryLock: true })
        : provider === 'pi'
          ? await verifyPiProvenance({
              bin: join(
                installation,
                'node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js',
              ),
              expectedVersion: reviewedPiRelease.supportedVersion,
            })
          : verifyCodexTuiProvenance(installation)
    if (provider === 'pi' && provenance.packageDigest !== reviewedPiRelease.reviewedBundleDigest)
      throw new Error('Pinned Pi reviewed bundle digest mismatch')
    const binary =
      provider === 'claude'
        ? provenance.executable?.path
        : (provenance.executable ?? provenance.bin)
    if (!binary) throw new Error('Pinned native provenance has no verified executable path')
    const verified = await runProducerCommand(
      '/usr/bin/sandbox-exec',
      provider === 'pi'
        ? ['-p', seatbeltPolicy(root), process.execPath, binary, '--version']
        : ['-p', seatbeltPolicy(root), binary, '--version'],
      { cwd: root, env, timeout: 10_000, maxOutput: 16_384 },
    )
    setupGroupsSettled &&= !verified.cleanupError
    ensureNotCancelled()
    if (producerCommandFailure(verified, 'Pinned native version check') || verified.cleanupError)
      throw new Error('Pinned Codex version verification failed')
    result.provenance = provenance
    result.providerVersion = verified.stdout.trim()
    if (provider === 'codex' && result.providerVersion !== 'codex-cli 0.166.0')
      throw new Error(`Unexpected pinned Codex version: ${result.providerVersion || '(empty)'}`)
    if (provider === 'pi' && result.providerVersion !== reviewedPiRelease.supportedVersion)
      throw new Error(`Unexpected pinned Pi version: ${result.providerVersion || '(empty)'}`)
    if (provider === 'claude' && result.providerVersion !== '2.1.319 (Claude Code)')
      throw new Error(`Unexpected pinned Claude version: ${result.providerVersion || '(empty)'}`)
    result.checks.push(`pinned-${provider}-provenance`, 'sandboxed-version')

    if (provider === 'pi' || provider === 'claude') {
      const built = await runProducerCommand(
        process.execPath,
        [join(desktop, 'scripts/build-posix-lease.mjs')],
        { cwd: repository, env, timeout: 30000, maxOutput },
      )
      setupGroupsSettled &&= !built.cleanupError
      if (producerCommandFailure(built, 'Pi native process lease build') || built.cleanupError)
        throw new Error('Pi native process lease build failed')
      await mkdir(join(root, 'build/native'), { recursive: true })
      await copyFile(
        join(desktop, 'build/native/holi-posix-lease'),
        join(root, 'build/native/holi-posix-lease'),
      )
    }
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
          input: join(desktop, 'scripts/agent-inbox-542-smoke-renderer.tsx'),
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
          input: nativeMainFor(provider),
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
    await writeFile(
      join(root, 'preload.cjs'),
      `const { contextBridge, ipcRenderer } = require('electron');\nconst on = (channel, callback) => { const handler = (_event, payload) => callback(payload); ipcRenderer.on(channel, handler); return () => ipcRenderer.removeListener(channel, handler); };\ncontextBridge.exposeInMainWorld('agent542', { onCommand: (callback) => on('vault:navigate', callback), onEvent: (callback) => on('smoke-event', callback), request: (action, payload) => ipcRenderer.invoke('542-smoke', action, payload), send: (id, event) => ipcRenderer.send('928-plugin-event', { plugin: id, ...event }) });\n`,
    )
    ensureNotCancelled()
    await writeFile(
      join(root, 'package.json'),
      JSON.stringify({ name: 'holi-native-inbox', main: 'main.cjs' }),
    )
    ensureNotCancelled()
    const envRuntime = {
      ...env,
      HOLI_542_ROOT: root,
      HOLI_542_EVIDENCE: evidence,
      HOLI_928_BIN: binary,
      HOLI_928_NATIVE_HELPER: await realpath(helper),
      HOLI_INBOX_NATIVE_PROVIDER: provider,
      HOLI_INBOX_CLAUDE_MODEL: await realpath(join(repository, 'scripts/claude-native-model.mjs')),
      HOLI_INBOX_PI_MODE: mode,
      HOLI_INBOX_PI_HELPERS: await realpath(piHelper),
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
    const report = JSON.parse(await readFile(join(evidence, 'result.json'), 'utf8'))
    result.native = report
    result.checks.push(...(Array.isArray(report.checks) ? report.checks : []))
    const identity = report.identity
    const identityVerified =
      identity &&
      typeof identity.remote === 'string' &&
      typeof identity.sessionId === 'string' &&
      typeof identity.terminalId === 'string' &&
      typeof identity.conversationId === 'string' &&
      identity.providerLaunches === (provider === 'claude' ? 3 : 1) &&
      Array.isArray(identity.processOwners) &&
      identity.processOwners.length > 0
    const owners = report.owners
    const ownersDrained =
      Array.isArray(owners) &&
      owners.length > 0 &&
      owners.every((owner) => owner?.nativeDrained === true && owner?.removed === true)
    if (
      closed.code !== 0 ||
      report.ok !== true ||
      report.nonce !== nonce ||
      report.issue !== (provider === 'pi' ? 941 : provider === 'claude' ? 942 : 928)
    )
      throw new Error(report.error || 'Native Codex inbox scenario did not pass')
    if (!identityVerified || !ownersDrained)
      throw new Error('Native inbox identity or owner cleanup proof is incomplete')
    if (provider === 'claude') {
      const job = identity.nativeJob
      const worker = identity.nativeWorker
      const requiredChecks = [
        'native-claude-signin-identity',
        'native-claude-background-identity',
        'native-claude-inbox-pointer-route',
        'native-claude-live-reopen',
        'native-claude-input-owner',
        'native-claude-unavailable-refused',
        'native-claude-ended-signin-refused',
        'native-claude-background-respawn',
      ]
      if (
        identity.nativeConversation !== true ||
        typeof job !== 'string' ||
        worker?.job !== job ||
        worker?.conversationId !== identity.conversationId ||
        !Number.isSafeInteger(worker?.pid) ||
        worker.pid <= 1 ||
        !requiredChecks.every((name) => report.checks?.includes(name))
      )
        throw new Error('Native Claude conversation or job/worker ownership proof is incomplete')
    }
    result.ok = true
  } catch (caught) {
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
      receipt.contextsRemoved === true &&
      receipt.bridgeClosed === true &&
      Array.isArray(receipt.owners) &&
      ((receipt.owners.length > 0 &&
        receipt.owners.every(
          (owner) => owner?.nativeDrained === true && owner?.removed === true,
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
      electron: { spawned: electronSpawned, pid: electronPid ?? null, ...electronDrainProof },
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
    PATH: '/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin',
    HOME: join(root, 'home'),
    CODEX_HOME: join(root, 'codex-home'),
    XDG_CONFIG_HOME: join(root, 'xdg-config'),
    TMPDIR: join(root, 'tmp'),
    TMP: join(root, 'tmp'),
    TEMP: join(root, 'tmp'),
    LANG: 'en_US.UTF-8',
    LC_ALL: 'en_US.UTF-8',
    TERM: 'xterm-256color',
    npm_config_cache: join(root, 'npm-cache'),
    npm_config_userconfig: join(root, 'npmrc'),
    npm_config_globalconfig: join(root, 'global-npmrc'),
    npm_config_ignore_scripts: 'true',
    npm_config_audit: 'false',
    npm_config_fund: 'false',
    NODE_PATH: [join(desktop, 'node_modules')].join(delimiter),
  }
  return env
}

async function prepareEnvironment(env) {
  for (const key of ['HOME', 'CODEX_HOME', 'XDG_CONFIG_HOME', 'TMPDIR', 'npm_config_cache'])
    await mkdir(env[key], { recursive: true, mode: 0o700 })
  await writeFile(env.npm_config_userconfig, '', { mode: 0o600 })
  await writeFile(env.npm_config_globalconfig, '', { mode: 0o600 })
}

function seatbeltPolicy(root) {
  const escaped = root.replaceAll('"', '\\"')
  // Match the native producer's read-only, network-denied version probe.
  return `(version 1) (allow default) (deny network*) (deny file-write*) (allow file-write* (subpath "${escaped}") (literal "/dev/null"))`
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
    if (producerCommandFailure(value, 'Git source identity') || value.cleanupError)
      throw new Error('Unable to record source identity')
    return value.stdout.trim()
  }
  const dirty = (await run(['status', '--porcelain'])).length > 0
  if (dirty) throw new Error('Native Codex smoke requires a clean committed source tree')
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
  '<!doctype html><html><head><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;; script-src &#39;self&#39;; style-src &#39;self&#39; &#39;unsafe-inline&#39;; img-src data:; font-src &#39;self&#39;; connect-src &#39;none&#39;"><style>html,body,#root{height:100%;margin:0}body{font-family:system-ui,sans-serif}[hidden]{display:none!important}</style><title>Holi #928 Codex native inbox</title><link rel="stylesheet" href="renderer/renderer.css"></head><body><div id="root"></div><script type="module" src="renderer/renderer.js"></script></body></html>'
