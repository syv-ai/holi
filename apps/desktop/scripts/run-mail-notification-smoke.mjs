#!/usr/bin/env node
import assert from 'node:assert/strict'
import { access, lstat, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import { build } from 'vite'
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
  'ffprobe',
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
  await build({
    configFile: false,
    root: appDir,
    ssr: { noExternal: ['@holi/shared'] },
    build: {
      ssr: true,
      target: 'node24',
      outDir: runtime,
      emptyOutDir: false,
      rollupOptions: {
        input: entry,
        external: ['electron', /^node:/],
        output: {
          format: 'cjs',
          entryFileNames: 'main.cjs',
          banner: `module.paths.unshift(${JSON.stringify(join(appDir, 'node_modules'))});`,
        },
      },
    },
  })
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
  const bus = async (method, name) => {
    const reply = await owned.run(
      'dbus-send',
      [
        '--session',
        '--print-reply',
        '--dest=org.freedesktop.DBus',
        '/org/freedesktop/DBus',
        'org.freedesktop.DBus.' + method,
        'string:' + name,
      ],
      { env, signal, timeoutMs: 5000 },
    )
    return reply.stdout
  }
  const daemon = (await bus('GetNameOwner', 'org.freedesktop.Notifications')).match(
    /string "(:[\d.]+)"/u,
  )?.[1]
  assert(daemon, 'Missing notification daemon identity')
  assert.equal(
    Number((await bus('GetConnectionUnixProcessID', daemon)).match(/uint32 (\d+)/u)?.[1]),
    desktop.processes.daemon,
  )
  const monitor = owned.start(
    'dbus-monitor',
    [
      "type='method_call',interface='org.freedesktop.Notifications',member='Notify'",
      "type='method_return'",
      "type='signal',interface='org.freedesktop.Notifications',member='NotificationClosed'",
    ],
    { env, outputLimit: 65536 },
  )
  const until = async (observe, label) => {
    const end = Date.now() + 15000
    while (Date.now() < end) {
      signal.throwIfAborted()
      assert(!monitor.truncated, 'Native notification trace overflowed')
      assert.equal(monitor.child.exitCode, null, 'Native notification monitor exited')
      if (await observe()) return
      if (electron.child.exitCode !== null || electron.child.signalCode !== null)
        throw new Error('Electron exited: ' + electron.stderr)
      await sleep(25, undefined, { signal })
    }
    throw new Error('Timed out: ' + label + '\n' + monitor.stdout)
  }
  await until(() => monitor.stdout.includes('NameAcquired'), 'notification monitor readiness')
  let sender
  const receipt = []
  const ledger = () => {
    const calls = new Map()
    const open = new Set()
    const delivered = []
    for (const part of monitor.stdout.split(/(?=^(?:method call|method return|signal) time=)/mu)) {
      const peer = part.match(/sender=(:[\d.]+)/u)?.[1]
      if (part.startsWith('method call ') && /member=Notify\b/u.test(part)) {
        const serial = part.match(/\bserial=(\d+)/u)?.[1]
        if (peer && serial && (!sender || peer === sender)) calls.set(peer + ':' + serial, part)
      } else if (peer === daemon && part.startsWith('method return ')) {
        const destination = part.match(/destination=(:[\d.]+)/u)?.[1]
        const serial = part.match(/reply_serial=(\d+)/u)?.[1]
        const call = calls.get(destination + ':' + serial)
        const id = Number(part.match(/^\s*uint32 (\d+)\s*$/mu)?.[1])
        if (call && Number.isSafeInteger(id) && id > 0) {
          open.add(id)
          delivered.push({ id, call, sender: destination })
        }
      } else if (
        peer === daemon &&
        part.startsWith('signal ') &&
        /member=NotificationClosed\b/u.test(part)
      ) {
        const id = Number(part.match(/^\s*uint32 (\d+)\s*$/mu)?.[1])
        open.delete(id)
      }
    }
    return { open, delivered }
  }
  const notifyAndCapture = async (command, file, expectedBody) => {
    await writeFile(join(runtime, command), 'go', { flag: 'wx' })
    await until(() => {
      const current = ledger()
      return (
        current.open.size === 1 &&
        current.delivered.at(-1)?.call.includes('string "' + expectedBody + '"')
      )
    }, 'one pending native notification: ' + expectedBody)
    const current = ledger()
    const latest = current.delivered.at(-1)
    assert(latest && current.open.has(latest.id), 'Latest notification is not pending')
    sender ??= latest.sender
    assert.equal(
      Number((await bus('GetConnectionUnixProcessID', sender)).match(/uint32 (\d+)/u)?.[1]),
      electron.child.pid,
    )
    const windows = await owned.run('xdotool', ['search', '--onlyvisible', '--class', '[Dd]unst'], {
      env,
      signal,
      timeoutMs: 5000,
    })
    const ids = windows.stdout.trim().split(/\s+/u)
    assert.equal(ids.length, 1, 'Expected one mapped native notification window')
    const owner = await owned.run(process.env.HOLI_XRES_HELPER, [ids[0]], {
      env,
      signal,
      timeoutMs: 5000,
    })
    assert.equal(
      Number(owner.stdout.trim()),
      desktop.processes.daemon,
      'Native window is not owned by Dunst',
    )
    await desktop.capture(file, signal)
    await sleep(900, undefined, { signal })
    receipt.push({
      body: expectedBody,
      id: latest.id,
      pending: current.open.size,
      senderPid: electron.child.pid,
      daemonPid: desktop.processes.daemon,
      screenshot: file,
    })
    await writeFile(join(evidence, 'deliveries.json'), JSON.stringify(receipt, null, 2))
  }
  const video = join(evidence, 'native-mail.webm')
  const recorder = owned.start(
    'ffmpeg',
    [
      '-nostdin',
      '-loglevel',
      'error',
      '-f',
      'x11grab',
      '-framerate',
      '10',
      '-video_size',
      '1280x900',
      '-i',
      env.DISPLAY,
      '-progress',
      'pipe:1',
      '-stats_period',
      '0.1',
      '-t',
      '80',
      '-c:v',
      'libvpx-vp9',
      '-b:v',
      '600k',
      '-fs',
      '8000000',
      video,
    ],
    { env, outputLimit: 8192 },
  )
  await until(() => {
    assert.equal(recorder.child.exitCode, null, 'Native recorder exited: ' + recorder.stderr)
    return /^frame=[1-9]\d*$/mu.test(recorder.stdout)
  }, 'desktop recording readiness')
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
  recorder.child.kill('SIGINT')
  const recorded = await Promise.race([
    recorder.exited,
    sleep(5000).then(() => {
      throw new Error('Native recorder did not finalize')
    }),
  ])
  assert.equal(recorded.signal, null, 'Native recording was killed')
  assert([0, 255].includes(recorded.code), 'Native recording failed')
  await owned.stop(recorder)
  await owned.run(
    'ffmpeg',
    ['-nostdin', '-v', 'error', '-xerror', '-i', video, '-f', 'null', '-'],
    { env, signal, timeoutMs: 15000 },
  )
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
