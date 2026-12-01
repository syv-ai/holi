import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { build } from 'vite'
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
if (
  !(await stat(ffmpeg)
    .then((s) => s.isFile())
    .catch(() => false))
)
  throw new Error(`Required ffmpeg is unavailable at ${ffmpeg}`)
const deadline = started + budget
const remaining = () => Math.max(1, deadline - Date.now())
const bounded = (promise, label) =>
  Promise.race([
    promise,
    new Promise((_, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`History comparison smoke exceeded ${budget}ms during ${label}`)),
        remaining(),
      )
      promise.finally(() => clearTimeout(timer)).catch(() => {})
    }),
  ])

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
const root = await mkdtemp('/tmp/holi-history-comparison-')
let child
let state
let env
let timeout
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
}
const settle = (ms) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, remaining())))
function groupExists(pid) {
  try {
    process.kill(-pid, 0)
    return true
  } catch (error) {
    return error.code === 'EPERM'
  }
}
async function waitGroupGone(pid, ms) {
  const until = Math.min(Date.now() + ms, deadline)
  while (Date.now() < until && groupExists(pid)) await settle(50)
  return !groupExists(pid)
}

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
  await bounded(
    build({
      configFile: false,
      root: desktop,
      base: './',
      plugins: [react(), tailwindcss()],
      resolve: { alias: { '@': join(desktop, 'src/renderer/src') } },
      build: {
        outDir: join(root, 'renderer'),
        emptyOutDir: true,
        rollupOptions: {
          input: join(desktop, 'scripts/history-comparison-smoke-renderer.tsx'),
          output: { entryFileNames: 'renderer.js', assetFileNames: 'renderer.[ext]' },
        },
      },
    }),
    'renderer build',
  )
  await bounded(
    build({
      configFile: false,
      root: desktop,
      build: {
        ssr: true,
        target: 'node24',
        outDir: root,
        emptyOutDir: false,
        rollupOptions: {
          input: join(desktop, 'scripts/history-comparison-smoke-main.ts'),
          external: ['electron'],
          output: {
            format: 'cjs',
            entryFileNames: 'main.cjs',
            banner: `module.paths.unshift(${JSON.stringify(join(desktop, 'node_modules'))});`,
          },
        },
      },
    }),
    'main build',
  )
  const electron = createRequire(import.meta.url)('electron')
  child = spawn(
    electron,
    [
      '--remote-debugging-address=127.0.0.1',
      '--remote-debugging-port=0',
      `--user-data-dir=${join(root, 'user-data')}`,
      root,
    ],
    { env, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' },
  )
  state = observeChild(child)
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', (chunk) => {
      log += chunk.toString()
      process.stdout.write(chunk)
    })
  const result = await bounded(state.closed, 'Electron journey')
  receipt.naturalExit = typeof result.code === 'number'
  receipt.terminatingSignal = result.signal
  assert.equal(result.code, 0, JSON.stringify(result))
  const portFile = join(root, 'user-data', 'DevToolsActivePort')
  const activePort = await readFile(portFile, 'utf8')
  assert.match(activePort, /^\d+\n\/devtools\/browser\//)
  const outcomes = JSON.parse(await readFile(join(evidence, 'outcomes.json'), 'utf8'))
  assert.equal(outcomes.value.ok, true)
  assert.deepEqual(outcomes.denied, [])
  assert.deepEqual(outcomes.errors, [])
  for (const name of outcomes.value.captures) assert((await stat(join(evidence, name))).size > 0)
  assert.deepEqual(outcomes.value.revisions, { a, b, c, d })
  const framesDir = join(root, 'frames')
  const frameList = JSON.parse(await readFile(join(framesDir, 'frames.json'), 'utf8'))
  assert(frameList.length >= 2, 'Electron screencast did not record enough viewport frames')
  const concat =
    frameList
      .map((frame, index) => {
        const path = join(framesDir, frame.file).replaceAll("'", "'\\''")
        const next = frameList[index + 1]
        const duration = next ? Math.max(0.001, next.timestamp - frame.timestamp) : 0.125
        return `file '${path}'\nduration ${duration.toFixed(6)}`
      })
      .join('\n') + `\nfile '${join(framesDir, frameList.at(-1).file)}'\n`
  await writeFile(join(root, 'frames.txt'), concat)
  const encoded = spawnSync(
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
    { env, stdio: ['ignore', 'pipe', 'pipe'], timeout: remaining() },
  )
  if (encoded.error?.code === 'ENOENT')
    throw new Error(`Required ffmpeg is unavailable at ${ffmpeg}`)
  assert.equal(encoded.status, 0, encoded.stderr.toString() || encoded.error?.message)
  assert((await stat(join(evidence, 'history-journey.mp4'))).size > 0)
  outcomes.value.video = 'history-journey.mp4'
  await writeFile(join(evidence, 'outcomes.json'), JSON.stringify(outcomes, null, 2))
  console.log(`History comparison smoke completed; evidence: ${evidence}`)
} finally {
  clearTimeout(timeout)
  if (child) {
    const pid = child.pid
    if (typeof pid === 'number' && process.platform !== 'win32' && groupExists(pid)) {
      receipt.escalation.push('SIGTERM')
      try {
        process.kill(-pid, 'SIGTERM')
      } catch {}
      if (!(await waitGroupGone(pid, Math.min(3000, remaining())))) {
        receipt.escalation.push('SIGKILL')
        try {
          process.kill(-pid, 'SIGKILL')
        } catch {}
        await waitGroupGone(pid, Math.min(2000, remaining()))
      }
    } else if (
      process.platform === 'win32' &&
      child.exitCode === null &&
      child.signalCode === null
    ) {
      receipt.escalation.push('SIGTERM')
      child.kill('SIGTERM')
      await bounded(state.closed, 'owned process drain').catch(() => {})
    }
    if (child.exitCode === null && child.signalCode === null)
      await bounded(state.closed, 'owned process close').catch(() => {})
    receipt.ownedGroupAbsent =
      typeof pid !== 'number' ||
      (process.platform === 'win32'
        ? child.exitCode !== null || child.signalCode !== null
        : !groupExists(pid))
    receipt.naturalExit = typeof child.exitCode === 'number'
    receipt.terminatingSignal = child.signalCode
  } else {
    receipt.ownedGroupAbsent = true
  }
  const lsof = spawnSync('/usr/sbin/lsof', ['-nP', '+D', root], {
    env: env ?? { PATH: process.env.PATH ?? '/usr/bin:/bin' },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: remaining(),
  })
  receipt.openHandlesAbsent = lsof.status === 1 && !lsof.stdout.trim() && !lsof.stderr.trim()
  if (lsof.error?.code === 'ENOENT') receipt.openHandlesAbsent = false
  await writeFile(join(evidence, 'electron-smoke.log'), log)
  if (receipt.openHandlesAbsent) {
    await rm(root, { recursive: true, force: true })
    receipt.runtimeRemoved = !(await lstat(root).then(
      () => true,
      () => false,
    ))
  }
  await writeFile(join(evidence, 'cleanup-receipt.json'), JSON.stringify(receipt, null, 2))
  if (!receipt.ownedGroupAbsent || !receipt.runtimeRemoved || !receipt.openHandlesAbsent)
    throw new Error('Owned runtime cleanup could not be verified; see cleanup-receipt.json')
}
