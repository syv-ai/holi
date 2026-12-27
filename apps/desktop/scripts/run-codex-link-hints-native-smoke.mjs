import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createConnection } from 'node:net'
import { stripVTControlCharacters } from 'node:util'
import { createRequire } from 'node:module'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'
import { build } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { externalizeDepsPlugin } from 'electron-vite'
import { verifyCodexTuiProvenance } from '../../../scripts/codex-tui-provenance.mjs'
import {
  validateAccountTransitionReceipts,
  validateActiveResponseInterruptionReceipts,
  validatePointerActivationReceipts,
  validateVaultNavigationReceipts,
} from './codex-link-hints-native-smoke-receipts.mjs'
import { runVaultNavigation } from './codex-link-hints-native-smoke-navigation.mjs'

import { runTranscriptScroll } from './codex-link-hints-native-smoke-scroll.mjs'
import { runNativeTyping } from './codex-link-hints-native-smoke-typing.mjs'
const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const repository = resolve(desktop, '../..')
const [installation, expectedVersion, destination, ...modes] = process.argv.slice(2)
assert(
  modes.every((mode) =>
    [
      '--active-response-interruption',
      '--vault-navigation-only',
      '--transcript-scroll',
      '--native-typing',
      '--cancel-when-native-ready',
    ].includes(mode),
  ),
  'Unsupported native acceptance mode',
)
const scrollOnly = modes.includes('--transcript-scroll')
const typingOnly = modes.includes('--native-typing')
const transcriptOnly = scrollOnly || typingOnly
assert(!transcriptOnly || modes.length === 1)
const interruptionOnly = modes.includes('--active-response-interruption')
const vaultNavigationOnly = modes.includes('--vault-navigation-only')
assert(!interruptionOnly || !vaultNavigationOnly, 'Select one localized native acceptance mode')
const cancelWhenNativeReady = modes.includes('--cancel-when-native-ready')
assert(
  !cancelWhenNativeReady || interruptionOnly || vaultNavigationOnly,
  'Native-ready cancellation requires a localized native acceptance mode',
)
assert(
  installation && expectedVersion && destination,
  'usage: node run-codex-link-hints-native-smoke.mjs INSTALLATION VERSION OUTSIDE_EVIDENCE',
)
const provenance = verifyCodexTuiProvenance(installation)
assert.equal(provenance.version, expectedVersion)
assert.equal(process.platform, 'darwin')
const source = {
  commit: spawnSync('git', ['rev-parse', 'HEAD'], {
    cwd: repository,
    encoding: 'utf8',
  }).stdout.trim(),
  dirty: spawnSync('git', ['status', '--porcelain'], {
    cwd: repository,
    encoding: 'utf8',
  }).stdout.trim(),
}
assert.equal(source.dirty, '', 'Native acceptance requires committed clean source')
await mkdir(destination, { recursive: true })
const evidence = await realpath(destination)
assert(relative(repository, evidence).startsWith('..'), 'Evidence must be outside repository')
assert.deepEqual(await readdir(evidence), [])
const root = await realpath(await mkdtemp(join(tmpdir(), 'holi-1192-native-')))
let application,
  page,
  child,
  childClosed,
  connection,
  cancelled,
  outcome = 'unverified',
  failure,
  shutdown
const captureAbort = new AbortController()
const listenerPorts = new Set()
const observedPolicies = new Set()
let navigation
const cases = [],
  logs = [],
  frames = []
