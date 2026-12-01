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
const evidence = resolve(evidenceArg)
const protectedPaths = [desktop, resolve(desktop, 'out'), resolve(desktop, 'dist')]
for (const path of protectedPaths) {
  const resolved = await realpath(path).catch(() => path)
  if (evidence === resolved || evidence.startsWith(`${resolved}/`))
    throw new Error('evidence directory overlaps application output')
}
try {
  await lstat(evidence)
  throw new Error('evidence directory must not already exist')
} catch (error) {
  if (error.code !== 'ENOENT') throw error
}
await mkdir(evidence, { recursive: true, mode: 0o700 })
const root = await mkdtemp('/tmp/holi-history-comparison-')
const rootReal = await realpath(root)
let child
let state
let timeout
let log = ''
const receipt = {
  runtimeRoot: rootReal,
  processGroupReaped: false,
  runtimeRemoved: false,
  evidencePreserved: true,
}
try {
  const vault = join(root, 'vault')
  await Promise.all(
    ['home', 'user-data', 'app-data', 'session-data', 'tmp', 'profile'].map((name) =>
      mkdir(join(root, name), { recursive: true }),
    ),
  )
  await mkdir(vault, { recursive: true })
  const inheritedEnv = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) =>
        !/(TOKEN|KEY|SECRET|PASSWORD|CREDENTIAL|AUTH)/i.test(key) &&
        !['SSH_AUTH_SOCK', 'GPG_AGENT_INFO', 'NODE_OPTIONS'].includes(key),
    ),
  )
  const env = {
    ...inheritedEnv,
    HOME: join(root, 'home'),
    USERPROFILE: join(root, 'home'),
    APPDATA: join(root, 'app-data'),
    XDG_CONFIG_HOME: join(root, 'home', '.config'),
    XDG_CACHE_HOME: join(root, 'home', '.cache'),
    XDG_DATA_HOME: join(root, 'home', '.local', 'share'),
    TMPDIR: join(root, 'tmp'),
    TEMP: join(root, 'tmp'),
    TMP: join(root, 'tmp'),
    GIT_CONFIG_GLOBAL: join(root, 'gitconfig'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'commit.gpgsign',
    GIT_CONFIG_VALUE_0: 'false',
    NODE_PATH: [join(desktop, 'node_modules'), process.env.NODE_PATH]
      .filter(Boolean)
      .join(delimiter),
    HOLI_HISTORY_ROOT: root,
    HOLI_HISTORY_EVIDENCE: evidence,
  }
  delete env.ELECTRON_RUN_AS_NODE
  await writeFile(
    env.GIT_CONFIG_GLOBAL,
    '[user]\n\tname = Smoke User\n\temail = smoke@example.invalid\n[commit]\n\tgpgsign = false\n[tag]\n\tgpgsign = false\n',
  )
  const git = (args) => {
    const result = spawnSync('git', args, {
      cwd: vault,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    assert.equal(result.status, 0, result.stderr)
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
    '<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'self\'; style-src \'self\' \'unsafe-inline\'; img-src data:; font-src \'self\'; connect-src \'none\'"><link rel="stylesheet" href="renderer/renderer.css"></head><body><div id="root"></div><script type="module" src="renderer/renderer.js"></script></body></html>',
  )
  await writeFile(
    join(root, 'preload.cjs'),
    `const {contextBridge,ipcRenderer}=require('electron');contextBridge.exposeInMainWorld('holi',{trpc:op=>ipcRenderer.invoke('holi:trpc',op)});contextBridge.exposeInMainWorld('historySmoke',{remote:'smoke/history-comparison',path:'note.md'});`,
  )
  await build({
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
  })
  await build({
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
  })
  const electron = createRequire(import.meta.url)('electron')
  child = spawn(
    electron,
    [
      '--remote-debugging-address=127.0.0.1',
      '--remote-debugging-port=0',
      `--user-data-dir=${join(root, 'profile')}`,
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
  const result = await Promise.race([
    state.closed,
    new Promise((_, reject) => {
      timeout = setTimeout(
        () => reject(new Error(`History comparison smoke exceeded ${budget}ms`)),
        budget,
      )
    }),
  ])
  clearTimeout(timeout)
  assert.equal(result.code, 0, JSON.stringify(result))
  const portFile = join(root, 'profile', 'DevToolsActivePort')
  const activePort = await readFile(portFile, 'utf8').catch(() => '')
  assert.match(activePort, /^\d+\n\/devtools\/browser\//)
  const outcomes = JSON.parse(await readFile(join(evidence, 'outcomes.json'), 'utf8'))
  assert.equal(outcomes.value.ok, true)
  assert.deepEqual(outcomes.denied, [])
  assert.deepEqual(outcomes.errors, [])
  for (const name of outcomes.value.captures) assert((await stat(join(evidence, name))).size > 0)
  assert.deepEqual(outcomes.value.revisions, { a, b, c, d })
  console.log(`History comparison smoke completed; evidence: ${evidence}`)
} finally {
  clearTimeout(timeout)
  if (child) {
    if (process.platform !== 'win32') {
      try {
        process.kill(-child.pid, 'SIGTERM')
      } catch {}
    } else if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
    if (child.exitCode === null && child.signalCode === null) {
      const stopped = await Promise.race([
        state.closed.then(
          () => true,
          () => true,
        ),
        new Promise((resolve) => setTimeout(() => resolve(false), 5000)),
      ])
      if (!stopped) {
        if (process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL')
        else child.kill('SIGKILL')
      }
      await state.closed.catch(() => {})
    }
    if (process.platform !== 'win32') {
      try {
        process.kill(-child.pid, 'SIGKILL')
      } catch {}
      const deadline = Date.now() + 2000
      while (Date.now() < deadline) {
        try {
          process.kill(-child.pid, 0)
          await new Promise((resolve) => setTimeout(resolve, 50))
        } catch {
          break
        }
      }
      try {
        process.kill(-child.pid, 0)
        receipt.processGroupReaped = false
      } catch {
        receipt.processGroupReaped = true
      }
    } else {
      receipt.processGroupReaped = child.exitCode !== null || child.signalCode !== null
    }
  } else receipt.processGroupReaped = true
  await writeFile(join(evidence, 'electron-smoke.log'), log)
  await rm(root, { recursive: true, force: true })
  receipt.runtimeRemoved = !(await lstat(root).then(
    () => true,
    () => false,
  ))
  receipt.openHandlesAbsent =
    receipt.processGroupReaped && (!child || child.exitCode !== null || child.signalCode !== null)
  await writeFile(join(evidence, 'cleanup-receipt.json'), JSON.stringify(receipt, null, 2))
  if (!receipt.processGroupReaped || !receipt.runtimeRemoved || !receipt.openHandlesAbsent)
    throw new Error('Owned runtime cleanup could not be verified; see cleanup-receipt.json')
}
