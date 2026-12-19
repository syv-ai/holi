import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createConnection } from 'node:net'
import { build } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { externalizeDepsPlugin } from 'electron-vite'
import {
  verifyPiProvenance,
  reviewedPiRelease,
  sourceEvidence,
} from '../../../scripts/pi-native-tui-provenance.mjs'
import { createCdpClient } from './native-smoke-cdp.mjs'
import { finalizeScreencast } from './native-smoke-recording.mjs'
import {
  runPiVaultNavigation,
  validatePiVaultNavigationReceipts,
} from './pi-vault-hints-native-smoke-navigation.mjs'

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const repository = resolve(desktop, '../..')
const [bin, expectedVersion, destination, ...modes] = process.argv.slice(2)
const mode = modes.includes('--cancel-when-native-ready')
assert(
  bin &&
    expectedVersion &&
    destination &&
    modes.every((mode) => ['--cancel-when-native-ready', '--vault-navigation-only'].includes(mode)),
  'usage: node run-pi-vault-hints-native-smoke.mjs BIN VERSION EVIDENCE [--cancel-when-native-ready]',
)
const provenance = await verifyPiProvenance({ bin, expectedVersion })
assert.equal(expectedVersion, reviewedPiRelease.supportedVersion)
assert.equal(provenance.packageDigest, reviewedPiRelease.reviewedBundleDigest)
const nativeSource = sourceEvidence(provenance.packageDirectory)
const git = (...args) => execFileSync('git', args, { cwd: repository, encoding: 'utf8' }).trim()
const source = { commit: git('rev-parse', 'HEAD'), dirty: Boolean(git('status', '--porcelain')) }
assert(!source.dirty, 'native acceptance requires committed source')
await mkdir(destination, { recursive: true })
const evidence = await realpath(destination)
assert(relative(repository, evidence).startsWith('..'), 'evidence must be outside repository')
assert.deepEqual(
  await (await import('node:fs/promises')).readdir(evidence),
  [],
  'evidence directory must be empty',
)
const root = await realpath(await mkdtemp(join(tmpdir(), 'holi-1366-native-')))
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
let child, exited, socket, client, page, exit, failure
let outcome = 'unverified'
let log = ''
const cases = [],
  frames = []