const ensureActive = () => {
  if (cancelled) throw new Error('Cancelled: ' + cancelled)
}
const onSignal = (signal) => {
  cancelled ??= signal
  captureAbort.abort(new Error('Native capture cancelled: ' + signal))
  child?.kill('SIGTERM')
}
process.on('SIGINT', onSignal)
process.on('SIGTERM', onSignal)
const bounded = async (work, label) => {
  let timer
  try {
    return await Promise.race([
      work,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(label + ' deadline')), 10000)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
try {
  const visionSource = join(root, 'recognize.swift')
  await mkdir(join(root, 'swift-module-cache'))
  await writeFile(
    visionSource,
    `import Vision\nimport Foundation\nlet url = URL(fileURLWithPath: CommandLine.arguments[1])\nlet request = VNRecognizeTextRequest()\nrequest.recognitionLevel = .accurate\nrequest.usesLanguageCorrection = false\nif url.lastPathComponent.hasPrefix("scroll-") { request.regionOfInterest = CGRect(x: 0, y: 0, width: 1.0 / 3.0, height: 1) }\ntry VNImageRequestHandler(url: url).perform([request])\nlet strings = (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }\nlet data = try JSONSerialization.data(withJSONObject: strings)\nprint(String(data: data, encoding: .utf8)!)\n`.replaceAll(
      '\\n',
      '\n',
    ),
  )
  const visionBuild = spawnSync(
    '/usr/bin/swiftc',
    [
      '-module-cache-path',
      join(root, 'swift-module-cache'),
      visionSource,
      '-o',
      join(root, 'recognize'),
    ],
    { encoding: 'utf8', timeout: 120000, maxBuffer: 1024 * 1024 },
  )
  assert.equal(
    visionBuild.status,
    0,
    'Native screenshot recognizer did not compile: ' + visionBuild.stderr,
  )
  const rendererBuild = await build({
    configFile: false,
    root: desktop,
    base: './',
    resolve: { alias: { '@': join(desktop, 'src/renderer/src') } },
    plugins: [react(), tailwindcss()],
    build: {
      target: 'chrome140',
      outDir: join(root, 'renderer'),
      rollupOptions: {
        input: fileURLToPath(new URL('./codex-link-hints-native-smoke.tsx', import.meta.url)),
      },
    },
  })
  ensureActive()
  const rendererOutput = [rendererBuild].flat().flatMap((result) => result.output)
  const entry = rendererOutput.find((item) => item.type === 'chunk' && item.isEntry)
  assert(entry, 'native renderer entry missing')
  const styles = rendererOutput
    .filter((item) => item.fileName.endsWith('.css'))
    .map((item) => `<link rel="stylesheet" href="./${item.fileName}">`)
    .join('')
  await writeFile(
    join(root, 'renderer/index.html'),
    `<!doctype html><html><head><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'none'"><title>Codex link acceptance</title>${styles}</head><body><div id="root"></div><script type="module" src="./${entry.fileName}"></script></body></html>`,
  )
  for (const [input, name] of [
    [
      fileURLToPath(new URL('./codex-link-hints-native-smoke-main.ts', import.meta.url)),
      'main.cjs',
    ],
    [fileURLToPath(new URL('../src/preload/index.ts', import.meta.url)), 'preload.cjs'],
  ]) {
    ensureActive()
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
                ? `module.paths.unshift(${JSON.stringify(join(desktop, 'node_modules'))});`
                : '',
          },
        },
      },
    })
  }
  await writeFile(
    join(root, 'package.json'),
    JSON.stringify({ name: 'holi-codex-link-hints-1192', main: 'main.cjs' }),
  )

  ensureActive()
  await mkdir(join(root, 'frames'))
  child = spawn(createRequire(import.meta.url)('electron'), [root, '--remote-debugging-port=0'], {
    env: {
      PATH: process.env.PATH,
      LANG: 'en_US.UTF-8',
      HOME: join(root, 'home'),
      TMPDIR: tmpdir(),
      HOLI_1192_ROOT: root,
      HOLI_1192_EVIDENCE: evidence,
      HOLI_1192_BIN: provenance.executable,
      HOLI_1192_HELPER: join(repository, 'scripts/pi-native-tui-process.mjs'),
      HOLI_1192_NODE: process.execPath,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let endpointText = ''
  const endpoint = new Promise((resolve, reject) => {
    for (const stream of [child.stdout, child.stderr])
      stream.on('data', (chunk) => {
        endpointText += chunk
        logs.push(chunk.toString())
        const address = endpointText.match(
          /DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/[^\s]+)/,
        )?.[1]
        if (address) resolve(address)
      })
    child.once('error', reject)
    child.once('exit', () => reject(new Error('Electron exited before debugging endpoint')))
  })
  childClosed = new Promise((resolve) =>
    child.once('close', (code, signal) => {
      captureAbort.abort(new Error('Native Electron closed'))
      resolve({ code, signal })
    }),
  )
  application = {
    close: async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
      const closed = await bounded(childClosed, 'Electron closure')
      assert.equal(closed.code, 0, 'Electron fixture exited unsuccessfully')
    },
  }
  connection = await chromium.connectOverCDP(await bounded(endpoint, 'Electron startup'), {
    noDefaults: true,
  })
  const browserContext = connection.contexts()[0]
  page =
    browserContext.pages()[0] ?? (await browserContext.waitForEvent('page', { timeout: 10000 }))
  page.on('console', (message) => logs.push(message.text()))
  page.on('pageerror', (error) => logs.push(String(error)))
  const captureFrame = async () => {
    ensureActive()
    captureAbort.signal.throwIfAborted()
    let onAbort
    const aborted = new Promise((_, reject) => {
      onAbort = () => reject(captureAbort.signal.reason)
      captureAbort.signal.addEventListener('abort', onAbort, { once: true })
    })
    let encoded
    try {
      encoded = await bounded(Promise.race([request('fixture.capture'), aborted]), 'Native capture')
    } finally {
      captureAbort.signal.removeEventListener('abort', onAbort)
    }
    const bytes = Buffer.from(encoded, 'base64')
    assert(bytes.length > 100, 'Native capture was empty')
    const native = await proof()
    assert.equal(native.native.visible, false, 'Native window became visible')
    assert.equal(native.native.focused, false, 'Native window received focus')
    assert.deepEqual(native.native.events, [], 'Native window activation was observed')
    frames.push({ at: Date.now(), bytes })
    return bytes
  }
  const snapshot = async (name) => writeFile(join(evidence, name + '.png'), await captureFrame())
  const request = (path, input) =>
    page.evaluate(
      async ({ path, input }) => {
        const response = await window.holi.trpc({ path, ...(input === undefined ? {} : { input }) })
        if (!response.ok) throw new Error(response.message)
        return response.data
      },
      { path, input },
    )
  const proof = async () => {
    const current = await request('fixture.proof')
    for (const { policy } of current.containment) {
      if (observedPolicies.has(policy)) continue
      const text = await readFile(policy, 'utf8')
      for (const match of text.matchAll(/localhost:(\d+)/g)) listenerPorts.add(Number(match[1]))
      observedPolicies.add(policy)
    }
    return current
  }
  const until = async (predicate, label, timeout = 10000) => {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
      ensureActive()
      const current = await proof()
      assert(!current.error, current.error)
      if (await predicate(current)) return current
      await pause(40)
    }
    await writeFile(
      join(evidence, 'failure-state.json'),
      JSON.stringify(
        {
          label,
          proof: await proof(),
          state: await page.evaluate(() => window.codexHintFixtureState?.()),
        },
        null,
        2,
      ),
    )
    throw new Error('Native deadline: ' + label)
  }
  await page.waitForFunction(() => typeof window.codexHintFixture === 'function')
  const controls = (value) => page.evaluate((value) => window.codexHintFixture(value), value)
  const geometry = (await until((proof) => proof.geometry?.cols > 0, 'measured xterm geometry'))
    .geometry
  let activeSessionId
  const start = async (mode, { transcript = false, inline = false } = {}) => {
    const native = await request('fixture.start', { ...geometry, mode, transcript, inline })
    activeSessionId = native.sessionId
    await controls({ restart: true, path: 'surface', visible: true, native })
    await until(
      (proof) => proof.snapshot.native[0]?.fixtureConsents.length === 2,
      'approved native setup',
    )
  }
  const compact = (value) => stripVTControlCharacters(value).replace(/\s+/g, '').toLowerCase()
  const link = page.locator('[data-hint-target="https://example.invalid/fixture"]').last()
  const cancel = async () => {
    await page.keyboard.press('Escape')
    await page.locator('[data-host-hints]').waitFor({ state: 'detached' })
  }
  const hints = async (deadline = Date.now() + 10000, beforeDiscovery) => {
    await page.locator('#host-focus').focus()
    await pause(550)
    assert(Date.now() < deadline, 'Native hint discovery did not settle')
    let last = -1
    await until(async (proof) => {
      const stable = proof.offset === last
      last = proof.offset
      return stable
    }, 'native output stable')
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    )
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'host-focus')
    if (beforeDiscovery) beforeDiscovery(await proof())
    await page.keyboard.press('f')
    await link.waitFor({ state: 'visible', timeout: Math.max(1, deadline - Date.now()) })
    const key = await link.getAttribute('data-hint-key')
    const before = await proof()
    await captureFrame()
    const currentKey = await link.evaluateAll((nodes) => nodes[0]?.getAttribute('data-hint-key'))
    const after = await proof()
    if (
      currentKey !== key ||
      before.offset !== after.offset ||
      before.resizeReceipts.length !== after.resizeReceipts.length
    ) {
      assert.notEqual(
        before.offset,
        after.offset,
        'Hint discovery changed without observed native output invalidation',
      )
      if (await page.locator('[data-host-hints]').count()) await cancel()
      return hints(deadline)
    }
    const targets = await page
      .locator('[data-hint-target]')
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-hint-target')))
    assert(
      !targets.some((label) => /Allow this tool|Yes|No\.|command example/.test(label)),
      'Transcript became permission control',
    )
    return key
  }
  if (!transcriptOnly && !interruptionOnly && !vaultNavigationOnly) {
    await start('success', { inline: true })
    await until(
      (proof) => proof.snapshot.consumed.some((event) => event.admitted),
      'native completed turn',
    )
    console.log('PI_PROGRESS: contained native Codex ready')
    for (const path of ['surface', 'agents']) {
      await controls({ path })
      if (path === 'agents')
        await page.locator('[data-agents-main="session"] [data-session-terminal]').waitFor()
      for (const theme of ['light', 'dark']) {
        await controls({ theme })
        await hints()
        const before = await proof()
        const action = page.getByRole('button', { name: 'Show agent hints' })
        if (theme === 'dark') {
          const entry = page.locator('[data-hint-target="Show agent hints"]')
          const entryKey = await entry.getAttribute('data-hint-key')
          assert(entryKey)
          await page.keyboard.type(entryKey)
          await entry.waitFor({ state: 'detached' })
        } else {
          await cancel()
          await action.hover()
          await captureFrame()
          await action.click()
        }
        await link.waitFor({ state: 'visible', timeout: 5000 })
        assert.equal(
          await page.locator('[data-hint-target]').count(),
          await page.locator('[data-hint-target="https://example.invalid/fixture"]').count(),
        )
        const label = await link.getAttribute('data-hint-key')
        assert(label)
        await snapshot(path + '-' + theme)
        await page.keyboard.type(label)
        await captureFrame()
        const after = await until(
          (proof) => proof.opened.length === before.opened.length + 1,
          'original external callback',
        )
        assert.deepEqual(
          after.writes.slice(before.writes.length),
          [],
          'Hint keys leaked to native input',
        )
        cases.push({ path, theme, action: 'native-link-activation', status: 'pass' })
      }
    }
    for (const [path, theme] of [
      ['surface', 'light'],
      ['agents', 'dark'],
    ]) {
      await controls({ path, theme })
      const stale = await hints()
      const before = await until((current) => {
        const applied = current.resizeReceipts.at(-1)?.applied
        return (
          applied?.columns === current.geometry?.cols && applied?.rows === current.geometry?.rows
        )
      }, path + ' settled starting geometry')
      const nativePid = before.nativePids.at(-1)
      const settledA = before.resizeReceipts.at(-1).applied
      assert(
        Number.isInteger(nativePid) && nativePid > 1,
        'Native terminal pid missing before resize',
      )
      const receiptCount = before.resizeReceipts.length
      assert.equal(await page.evaluate(() => document.activeElement?.id), 'host-focus')
      await controls({ layout: 'compact' })
      const compact = await until((current) => {
        const receipt = current.resizeReceipts.at(-1)
        return (
          current.resizeReceipts.length > receiptCount &&
          receipt.applied.columns !== settledA.columns &&
          receipt.applied.rows !== settledA.rows &&
          receipt.requested.cols === current.geometry?.cols &&
          receipt.requested.rows === current.geometry?.rows &&
          current.offset > receipt.outputBefore
        )
      }, path + ' compact kernel resize and native redraw')
      const compactReceipt = compact.resizeReceipts.at(-1)
      assert.equal(compactReceipt.nativePid, nativePid)
      assert.equal(compactReceipt.terminalId, before.terminalId)
      assert.deepEqual(compactReceipt.applied, {
        columns: compactReceipt.requested.cols,
        rows: compactReceipt.requested.rows,
      })
      assert.equal(await page.evaluate(() => document.activeElement?.id), 'host-focus')
      await page.locator('[data-host-hints]').waitFor({ state: 'detached' })
      await snapshot(path + '-' + theme + '-compact')
      const compactCount = compact.resizeReceipts.length
      await controls({ layout: 'normal' })
      const restored = await until((current) => {
        const receipt = current.resizeReceipts.at(-1)
        return (
          current.resizeReceipts.length > compactCount &&
          receipt.applied.columns === settledA.columns &&
          receipt.applied.rows === settledA.rows &&
          receipt.requested.cols === current.geometry?.cols &&
          receipt.requested.rows === current.geometry?.rows &&
          current.offset > receipt.outputBefore
        )
      }, path + ' restored kernel geometry and native redraw')
      const restoredReceipt = restored.resizeReceipts.at(-1)
      assert.equal(restoredReceipt.nativePid, nativePid)
      assert.equal(restoredReceipt.terminalId, before.terminalId)
      assert.deepEqual(restoredReceipt.applied, settledA)
      assert.deepEqual(restoredReceipt.applied, {
        columns: restoredReceipt.requested.cols,
        rows: restoredReceipt.requested.rows,
      })
      await snapshot(path + '-' + theme + '-restored')
      assert.equal(await page.evaluate(() => document.activeElement?.id), 'host-focus')
      assert.equal(restored.nativePids.at(-1), nativePid)
      const staleInputCount = (await proof()).writes.length
      await page.keyboard.type(stale)
      assert.deepEqual((await proof()).writes.slice(staleInputCount), [], 'Stale hint key leaked')
      assert.equal(
        (await proof()).opened.length,
        before.opened.length,
        'Old hint revived after resize',
      )
      await cancel()
      const fresh = await hints()
      const prior = await proof()
      await page.keyboard.type(fresh)
      await until(
        (current) => current.opened.length === prior.opened.length + 1,
        'fresh hint callback',
      )
      assert.deepEqual((await proof()).writes.slice(prior.writes.length), [], 'Hint key leaked')
      cases.push({
        action: path + '-native-resize-and-hint-rediscovery',
        status: 'pass',
        nativePid,
        terminalId: before.terminalId,
        geometry: { normal: settledA, compact: compactReceipt, restored: restoredReceipt },
      })
    }
    await controls({ path: 'surface' })
    for (const [name, away, back] of [
      ['provider', { provider: 'claude' }, { provider: 'codex' }],
      ['owner', { owner: null }, { owner: activeSessionId }],
      ['hidden', { visible: false }, { visible: true }],
      ['disposed-view', { path: 'agents' }, { path: 'surface' }],
    ]) {
      const stale = await hints()
      const before = (await proof()).opened.length
      await controls(away)
      await controls(back)
      await page.keyboard.type(stale)
      await captureFrame()
      assert.equal((await proof()).opened.length, before, name + ' revived stale target')
      await cancel()
      cases.push({ action: name + '-a-b-a-rejected', status: 'pass' })
    }
    const accountReceipts = []
    for (const path of ['surface', 'agents']) {
      for (const theme of ['light', 'dark']) {
        await controls({ path, theme, account: 'isolated-native-fixture' })
        if (path === 'agents')
          await page.locator('[data-agents-main="session"] [data-session-terminal]').waitFor()
        const retained = await hints()
        assert(
          await page.evaluate(() => window.codexHintRemember()),
          'Could not retain actual target',
        )
        const baseline = await proof()
        const startingOpened = baseline.opened.length
        const observe = async (stage, account, writesBefore) => {
          await page.evaluate(
            () =>
              new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
          )
          const renderedAccount = await page
            .locator('[data-fixture-account]')
            .getAttribute('data-fixture-account')
          assert.equal(renderedAccount, account)
          const current = await proof()
          const currentWrites = current.writes.map(({ id, data }) => ({ id, data }))
          const baselineWrites = writesBefore.map(({ id, data }) => ({ id, data }))
          const state = await page.evaluate(() => window.codexHintFixtureState())
          assert.equal(state.account.login, account)
          assert.equal(state.sessions[0].id, activeSessionId)
          assert.equal(state.terminals[0]?.launchedFor, state.sessions[0].id)
          assert.equal(state.terminals[0].id, current.terminalId)
          assert.equal(state.sessions[0].id, current.sessionId)
          assert.equal(
            await page.locator('[data-session-terminal]').getAttribute('data-session-terminal'),
            current.terminalId,
          )
          const nativePid = current.nativePids.at(-1)
          assert(Number.isInteger(nativePid) && nativePid > 1)
          const ps = spawnSync(
            '/bin/ps',
            ['-o', 'ppid=,pgid=,lstart=,command=', '-p', String(nativePid)],
            { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } },
          )
          assert.equal(ps.status, 0)
          const match = ps.stdout
            .trim()
            .match(
              /^(\d+)\s+(\d+)\s+([A-Za-z]{3}\s+[A-Za-z]{3}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(.+)$/,
            )
          assert(match)
          const native = {
            pid: nativePid,
            ppid: Number(match[1]),
            pgid: Number(match[2]),
            start: match[3],
            command: match[4],
            alive: true,
          }
          assert.deepEqual(currentWrites, baselineWrites, 'Hint input changed Codex PTY writes')
          return {
            stage,
            account,
            renderedAccount,
            sessionId: state.sessions[0].id,
            terminalId: state.terminals[0].id,
            native,
            opened: current.opened.slice(startingOpened),
            writesBefore,
            writes: currentWrites,
          }
        }
        const inputBaseline = async () => {
          await page.evaluate(
            () =>
              new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
          )
          return (await proof()).writes.map(({ id, data }) => ({ id, data }))
        }
        const stages = [
          await observe('initial-a', 'isolated-native-fixture', await inputBaseline()),
        ]
        await snapshot('account-' + path + '-' + theme + '-initial-a')
        await controls({ account: 'other' })
        await page.locator('[data-fixture-account="other"]').waitFor()
        const beforeB = await inputBaseline()
        await page.keyboard.type(retained)
        assert.equal(
          (await proof()).opened.length,
          startingOpened,
          'retained callback opened under B',
        )
        assert.equal(
          await page.evaluate(() => window.codexHintActivateRemembered()),
          false,
          'retained callback accepted under B',
        )
        stages.push(await observe('rejected-b', 'other', beforeB))
        await snapshot('account-' + path + '-' + theme + '-rejected-b')
        await cancel()
        await controls({ account: 'isolated-native-fixture' })
        await page.locator('[data-fixture-account="isolated-native-fixture"]').waitFor()
        const beforeRestored = await inputBaseline()
        await page.keyboard.type(retained)
        assert.equal(
          (await proof()).opened.length,
          startingOpened,
          'retained callback revived on restored A',
        )
        assert.equal(
          await page.evaluate(() => window.codexHintActivateRemembered()),
          false,
          'retained callback accepted on restored A',
        )
        stages.push(await observe('rejected-restored-a', 'isolated-native-fixture', beforeRestored))
        await snapshot('account-' + path + '-' + theme + '-rejected-restored-a')
        await cancel()
        const fresh = await hints()
        const beforeFresh = await inputBaseline()
        await page.keyboard.type(fresh)
        const activated = await until(
          (current) => current.opened.length === startingOpened + 1,
          'fresh account hint activation',
        )
        assert.equal(activated.opened.at(-1), 'https://example.invalid/fixture')
        stages.push(await observe('fresh-activation', 'isolated-native-fixture', beforeFresh))
        await snapshot('account-' + path + '-' + theme + '-fresh-activation')
        accountReceipts.push({
          path,
          theme,
          action: 'account-a-b-a-fresh-activation',
          status: 'pass',
          stages,
        })
        cases.push(accountReceipts.at(-1))
        await cancel()
      }
    }
    validateAccountTransitionReceipts(accountReceipts)
    const pointerCases = []
    for (const path of ['surface', 'agents']) {
      for (const theme of ['light', 'dark']) {
        await controls({
          path,
          theme,
          account: 'isolated-native-fixture',
          remote: 'fixture/codex-links',
          provider: 'codex',
          owner: activeSessionId,
          visible: true,
        })
        if (path === 'agents')
          await page.locator('[data-agents-main="session"] [data-session-terminal]').waitFor()
        await hints()
        await cancel()
        await page.locator('.xterm-helper-textarea').focus()
        await pause(250)
        const pointerTarget = () =>
          page.evaluate(() => {
            const state = window.codexHintFixtureState()
            const target = state.targets.find(
              (item) => item.adapter && item.label === 'https://example.invalid/fixture',
            )
            if (!target) return null
            const hit = document.elementFromPoint(target.x, target.y)
            const terminal = hit?.closest('[data-session-terminal]')
            if (!terminal || !hit.closest('.xterm-screen')) return null
            const rect = terminal.getBoundingClientRect()
            return {
              x: target.x,
              y: target.y,
              token: target.token,
              bounds: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
              displayed: {
                path: document.querySelector('[data-agents-main="session"]') ? 'agents' : 'surface',
                theme: document.documentElement.dataset.theme,
                account: document
                  .querySelector('[data-fixture-account]')
                  ?.getAttribute('data-fixture-account'),
                remote: state.remote,
                provider: state.sessions[0]?.provider,
                sessionId: state.sessions[0]?.id,
                terminalId: terminal.getAttribute('data-session-terminal'),
                launchedFor: state.terminals[0]?.launchedFor,
              },
            }
          })
        const target = await pointerTarget()
        assert(target, 'Fresh terminal URL geometry missing')
        await page.mouse.move(target.x, target.y)
        await pause(250)
        const identity = async () => {
          const pid = (await proof()).nativePids.at(-1)
          assert(Number.isInteger(pid) && pid > 1)
          const result = spawnSync(
            '/bin/ps',
            ['-o', 'ppid=,pgid=,lstart=,command=', '-p', String(pid)],
            { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } },
          )
          assert.equal(result.status, 0)
          const match = result.stdout
            .trim()
            .match(
              /^(\d+)\s+(\d+)\s+([A-Za-z]{3}\s+[A-Za-z]{3}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(.+)$/,
            )
          assert(match)
          return {
            pid,
            ppid: Number(match[1]),
            pgid: Number(match[2]),
            start: match[3],
            command: match[4],
            alive: true,
          }
        }
        const nativeBefore = await identity()
        const displayed = target.displayed
        assert.equal(displayed.path, path)
        assert.equal(displayed.theme, theme)
        assert.equal(displayed.launchedFor, displayed.sessionId)
        await snapshot('pointer-' + path + '-' + theme + '-before')
        const activations = []
        for (const modifier of ['none', 'meta']) {
          const fresh = await pointerTarget()
          assert.deepEqual(fresh, target, 'Target geometry or displayed owner became stale')
          const { x, y, bounds } = fresh
          assert(
            x >= bounds.left && x < bounds.right && y >= bounds.top && y < bounds.bottom,
            'Target is outside terminal bounds',
          )
          const before = await proof()
          const beforeNative = await identity()
          const observationsBefore = await page.evaluate(() => window.codexHintObservePointer())
          if (modifier === 'meta') await page.keyboard.down('Meta')
          try {
            await page.mouse.click(x, y, { button: 'left' })
          } finally {
            if (modifier === 'meta') await page.keyboard.up('Meta')
          }
          await pause(250)
          const after = await proof()
          const observations = await page.evaluate(() => window.codexHintObservePointer())
          const afterNative = await identity()
          assert.deepEqual(
            afterNative,
            beforeNative,
            'Native process identity drifted during pointer interaction',
          )
          assert.equal(observations.length, 1, 'Expected one new terminal pointer observation')
          const interaction = observations[0]
          const afterTarget = await pointerTarget()
          assert.deepEqual(
            afterTarget,
            fresh,
            'Pointer interaction changed target or displayed owner',
          )
          activations.push({
            modifier,
            trusted: interaction?.trusted,
            button: interaction?.button,
            metaKey: interaction?.metaKey,
            ctrlKey: interaction?.ctrlKey,
            shiftKey: interaction?.shiftKey,
            altKey: interaction?.altKey,
            x: interaction?.x,
            y: interaction?.y,
            bounds,
            target: { x, y, token: fresh.token },
            terminalId: interaction?.terminalId,
            displayedBefore: fresh.displayed,
            displayedAfter: afterTarget.displayed,
            opened: after.opened.slice(before.opened.length),
            callbackCount: after.opened.length - before.opened.length,
            writesBefore: before.writes,
            writes: after.writes,
            nativeBefore: beforeNative,
            nativeAfter: afterNative,
            observationsBefore,
            observations,
          })
          assert.equal(interaction?.trusted, true)
          assert.equal(interaction?.button, 0)
          assert.equal(interaction?.metaKey, modifier === 'meta')
          assert.deepEqual(after.writes, before.writes)
          assert.deepEqual(
            activations.at(-1).opened,
            modifier === 'meta' ? ['https://example.invalid/fixture'] : [],
          )
          await snapshot('pointer-' + path + '-' + theme + '-' + modifier)
        }
        pointerCases.push({
          path,
          theme,
          action: 'terminal-pointer-activation',
          status: 'pass',
          terminalId: displayed.terminalId,
          account: displayed.account,
          remote: displayed.remote,
          provider: displayed.provider,
          sessionId: displayed.sessionId,
          native: nativeBefore,
          activations,
        })
      }
    }
    validatePointerActivationReceipts(pointerCases)
    cases.push(...pointerCases)
    await writeFile(join(evidence, 'pointer-cases.json'), JSON.stringify(pointerCases, null, 2))
    let label = await hints(),
      before = await proof()
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'host-focus')
    await request('fixture.redraw')
    await until((proof) => proof.offset > before.offset, 'real native redraw')
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'host-focus')
    await link.waitFor({ state: 'detached' })
    await page.keyboard.type(label)
    await captureFrame()
    assert.equal((await proof()).opened.length, before.opened.length)
    await cancel()
    cases.push({ action: 'native-output-invalidates', status: 'pass' })
    await page.locator('.xterm-helper-textarea').focus()
    before = await proof()
    await page.keyboard.press('f')
    await captureFrame()
    await until(
      (proof) => proof.writes.slice(before.writes.length).some(({ data }) => data === 'f'),
      'plain native f',
    )
    await page.keyboard.press('Control+c')
    await captureFrame()
    await until(
      (proof) => proof.writes.slice(before.writes.length).some(({ data }) => data === '\u0003'),
      'native interrupt',
    )
    cases.push({ action: 'native-input-passthrough', status: 'pass' })
    await writeFile(join(evidence, 'link-proof.json'), JSON.stringify(await proof(), null, 2))
    const resumeCases = []
    for (const path of ['surface', 'agents']) {
      for (const theme of ['light', 'dark']) {
        await start('success')
        const completed = await until(
          (current) => current.snapshot.consumed.some((event) => event.admitted),
          path + '-' + theme + ' completed initial turn',
        )
        const state = await request('fixture.state')
        const originalSession = state.sessions[0]
        const originalTerminal = state.terminals[0]
        assert(originalSession && originalTerminal, 'Original fixture session missing')
        await controls({ path, theme })
        const oldLabel = await hints()
        const remembered = await page.evaluate(() => window.codexHintRemember())
        assert(remembered, 'Could not retain actual native hint target')
        const beforeActivation = await proof()
        await page.keyboard.type(oldLabel)
        const activation = await until(
          (current) => current.opened.length === beforeActivation.opened.length + 1,
          'trusted native link activation',
        )
        assert.deepEqual(activation.writes.slice(beforeActivation.writes.length), [])
        assert.equal(activation.opened.at(-1), 'https://example.invalid/fixture')
        const oldHint = await hints()
        const oldTarget = await page.evaluate(() => window.codexHintRemember())
        assert(oldTarget, 'Could not retain pre-stop native hint')
        const rejectRememberedTarget = async () => {
          const before = await proof()
          assert.equal(await page.evaluate(() => window.codexHintActivateRemembered()), false)
          await page.evaluate(
            () =>
              new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
          )
          const settled = await proof()
          await captureFrame()
          const after = await proof()
          assert.deepEqual(after.opened, before.opened, 'Stale hint opened an external URL')
          assert.deepEqual(after.writes, before.writes, 'Stale hint wrote to the native PTY')
          assert.deepEqual(settled.opened, before.opened, 'Stale hint opened before frame capture')
          assert.deepEqual(settled.writes, before.writes, 'Stale hint wrote before frame capture')
        }
        await snapshot('resume-' + path + '-' + theme + '-before-stop')
        const stopResponse = await request('cap.run', {
          remote: state.remote,
          name: 'agent.stop',
          paramsJson: JSON.stringify({ id: originalSession.id }),
        })
        assert.equal(stopResponse?.ok, true, 'Native stop failed')
        const stopped = await until(
          (current) => current.snapshot.native.at(-1)?.receipt?.drained === true,
          'original native PTY stop and output settlement',
        )
        const closeReceipt = stopped.snapshot.native.at(-1)?.receipt
        assert.equal(closeReceipt?.drained, true, 'Original native PTY did not drain')
        await controls({ stop: true, native: await request('fixture.state') })
        await rejectRememberedTarget()
        if (await page.locator('[data-host-hints]').count()) await cancel()
        const originalNative = stopped.snapshot.native.at(-1)
        const originalGeneration = originalNative?.generation
        assert(
          typeof originalGeneration === 'string' && originalGeneration,
          'Original native generation missing',
        )
        const originalPid = closeReceipt?.nativePid
        assert(Number.isInteger(originalPid) && originalPid > 1)
        assert.throws(
          () => process.kill(originalPid, 0),
          (error) => error.code === 'ESRCH',
        )
        await snapshot('resume-' + path + '-' + theme + '-stopped')
        const history = await request('cap.run', {
          remote: state.remote,
          name: 'agent.history',
          paramsJson: JSON.stringify({}),
        })
        assert.equal(history.gap, null, 'Agent history could not be read')
        assert(
          history.sessions.some(
            (entry) =>
              entry.id === originalSession.id &&
              entry.conversationId === originalSession.conversationId,
          ),
          'History omitted the exact session and conversation',
        )
        const reopened = await request('cap.run', {
          remote: state.remote,
          name: 'agent.open',
          paramsJson: JSON.stringify({ attach: originalSession.id, ...geometry }),
        })
        assert.equal(reopened?.ok, true, 'Could not reopen actual history session')
        const resumedState = await request('fixture.state')
        assert.equal(resumedState.sessions[0].id, originalSession.id)
        assert.equal(resumedState.sessions[0].conversationId, originalSession.conversationId)
        assert.notEqual(resumedState.terminals[0].id, originalTerminal.id)
        await controls({ native: resumedState })
        await page.locator('.xterm-helper-textarea').waitFor({ state: 'visible' })
        const resumed = await until(
          (current) =>
            current.snapshot.native?.at(-1)?.generation !== originalGeneration &&
            current.snapshot.native?.at(-1)?.session === originalSession.id &&
            current.output.includes('https://example.invalid/fixture'),
          'resumed native history painted by its replacement terminal',
        )
        assert.notEqual(resumed.nativePids.at(-1), originalPid, 'Resume reused the native process')
        await rejectRememberedTarget()
        const resumedTerminal = resumedState.terminals[0]
        assert(resumedTerminal)
        await snapshot('resume-' + path + '-' + theme + '-resumed')
        await rejectRememberedTarget()
        const followup = 'Continue the fixture conversation with a brief acknowledgement.'
        await page.locator('.xterm-helper-textarea').focus()
        const writesBefore = (await proof()).writes.length
        await page.keyboard.type(followup, { delay: 25 })
        await pause(150)
        await page.keyboard.press('Enter')
        const messageText = (message) =>
          typeof message.content === 'string'
            ? message.content
            : Array.isArray(message.content)
              ? message.content
                  .map((part) => part.text ?? '')
                  .filter((text) => typeof text === 'string')
                  .join('')
              : ''
        const currentRequest = (current) =>
          current.modelRequests.findLast(
            ({ modelRequest }) =>
              Array.isArray(modelRequest.input) &&
              modelRequest.input.some(
                (item) => item.role === 'user' && messageText(item) === followup,
              ),
          )
        const continued = await until((current) => {
          const request = currentRequest(current)?.modelRequest
          if (!request || !Array.isArray(request.input)) return false
          const messages = request.input
          const priorPrompt = messages.findIndex(
            (item) =>
              item.role === 'user' &&
              messageText(item) === 'Reply with a short fixture acknowledgement.',
          )
          const priorResponse = messages.findIndex(
            (item) =>
              item.role === 'assistant' &&
              messageText(item).includes('https://example.invalid/fixture'),
          )
          const followupIndex = messages.findIndex(
            (item) => item.role === 'user' && messageText(item) === followup,
          )
          return (
            priorPrompt >= 0 &&
            priorResponse > priorPrompt &&
            followupIndex > priorResponse &&
            current.snapshot.lifecycleAdmitted.some(
              (entry) =>
                entry.admitted &&
                entry.id === originalSession.id &&
                entry.generation === current.snapshot.native.at(-1).generation &&
                entry.conversationId === originalSession.conversationId,
            ) &&
            current.snapshot.consumed.some(
              (event) =>
                event.admitted &&
                event.id === originalSession.id &&
                event.generation === current.snapshot.native.at(-1).generation,
            )
          )
        }, 'real resumed request has ordered user, assistant, and follow-up turns')
        const resumedRequest = currentRequest(continued)?.modelRequest
        const newGeneration = resumed.snapshot.native.at(-1).generation
        assert(
          continued.snapshot.lifecycleAdmitted.some(
            (entry) =>
              entry.generation === newGeneration &&
              entry.conversationId === originalSession.conversationId &&
              entry.admitted,
          ),
          'Follow-up was not admitted by the resumed conversation generation',
        )
        assert(
          continued.snapshot.consumed.some(
            (event) =>
              event.admitted &&
              event.kind === 'turn' &&
              event.id === originalSession.id &&
              event.generation === newGeneration,
          ),
          'Resumed turn did not complete',
        )
        assert.deepEqual(
          continued.writes
            .slice(writesBefore)
            .map(({ data }) => data)
            .join(''),
          followup + '\r',
        )
        await page.locator('#host-focus').focus()
        await rejectRememberedTarget()
        const freshLabel = await hints()
        await rejectRememberedTarget()
        const beforeFresh = await proof()
        await page.keyboard.type(freshLabel)
        const freshActivation = await until(
          (current) => current.opened.length === beforeFresh.opened.length + 1,
          'fresh resumed link',
        )
        assert.equal(freshActivation.opened.at(-1), 'https://example.invalid/fixture')
        assert.deepEqual(freshActivation.writes.slice(beforeFresh.writes.length), [])
        const activationBaseline = await proof()
        assert.equal(activationBaseline.opened.length, beforeFresh.opened.length + 1)
        assert.deepEqual(activationBaseline.writes, beforeFresh.writes)
        const targetKeys = await page.evaluate(
          () => window.codexHintFixtureState?.().keyEvents ?? [],
        )
        assert(
          targetKeys.every((event) => event.trusted),
          'Synthetic hint keyboard event observed',
        )
        await snapshot('resume-' + path + '-' + theme + '-fresh-activation')
        const resumedSession = resumedState.sessions[0]
        await request('cap.run', {
          remote: state.remote,
          name: 'agent.stop',
          paramsJson: JSON.stringify({ id: resumedSession.id }),
        })
        const finalProof = await proof()
        const finalReceipt = finalProof.snapshot.native.at(-1)?.receipt
        assert.equal(finalReceipt?.drained, true, 'Resumed native PTY did not drain')
        assert.notEqual(finalReceipt.nativePid, originalPid)
        assert.notEqual(resumedTerminal.id, originalTerminal.id)
        assert.throws(
          () => process.kill(finalReceipt.nativePid, 0),
          (error) => error.code === 'ESRCH',
        )
        resumeCases.push({
          action: 'real-history-resume-and-stale-hint-rejection',
          path,
          theme,
          status: 'pass',
          sessionId: originalSession.id,
          conversationId: originalSession.conversationId,
          oldTerminalId: originalTerminal.id,
          resumedTerminalId: resumedTerminal.id,
          oldGeneration: originalGeneration,
          oldPid: originalPid,
          resumedGeneration: newGeneration,
          resumedPid: finalReceipt.nativePid,
          oldHint,
          freshLabel,
          continuationRequest: resumedRequest,
          admissions: continued.snapshot.lifecycleAdmitted,
          closeReceipt,
          finalReceipt,
        })
        cases.push(resumeCases.at(-1))
      }
    }
    await writeFile(join(evidence, 'resume-cases.json'), JSON.stringify(resumeCases, null, 2))
    await start('approval')
    await until(
      (proof) =>
        compact(proof.output).includes('wouldyouliketo') &&
        compact(proof.output).includes('holi-528-fixture'),
      'genuine native approval',
    )
    await page.locator('#host-focus').focus()
    before = await proof()
    await page.keyboard.press('f')
    await captureFrame()
    const approvalTargets = await page
      .locator('[data-hint-target]')
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-hint-target')))
    assert(!approvalTargets.some((label) => /Yes|proceed|printf|cancel/.test(label)))
    assert.deepEqual((await proof()).writes.slice(before.writes.length), [])
    await snapshot('native-approval')
    await cancel()
    await page.locator('.xterm-helper-textarea').focus()
    await page.keyboard.press('Escape')
    await captureFrame()
    await until(
      (proof) => compact(proof.output).includes('youcanceledtherequest'),
      'native approval cancellation',
    )
    await snapshot('native-cancelled')
    cases.push({ action: 'native-approval-cancelled-not-hinted', status: 'pass' })
  }
  const normalizedText = (text) => text.toLowerCase().replace(/[\s\p{P}]/gu, '')
  const recognize = (name) => {
    const result = spawnSync(join(root, 'recognize'), [join(evidence, name + '.png')], {
      encoding: 'utf8',
      timeout: 15000,
      maxBuffer: 1024 * 1024,
    })
    assert.equal(result.status, 0, 'Native screenshot recognition failed')
    return JSON.parse(result.stdout)
  }
  const painted = async (name, marker) =>
    until(async (current) => {
      if (
        !normalizedText(stripVTControlCharacters(current.output)).includes(normalizedText(marker))
      )
        return false
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      )
      await snapshot(name)
      return normalizedText(recognize(name).join(' ')).includes(normalizedText(marker))
    }, 'painted ' + marker)
  const requestLineage = (current) =>
    current.modelRequests.map(({ modelRequest }, index) => {
      const metadata = JSON.parse(modelRequest.client_metadata['x-codex-turn-metadata'])
      assert(
        ['user', 'thread_title'].includes(metadata.thread_source),
        'Unexpected native request source',
      )
      return { index: index + 1, source: metadata.thread_source, threadId: metadata.thread_id }
    })
  const turnResponses = (current) => {
    const requests = requestLineage(current)
    return current.modelResponses.filter(
      (response) => requests[response.requestIndex - 1].source === 'user',
    )
  }
  const observeStage = async (current, streamIndex, image, caller, theme) => {
    const renderer = await page.evaluate(() => window.codexHintFixtureState())
    assert.equal(renderer.path, caller)
    assert.equal(renderer.theme, theme)
    const displayed = await page
      .locator('[data-session-terminal]')
      .getAttribute('data-session-terminal')
    const session = renderer.sessions.find((item) => item.id === current.sessionId)
    const terminal = renderer.terminals.find((item) => item.id === displayed)
    assert.equal(displayed, current.terminalId)
    assert.equal(terminal?.launchedFor, session?.id)
    assert.equal(session?.provider, 'codex')
    assert.equal(renderer.account.login, 'isolated-native-fixture')
    assert.equal(renderer.remote, current.remote)
    const producer = current.snapshot.native.at(-1)
    assert(producer && !producer.failure && !producer.receipt)
    assert.equal(producer.session, session.id)
    const pid = current.nativePids.at(-1)
    const result = spawnSync('/bin/ps', ['-o', 'ppid=,pgid=,lstart=,command=', '-p', String(pid)], {
      encoding: 'utf8',
      env: { ...process.env, LC_ALL: 'C' },
    })
    assert.equal(result.status, 0)
    const stat = result.stdout
      .trim()
      .match(
        /^(\d+)\s+(\d+)\s+([A-Za-z]{3}\s+[A-Za-z]{3}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(.+)$/,
      )
    assert(stat, 'Native process identity unavailable')
    const response = turnResponses(current)[streamIndex]
    const requests = requestLineage(current)
    assert(response, 'Native response observation unavailable')
    return {
      owner: {
        account: renderer.account.login,
        remote: renderer.remote,
        provider: session.provider,
        sessionId: session.id,
        terminalId: terminal.id,
      },
      native: {
        pid,
        ppid: Number(stat[1]),
        pgid: Number(stat[2]),
        start: stat[3],
        command: stat[4],
        alive: true,
      },
      launch: { pid, contextIndex: current.owners.length - 1, argv: producer.argv },
      launchCount: current.nativePids.length,
      stream: {
        ordinal: streamIndex + 1,
        requestIndex: response.requestIndex,
        threadId: requests[response.requestIndex - 1].threadId,
        started: true,
        closed: response.state !== 'held',
        completed: response.completionSent,
      },
      requestCount: current.modelRequests.length,
      turnRequestCount: turnResponses(current).length,
      requests,
      opened: current.opened,
      writes: current.writes,
      recognized: recognize(image),
    }
  }
  if (!interruptionOnly && !vaultNavigationOnly) {
    const scenarios = typingOnly
      ? [runNativeTyping]
      : scrollOnly
        ? [runTranscriptScroll]
        : [runTranscriptScroll, runNativeTyping]
    for (const run of scenarios) {
      await start('success', { transcript: true })
      await until(
        (current) => current.snapshot.consumed.some((event) => event.admitted),
        'completed native transcript',
      )
      cases.push(
        ...(await run({
          page,
          controls,
          proof,
          until,
          hints,
          cancel,
          snapshot,
          observeStage,
        })),
      )
    }
  }
  const interruptionReceipts = []
  interruptionScenarios: for (const path of transcriptOnly || vaultNavigationOnly
    ? []
    : ['surface', 'agents']) {
    for (const theme of ['light', 'dark']) {
      await start('held')
      await controls({ path, theme, account: 'isolated-native-fixture' })
      if (path === 'agents')
        await page.locator('[data-agents-main="session"] [data-session-terminal]').waitFor()
      const name = path + '-' + theme
      await painted(name + '-held', 'Held-open synthetic response.')
      if (cancelWhenNativeReady) {
        await application.close()
        application = undefined
        shutdown = true
        outcome = 'cancelled'
        break interruptionScenarios
      }
      assert.equal(await page.locator('[data-host-hints]').count(), 0)
      await page.locator('.xterm-helper-textarea').focus()
      await page.keyboard.press('Shift')
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      )
      await until(
        (current) => current.writes.at(-1)?.data === '\u001b[I',
        'terminal focus report settled',
      )
      const held = await proof()
      assert.equal(turnResponses(held)[0].state, 'held')
      const heldStage = await observeStage(held, 0, name + '-held', path, theme)
      const eventCount = await page.evaluate(() => window.codexHintFixtureState().keyEvents.length)
      await page.keyboard.press('Escape')
      const events = await page.evaluate(
        (count) => window.codexHintFixtureState().keyEvents.slice(count),
        eventCount,
      )
      await until(
        (current) => turnResponses(current)[0]?.state === 'cancelled',
        'native in-flight cancellation',
      )
      const interrupted = await painted(name + '-interrupted', 'Conversation interrupted')
      const interruptedStage = await observeStage(
        interrupted,
        0,
        name + '-interrupted',
        path,
        theme,
      )
      const prompt = 'Recovery ' + name
      await page.keyboard.insertText(prompt)
      await painted(name + '-recovery-input', prompt)
      await page.keyboard.press('Enter')
      await until(
        (current) => turnResponses(current)[1]?.state === 'completed',
        'native recovery response',
      )
      await painted(name + '-recovered', 'Allow this tool? Yes No. command example')
      const recovered = await proof()
      const content = recovered.modelRequests[
        turnResponses(recovered)[1].requestIndex - 1
      ]?.modelRequest.input
        ?.filter((item) => item.role === 'user')
        .at(-1)?.content
      const receivedPrompt =
        typeof content === 'string'
          ? content
          : Array.isArray(content)
            ? content
                .filter((part) => part.type === 'input_text')
                .map((part) => part.text)
                .join('')
            : ''
      assert.equal(receivedPrompt, prompt)
      const recoveryStage = await observeStage(recovered, 1, name + '-recovered', path, theme)
      interruptionReceipts.push({
        path,
        theme,
        held: heldStage,
        interrupted: interruptedStage,
        recovery: { ...recoveryStage, prompt, receivedPrompt },
        escape: events.find((event) => event.key === 'Escape'),
      })
      console.log('PI_PROGRESS: native Codex interruption recovered ' + name)
    }
  }
  if (!transcriptOnly && !cancelWhenNativeReady && !vaultNavigationOnly) {
    validateActiveResponseInterruptionReceipts(interruptionReceipts)
    await writeFile(
      join(evidence, 'active-response-interruption-receipts.json'),
      JSON.stringify(interruptionReceipts, null, 2),
    )
    cases.push(
      ...interruptionReceipts.map((receipt) => ({
        path: receipt.path,
        theme: receipt.theme,
        action: 'active-response-interruption-and-recovery',
        status: 'pass',
      })),
    )
  }
  if (!transcriptOnly && !interruptionOnly) {
    navigation = await runVaultNavigation({
      page,
      request,
      proof,
      controls,
      until,
      hints,
      cancel,
      snapshot,
      geometry,
      cancelWhenNativeReady,
    })
    if (navigation.cancelled) {
      await application.close()
      application = undefined
      shutdown = true
      outcome = 'cancelled'
    } else {
      cases.push(...navigation.receipts)
    }
  }
  if (application) {
    await request('fixture.quit')
    await application.close()
    application = undefined
    shutdown = true
  }
  if (outcome !== 'cancelled') outcome = 'pass'
} catch (error) {
  captureAbort.abort(error)
  failure = String(error)
  console.error(error)
  if (frames.length) await writeFile(join(evidence, 'failure.png'), frames.at(-1).bytes)
} finally {
  captureAbort.abort(new Error('Native acceptance closing'))
  if (application) {
    try {
      if (page && !page.isClosed())
        await bounded(
          page.evaluate(() => window.holi.trpc({ path: 'fixture.quit' })),
          'Native quit',
        )
    } catch (error) {
      failure = [failure, 'Native quit: ' + error].filter(Boolean).join('; ')
    }
    try {
      await application.close()
      shutdown = true
    } catch (error) {
      failure = [failure, 'Electron close: ' + error].filter(Boolean).join('; ')
    }
  }
  if (child && child.exitCode === null && child.signalCode === null) {
    child.kill('SIGKILL')
    try {
      await bounded(childClosed, 'Electron forced closure')
      shutdown = true
    } catch (error) {
      failure = [failure, 'Electron forced closure: ' + error].filter(Boolean).join('; ')
      shutdown = false
    }
  }
  await connection?.close().catch(() => {})
  try {
    if (frames.length) {
      const lines = ['ffconcat version 1.0']
      for (let n = 0; n < frames.length; n++) {
        const file = join(root, 'frames', n + '.png')
        await writeFile(file, frames[n].bytes)
        lines.push(
          "file '" + file + "'",
          'duration ' +
            Math.max(0.04, ((frames[n + 1]?.at ?? frames[n].at + 500) - frames[n].at) / 1000),
        )
      }
      lines.push("file '" + join(root, 'frames', frames.length - 1 + '.png') + "'")
      await writeFile(join(root, 'frames.ffconcat'), lines.join('\n'))
      const encoded = spawnSync(
        'ffmpeg',
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-f',
          'concat',
          '-safe',
          '0',
          '-i',
          join(root, 'frames.ffconcat'),
          '-vf',
          'fps=12,format=yuv420p',
          '-movflags',
          '+faststart',
          join(evidence, 'interaction.mp4'),
        ],
        { encoding: 'utf8', timeout: 60000 },
      )
      if (
        encoded.status !== 0 ||
        !(await readFile(join(evidence, 'interaction.mp4'))
          .then((bytes) => bytes.length > 1000)
          .catch(() => false))
      ) {
        failure = [
          failure,
          'Interaction encoding failed: ' + (encoded.stderr || encoded.error || 'empty video'),
        ]
          .filter(Boolean)
          .join('; ')
        outcome = 'unverified'
      }
    } else {
      failure ??= 'Required interaction video has no captured frames'
      outcome = 'unverified'
    }
    if (outcome === 'pass' && !frames.length) {
      failure = 'Required interaction video missing'
      outcome = 'unverified'
    }
  } catch (error) {
    failure = [failure, 'Interaction recording failed: ' + error].filter(Boolean).join('; ')
    outcome = 'unverified'
  }
  let native
  try {
    native = JSON.parse(await readFile(join(evidence, 'native-proof.json'), 'utf8'))
  } catch {}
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
    try {
      await realpath(path)
      return false
    } catch (error) {
      return error.code === 'ENOENT'
    }
  }
  const listenerAbsent = (port) =>
    new Promise((resolve) => {
      const socket = createConnection({ host: '127.0.0.1', port })
      const finish = (absent) => {
        socket.destroy()
        resolve(absent)
      }
      socket.setTimeout(1000, () => finish(false))
      socket.once('connect', () => finish(false))
      socket.once('error', (error) => finish(error.code === 'ECONNREFUSED'))
    })
  const processesAbsent = (context) =>
    context.native.length > 0 &&
    context.native.every(
      ({ receipt }) =>
        receipt?.drained === true &&
        !receipt.failure &&
        ['supervisorPid', 'nativePid', 'anchorPid'].every((key) => absent(receipt[key])),
    )
  const groupsAbsent = (context) =>
    context.native.length > 0 && context.native.every(({ receipt }) => absent(-receipt?.anchorPid))
  const profilesRemoved = native
    ? await Promise.all(native.contexts.map((context) => pathAbsent(context.directory)))
    : []
  const listenersAbsent =
    !child ||
    (listenerPorts.size > 0 &&
      (await Promise.all([...listenerPorts].map(listenerAbsent))).every(Boolean))
  const drained =
    !child ||
    Boolean(
      native?.cleanup.ownersDrained &&
      native?.cleanup.bridgeClosed &&
      native?.errors.length === 0 &&
      native.contexts.length > 0 &&
      native.owners.every((owner) => owner.removed && owner.nativeDrained) &&
      native.contexts.every(
        (context) => context.removed && processesAbsent(context) && groupsAbsent(context),
      ) &&
      profilesRemoved.every(Boolean) &&
      listenersAbsent,
    )
  shutdown ??= !child
  if (!shutdown || !drained) {
    outcome = 'unverified'
    failure ??= 'Native cleanup not confirmed'
  }
  if (cancelled) {
    outcome = 'cancelled'
    failure ??= 'Cancelled: ' + cancelled
  }
  await writeFile(join(evidence, 'electron.log'), logs.join('\n'))
  let rootRemoved = false
  if (drained && shutdown) {
    await rm(root, { recursive: true, force: true })
    rootRemoved = await realpath(root).then(
      () => false,
      (error) => error.code === 'ENOENT',
    )
    if (!rootRemoved) {
      outcome = 'unverified'
      failure ??= 'Owned scratch root still exists'
    }
  }
  let navigationCleanup
  if (navigation) {
    navigationCleanup = {
      electronClosed: shutdown,
      bridgeClosed: native?.cleanup.bridgeClosed === true,
      listenersAbsent,
      listenerPorts: [...listenerPorts],
      rootRemoved,
      owners: navigation.owners.map((owner) => {
        const context = native?.contexts.find((context) => context.sessionId === owner.sessionId)
        const observedPhysical = context?.physicalIds.map((physical) => ({
          ...physical,
          receipt: null,
        }))
        return {
          remote: context?.remote,
          sessionId: context?.sessionId,
          terminalId: context?.terminalId,
          physicalIds: observedPhysical,
          drained: Boolean(context?.native.every(({ receipt }) => receipt?.drained === true)),
          processesAbsent: Boolean(context && processesAbsent(context)),
          groupAbsent: Boolean(context && groupsAbsent(context)),
          profileRemoved: Boolean(
            context?.removed && profilesRemoved[native.contexts.indexOf(context)],
          ),
        }
      }),
    }
    const navigationEvidence = { ...navigation, cleanup: navigationCleanup }
    try {
      validateVaultNavigationReceipts(navigationEvidence)
    } catch (error) {
      outcome = 'unverified'
      failure = [failure, String(error)].filter(Boolean).join('; ')
    }
    await writeFile(
      join(evidence, 'vault-navigation-receipts.json'),
      JSON.stringify(navigationEvidence, null, 2),
    )
  }
  await writeFile(
    join(evidence, 'result.json'),
    JSON.stringify(
      {
        outcome,
        failure,
        provenance,
        source,
        suite: typingOnly
          ? 'native-typing'
          : scrollOnly
            ? 'transcript-scroll'
            : vaultNavigationOnly
              ? 'vault-navigation'
              : interruptionOnly
                ? 'active-response-interruption'
                : 'complete-native-hints',
        cases,
        evidence:
          'Focused Electron fixture using real Codex plus production AgentSurface, AgentsView, SessionTerminal, preload and agentEvents; not full production application',
        resize: 'xterm geometry receipts acknowledged by the owned native PTY',
        cleanup: {
          electronClosed: shutdown,
          nativeDrained: drained,
          scratchRemoved: rootRemoved,
          listenersAbsent,
          listenerPorts: [...listenerPorts],
          ...(navigationCleanup ? { retainedOwners: navigationCleanup.owners } : {}),
          ...(rootRemoved ? {} : { retainedRoot: root }),
        },
      },
      null,
      2,
    ),
  )
}
process.off('SIGINT', onSignal)
process.off('SIGTERM', onSignal)
console.log(JSON.stringify({ outcome, evidence, cases: cases.length }))
if (outcome !== 'pass' && !(cancelWhenNativeReady && outcome === 'cancelled' && !failure))
  process.exitCode = 1
