import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { _electron } from '@playwright/test'
import {
  admitNativeTuiEvidence,
  validateNativeTuiEvidenceSequence,
} from '../../../scripts/claude-native-tui-evidence.mjs'

const [artifactDirectory, outputDirectory, mode] = process.argv.slice(2)
assert(
  artifactDirectory && outputDirectory && (!mode || mode === '--build-only'),
  'usage: node apps/desktop/scripts/run-claude-link-hints-native-smoke.mjs /tmp/holi-1169-capture-01 /tmp/holi-1169-render-01 [--build-only]',
)
const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const repository = resolve(desktop, '../..')
const input = await realpath(artifactDirectory)
await mkdir(outputDirectory, { recursive: true })
const output = await realpath(outputDirectory)
assert(
  /^\/private\/tmp\/holi-1169-|^\/tmp\/holi-1169-/.test(output),
  'evidence must be in /tmp/holi-1169-*',
)
assert(relative(repository, output).startsWith('..'), 'output must be outside repository')
assert.notEqual(input, output)
assert.deepEqual(await readdir(output), [], 'evidence directory must be empty')
const bounded = async (operation, label, milliseconds = 10000) => {
  let timer
  try {
    return await Promise.race([
      operation,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Timed out: ${label}`)), milliseconds)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
const sourceReceipt = await readFile(join(input, 'receipt.json'))
const fixtureReceipt = JSON.parse(sourceReceipt)
const bytes = await readFile(join(input, 'terminal-output.bin'))
assert(bytes.length > 0 && bytes.length <= 262144, 'source output must be bounded')
assert.equal(digest(bytes), fixtureReceipt.output.sha256, 'source hash mismatch')
assert.equal(bytes.length, fixtureReceipt.output.bytes)
const sourceCaptures = fixtureReceipt.evidence?.captures
assert.equal(
  validateNativeTuiEvidenceSequence(sourceCaptures, fixtureReceipt).valid,
  true,
  'invalid A→B→A ownership sequence',
)
const captures = sourceCaptures.map((receipt) => {
  const prefix = bytes.subarray(0, receipt.bytes)
  const admission = admitNativeTuiEvidence({ receipt, bytes: prefix, fixtureReceipt })
  assert.equal(admission.admitted, true, `${receipt.stage}: ${admission.reason}`)
  const text = prefix.toString('utf8')
  assert.deepEqual(Buffer.from(text), prefix, 'capture is not a lossless UTF-8 prefix')
  return { receipt, admission, text }
})
const root = await mkdtemp('/tmp/holi-1169-render-runtime-')
const resourcesPath = '/tmp/holi-1169-render-resources.json'
const registerResources = async (job) => {
  const resources = JSON.parse(await readFile(resourcesPath, 'utf8').catch(() => '{}'))
  resources.tmp = [...new Set([...(resources.tmp ?? []), root, output])]
  resources.jobs = job ? [...(resources.jobs ?? []), job] : (resources.jobs ?? [])
  await writeFile(resourcesPath, JSON.stringify(resources, null, 2))
}
await registerResources()
let application, child, childClosed, failure, video
const errors = [],
  stages = [],
  lifecycle = [],
  screenshots = []
const result = {
  version: 1,
  acceptance: 'renderer-replay-only',
  liveNativeAcceptance: false,
  source: {
    receiptSha256: digest(sourceReceipt),
    outputSha256: digest(bytes),
    bytes: bytes.length,
  },
  captures: captures.map(({ receipt, admission }, index) => ({
    stage: receipt.stage,
    sha256: receipt.outputSha256,
    bytes: receipt.bytes,
    historicalOwner: admission.owner,
    historicalProvider: receipt.provider,
    historicalGeneration: receipt.generation,
    presentationIdentity: index + 1,
  })),
  outcomes: { admission: true, sequence: true, rendererReplay: false, visualCapture: false },
  stages,
  lifecycle,
  screenshots,
  errors,
  limitations: [
    'Historical owner association is not live native authority.',
    'No production SessionTerminal or cross-provider integration (#662).',
    'No native controls, command discovery, PTY input, browser opening, or live Claude process.',
  ],
}
try {
  await mkdir(join(root, 'home'))
  await mkdir(join(root, 'playwright'))
  await writeFile(
    join(root, 'replay.json'),
    JSON.stringify(
      captures.map(({ receipt, text }) => ({
        stage: receipt.stage,
        sessionId: receipt.sessionId,
        provider: receipt.provider,
        text,
        sha256: receipt.outputSha256,
      })),
    ),
  )
  const built = await build({
    configFile: false,
    root: desktop,
    base: './',
    resolve: { alias: { '@': join(desktop, 'src/renderer/src') } },
    plugins: [react(), tailwindcss()],
    build: {
      target: 'chrome140',
      outDir: join(root, 'renderer'),
      rollupOptions: { input: join(desktop, 'scripts/claude-link-hints-native-smoke.tsx') },
    },
  })
  const chunks = [built].flat().flatMap((bundle) => bundle.output)
  const entry = chunks.find((chunk) => chunk.type === 'chunk' && chunk.isEntry)
  assert(entry, 'renderer entry missing')
  const styles = chunks
    .filter((chunk) => chunk.fileName.endsWith('.css'))
    .map((chunk) => `<link rel="stylesheet" href="./${chunk.fileName}">`)
    .join('')
  await writeFile(
    join(root, 'renderer/index.html'),
    `<!doctype html><html data-theme="dark"><head><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"><title>Historical Claude capture replay</title>${styles}</head><body><div id="root"></div><script type="module" src="./${entry.fileName}"></script></body></html>`,
  )
  await build({
    configFile: false,
    root: desktop,
    build: {
      ssr: true,
      target: 'node24',
      outDir: root,
      emptyOutDir: false,
      rollupOptions: {
        input: join(desktop, 'scripts/claude-link-hints-native-smoke-main.ts'),
        external: ['electron'],
        output: { format: 'cjs', entryFileNames: 'main.cjs' },
      },
    },
  })
  await copyFile(
    join(desktop, 'scripts/claude-link-hints-native-smoke-preload.cjs'),
    join(root, 'preload.cjs'),
  )
  await writeFile(
    join(root, 'package.json'),
    JSON.stringify({ name: 'holi-1169-replay', main: 'main.cjs' }),
  )
  if (mode === '--build-only') {
    result.buildOnly = true
  } else {
    application = await _electron.launch({
      executablePath: createRequire(import.meta.url)('electron'),
      args: [root],
      chromiumSandbox: true,
      offline: true,
      artifactsDir: join(root, 'playwright'),
      recordVideo: { dir: output, size: { width: 1400, height: 1000 } },
      timeout: 30000,
      env: {
        PATH: process.env.PATH ?? '',
        HOME: join(root, 'home'),
        TMPDIR: root,
        HOLI_1169_ROOT: root,
        HOLI_1169_EVIDENCE: output,
      },
    })
    child = application.process()
    childClosed =
      child.exitCode !== null || child.signalCode !== null
        ? Promise.resolve({ code: child.exitCode, signal: child.signalCode })
        : new Promise((resolve) => child.once('close', (code, signal) => resolve({ code, signal })))
    await registerResources({ pid: child.pid, kind: 'isolated-electron-replay', root })
    const page = await application.firstWindow({ timeout: 15000 })
    video = page.video()
    page.setDefaultTimeout(10000)
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('crash', () => errors.push('renderer crashed'))
    await page.waitForFunction(() => window.claudeReplay?.state().ready)
    assert.deepEqual(await page.evaluate(() => window.claudeReplayBridge.isolation), {
      sandbox: true,
      contextIsolation: true,
    })
    const action = (name, index) =>
      bounded(
        page.evaluate(([name, index]) => window.claudeReplay.action(name, index), [name, index]),
        name,
      )
    const state = () =>
      bounded(
        page.evaluate(() => window.claudeReplay.state()),
        'renderer state',
      )
    const labels = () =>
      page.locator('[data-host-hints] [data-hint-target]').evaluateAll((nodes) =>
        nodes.map((node) => ({
          target: node.getAttribute('data-hint-target'),
          key: node.getAttribute('data-hint-key'),
        })),
      )
    const show = async (hasLinks = true) => {
      await action('hints')
      if (hasLinks) await page.locator('[data-host-hints] [data-hint-key]').first().waitFor()
      else
        await page.evaluate(
          () =>
            new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
        )
      const hints = await labels()
      assert(
        (!hasLinks || hints.length > 0) &&
          hints.every((hint) => hint.target.startsWith('https://')),
        'terminal prose created a non-link target',
      )
      return hints
    }
    const canceled = async () => {
      await page.waitForFunction(() => !document.querySelector('[data-host-hints]'))
    }
    const recovery = 'https://example.invalid/holi-1169-recovery'
    const expectedOpens = []
    for (let index = 0; index < captures.length; index++) {
      const snapshot = await action('load', index)
      assert.equal(snapshot.presentation, index + 1)
      assert.equal(snapshot.owner, captures[index].receipt.sessionId)
      if (index) {
        await canceled()
        assert.equal(
          await action('activate-remembered'),
          false,
          'previous A target revived after ownership transition',
        )
      }
      let hints = await show(snapshot.targets.length > 0)
      if (index === 1) {
        assert(!snapshot.screen.includes(recovery), 'B screen retained A recovery link')
        assert(!hints.some((hint) => hint.target === recovery), 'A target leaked into B')
      } else {
        assert(snapshot.screen.includes(recovery), 'recovery URL absent from actual xterm viewport')
        assert(
          snapshot.screen.includes('Permission denied; approval required.'),
          'quoted permission prose absent',
        )
        assert(snapshot.screen.includes('fixture-command-name'), 'inert command prose absent')
        assert(
          hints.some((hint) => hint.target === recovery),
          'visible recovery URL has no xterm hint',
        )
      }
      const filename = `${captures[index].receipt.stage}-hints.png`
      await page.screenshot({ path: join(output, filename) })
      assert((await stat(join(output, filename))).size > 0)
      screenshots.push(filename)
      stages.push({ ...snapshot, hints })
      await page.waitForTimeout(700)
      if (index === 0) await action('remember')
      if (index === 1) {
        const documentation = hints.find((hint) =>
          [
            'https://code.claude.com/docs/en/permission-modes',
            'https://code.claude.com/docs/en/overview',
          ].includes(hint.target),
        )
        if (documentation) {
          for (const key of documentation.key) await page.keyboard.press(key)
          await page.waitForFunction(
            (url) => window.claudeReplay.state().opened.includes(url),
            documentation.target,
          )
          expectedOpens.push(documentation.target)
          await canceled()
          result.nativeDocumentationActivated = documentation.target
        }
      }
      if (index === 2) {
        await page.keyboard.press('Escape')
        await canceled()
        const point = snapshot.pointerTargets.find((target) => target.label === recovery)
        await page.mouse.move(point.x, point.y)
        await page.waitForTimeout(300)
        await page.mouse.click(point.x, point.y)
        await action('drain')
        assert.deepEqual((await state()).opened, expectedOpens, 'unmodified click opened a URL')
        result.unmodifiedPointerCallbackObserved = (await state()).callbacks.some(
          (callback) => callback.url === recovery && !callback.modified && !callback.accepted,
        )
        hints = await show()
        const hint = hints.find((hint) => hint.target === recovery)
        for (const key of hint.key) await page.keyboard.press(key)
        await page.waitForFunction(
          (url) => window.claudeReplay.state().opened.includes(url),
          recovery,
        )
        const activated = await state()
        expectedOpens.push(recovery)
        assert.deepEqual(activated.opened, expectedOpens)
        assert(
          activated.callbacks.some(
            (callback) => callback.url === recovery && callback.modified && callback.accepted,
          ),
          'coordinator did not invoke original modified link callback',
        )
        assert.deepEqual(activated.forbidden, [])
        await canceled()
        result.activation = activated
      }
    }
    for (const name of ['queued-write', 'hide', 'close', 'provider', 'session', 'dispose']) {
      await action('load', 2)
      await action('remember')
      await show()
      const before = await state()
      const outcome = await action(name)
      await canceled()
      assert.equal(await action('activate-remembered'), false, `${name} retained stale activation`)
      if (name === 'queued-write') {
        assert.deepEqual(
          outcome,
          { blocked: true, targets: 0 },
          'queued write did not block before parsing',
        )
      } else assert.deepEqual((await state()).targets, [], `${name} retained targets`)
      assert.deepEqual((await state()).opened, before.opened, `${name} opened a stale URL`)
      lifecycle.push({ name, staleActivationRejected: true, outcome })
    }
    await action('drain')
    assert.deepEqual(errors, [], 'renderer errors')
    result.outcomes.rendererReplay = true
    result.outcomes.visualCapture = screenshots.length === 3
  }
} catch (error) {
  failure = error
  result.error = error.stack ?? String(error)
} finally {
  if (application) {
    try {
      await bounded(application.close(), 'Electron shutdown')
      const exit = await Promise.race([
        childClosed,
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error('Electron did not drain')), 10000).unref(),
        ),
      ])
      assert.equal(exit.code, 0, 'Electron exited abnormally')
      const audit = JSON.parse(await readFile(join(output, 'electron-audit.json'), 'utf8'))
      assert.equal(audit.closed, true)
      assert.equal(audit.liveWindows, 0)
      assert.equal(audit.windowsCreated, 1)
      assert.equal(audit.crashed, false)
      assert.equal(audit.sandbox, true)
      assert.equal(audit.contextIsolation, true)
      assert.equal(audit.nodeIntegration, false)
      assert.deepEqual(audit.rejected, [])
      assert.deepEqual(audit.opened, result.activation?.opened ?? [])
      result.electron = audit
      result.cleanup = { exit, windowsClosed: true, appDrained: true }
    } catch (error) {
      failure ??= error
      result.cleanup = { error: error.stack ?? String(error), appDrained: false }
      if (child && child.exitCode === null && child.signalCode === null) {
        try {
          if (process.platform === 'win32') child.kill('SIGKILL')
          else process.kill(-child.pid, 'SIGKILL')
          result.cleanup.forcedExit = await bounded(
            childClosed,
            'forced Electron process-group drain',
          )
        } catch (error) {
          result.cleanup.forceError = error.stack ?? String(error)
        }
      }
    }
  }
  if (video) result.video = await video.path()
  await rm(root, { recursive: true, force: true })
  result.cleanup = {
    ...result.cleanup,
    tempRootRemoved: !(await stat(root).then(
      () => true,
      () => false,
    )),
  }
  result.ok = !failure && result.outcomes.rendererReplay && result.outcomes.visualCapture
  await writeFile(join(output, 'receipt.json'), `${JSON.stringify(result, null, 2)}\n`, {
    flag: 'wx',
  })
}
if (failure) throw failure
console.log(JSON.stringify({ output, buildOnly: mode === '--build-only', ok: result.ok }))
