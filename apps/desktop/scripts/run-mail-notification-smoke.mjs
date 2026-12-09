#!/usr/bin/env node
import assert from 'node:assert/strict'
import { access, lstat, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import { createOwnedProcesses } from './owned-processes.mjs'
import { startOwnedLinuxDesktop } from './production-app-linux-desktop.mjs'

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const evidenceArg = process.argv[2]
if (process.platform !== 'linux') throw new Error('Mail notification evidence requires Linux')
if (!evidenceArg || !isAbsolute(evidenceArg)) throw new Error('Evidence path must be absolute')
const evidence = resolve(evidenceArg)
const allowedRoot = resolve(process.env.RUNNER_TEMP || tmpdir())
const parent = dirname(evidence)
const beneath = relative(allowedRoot, evidence)
if (
  !beneath ||
  beneath === '..' ||
  beneath.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) ||
  isAbsolute(beneath)
)
  throw new Error('Evidence must be a fresh child of the runner temporary directory')
const realAllowedRoot = await realpath(allowedRoot)
const realParent = await realpath(parent)
if (realParent !== realAllowedRoot && !realParent.startsWith(realAllowedRoot + '/'))
  throw new Error('Evidence parent resolves outside the runner temporary directory')
let ancestor = resolve(parent)
while (ancestor !== dirname(ancestor)) {
  const metadata = await lstat(ancestor)
  if (metadata.isSymbolicLink()) throw new Error('Evidence path may not contain symlink ancestors')
  if (ancestor === realAllowedRoot) break
  ancestor = dirname(ancestor)
}
try {
  await lstat(evidence)
  throw new Error('Evidence location already exists')
} catch (error) {
  if (error.code !== 'ENOENT') throw error
}
for (const binary of [
  'electron',
  'Xvfb',
  'xauth',
  'dbus-daemon',
  'dbus-send',
  'dbus-monitor',
  'openbox',
  'dunst',
  'dunstctl',
  'xdotool',
  'xprop',
  'ffmpeg',
  'holi-xres-client-pid',
]) {
  await (binary === 'electron'
    ? access(join(appDir, 'node_modules/electron/dist/electron'))
    : (await import('node:child_process')).execSync(`command -v ${binary}`).toString().trim() &&
      Promise.resolve())
}
const abort = new AbortController()
const deadlineTimer = setTimeout(() => abort.abort(new Error('Smoke deadline exceeded')), 120000)
const signalHandler = () => abort.abort(new Error('Smoke interrupted'))
process.once('SIGINT', signalHandler)
process.once('SIGTERM', signalHandler)
const signal = abort.signal
const runtime = await mkdtemp(join(tmpdir(), 'holi-mail-notice-'))
const owned = createOwnedProcesses({ signal })
let desktop
let failure
try {
  await mkdir(evidence, { mode: 0o700 })
  desktop = await startOwnedLinuxDesktop({
    owned,
    signal,
    runtime,
    evidence,
    xresHelper: process.env.HOLI_XRES_HELPER,
  })
  const bundle = join(runtime, 'main.cjs')
  const entry = join(appDir, 'scripts/mail-notification-smoke-main.ts')
  await owned.run(
    'pnpm',
    [
      '--filter',
      '@holi/desktop',
      'exec',
      'esbuild',
      entry,
      '--bundle',
      '--platform=node',
      '--format=cjs',
      '--external:electron',
      `--outfile=${bundle}`,
    ],
    {
      cwd: appDir,
      env: process.env,
      signal,
      timeoutMs: 30000,
    },
  )
  const env = {
    ...desktop.env,
    HOLI_MAIL_SMOKE_RUNTIME: runtime,
    ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
  }
  const electron = owned.start(join(appDir, 'node_modules/electron/dist/electron'), [bundle], {
    cwd: runtime,
    env,
    outputLimit: 16000,
  })
  const wait = async (name) => {
    const end = Date.now() + 30000
    while (Date.now() < end) {
      if (signal.aborted) throw signal.reason
      try {
        await access(join(runtime, name))
        return
      } catch (error) {
        if (error.code !== 'ENOENT') throw error
      }
      if (electron.child.exitCode !== null || electron.child.signalCode !== null)
        throw new Error(`Electron exited: ${electron.stderr}`)
      await sleep(50)
    }
    throw new Error(`Timed out waiting for ${name}`)
  }
  const notifyAndCapture = async (command, file, expectedBody) => {
    const monitor = owned.start(
      'dbus-monitor',
      ["type='method_call',interface='org.freedesktop.Notifications',member='Notify'"],
      { env, outputLimit: 32768 },
    )
    const monitorEnd = Date.now() + 10000
    while (Date.now() < monitorEnd && !monitor.stdout.includes('NameAcquired')) {
      if (signal.aborted) throw signal.reason
      if (monitor.child.exitCode !== null) throw new Error(`dbus-monitor exited: ${monitor.stderr}`)
      await sleep(25)
    }
    if (!monitor.stdout.includes('NameAcquired'))
      throw new Error('dbus-monitor did not acquire its bus name')
    await writeFile(join(runtime, command), 'go', { flag: 'wx' })
    const notifyEnd = Date.now() + 15000
    while (Date.now() < notifyEnd && !monitor.stdout.includes(`string "${expectedBody}"`)) {
      if (signal.aborted) throw signal.reason
      await sleep(25)
    }
    if (!monitor.stdout.includes(`string "${expectedBody}"`))
      throw new Error(`Native Notify body missing: ${expectedBody}`)
    const displayed = await owned.run('dunstctl', ['count', 'displayed'], {
      env,
      signal,
      timeoutMs: 5000,
    })
    assert.equal(displayed.stdout.trim(), '1')
    const waiting = await owned.run('dunstctl', ['count', 'waiting'], {
      env,
      signal,
      timeoutMs: 5000,
    })
    assert.equal(waiting.stdout.trim(), '0')
    await owned.run('xdotool', ['search', '--onlyvisible', '--class', '[Dd]unst'], {
      env,
      signal,
      timeoutMs: 5000,
    })
    await desktop.capture(file, signal)
    await owned.stop(monitor)
  }
  await wait('ready')
  await notifyAndCapture('continue-1', 'mail-single.png', 'Ada Holm — Synthetic subject')
  await notifyAndCapture('continue-2', 'mail-pair.png', '2 unread messages arrived.')
  await notifyAndCapture('continue-3', 'mail-grouped.png', '6 unread messages arrived.')
  await owned.run('dunstctl', ['close'], { env, signal, timeoutMs: 5000 })
  await wait('retired-current')
  await notifyAndCapture(
    'continue-dismiss',
    'mail-after-dismissal.png',
    'Ada Holm — Synthetic subject',
  )
  await writeFile(join(runtime, 'finish'), 'done', { flag: 'wx' })
  await wait('completed')
  const exit = await Promise.race([
    electron.exited,
    sleep(10000).then(() => {
      throw new Error('Electron did not exit naturally')
    }),
  ])
  if (exit.code !== 0 || exit.signal)
    throw new Error(`Electron exited ${exit.code ?? exit.signal}: ${electron.stderr}`)
} catch (error) {
  failure = error
} finally {
  clearTimeout(deadlineTimer)
  process.removeListener('SIGINT', signalHandler)
  process.removeListener('SIGTERM', signalHandler)
  let cleanupError
  try {
    await owned.stopAll()
  } catch (error) {
    cleanupError = error
  }
  if (!cleanupError) await rm(runtime, { recursive: true, force: true })
  const remaining = owned.remainingPids
  if (!failure && cleanupError) failure = cleanupError
  if (!failure && remaining.length)
    failure = new Error(`Owned processes remain: ${remaining.join(', ')}`)
  if (!failure)
    await writeFile(
      join(evidence, 'cleanup.json'),
      JSON.stringify({ stopped: true, remaining }, null, 2),
      { flag: 'wx' },
    )
}
if (failure) throw failure
