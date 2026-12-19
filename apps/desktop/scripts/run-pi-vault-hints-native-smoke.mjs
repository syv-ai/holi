import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  createPiVaultSmokeLifecycle,
  verifyPiVaultSmokeDrainage,
} from './pi-vault-hints-native-smoke-lifecycle.mjs'
import {
  verifyPiProvenance,
  reviewedPiRelease,
  sourceEvidence,
} from '../../../scripts/pi-native-tui-provenance.mjs'
import { createCdpClient } from './native-smoke-cdp.mjs'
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
const root = realpathSync(mkdtempSync(join(tmpdir(), 'holi-1366-native-')))
const lifecycle = createPiVaultSmokeLifecycle({ root })
const workerEnvironment = {
  PATH: process.env.PATH,
  HOME: join(root, 'home'),
  TMPDIR: root,
  LANG: 'en_US.UTF-8',
}
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
let child, socket, client, page, exit, failure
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
const startedAt = process.hrtime.bigint()
let api
try {
  await recordInventory()
  lifecycle.check()
  const builder = lifecycle.start(
    process.execPath,
    [
      fileURLToPath(new URL('./pi-vault-hints-native-smoke-build.mjs', import.meta.url)),
      desktop,
      root,
    ],
    { stdio: 'inherit', detached: true, env: workerEnvironment },
  )
  inventory.buildPid = builder.pid
  inventory.buildGroup = builder.pid
  await recordInventory()
  const built = await lifecycle.run(() => lifecycle.wait(builder, 120000))
  assert.equal(built?.code, 0, 'native fixture build failed or timed out')
  lifecycle.check()
  child = lifecycle.start(
    createRequire(import.meta.url)('electron'),
    [root, '--remote-debugging-port=0'],
    {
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
    },
  )
  inventory.electronPid = child.pid
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', (bytes) => {
      log += bytes
      process.stdout.write(bytes)
      for (const match of log.matchAll(/listening on 127\.0\.0\.1:(\d+)/g))
        listenerPorts.add(Number(match[1]))
    })
  await recordInventory()
  let endpoint
  for (let n = 0; n < 150 && !endpoint; n++) {
    endpoint = log.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/[^\s]+)/)?.[1]
    if (!endpoint) await lifecycle.run(() => delay(100))
  }
  assert(endpoint, 'isolated Electron debugging endpoint missing')
  listenerPorts.add(Number(new URL(endpoint).port))
  inventory.cdpEndpoint = endpoint
  await recordInventory()
  lifecycle.check()
  socket = new WebSocket(endpoint)
  await lifecycle.run(
    () =>
      new Promise((resolve, reject) => {
        socket.addEventListener('open', resolve, { once: true })
        socket.addEventListener('error', reject, { once: true })
      }),
  )
  client = createCdpClient(socket, { timeoutMs: 15000 })
  const { targetInfos } = await lifecycle.run(() => client.call('Target.getTargets'))
  const target = targetInfos.find((item) => item.type === 'page')
  assert(target, 'native renderer missing')
  page = await lifecycle.run(() => client.attach(target.targetId))
  const evaluate = (expression) => lifecycle.run(() => page.evaluate(expression))
  api = (path, input) =>
    lifecycle.run(() =>
      page.evaluate(
        'window.holi.trpc(' +
          JSON.stringify({ path, input }) +
          ').then(r=>{if(!r.ok)throw Error(r.message);return r.data})',
      ),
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
      await lifecycle.run(() => delay(100))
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
    await lifecycle.run(() =>
      page.call('Input.dispatchKeyEvent', {
        type: 'keyDown',
        ...fields,
        ...(key.length === 1 && !modifiers ? { text: key } : {}),
      }),
    )
    await lifecycle.run(() => page.call('Input.dispatchKeyEvent', { type: 'keyUp', ...fields }))
  }
  const snapshot = async (name) => {
    const image = Buffer.from(await api('fixture.capture'), 'base64')
    assert(image.length > 100, 'empty native capture')
    frames.push({ image, timestamp: Number(process.hrtime.bigint() - startedAt) / 1e9 })
    await writeFile(join(evidence, name + '.png'), image)
  }
  await lifecycle.run(() => page.call('Page.enable'))
  await lifecycle.run(() => page.call('Runtime.enable'))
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
  if (client && page && !exit)
    await Promise.race([
      page.evaluate(
        "window.holi.trpc({path:'fixture.quit'}).then(r=>{if(!r.ok)throw Error(r.message)})",
      ),
      delay(1500).then(() => {
        throw Error('Native quit acknowledgement timed out')
      }),
    ]).catch((error) => {
      failure ??= error
      outcome = 'unverified'
    })
  if (child) {
    try {
      exit = await lifecycle.stop(child)
      if (exit.forced) throw Error('Electron required forced shutdown')
    } catch (error) {
      failure ??= error
      outcome = 'unverified'
    }
  }
  client?.close()
  socket?.close()
  let native, video, cleanup
  try {
    await lifecycle.finish({
      verify: async () => {
        if (child)
          cleanup = await verifyPiVaultSmokeDrainage({
            root,
            evidence,
            electronPid: child.pid,
            exit,
            listenerPorts,
            navigation,
          })
        else cleanup = { rootRemoved: false }
      },
      admit: async () => {
        if (!child) throw failure ?? Error('Electron was not launched')
        native = JSON.parse(await readFile(join(evidence, 'native-proof.json'), 'utf8'))
        assert(native.contexts.length > 0, 'retained Pi context evidence missing')
        assert(
          native.contexts.every((context) => context.snapshot.native.length > 0),
          'retained Pi process evidence missing',
        )
        assert.equal(native.errors.length, 0)
        assert(
          listenerPorts.size >= native.contexts.length + 2,
          'owned listener inventory incomplete',
        )
        assert.equal(exit?.code, 0)
        assert(!native.error, native.error)
        assert.equal(native.native.visible, false)
        assert.equal(native.native.focused, false)
        assert.deepEqual(native.native.events, [])
        assert(frames.length, 'required native capture missing')
        if (!mode) {
          await writeFile(join(root, 'recording.json'), JSON.stringify(frames))
          const encoder = lifecycle.start(
            process.execPath,
            [
              fileURLToPath(new URL('./pi-vault-hints-native-smoke-build.mjs', import.meta.url)),
              desktop,
              root,
              '--record',
              evidence,
            ],
            { stdio: 'inherit', detached: true, env: workerEnvironment },
          )
          inventory.encoderPid = encoder.pid
          inventory.encoderGroup = encoder.pid
          await recordInventory()
          const encoded = await lifecycle.run(() => lifecycle.wait(encoder, 45000))
          assert.equal(encoded?.code, 0, 'native recording failed or timed out')
          lifecycle.check()
          video = {
            file: 'interaction.webm',
            sha256: createHash('sha256')
              .update(await readFile(join(evidence, 'interaction.webm')))
              .digest('hex'),
          }
        }
      },
    })
    cleanup.rootRemoved = true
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
  if (cleanup)
    cleanup.rootRemoved = await realpath(root).then(
      () => false,
      (error) => error.code === 'ENOENT',
    )
  await writeFile(join(evidence, 'electron.log'), log)
  await recordInventory()
  if (lifecycle.signal) {
    failure ??= Error('Native acceptance interrupted by ' + lifecycle.signal)
    outcome = 'cancelled'
    process.exitCode = lifecycle.signal === 'SIGINT' ? 130 : 143
  }
  writeFileSync(
    join(evidence, 'result.json'),
    JSON.stringify(
      {
        outcome,
        signal: lifecycle.signal,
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
if (lifecycle.signal) process.exitCode = lifecycle.signal === 'SIGINT' ? 130 : 143
lifecycle.dispose()
console.log(JSON.stringify({ outcome, evidence, cases: cases.length }))
if (!['pass', 'cancelled'].includes(outcome)) process.exitCode = 1
