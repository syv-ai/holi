import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stripVTControlCharacters } from 'node:util'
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

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const repository = resolve(desktop, '../..')
const [bin, expectedVersion, destination, mode] = process.argv.slice(2)
assert(
  bin && expectedVersion && destination && (!mode || mode === '--cancel-when-native-ready'),
  'usage: node run-pi-resume-hints-native-smoke.mjs BIN VERSION EVIDENCE [--cancel-when-native-ready]',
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
assert.deepEqual(await readdir(evidence), [], 'evidence directory must be empty')
const root = await mkdtemp(join(tmpdir(), 'holi-1322-native-'))
const visionSource = join(root, 'recognize.swift')
const visionBinary = join(root, 'recognize')
const visionCache = join(root, 'swift-module-cache')
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
let child, exited, socket, client, page, exit, failure
let outcome = 'unverified'
let log = ''
const cases = [],
  frames = []
const interruptionReceipts = []
const startedAt = process.hrtime.bigint()
let api
try {
  await mkdir(visionCache)
  await writeFile(
    visionSource,
    `import Vision\nimport Foundation\nlet url = URL(fileURLWithPath: CommandLine.arguments[1])\nlet request = VNRecognizeTextRequest()\nrequest.recognitionLevel = .accurate\nrequest.usesLanguageCorrection = false\ntry VNImageRequestHandler(url: url).perform([request])\nlet strings = (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }\nlet data = try JSONSerialization.data(withJSONObject: strings)\nprint(String(data: data, encoding: .utf8)!)\n`,
  )
  execFileSync(
    '/usr/bin/swiftc',
    ['-module-cache-path', visionCache, visionSource, '-o', visionBinary],
    {
      timeout: 120_000,
      maxBuffer: 1024 * 1024,
    },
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
      rollupOptions: { input: join(desktop, 'scripts/pi-resume-hints-native-smoke.tsx') },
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
    "<!doctype html><html><head><meta charset=\"UTF-8\"><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'none'\"><title>Pi resume acceptance</title>" +
      styles +
      '</head><body><div id="root"></div><script type="module" src="./' +
      entry.fileName +
      '"></script></body></html>',
  )
  for (const [input, name] of [
    [join(desktop, 'scripts/pi-resume-hints-native-smoke-main.ts'), 'main.cjs'],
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
    JSON.stringify({ name: 'holi-pi-resume-1322', main: 'main.cjs' }),
  )
  child = spawn(createRequire(import.meta.url)('electron'), [root, '--remote-debugging-port=0'], {
    env: {
      PATH: process.env.PATH,
      HOME: join(root, 'home'),
      TMPDIR: root,
      LANG: 'en_US.UTF-8',
      HOLI_1322_ROOT: root,
      HOLI_1322_EVIDENCE: evidence,
      HOLI_1322_BIN: provenance.executable,
      HOLI_1322_NODE: process.execPath,
      HOLI_1322_HELPERS: join(repository, 'scripts/pi-native-tui-fixture.mjs'),
      HOLI_1322_PTY_HELPER: join(repository, 'scripts/pi-native-tui-process.mjs'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  exited = new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', (code, signal) => resolve({ code, signal }))
  })
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', (bytes) => {
      log += bytes
      process.stdout.write(bytes)
    })
  let endpoint
  for (let n = 0; n < 150 && !endpoint; n++) {
    endpoint = log.match(/DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/[^\s]+)/)?.[1]
    if (!endpoint) await delay(100)
  }
  assert(endpoint, 'isolated Electron debugging endpoint missing')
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
  const proof = () => api('fixture.proof')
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
  const paintedSnapshot = async (name, marker) =>
    wait(async () => {
      const current = await proof()
      if (
        !normalizedText(stripVTControlCharacters(current.output)).includes(normalizedText(marker))
      )
        return false
      await settle()
      await snapshot(name)
      const recognized = recognizeScreenshot(name)
      return normalizedText(recognized.join(' ')).includes(normalizedText(marker)) && recognized
    }, 'native painted ' + marker)
  const input = async (data) => {
    const state = await api('fixture.state')
    await api('fixture.input', { id: state.terminalId, data })
  }
  const normalizedText = (text) => text.toLowerCase().replace(/[^a-z]/g, '')
  const recognizeScreenshot = (name) =>
    JSON.parse(
      execFileSync(visionBinary, [join(evidence, name + '.png')], {
        timeout: 15000,
        maxBuffer: 1024 * 1024,
        encoding: 'utf8',
      }),
    )
  const provePaintedMarker = async (name, marker) => {
    const before = await proof()
    const normalizedMarker = normalizedText(marker)
    assert(
      !normalizedText(before.output).includes(normalizedMarker),
      'Stage marker already existed',
    )
    await input(marker)
    await delay(250)
    await settle()
    await snapshot(name)
    const recognized = recognizeScreenshot(name)
    const normalizedRecognition = normalizedText(recognized.join(' '))
    assert(
      normalizedRecognition.includes(normalizedMarker),
      'Native screenshot did not paint stage marker',
    )
    const after = await proof()
    await writeFile(
      join(evidence, name + '-ocr.json'),
      JSON.stringify(
        {
          marker,
          recognized,
          normalizedRecognition,
          outputBefore: before.offset,
          outputAfter: after.offset,
        },
        null,
        2,
      ),
    )
    await input('\u0003')
  }
  const hints = async (name) => {
    for (let attempt = 0; attempt < 5; attempt++) {
      let previous = await proof()
      await wait(async () => {
        await delay(200)
        const next = await proof()
        const stable = previous.offset === next.offset
        previous = next
        return stable
      }, 'native output settlement')
      assert(!previous.error, previous.error)
      assert(
        stripVTControlCharacters(previous.output)
          .replace(/\s+/g, ' ')
          .includes('allow this tool [1] Yes [2] No.'),
        'native permission-looking prose was not exercised',
      )
      await settle()
      await evaluate("document.getElementById('host-focus').focus()")
      await key('f')
      const selector = '[data-hint-target="https://example.invalid/fixture"]'
      const label = await wait(
        () =>
          evaluate(
            'document.querySelector(' +
              JSON.stringify(selector) +
              ')?.getAttribute("data-hint-key")',
          ),
        'native link hint',
      )
      const before = await proof()
      const targets = await evaluate('window.piHintFixtureState().targets')
      await snapshot(name)
      const after = await proof()
      const current = await evaluate(
        'document.querySelector(' + JSON.stringify(selector) + ')?.getAttribute("data-hint-key")',
      )
      if (
        current === label &&
        before.offset === after.offset &&
        JSON.stringify(targets) ===
          JSON.stringify(await evaluate('window.piHintFixtureState().targets'))
      ) {
        const labels = await evaluate(
          '[...document.querySelectorAll("[data-hint-target]")].map(e=>e.getAttribute("data-hint-target"))',
        )
        assert(
          !labels.some((label) => /allow this tool|Yes|No\./.test(label)),
          'permission prose became a control',
        )
        return label
      }
      await key('Escape')
      await settle()
    }
    throw Error('Native hint identity did not settle')
  }
  const activate = async (label) => {
    const before = await proof()
    for (const character of label) await key(character)
    await wait(
      async () => (await proof()).opened.length === before.opened.length + 1,
      'exact native link activation',
    )
    const after = await proof()
    assert.equal(after.opened.at(-1), 'https://example.invalid/fixture')
    assert.deepEqual(after.writes, before.writes, 'hint key leaked to native input')
  }
  await wait(() => evaluate('typeof window.piHintFixture==="function"'), 'production renderer')
  scenarios: for (const caller of ['surface', 'agents'])
    for (const theme of ['light', 'dark']) {
      const name = caller + '-' + theme
      await control({ mounted: false, path: caller, theme })
      await settle()
      const initialPrompt = 'Held initial ' + name
      const state = await api('fixture.start', { cols: 125, rows: 37, prompt: initialPrompt })
      await control({ state, mounted: true })
      await settle()
      await wait(async () => {
        const p = await proof()
        return p.streams[0]?.started && p.snapshot.trustObservations.launches[0]?.denied
      }, 'native held response and trust denial')
      await paintedSnapshot(name + '-native-ready', 'Held-open synthetic response.')
      if (mode) {
        child.kill('SIGTERM')
        outcome = 'cancelled'
        break scenarios
      }
      const observeInterruptionStage = async (observed, streamIndex, image) => {
        const renderer = await evaluate('window.piHintFixtureState()')
        const session = renderer.sessions.find((item) => item.id === observed.state.sessionId)
        const terminal = renderer.terminals.find((item) => item.id === renderer.displayedTerminalId)
        assert.equal(renderer.path, caller)
        assert.equal(renderer.theme, theme)
        assert.equal(renderer.account?.login, 'isolated-native-fixture')
        assert.equal(renderer.remote, observed.state.remote)
        assert.equal(renderer.displayedTerminalId, observed.state.terminalId)
        assert.equal(terminal?.launchedFor, observed.state.sessionId)
        assert.equal(
          session?.provider,
          observed.state.sessions.find((item) => item.id === session?.id)?.provider,
        )
        assert.equal(session?.provider, 'pi')
        const producer = observed.snapshot.native.find((item) => item.hostSession === session.id)
        const launch = observed.launches.find(
          (item) =>
            item.contextIndex === observed.snapshots.length - 1 &&
            item.pid === producer?.nativePid &&
            item.argv.includes('--model'),
        )
        assert(launch && producer && !producer.failure && !launch.failure && !producer.receipt)
        const stat = execFileSync(
          '/bin/ps',
          ['-o', 'ppid=,pgid=,lstart=,command=', '-p', String(launch.pid)],
          { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } },
        )
          .trim()
          .match(
            /^(\d+)\s+(\d+)\s+([A-Za-z]{3}\s+[A-Za-z]{3}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(.+)$/,
          )
        assert(stat, 'native process identity unavailable')
        return {
          owner: {
            account: renderer.account.login,
            remote: renderer.remote,
            provider: session.provider,
            sessionId: session.id,
            terminalId: terminal.id,
          },
          native: {
            pid: launch.pid,
            ppid: Number(stat[1]),
            pgid: Number(stat[2]),
            start: stat[3],
            command: stat[4],
            alive: true,
          },
          launch: { pid: launch.pid, contextIndex: launch.contextIndex, argv: launch.argv },
          launchCount: observed.launches.length,
          stream: observed.streams[streamIndex],
          requestCount: observed.snapshot.requestCount,
          opened: observed.opened,
          writes: observed.writes,
          recognized: recognizeScreenshot(image),
        }
      }
      const textarea = await evaluate(`(() => {
        const terminal = document.querySelector('[data-session-terminal="${state.terminalId}"]')
        const input = terminal?.querySelector('.xterm-helper-textarea')
        if (!terminal || !input || !terminal.contains(input)) return false
        input.focus()
        return document.activeElement === input
      })()`)
      assert.equal(textarea, true, 'current terminal textarea did not own focus')
      await page.call('Input.dispatchKeyEvent', {
        type: 'keyDown',
        key: 'Shift',
        code: 'ShiftLeft',
        windowsVirtualKeyCode: 16,
        modifiers: 8,
      })
      await page.call('Input.dispatchKeyEvent', {
        type: 'keyUp',
        key: 'Shift',
        code: 'ShiftLeft',
        windowsVirtualKeyCode: 16,
        modifiers: 0,
      })
      await settle()
      await wait(async () => {
        const prepared = await proof()
        const last = prepared.writes.at(-1)
        return last?.id === state.terminalId && last.data === '\u001b[I'
      }, 'native terminal focus report settled')
      const held = await proof()
      const heldStage = await observeInterruptionStage(held, 0, name + '-native-ready')
      const ownerState = await evaluate('window.piHintFixtureState()')
      assert.equal(held.streams[0]?.started, true, 'initial stream did not start')
      assert.equal(held.streams[0]?.closed, false, 'initial response was not open')
      assert.equal(held.streams[0]?.completed, false, 'initial response was already complete')
      assert.equal(held.snapshot.requestCount, 1)
      assert.equal(ownerState.path, caller)
      assert.equal(ownerState.theme, theme)
      assert.equal(ownerState.remote, state.remote)
      const displayedSession = ownerState.sessions.find((item) => item.id === state.sessionId)
      const displayedTerminal = ownerState.terminals.find(
        (item) => item.id === ownerState.displayedTerminalId,
      )
      assert.equal(ownerState.displayedTerminalId, state.terminalId)
      assert.equal(displayedTerminal?.launchedFor, displayedSession?.id)
      assert.equal(displayedSession?.provider, state.sessions[0].provider)
      const keysBeforeEscape = await evaluate('window.piHintFixtureState().keyEvents.length')
      await key('Escape')
      const escapeEvents = await evaluate(
        `window.piHintFixtureState().keyEvents.slice(${keysBeforeEscape})`,
      )
      assert(
        escapeEvents.some(
          (event) =>
            event.key === 'Escape' &&
            event.code === 'Escape' &&
            event.trusted &&
            event.target === 'terminal' &&
            event.terminalId === state.terminalId &&
            !event.modifiers.alt &&
            !event.modifiers.ctrl &&
            !event.modifiers.meta &&
            !event.modifiers.shift,
        ),
        'trusted Escape was not received by the current terminal',
      )
      const interrupted = await wait(async () => {
        const p = await proof()
        return p.streams[0].closed && p
      }, 'real native response cancellation')
      assert.equal(interrupted.snapshot.requestCount, 1, 'cancellation completed the response')
      assert.equal(
        interrupted.launches.length,
        held.launches.length,
        'native process relaunched during interruption',
      )
      const escapeWrites = interrupted.writes.slice(held.writes.length)
      assert.deepEqual(
        escapeWrites,
        [{ id: state.terminalId, data: '\u001b' }],
        'PTY did not receive exact Escape',
      )
      assert.deepEqual(interrupted.opened, held.opened, 'cancellation opened a URL')
      assert.equal(interrupted.state.remote, state.remote)
      assert.equal(interrupted.state.sessionId, state.sessionId)
      assert.equal(interrupted.state.terminalId, state.terminalId)
      assert.equal(interrupted.state.sessions[0].provider, state.sessions[0].provider)
      await snapshot(name + '-interrupted')
      const interruptedStage = await observeInterruptionStage(interrupted, 0, name + '-interrupted')
      const completedPrompt = 'Recovery ' + name
      await evaluate(
        `document.querySelector('[data-session-terminal="${state.terminalId}"] .xterm-helper-textarea').focus()`,
      )
      await page.call('Input.insertText', { text: completedPrompt })
      await key('Enter')
      await wait(async () => {
        const p = await proof()
        return p.streams[1]?.completed && p.streams[1]?.closed
      }, 'synthetic recovery exchange')
      const recoveryOCR = await paintedSnapshot(name + '-recovered', 'Native fixture says hello.')
      const recovered = await proof()
      const actualPrompt = recovered.snapshot.requests[1].messages
        .filter((message) => message.role === 'user')
        .at(-1)?.content
      const receivedPrompt =
        typeof actualPrompt === 'string'
          ? actualPrompt
          : Array.isArray(actualPrompt)
            ? actualPrompt
                .filter((part) => part.type === 'text')
                .map((part) => part.text)
                .join('')
            : ''
      assert.equal(receivedPrompt, completedPrompt, 'exact recovery prompt was not received')
      assert.equal(recovered.streams[1]?.completed, true)
      assert.equal(recovered.streams[1]?.closed, true)

      assert(
        normalizedText(recoveryOCR.join(' ')).includes(
          normalizedText('Native fixture says hello.'),
        ),
        'native recovery reply was not recognized',
      )
      const recoveryStage = await observeInterruptionStage(recovered, 1, name + '-recovered')
      for (const stage of [interruptedStage, recoveryStage]) {
        assert.deepEqual(stage.owner, heldStage.owner)
        assert.deepEqual(stage.native, heldStage.native)
        assert.deepEqual(stage.launch, heldStage.launch)
        assert.equal(stage.launchCount, heldStage.launchCount)
        assert.deepEqual(stage.opened, heldStage.opened)
      }
      interruptionReceipts.push({
        path: caller,
        theme,
        held: heldStage,
        interrupted: interruptedStage,
        recovery: { ...recoveryStage, prompt: completedPrompt, receivedPrompt },
        escape: escapeEvents.find(
          (event) =>
            event.key === 'Escape' &&
            event.trusted &&
            event.target === 'terminal' &&
            event.terminalId === state.terminalId,
        ),
      })
      const original = await proof()
      const firstLaunch = original.launches
        .filter(
          (item) =>
            item.contextIndex === original.snapshots.length - 1 && item.argv.includes('--model'),
        )
        .at(-1)
      assert(
        firstLaunch &&
          original.snapshot.native.some(
            (item) => item.nativePid === firstLaunch.pid && item.hostSession === state.sessionId,
          ),
        'native host session association missing',
      )
      await activate(await hints(name + '-initial'))
      await hints(name + '-remembered')
      assert(await evaluate('window.piHintRemember()'), 'no actual native hint retained')
      await key('Escape')
      const beforeCompact = await proof()
      const geometryA = beforeCompact.resizeReceipts
        .filter(
          (receipt) =>
            receipt.terminalId === state.terminalId &&
            receipt.sessionId === state.sessionId &&
            receipt.nativePid === firstLaunch.pid,
        )
        .at(-1)
      assert(geometryA, 'initial geometry has no kernel acknowledgment')
      assert.deepEqual(geometryA.applied, {
        columns: geometryA.requested.cols,
        rows: geometryA.requested.rows,
      })
      await control({ compact: true })
      await settle()
      const compactReceipt = await wait(async () => {
        const receipts = (await proof()).resizeReceipts
        return receipts.find(
          (receipt) =>
            receipt.terminalId === state.terminalId &&
            receipt.sessionId === state.sessionId &&
            receipt.nativePid === firstLaunch.pid &&
            receipt.outputBefore >= beforeCompact.offset &&
            (receipt.applied.columns !== geometryA.applied.columns ||
              receipt.applied.rows !== geometryA.applied.rows),
        )
      }, 'compact geometry acknowledged by native Pi')
      assert.deepEqual(compactReceipt.applied, {
        columns: compactReceipt.requested.cols,
        rows: compactReceipt.requested.rows,
      })
      await wait(
        async () => (await proof()).offset > compactReceipt.outputBefore,
        'native output delivered after compact resize',
      )
      await provePaintedMarker(name + '-compact', 'resize ' + caller + ' ' + theme + ' compact')
      assert.equal(
        await evaluate('window.piHintActivateRemembered()'),
        false,
        'pre-resize hint activated after compact layout',
      )
      await hints(name + '-compact-hint')
      assert.equal(
        await evaluate('window.piHintActivateRemembered()'),
        false,
        'old hint revived by compact-layout discovery',
      )
      const compactProof = await proof()
      await control({ compact: false })
      await settle()
      const restored = await wait(async () => {
        const receipts = (await proof()).resizeReceipts
        return receipts.find(
          (receipt) =>
            receipt.terminalId === state.terminalId &&
            receipt.sessionId === state.sessionId &&
            receipt.nativePid === firstLaunch.pid &&
            receipt.outputBefore >= compactProof.offset &&
            receipt.applied.columns === geometryA.applied.columns &&
            receipt.applied.rows === geometryA.applied.rows,
        )
      }, 'restored geometry acknowledged by same native Pi')
      assert.deepEqual(restored.requested, geometryA.requested)
      assert.deepEqual(restored.applied, geometryA.applied)
      await wait(
        async () => (await proof()).offset > restored.outputBefore,
        'native output delivered after restored resize',
      )
      await provePaintedMarker(name + '-restored', 'resize ' + caller + ' ' + theme + ' restored')
      assert.equal(
        await evaluate('window.piHintActivateRemembered()'),
        false,
        'pre-resize hint activated after restored layout',
      )
      const restoredHint = await hints(name + '-restored-hint')
      assert.equal(
        await evaluate('window.piHintActivateRemembered()'),
        false,
        'old hint revived after restored-layout discovery',
      )
      await activate(restoredHint)
      const afterResize = await proof()
      assert.equal(afterResize.state.terminalId, state.terminalId)
      assert.equal(afterResize.state.sessionId, state.sessionId)
      assert.equal(afterResize.launches.length, beforeCompact.launches.length)
      assert.equal(afterResize.opened.length, beforeCompact.opened.length + 1)
      await control({ mounted: false })
      await settle()
      assert.equal(
        await evaluate('window.piHintActivateRemembered()'),
        false,
        'unmounted old target activated',
      )
      const stopped = await api('cap.run', {
        remote: state.remote,
        name: 'agent.stop',
        paramsJson: JSON.stringify({ id: state.sessionId }),
      })
      assert(stopped.ok, JSON.stringify(stopped))
      const afterStop = await proof()
      assert(
        afterStop.launches.find((item) => item.pid === firstLaunch.pid).receipt?.drained,
        'old native owner did not drain',
      )
      const history = await api('cap.run', {
        remote: state.remote,
        name: 'agent.history',
        paramsJson: '{}',
      })
      const retained = history.find((item) => item.id === state.sessionId)
      assert(retained?.conversationId, 'stopped conversation missing from History')
      const reopened = await api('cap.run', {
        remote: state.remote,
        name: 'agent.open',
        paramsJson: JSON.stringify({ attach: retained.id, cols: 125, rows: 37 }),
      })
      assert(reopened.ok, JSON.stringify(reopened))
      const resumed = await api('fixture.state')
      assert.equal(resumed.sessionId, state.sessionId)
      assert.notEqual(resumed.terminalId, state.terminalId)
      assert.equal(resumed.sessions[0].conversationId, retained.conversationId)
      await control({ state: resumed, mounted: true })
      await settle()
      await wait(
        async () => (await proof()).snapshot.trustObservations.launches[1]?.denied,
        'resumed native trust cancellation',
      )
      await wait(
        async () => (await proof()).output.includes('Use /trust to save a trust decision'),
        'resumed native editor',
      )
      const followup = 'Resumed followup ' + name
      await evaluate("document.querySelector('.xterm-helper-textarea').focus()")
      await page.call('Input.insertText', { text: followup })
      await key('Enter')
      await wait(async () => {
        const p = await proof()
        return p.snapshot.requestCount === 3 && p.streams[2].closed
      }, 'real resumed model completion')
      const resumedProof = await proof()
      const request = resumedProof.snapshot.requests[2]
      const messages = request.messages
      assert(
        messages.some(
          (message) =>
            message.role === 'user' && JSON.stringify(message.content).includes(completedPrompt),
        ),
        'resumed request lost prior user exchange',
      )
      assert(
        messages.some(
          (message) =>
            message.role === 'assistant' &&
            JSON.stringify(message.content).includes('Native fixture says hello.'),
        ),
        'resumed request lost prior assistant exchange',
      )
      assert(
        JSON.stringify(
          messages.filter((message) => message.role === 'user').at(-1).content,
        ).includes(followup),
        'ordinary native input lost',
      )
      const secondLaunch = resumedProof.launches
        .filter(
          (item) =>
            item.contextIndex === resumedProof.snapshots.length - 1 &&
            item.argv.includes('--model'),
        )
        .at(-1)
      assert(
        secondLaunch &&
          secondLaunch.pid !== firstLaunch.pid &&
          resumedProof.snapshot.native.some(
            (item) => item.nativePid === secondLaunch.pid && item.hostSession === state.sessionId,
          ),
        'native launch did not change',
      )
      assert.equal(
        secondLaunch.argv[secondLaunch.argv.indexOf('--session-id') + 1],
        retained.conversationId,
      )
      const openedBefore = (await proof()).opened.length
      assert.equal(
        await evaluate('window.piHintActivateRemembered()'),
        false,
        'old hint revived on same resumed URL',
      )
      assert.equal((await proof()).opened.length, openedBefore)
      await activate(await hints(name + '-resumed'))
      assert.equal(
        await evaluate('window.piHintActivateRemembered()'),
        false,
        'fresh discovery revived old hint',
      )
      await snapshot(name + '-activated')
      const receipt = await proof()
      assert.equal(receipt.resizePending, 0, 'native resize work remained outstanding')
      const renderer = await evaluate('window.piHintFixtureState()')
      assert(renderer.keyEvents.length && renderer.keyEvents.every((event) => event.trusted))
      assert.equal(receipt.native.visible, false)
      assert.equal(receipt.native.focused, false)
      assert.deepEqual(receipt.native.events, [])
      assert(!receipt.error, receipt.error)
      await writeFile(
        join(evidence, name + '-proof.json'),
        JSON.stringify(
          {
            state,
            resumed,
            history,
            firstPid: firstLaunch.pid,
            secondPid: secondLaunch.pid,
            request,
            receipt,
            renderer,
          },
          null,
          2,
        ),
      )
      cases.push({
        caller,
        theme,
        action: 'real-history-resume-and-stale-hint-rejection',
        status: 'pass',
        sessionId: state.sessionId,
        conversationId: retained.conversationId,
        firstPid: firstLaunch.pid,
        secondPid: secondLaunch.pid,
      })
      process.stdout.write(
        'PI_PROGRESS: ' + name + ' native stop/reopen and hint authority passed\n',
      )
    }
  if (!mode) {
    assert.equal(cases.length, 4)
    const { validateActiveResponseInterruptionReceipts } =
      await import('./pi-link-hints-native-smoke-receipts.mjs')
    validateActiveResponseInterruptionReceipts(interruptionReceipts)
    await writeFile(
      join(evidence, 'active-response-interruption-receipts.json'),
      JSON.stringify(interruptionReceipts, null, 2),
    )
    outcome = 'pass'
  }
} catch (error) {
  failure = error
  outcome = 'unverified'
  console.error(error)
} finally {
  if (api && outcome !== 'cancelled')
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
  let native, video
  let drained = false
  try {
    native = JSON.parse(await readFile(join(evidence, 'native-proof.json'), 'utf8'))
    assert(native.cleanup.ownersDrained && native.cleanup.listenersClosed)
    assert(native.owners.every((owner) => owner.removed && owner.nativeDrained))
    assert(native.launches.every((launch) => launch.receipt?.drained))
    assert.equal(exit?.code, 0)
    assert.equal(native.native.visible, false)
    assert.equal(native.native.focused, false)
    assert.deepEqual(native.native.events, [])
    drained = true
    assert(!native.error, native.error)
    assert(frames.length, 'Required native capture missing')
    if (!mode) {
      await finalizeScreencast(frames, { root, evidence, filename: 'interaction.webm' })
      video = {
        file: 'interaction.webm',
        sha256: createHash('sha256')
          .update(await readFile(join(evidence, 'interaction.webm')))
          .digest('hex'),
      }
    }
  } catch (error) {
    failure ??= error
    outcome = 'unverified'
  } finally {
    if (drained || !child) {
      await rm(root, { recursive: true, force: true }).catch((error) => {
        failure ??= error
        outcome = 'unverified'
      })
    }
  }
  await writeFile(join(evidence, 'electron.log'), log)
  const cleanup = {
    electron: exit,
    ownersDrained: native?.cleanup.ownersDrained === true,
    listenersClosed: native?.cleanup.listenersClosed === true,
    scratchRemoved: await readdir(tmpdir()).then(
      (entries) => !entries.includes(root.split('/').at(-1)),
    ),
  }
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
        activeResponseInterruptionCases: interruptionReceipts,
        cleanup,
        video: video ?? null,
        cancellationCapture: mode && frames.length ? 'surface-light-native-ready.png' : null,
      },
      null,
      2,
    ),
  )
}
console.log(JSON.stringify({ outcome, evidence, cases: cases.length }))
if (!['pass', 'cancelled'].includes(outcome)) process.exitCode = 1