let navigation, lastProof
const listenerPorts = new Set()
const inventory = {
  root,
  evidence,
  worktree: repository,
  electronPid: null,
  listenerPorts: [],
  nativePids: [],
}
const recordInventory = async () => {
  inventory.listenerPorts = [...listenerPorts]
  await writeFile(join(evidence, 'runtime-inventory.json'), JSON.stringify(inventory, null, 2))
  const manifest = process.env.HOLI_NATIVE_OWNERSHIP
  if (manifest) {
    const ownership = JSON.parse(await readFile(manifest, 'utf8'))
    ownership.runtime ??= []
    const index = ownership.runtime.findIndex((entry) => entry.evidence === evidence)
    if (index >= 0) ownership.runtime[index] = inventory
    else ownership.runtime.push(inventory)
    await writeFile(manifest, JSON.stringify(ownership, null, 2) + '\n')
  }
}
await recordInventory()
const startedAt = process.hrtime.bigint()
let api
try {
  const rendererBuild = await build({
    configFile: false,
    root: desktop,
    base: './',
    resolve: { alias: { '@': join(desktop, 'src/renderer/src') } },
    plugins: [react(), tailwindcss()],
    build: {
      target: 'chrome140',
      outDir: join(root, 'renderer'),
      rollupOptions: { input: join(desktop, 'scripts/pi-vault-hints-native-smoke.tsx') },
    },
  })
  const output = [rendererBuild].flat().flatMap((result) => result.output)
  const entry = output.find((item) => item.type === 'chunk' && item.isEntry)
  assert(entry)
  const styles = output
    .filter((item) => item.fileName.endsWith('.css'))
    .map((item) => '<link rel="stylesheet" href="./' + item.fileName + '">')
    .join('')
  await writeFile(
    join(root, 'renderer/index.html'),
    "<!doctype html><html><head><meta charset=\"UTF-8\"><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'none'\"><title>Pi vault navigation acceptance</title>" +
      styles +
      '</head><body><div id="root"></div><script type="module" src="./' +
      entry.fileName +
      '"></script></body></html>',
  )
  for (const [input, name] of [
    [join(desktop, 'scripts/pi-vault-hints-native-smoke-main.ts'), 'main.cjs'],
    [join(desktop, 'src/preload/index.ts'), 'preload.cjs'],
  ]) {
    await build({
      configFile: false,
      root: desktop,
      plugins: [externalizeDepsPlugin({ exclude: ['@holi/shared'] })],
      build: {
        ssr: true,
        target: 'node24',
        outDir: root,
        emptyOutDir: false,
        rollupOptions: {
          input,
          external: ['electron'],
          output: {
            format: 'cjs',
            entryFileNames: name,
            banner:
              name === 'main.cjs'
                ? 'module.paths.unshift(' + JSON.stringify(join(desktop, 'node_modules')) + ');'
                : '',
          },
        },
      },
    })
  }
  await writeFile(
    join(root, 'package.json'),
    JSON.stringify({ name: 'holi-pi-vault-1366', main: 'main.cjs' }),
  )
  child = spawn(createRequire(import.meta.url)('electron'), [root, '--remote-debugging-port=0'], {
    env: {
      PATH: process.env.PATH,
      HOME: join(root, 'home'),
      TMPDIR: root,
      LANG: 'en_US.UTF-8',
      HOLI_1366_ROOT: root,
      HOLI_1366_EVIDENCE: evidence,
      HOLI_1366_BIN: provenance.executable,
      HOLI_1366_NODE: process.execPath,
      HOLI_1366_HELPERS: join(repository, 'scripts/pi-native-tui-fixture.mjs'),
      HOLI_1366_PTY_HELPER: join(repository, 'scripts/pi-native-tui-process.mjs'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  inventory.electronPid = child.pid
  await recordInventory()
  exited = new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', (code, signal) => resolve({ code, signal }))
  })
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', (bytes) => {
      log += bytes
      process.stdout.write(bytes)
      for (const match of log.matchAll(/listening on 127\.0\.0\.1:(\d+)/g))
        listenerPorts.add(Number(match[1]))
    })
  let endpoint
  for (let n = 0; n < 150 && !endpoint; n++) {
    endpoint = log.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/[^\s]+)/)?.[1]
    if (!endpoint) await delay(100)
  }
  assert(endpoint, 'isolated Electron debugging endpoint missing')
  listenerPorts.add(Number(new URL(endpoint).port))
  await recordInventory()
  socket = new WebSocket(endpoint)
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true })
    socket.addEventListener('error', reject, { once: true })
  })
  client = createCdpClient(socket, { timeoutMs: 15000 })
  const { targetInfos } = await client.call('Target.getTargets')
  const target = targetInfos.find((item) => item.type === 'page')
  assert(target, 'native renderer missing')
  page = await client.attach(target.targetId)
  const evaluate = (expression) => page.evaluate(expression)
  api = (path, input) =>
    evaluate(
      'window.holi.trpc(' +
        JSON.stringify({ path, input }) +
        ').then(r=>{if(!r.ok)throw Error(r.message);return r.data})',
    )
  const proof = async () => {
    const current = await api('fixture.proof')
    lastProof = current
    for (const context of current.contexts) {
      const policy = await readFile(join(context.directory, 'policy.sb'), 'utf8')
      for (const match of policy.matchAll(/localhost:(\d+)/g)) listenerPorts.add(Number(match[1]))
    }
    inventory.nativePids = current.nativePids
    await recordInventory()
    return current
  }
  const wait = async (test, label, timeout = 20000) => {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
      const result = await test()
      if (result) return result
      await delay(100)
    }
    await writeFile(
      join(evidence, 'failure-state.json'),
      JSON.stringify(
        { label, proof: await proof(), renderer: await evaluate('window.piHintFixtureState?.()') },
        null,
        2,
      ),
    )
    throw Error('Native deadline: ' + label)
  }
  const control = (value) => evaluate('window.piHintFixture(' + JSON.stringify(value) + ')')
  const settle = () =>
    evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))')
  const key = async (key, modifiers = 0) => {
    const fields = {
      key,
      modifiers,
      code: key.length === 1 ? 'Key' + key.toUpperCase() : key,
      windowsVirtualKeyCode:
        key === 'Escape' ? 27 : key === 'Enter' ? 13 : key.toUpperCase().charCodeAt(0),
    }
    await page.call('Input.dispatchKeyEvent', {
      type: 'keyDown',
      ...fields,
      ...(key.length === 1 && !modifiers ? { text: key } : {}),
    })
    await page.call('Input.dispatchKeyEvent', { type: 'keyUp', ...fields })
  }
  const snapshot = async (name) => {
    const image = Buffer.from(await api('fixture.capture'), 'base64')
    assert(image.length > 100, 'empty native capture')
    frames.push({ image, timestamp: Number(process.hrtime.bigint() - startedAt) / 1e9 })
    await writeFile(join(evidence, name + '.png'), image)
  }
  await page.call('Page.enable')
  await page.call('Runtime.enable')
  await wait(
    async () => evaluate('typeof window.piHintFixture === "function"'),
    'navigation renderer',
  )
  const geometry = await wait(
    async () => (await proof()).geometry,
    'measured production terminal geometry',
  )
  const until = (test, label) =>
    wait(async () => {
      const current = await proof()
      return (await test(current)) && current
    }, label)
  const cancel = async () => {
    await key('Escape')
    await wait(
      async () => evaluate('!document.querySelector("[data-host-hints]")'),
      'hint cancellation',
    )
  }
  const hints = async () => {
    await evaluate('document.getElementById("host-focus").focus()')
    await settle()
    await key('f')
    return wait(
      async () =>
        evaluate(
          `document.querySelector('[data-hint-target="https://example.invalid/fixture"]')?.getAttribute('data-hint-key')`,
        ),
      'fresh displayed production URL hint',
    )
  }
  const scenarioPage = {
    evaluate: (fn, arg) => evaluate('(' + fn.toString() + ')(' + JSON.stringify(arg) + ')'),
    keyboard: {
      type: async (text) => {
        for (const character of text) await key(character)
      },
    },
    locator: (selector) => ({
      focus: () => evaluate('document.querySelector(' + JSON.stringify(selector) + ').focus()'),
      count: () => evaluate('document.querySelectorAll(' + JSON.stringify(selector) + ').length'),
      getAttribute: (name) =>
        evaluate(
          'document.querySelector(' +
            JSON.stringify(selector) +
            ')?.getAttribute(' +
            JSON.stringify(name) +
            ')',
        ),
      evaluateAll: (fn) =>
        evaluate(
          '(' +
            fn.toString() +
            ')([...document.querySelectorAll(' +
            JSON.stringify(selector) +
            ')])',
        ),
    }),
  }
  navigation = await runPiVaultNavigation({
    page: scenarioPage,
    request: api,
    proof,
    controls: control,
    until,
    hints,
    cancel,
    snapshot,
    geometry,
    cancelWhenNativeReady: mode,
  })
  const current = await proof()
  const renderer = await evaluate('window.piHintFixtureState()')
  assert(
    (mode || renderer.keyEvents.length > 0) && renderer.keyEvents.every((event) => event.trusted),
  )
  assert.equal(current.native.visible, false)
  assert.equal(current.native.focused, false)
  assert.deepEqual(current.native.events, [])
  assert(!current.error, current.error)
  await writeFile(
    join(evidence, 'renderer-proof.json'),
    JSON.stringify({ proof: current, renderer }, null, 2),
  )
  cases.push(...navigation.receipts)
  outcome = navigation.cancelled ? 'cancelled' : 'pass'
} catch (error) {
  failure = error
  outcome = 'unverified'
  console.error(error)
} finally {
  if (api)
    await api('fixture.quit').catch((error) => {
      failure ??= error
      outcome = 'unverified'
    })
  if (child) {
    exit = await Promise.race([exited, delay(8000).then(() => null)])
    if (!exit) {
      child.kill('SIGTERM')
      exit = await Promise.race([exited, delay(8000).then(() => null)])
    }
    if (!exit) {
      child.kill('SIGKILL')
      exit = await exited
      failure ??= Error('Electron required forced shutdown')
      outcome = 'unverified'
    }
  }
  client?.close()
  socket?.close()
  let native, video, cleanup
  const absent = (pid) => {
    if (!Number.isSafeInteger(pid) || Math.abs(pid) <= 1) return false
    try {
      process.kill(pid, 0)
      return false
    } catch (error) {
      return error.code === 'ESRCH'
    }
  }
  const pathAbsent = async (path) => {
    if (typeof path !== 'string' || !path.startsWith(root + '/')) return false
    return realpath(path).then(
      () => false,
      (error) => error.code === 'ENOENT',
    )
  }
  const listenerAbsent = (port) =>
    new Promise((resolve) => {
      const connection = createConnection({ host: '127.0.0.1', port })
      const finish = (absent) => {
        connection.destroy()
        resolve(absent)
      }
      connection.setTimeout(1000, () => finish(false))
      connection.once('connect', () => finish(false))
      connection.once('error', (error) => finish(error.code === 'ECONNREFUSED'))
    })
  try {
    native = JSON.parse(await readFile(join(evidence, 'native-proof.json'), 'utf8'))
    const profiles = await Promise.all(
      native.contexts.map((context) => pathAbsent(context.directory)),
    )
    const processesAbsent = (context) =>
      context.snapshot.native.length > 0 &&
      context.snapshot.native.every(
        ({ receipt }) =>
          receipt?.drained === true &&
          !receipt.failure &&
          ['supervisorPid', 'nativePid', 'anchorPid'].every((key) => absent(receipt[key])),
      )
    const groupsAbsent = (context) =>
      context.snapshot.native.length > 0 &&
      context.snapshot.native.every(({ receipt }) => absent(-receipt?.anchorPid))
    const listenersAbsent =
      listenerPorts.size >= native.contexts.length + 2 &&
      (await Promise.all([...listenerPorts].map(listenerAbsent))).every(Boolean)
    const drained =
      native.cleanup.ownersDrained &&
      native.cleanup.bridgeClosed &&
      native.errors.length === 0 &&
      native.contexts.length > 0 &&
      native.owners.every((owner) => owner.removed && owner.nativeDrained) &&
      native.contexts.every(
        (context, index) =>
          context.removed && profiles[index] && processesAbsent(context) && groupsAbsent(context),
      )
    assert(drained, 'retained Pi processes, groups or profiles not drained')
    assert(listenersAbsent, 'owned listeners not drained')
    assert.equal(exit?.code, 0)
    assert(!native.error, native.error)
    assert.equal(native.native.visible, false)
    assert.equal(native.native.focused, false)
    assert.deepEqual(native.native.events, [])
    assert(frames.length, 'required native capture missing')
    if (!mode) {
      await finalizeScreencast(frames, { root, evidence, filename: 'interaction.webm' })
      video = {
        file: 'interaction.webm',
        sha256: createHash('sha256')
          .update(await readFile(join(evidence, 'interaction.webm')))
          .digest('hex'),
      }
    }
    await rm(root, { recursive: true, force: true })
    const rootRemoved = await realpath(root).then(
      () => false,
      (error) => error.code === 'ENOENT',
    )
    cleanup = {
      electronClosed: exit.code === 0,
      bridgeClosed: native.cleanup.bridgeClosed,
      listenersAbsent,
      listenerPorts: [...listenerPorts],
      rootRemoved,
      owners: (navigation?.owners ?? []).map((owner) => {
        const context = native.contexts.find((context) => context.sessionId === owner.sessionId)
        return {
          remote: context?.remote,
          sessionId: context?.sessionId,
          terminalId: context?.terminalId,
          physicalIds: context?.physicalIds.map((physical) => ({ ...physical, receipt: null })),
          drained: Boolean(
            context?.snapshot.native.every(({ receipt }) => receipt?.drained === true),
          ),
          processesAbsent: Boolean(context && processesAbsent(context)),
          groupAbsent: Boolean(context && groupsAbsent(context)),
          profileRemoved: Boolean(context?.removed && profiles[native.contexts.indexOf(context)]),
        }
      }),
    }
    if (navigation) {
      const receipts = { ...navigation, cleanup }
      await writeFile(
        join(evidence, 'vault-navigation-receipts.json'),
        JSON.stringify(receipts, null, 2),
      )
      validatePiVaultNavigationReceipts(receipts)
    }
  } catch (error) {
    failure ??= error
    outcome = 'unverified'
  }
  await writeFile(join(evidence, 'electron.log'), log)
  await recordInventory()
  await writeFile(
    join(evidence, 'result.json'),
    JSON.stringify(
      {
        outcome,
        detail: failure?.message,
        source,
        provenance,
        nativeSource,
        cases,
        cleanup,
        video: video ?? null,
        lastPresentation: lastProof?.presentation,
      },
      null,
      2,
    ),
  )
}
console.log(JSON.stringify({ outcome, evidence, cases: cases.length }))
if (!['pass', 'cancelled'].includes(outcome)) process.exitCode = 1
