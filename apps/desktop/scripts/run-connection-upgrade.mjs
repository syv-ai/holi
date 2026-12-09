#!/usr/bin/env node
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { createReadStream } from 'node:fs'
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  statfs,
  writeFile,
} from 'node:fs/promises'
import { homedir, tmpdir, userInfo } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { build } from 'vite'
import { externalizeDepsPlugin } from 'electron-vite'
import { createOwnedProcesses } from './owned-processes.mjs'
import { createUpgradeProviders } from './connection-upgrade-provider.mjs'
import {
  validateCandidateArtifact,
  validateCandidateBundleMetadata,
  validateCandidateDispatch,
} from './connection-upgrade-candidate.mjs'
import { resolveReleasedTarget } from './connection-upgrade-release.mjs'
import { connectUpgradeInspector } from './upgrade-inspector.mjs'
import { observeFirstTargetConnections } from './upgrade-first-target.mjs'
import { cleanupUpgradeFixture } from './upgrade-cleanup.mjs'
import { formatUpgradeFailure } from './upgrade-failure-diagnostics.mjs'
import { createUpgradeInstaller, installerStatePath } from './upgrade-installer.mjs'
import {
  waitForBeforePanel,
  retryBeforeGooglePanel,
  observeUpgradeUiRequests,
  captureUpgradeUiRequests,
} from './upgrade-before-panel.mjs'

const exec = promisify(execFile)
const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const oldTag = 'v0.8.1-dev.275'
const newTag = 'v0.8.1-dev.276'
const team = '2DD8ZKZ975'
let candidateTarget
let releasedTarget
let releasedArgs
let candidateArtifactDirectory
let reviewedCandidateSha
const owned = createOwnedProcesses()
const abort = new AbortController()
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => abort.abort())
const receipt = { issue: 565, phase: 'preflight', upgrade: false, restored: false }
let evidence
let root
let inspector
let profile
let vaultRoot
let ownsProfile = false
let artifact
let installer
let installerGuardReady = false
let appStarted = false
let firstObserverBinary
let firstTargetPid
let firstTargetIdentity
let upgradeNotBeforeMicros
let providers
let feed
const launchKeys = []
const fixtureRemote = `fixture-upgrade-565/${randomUUID()}`
let uiDiagnosticsActive = false
let failureOperation = 'workflow'

async function command(bin, args, options = {}) {
  const { cleanup = false, ...rest } = options
  return exec(bin, args, {
    timeout: 30_000,
    maxBuffer: 2_000_000,
    signal: cleanup ? undefined : abort.signal,
    ...rest,
  })
}
async function absent(path) {
  try {
    await lstat(path)
    return false
  } catch (error) {
    if (error.code === 'ENOENT') return true
    throw error
  }
}
async function checkpoint(phase) {
  receipt.phase = phase
  console.log(`connection upgrade: ${phase}`)
  await writeFile(join(evidence, 'result.json'), JSON.stringify(receipt, null, 2), { mode: 0o600 })
}
async function wait(label, probe, milliseconds = 120_000, cleanup = false) {
  const deadline = Date.now() + milliseconds
  while (Date.now() < deadline) {
    if (!cleanup) abort.signal.throwIfAborted()
    const value = await probe()
    if (value) return value
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  receipt.timedOut = { phase: label, milliseconds }
  throw new Error(`${label} timed out after ${milliseconds}ms`)
}
async function evaluate(expression) {
  try {
    return await inspector.evaluate(expression)
  } catch (error) {
    if (error.details) receipt.evaluationFailure = error.details
    throw error
  }
}
async function renderer(expression) {
  return evaluate(`(async () => {
    const win = require('electron').BrowserWindow.getAllWindows().find(w => !w.isDestroyed() && !w.webContents.isLoading());
    return win ? await win.webContents.executeJavaScript(${JSON.stringify(expression)}) : null;
  })()`)
}
async function click(text) {
  return renderer(`(() => {
    const node = [...document.querySelectorAll('button,[role="menuitem"],[role="tab"],a')].find(n => n.textContent.trim() === ${JSON.stringify(text)});
    if (!node) return false;
    node.click(); return true;
  })()`)
}
async function installReadyUpdate() {
  return renderer(`(() => {
    const visible = (element) => {
      const style = getComputedStyle(element), rect = element.getBoundingClientRect();
      return style.visibility !== 'hidden' && style.display !== 'none' && rect.width > 0 && rect.height > 0;
    };
    const dialogs = [...document.querySelectorAll('[role="dialog"],[role="alertdialog"]')].filter(visible);
    const updateVersion = ${JSON.stringify(candidateTarget?.version ?? releasedTarget?.version ?? newTag.slice(1))};
    if (dialogs.length) {
      if (dialogs.length !== 1 || !dialogs[0].textContent.includes('Holi ' + updateVersion + ' is ready')) return null;
      const buttons = [...dialogs[0].querySelectorAll('button')].filter(button => visible(button) && !button.disabled && button.textContent.trim() === 'Restart now');
      if (buttons.length !== 1) return null;
      buttons[0].click(); return 'ready-dialog';
    }
    const page = [...document.querySelectorAll('[data-slot="settings-view"]')].find(visible);
    if (!page || page.inert || page.getAttribute('aria-hidden') === 'true') return null;
    const buttons = [...page.querySelectorAll('button')].filter(button => visible(button) && !button.disabled && button.textContent.trim() === 'Restart to update');
    if (buttons.length !== 1) return null;
    const statusLabel = buttons[0].closest('[data-slot="field"]')?.querySelector('[data-slot="field-label"]');
    if (!statusLabel || !visible(statusLabel) || !statusLabel.textContent.trim().split(' ').includes(updateVersion)) return null;
    buttons[0].click(); return 'updates-page';
  })()`)
}
async function accounts(path) {
  try {
    const output = await command(join(profile, 'bin', 'holi'), ['google', 'accounts', '--json'], {
      cwd: path,
      env: { HOME: homedir(), PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
      timeout: 10_000,
    })
    return JSON.parse(output.stdout)
  } catch {
    return null
  }
}
async function ownRuntimePids(mainOnly = false) {
  const result = await command('/bin/ps', ['-axo', 'pid=,command='], { cleanup: true })
  const prefix = mainOnly ? join(artifact, 'Contents', 'MacOS', 'Holi') : `${artifact}/Contents/`
  return result.stdout.split('\n').flatMap((line) => {
    const match = line.trim().match(/^(\d+)\s+(.*)$/)
    if (!match) return []
    const program = match[2]
    const owned = mainOnly
      ? program === prefix || program.startsWith(`${prefix} `)
      : program.startsWith(prefix)
    return owned ? [Number(match[1])] : []
  })
}
const ownAppPids = () => ownRuntimePids(true)
async function attach(child) {
  inspector = await connectUpgradeInspector(child, { signal: abort.signal })
  return inspector.frame
}

async function inspectCandidateArchive(zipPath) {
  const extraction = await mkdtemp(join(tmpdir(), 'holi-candidate-inspect-'))
  try {
    await command('/usr/bin/ditto', ['-x', '-k', zipPath, extraction], { timeout: 120_000 })
    const app = join(extraction, 'Holi.app')
    await command('/usr/bin/codesign', ['--verify', '--deep', '--strict', app])
    const signature = await command('/usr/bin/codesign', ['-dv', '--verbose=4', app])
    const plist = join(app, 'Contents', 'Info.plist')
    const readPlist = async (key) =>
      (await command('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', plist])).stdout.trim()
    return {
      signatureVerified: signature.stderr.includes(`TeamIdentifier=${team}`),
      teamIdentifier: signature.stderr.match(/TeamIdentifier=([A-Z0-9]+)/)?.[1],
      sourceSha: await readPlist('HoliUpgradeSourceSha'),
      version: await readPlist('HoliUpgradeVersion'),
      bundleVersion: await readPlist('CFBundleVersion'),
    }
  } finally {
    await rm(extraction, { recursive: true, force: true })
  }
}

async function prepareSignedArtifacts() {
  await checkpoint(candidateTarget ? 'verify-current-fix-candidate' : 'download-signed-artifact')
  const old = JSON.parse(
    (await command('gh', ['release', 'view', oldTag, '--repo', 'syv-ai/holi', '--json', 'assets']))
      .stdout,
  )
  assert(
    old.assets.some((a) => a.name === 'Holi-0.8.1-dev.275-mac-arm64.zip'),
    'old signed ZIP unavailable',
  )
  await command(
    'gh',
    [
      'release',
      'download',
      oldTag,
      '--repo',
      'syv-ai/holi',
      '--pattern',
      'Holi-0.8.1-dev.275-mac-arm64.zip',
      '--dir',
      root,
    ],
    { timeout: 180_000 },
  )
  await command(
    '/usr/bin/ditto',
    ['-x', '-k', join(root, 'Holi-0.8.1-dev.275-mac-arm64.zip'), join(root, 'installed')],
    { timeout: 120_000 },
  )
  if (candidateTarget) {
    await copyFile(candidateTarget.zipPath, join(root, candidateTarget.zipName))
    await copyFile(candidateTarget.feedPath, join(root, 'dev-mac.yml'))
  } else {
    const targetTag = releasedTarget?.tag ?? newTag
    const zipName = releasedTarget?.zipName ?? 'Holi-0.8.1-dev.276-mac-arm64.zip'
    const next = JSON.parse(
      (
        await command('gh', [
          'release',
          'view',
          targetTag,
          '--repo',
          'syv-ai/holi',
          '--json',
          'assets',
        ])
      ).stdout,
    )
    assert(
      next.assets.some((a) => a.name === zipName),
      'target signed ZIP unavailable',
    )
    await command(
      'gh',
      [
        'release',
        'download',
        targetTag,
        '--repo',
        'syv-ai/holi',
        '--pattern',
        zipName,
        '--pattern',
        'dev-mac.yml',
        '--dir',
        root,
      ],
      { timeout: 180_000 },
    )
  }
  const targetZip =
    candidateTarget?.zipName ?? releasedTarget?.zipName ?? 'Holi-0.8.1-dev.276-mac-arm64.zip'
  providers = await createUpgradeProviders(root)
  const feedSockets = new Set()
  feed = createServer((request, response) => {
    const name = new URL(request.url, 'http://127.0.0.1').pathname
    const files = {
      '/dev-mac.yml': 'dev-mac.yml',
      [`/${targetZip}`]: targetZip,
    }
    if (request.method !== 'GET' || !files[name]) {
      response.writeHead(404)
      response.end()
      return
    }
    createReadStream(join(root, files[name]))
      .on('error', () => response.destroy())
      .pipe(response)
  })
  feed.on('connection', (socket) => {
    feedSockets.add(socket)
    socket.on('close', () => feedSockets.delete(socket))
  })
  feed.stop = async () => {
    for (const socket of feedSockets) socket.destroy()
    await new Promise((resolve) => feed.close(resolve))
  }
  await new Promise((resolve, reject) => {
    feed.once('error', reject)
    feed.listen(0, '127.0.0.1', resolve)
  })
  const feedUrl = `http://127.0.0.1:${feed.address().port}/`
  for (const key of Object.keys(providers.env)) {
    const old = await command('/bin/launchctl', ['getenv', key]).catch((error) => {
      if (error.code === 1) return { stdout: '' }
      throw error
    })
    assert(!old.stdout.trim(), 'refusing pre-existing launch environment settings')
  }
  for (const [key, value] of Object.entries(providers.env)) {
    launchKeys.push(key)
    await command('/bin/launchctl', ['setenv', key, value])
  }
  artifact = join(root, 'installed', 'Holi.app')
  await command('/usr/bin/codesign', ['--verify', '--deep', '--strict', artifact])
  const signature = await command('/usr/bin/codesign', ['-dv', '--verbose=4', artifact])
  assert(signature.stderr.includes(`TeamIdentifier=${team}`), 'unexpected signing team')
  receipt.artifact = candidateTarget
    ? {
        sourceSha: candidateTarget.sourceSha,
        version: candidateTarget.version,
        bundleVersion: candidateTarget.bundleVersion,
        team,
        signatureVerified: true,
      }
    : { oldTag, targetTag: releasedTarget?.tag ?? newTag, team, signatureVerified: true }
  const bundle = join(root, 'producer')
  await build({
    configFile: false,
    root: desktop,
    plugins: [externalizeDepsPlugin({ exclude: ['@holi/shared'] })],
    build: {
      ssr: true,
      target: 'node24',
      outDir: bundle,
      emptyOutDir: true,
      rollupOptions: {
        input: fileURLToPath(new URL('./upgrade-connection-fixture.ts', import.meta.url)),
        external: ['electron'],
        output: {
          format: 'cjs',
          entryFileNames: 'producer.cjs',
          inlineDynamicImports: true,
          banner: `module.paths.unshift(${JSON.stringify(join(desktop, 'node_modules'))});`,
        },
      },
    },
  })
  return { bundle, feedUrl }
}

async function observeBeforeUpgrade() {
  await checkpoint('actual-authenticated-startup')
  const seeded = await wait('native-credential-seeding', async () => {
    const state = await evaluate('globalThis.__holi565')
    if (state?.failed) receipt.seedFailure = state.failed
    assert(!state?.failed, 'native credential producer failed; details withheld')
    return state?.seeded && state.receipt
  })
  receipt.seeded = true
  const before = await wait('production-google-restoration', async () => {
    const overview = await accounts(seeded.path)
    return overview?.state === 'connected' && overview
  })
  const clientEnvelope = await readFile(join(profile, 'google-client.enc'), 'utf8')
    .then((text) => JSON.parse(text))
    .catch(() => null)
  receipt.before = {
    googleConnected: false,
    clientSource: before.client.source,
    clientDiagnostic: {
      source: before.client.source,
      ownClientSelected: before.client.source === 'own',
      envelopeVersion:
        clientEnvelope && Number.isSafeInteger(clientEnvelope.v) ? clientEnvelope.v : null,
    },
  }
  assert(before.client.source === 'own', 'stored OAuth client not selected')
  receipt.before.googleConnected = true
  await wait('signed-in-window', () =>
    renderer('document.body.innerText.includes("holi-upgrade-fixture")'),
  )
  await evaluate(
    `(() => { const win = require('electron').BrowserWindow.getAllWindows()[0]; win.webContents.sendInputEvent({type:'keyDown', keyCode:',', modifiers:['meta']}); win.webContents.sendInputEvent({type:'keyUp', keyCode:',', modifiers:['meta']}); })()`,
  )
  let beforeWindowId
  const connectedBefore = `(() => {
    const visible = (element) => { const style = getComputedStyle(element), rect = element.getBoundingClientRect(); return style.visibility !== 'hidden' && style.display !== 'none' && rect.width > 0 && rect.height > 0; };
    const heading = [...document.querySelectorAll('h1,h2,h3,[role=heading]')].some(e => visible(e) && e.textContent.trim() === 'Connections');
    const control = [...document.querySelectorAll('button[aria-label="Disconnect this vault"]')].find(e => visible(e) && !e.disabled);
    const displayedControl = [...document.querySelectorAll('button[aria-label="Disconnect this vault"]')].find(visible);
    const row = (control ?? displayedControl)?.closest('[data-slot="item"]');
    const google = row && [...row.querySelectorAll('[data-slot="item-title"]')].some(e => visible(e) && e.textContent.trim() === 'Google');
    const email = row && [...row.querySelectorAll('span')].some(e => visible(e) && e.textContent.trim() === 'holi-upgrade-fixture@example.invalid');
    const dialog = [...document.querySelectorAll('[role=dialog],[role=alertdialog]')].some(visible);
    const navigation = [...document.querySelectorAll('[aria-label="Settings"] button')].filter(e => e.textContent.trim() === 'Connections');
    const googleCards = [...document.querySelectorAll('[data-slot="item"]')].filter(card => [...card.querySelectorAll('[data-slot="item-title"]')].some(e => visible(e) && e.textContent.trim() === 'Google'));
    const retryButtons = googleCards.length === 1 ? [...googleCards[0].querySelectorAll('button')].filter(e => visible(e) && e.textContent.trim() === 'Retry' && !e.disabled) : [];
    const retryableGoogleReadFailure = Boolean(heading && navigation.some(e => visible(e) && e.getAttribute('aria-current') === 'page') && !dialog && ![...document.querySelectorAll('[data-slot="settings-view"]')].some(e => e.inert || e.getAttribute('aria-hidden') === 'true') && googleCards.length === 1 && googleCards[0].textContent.includes('Could not read the Google connection.') && retryButtons.length === 1);
    return {
      retryableGoogleReadFailure,
      connected: Boolean(heading && control && google && email && !dialog),
      headingVisible: Boolean(heading),
      disconnectEnabled: Boolean(control),
      disconnectPresent: [...document.querySelectorAll('button[aria-label="Disconnect this vault"]')].some(visible),
      googleVisible: Boolean(google),
      emailVisible: Boolean(email),
      blockingDialog: Boolean(dialog),
      connectionsNavigationPresent: navigation.some(visible),
      connectionsNavigationCurrent: navigation.some(e => visible(e) && e.getAttribute('aria-current') === 'page'),
      settingsInert: [...document.querySelectorAll('[data-slot="settings-view"]')].some(e => e.inert || e.getAttribute('aria-hidden') === 'true'),
    };
  })()`
  await wait('connections-navigation', () => click('Connections'))
  await waitForBeforePanel({
    wait,
    receipt,
    evidenceDirectory: evidence,
    probe: async () => {
      const deferred = await renderer(`(() => {
        const dialog = [...document.querySelectorAll('[role=dialog],[role=alertdialog]')].find(element => element.getBoundingClientRect().width > 0 && element.textContent.includes('Restart Holi to install this update.'));
        const later = dialog && [...dialog.querySelectorAll('button')].find(button => button.textContent.trim() === 'Later' && !button.disabled);
        if (!later) return false;
        later.click(); return true;
      })()`)
      if (deferred) {
        receipt.before.updateDeferred = true
        return false
      }
      const windowId = await evaluate(
        `(() => { const windows = require('electron').BrowserWindow.getAllWindows(); return windows.length === 1 && !windows[0].isDestroyed() ? windows[0].id : null; })()`,
      )
      if (Number.isSafeInteger(windowId)) beforeWindowId ??= windowId
      return renderer(connectedBefore)
    },
    execute: (expression) => evaluate(expression),
    requests: () => evaluate('globalThis.__holi565.uiRequests()'),
    retryGoogle: () => retryBeforeGooglePanel({ execute: evaluate, windowId: beforeWindowId }),
  })
  await renderer(
    'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))',
  )
  assert(
    (await renderer(connectedBefore))?.connected === true,
    'Connections view changed before capture',
  )
  const image = await evaluate(
    `(async () => (await require('electron').BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'))()`,
  )
  assert(
    (await renderer(connectedBefore))?.connected === true,
    'Connections view changed during capture',
  )
  receipt.before.googleUiConnected = true
  await writeFile(join(evidence, 'before-google-connected.png'), Buffer.from(image, 'base64'))
  await wait('updates-navigation', () => click('Updates'))
  await renderer(
    'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))',
  )
  const manualCheck = await renderer(`(() => {
    const visible = (element) => {
      const style = getComputedStyle(element), rect = element.getBoundingClientRect();
      return style.visibility !== 'hidden' && style.display !== 'none' && rect.width > 0 && rect.height > 0;
    };
    const page = [...document.querySelectorAll('[data-slot="settings-view"]')].find(visible);
    if (!page || page.inert || page.getAttribute('aria-hidden') === 'true') return false;
    const buttons = [...page.querySelectorAll('button')].filter(button => visible(button) && !button.disabled && button.textContent.trim() === 'Check now');
    if (buttons.length !== 1) return false;
    buttons[0].click(); return true;
  })()`)
  assert(manualCheck === true, 'ordinary manual update check unavailable')
  receipt.oldAppPreparation.manualCheckAction = 'visible-updates-page-check-now'
  await wait(
    'real-update-ready',
    () =>
      renderer(`(() => {
      const visible = (element) => {
        const style = getComputedStyle(element), rect = element.getBoundingClientRect();
        return style.visibility !== 'hidden' && style.display !== 'none' && rect.width > 0 && rect.height > 0;
      };
      const targetVersion = ${JSON.stringify(candidateTarget?.version ?? releasedTarget?.version ?? newTag.slice(1))};
      const readyDialog = [...document.querySelectorAll('[role="dialog"],[role="alertdialog"]')].filter(visible);
      return readyDialog.length === 1
        ? readyDialog[0].textContent.includes('Holi ' + targetVersion + ' is ready')
        : readyDialog.length === 0 && [...document.querySelectorAll('[data-slot="settings-view"]')].some(page => visible(page) && !page.inert && page.getAttribute('aria-hidden') !== 'true' && [...page.querySelectorAll('button')].some(button => visible(button) && !button.disabled && button.textContent.trim() === 'Restart to update'));
    })()`),
    600_000,
  )
  return seeded
}

async function main() {
  if (
    process.argv.length === 6 &&
    process.argv[2] === '--candidate-dir' &&
    process.argv[4] === '--reviewed-sha'
  ) {
    assert(
      process.env.HOLI_CONNECTION_TEST_MODE === 'true',
      'candidate artifacts require explicit manual test mode',
    )
    assert(
      process.argv[3] === 'candidate',
      'candidate artifacts must use the workflow candidate directory',
    )
    candidateArtifactDirectory = process.argv[3]
    reviewedCandidateSha = process.argv[5]
  } else {
    releasedArgs = process.argv.slice(2)
  }
  assert(
    process.env.GITHUB_ACTIONS === 'true' &&
      process.env.RUNNER_ENVIRONMENT === 'github-hosted' &&
      process.platform === 'darwin' &&
      process.arch === 'arm64' &&
      userInfo().username === 'runner',
    'requires a fresh GitHub-hosted macOS arm64 runner; local execution is forbidden',
  )
  profile = join(homedir(), 'Library', 'Application Support', 'Holi')
  vaultRoot = join(homedir(), 'Holi')
  assert(
    (await absent(profile)) &&
      (await absent(vaultRoot)) &&
      (await absent('/Applications/Holi.app')),
    'refusing existing Holi data or installation',
  )
  const running = await command('/usr/bin/pgrep', ['-x', 'Holi']).catch((error) => {
    if (error.code === 1) return { stdout: '' }
    throw error
  })
  assert(!running.stdout.trim(), 'refusing an existing Holi process')
  const shipit = await command('/usr/bin/pgrep', ['-f', 'ai.syv.holi.ShipIt']).catch((error) => {
    if (error.code === 1) return { stdout: '' }
    throw error
  })
  assert(!shipit.stdout.trim(), 'refusing an existing Holi installer')
  const disk = await statfs(tmpdir())
  assert(disk.bavail * disk.bsize >= 6 * 1024 ** 3, 'insufficient native fixture disk space')
  assert(process.env.RUNNER_TEMP, 'RUNNER_TEMP is required')
  evidence = join(process.env.RUNNER_TEMP, 'holi-565-evidence')
  await mkdir(evidence, { mode: 0o700 })
  if (candidateArtifactDirectory) {
    const workflowRef = process.env.GITHUB_WORKFLOW_REF ?? ''
    const workflowSha = process.env.GITHUB_WORKFLOW_SHA || process.env.GITHUB_SHA
    const live = JSON.parse((await command('gh', ['api', 'repos/syv-ai/holi/pulls/729'])).stdout)
    validateCandidateDispatch({
      eventName: process.env.GITHUB_EVENT_NAME,
      mode: 'connection-test',
      repository: process.env.GITHUB_REPOSITORY,
      workflow: workflowRef.split('@')[0],
      workflowRef,
      ref: process.env.GITHUB_REF,
      workflowSha: process.env.GITHUB_SHA,
      workflowDefinitionSha: workflowSha,
      pullRequest: 729,
      branch: live.head.ref,
      liveHeadRepository: live.head.repo.full_name,
      reviewedSha: reviewedCandidateSha,
      sourceSha: (
        await command('/usr/bin/git', ['rev-parse', 'HEAD'], { cwd: process.cwd() })
      ).stdout.trim(),
      liveHeadSha: live.head.sha,
    })
    candidateTarget = await validateCandidateArtifact(
      candidateArtifactDirectory,
      reviewedCandidateSha,
      inspectCandidateArchive,
    )
    receipt.candidate = { sourceSha: candidateTarget.sourceSha, version: candidateTarget.version }
    await checkpoint('verified-current-fix-candidate')
  }
  if (releasedArgs) {
    releasedTarget = await resolveReleasedTarget(
      {
        args: releasedArgs,
        eventName: process.env.GITHUB_EVENT_NAME,
        repository: process.env.GITHUB_REPOSITORY,
      },
      async (endpoint) => JSON.parse((await command('gh', ['api', endpoint])).stdout),
    )
    if (releasedTarget) {
      receipt.releasedTarget = releasedTarget.provenance
      await checkpoint('verified-published-release-target')
    }
  }
  root = await realpath(await mkdtemp(join(tmpdir(), 'holi-565-native-')))
  const scratch = join(root, 'installer-guard')
  await mkdir(scratch, { mode: 0o700 })
  const binary = join(scratch, 'upgrade-installer')
  await command('/usr/bin/xcrun', [
    'swiftc',
    join(desktop, 'scripts', 'upgrade-installer.swift'),
    '-o',
    binary,
  ])
  firstObserverBinary = join(scratch, 'upgrade-first-target')
  await owned.run(
    '/usr/bin/xcrun',
    [
      'swiftc',
      '-parse-as-library',
      join(desktop, 'scripts', 'upgrade-first-target.swift'),
      '-o',
      firstObserverBinary,
    ],
    { timeoutMs: 60_000, signal: abort.signal, label: 'compile owned first-target observer' },
  )
  const label = 'ai.syv.holi.ShipIt'
  installer = createUpgradeInstaller({
    binary,
    artifact: join(root, 'installed', 'Holi.app'),
    statePath: installerStatePath(label),
    label,
  })
  await installer.assertAbsent()
  installerGuardReady = true
  const { bundle, feedUrl } = await prepareSignedArtifacts()
  // ShipIt deliberately relaunches without our argv/environment. Only this fresh
  // disposable OS account makes its normal default-profile launch safe.
  await mkdir(profile, { recursive: true, mode: 0o700 })
  await mkdir(vaultRoot, { recursive: true, mode: 0o700 })
  ownsProfile = true
  const updatePreferencesPath = join(profile, 'updates.json')
  await writeFile(updatePreferencesPath, JSON.stringify({ enabled: false, channel: 'dev' }))
  const updatePreferences = JSON.parse(await readFile(updatePreferencesPath, 'utf8'))
  assert(
    updatePreferences.enabled === false && updatePreferences.channel === 'dev',
    'ordinary automatic updates preference was not persisted',
  )
  receipt.oldAppPreparation = {
    automaticUpdatesDisabled: true,
    channel: 'dev',
    persisted: true,
    manualCheckAction: null,
    installAction: null,
  }
  const child = owned.start(
    join(artifact, 'Contents', 'MacOS', 'Holi'),
    ['--inspect-brk=127.0.0.1:0'],
    {
      cwd: root,
      env: {
        HOME: homedir(),
        PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
        TMPDIR: tmpdir(),
        ...providers.env,
      },
    },
  )
  appStarted = true
  await attach(child)
  const initial = await evaluate(
    `(() => {
    const { app } = require('electron');
    return { packaged: app.isPackaged, version: app.getVersion(), profile: app.getPath('userData') };
  })()`,
  )
  assert(
    initial.packaged && initial.version === '0.8.1-dev.275' && initial.profile === profile,
    'unexpected packaged app profile/version',
  )
  await evaluate(
    `(() => {
    const { app } = require('electron');
    require('electron-updater').autoUpdater.setFeedURL({ provider: 'generic', url: ${JSON.stringify(feedUrl)} });
    const fs = require('node:fs/promises');
    const original = fs.readFile;
    let release;
    const seeded = new Promise(resolve => { release = resolve; });
    globalThis.__holi565 = { seeded: false };
    // Install before production registers IPC, with the seed identity already known.
    globalThis.__holi565.uiRequests = (${observeUpgradeUiRequests.toString()})(require('electron').ipcMain, ${JSON.stringify(fixtureRemote)});
    fs.readFile = async function(file, ...args) {
      if (String(file) === ${JSON.stringify(join(profile, 'github-auth.enc'))}) await seeded;
      return original.call(this, file, ...args);
    };
    app.once('ready', async () => {
      try {
        globalThis.__holi565.receipt = await require(${JSON.stringify(join(bundle, 'producer.cjs'))}).seedConnections(${JSON.stringify(profile)}, ${JSON.stringify(vaultRoot)}, ${JSON.stringify(fixtureRemote)});
        globalThis.__holi565.seeded = true;
      } catch (error) { globalThis.__holi565.failed = { type: error.name, code: /^[A-Z_]+$/.test(error.code || '') ? error.code : null }; }
      finally { fs.readFile = original; release(); }
    });
    return true;
  })()`,
  )
  uiDiagnosticsActive = true
  await inspector.resume()
  const seeded = await observeBeforeUpgrade()
  await captureUpgradeUiRequests({
    execute: (expression) => evaluate(expression),
    receipt,
    persist: () => checkpoint(receipt.phase),
  })
  uiDiagnosticsActive = false
  // A normal DOM click invokes the renderer's install atom, tRPC mutation and
  // main's guarded shutdown. No installer/download method is replaced.
  upgradeNotBeforeMicros = Date.now() * 1000
  const installAction = await installReadyUpdate()
  assert(installAction, 'unique visible ready-update install action unavailable')
  receipt.oldAppPreparation.installAction = installAction
  inspector.close()
  inspector = null
  await checkpoint('native-shipit-replacement')
  failureOperation = 'old-app-exit'
  await wait('old-app-exit', () => child.child.exitCode !== null, 120_000)
  failureOperation = 'new-process-discovery'
  const newPid = await wait(
    'new-process-launch',
    async () => (await ownAppPids()).find((pid) => pid !== child.child.pid),
    180_000,
  )
  firstTargetPid = newPid
  failureOperation = 'native-identity'
  const firstIdentity = JSON.parse(
    (
      await owned.run(firstObserverBinary, [], {
        input: JSON.stringify({
          action: 'identify',
          fixtureRoot: root,
          bundlePath: artifact,
          teamIdentifier: team,
          pid: newPid,
          notBeforeMicros: upgradeNotBeforeMicros,
        }),
        signal: abort.signal,
        label: 'anchor first-target identity',
      })
    ).output,
  )
  assert(
    firstIdentity.outcome === 'identified' &&
      firstIdentity.pid === newPid &&
      firstIdentity.uid === process.getuid() &&
      firstIdentity.signatureVerified === true &&
      Number.isSafeInteger(firstIdentity.startMicros) &&
      firstIdentity.startMicros >= upgradeNotBeforeMicros,
    'first-target identity unavailable',
  )
  firstTargetIdentity = firstIdentity
  receipt.firstTargetIdentity = firstIdentity
  failureOperation = 'installed-build-read'
  const installedBuild = (
    await command('/usr/bin/plutil', [
      '-extract',
      'CFBundleVersion',
      'raw',
      '-o',
      '-',
      join(artifact, 'Contents', 'Info.plist'),
    ])
  ).stdout.trim()
  failureOperation = 'codesign-verify'
  await command('/usr/bin/codesign', ['--verify', '--deep', '--strict', artifact])
  failureOperation = 'codesign-team'
  const afterSignature = await command('/usr/bin/codesign', ['-dv', '--verbose=4', artifact])
  assert(afterSignature.stderr.includes(`TeamIdentifier=${team}`), 'updated app identity changed')
  if (candidateTarget) {
    failureOperation = 'candidate-read'
    const plist = join(artifact, 'Contents', 'Info.plist')
    const readPlist = async (key) =>
      (await command('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', plist])).stdout.trim()
    const installedMetadata = {
      signatureVerified: afterSignature.stderr.includes(`TeamIdentifier=${team}`),
      teamIdentifier: afterSignature.stderr.match(/TeamIdentifier=([A-Z0-9]+)/)?.[1],
      sourceSha: await readPlist('HoliUpgradeSourceSha'),
      version: await readPlist('HoliUpgradeVersion'),
      bundleVersion: installedBuild,
    }
    failureOperation = 'candidate-validate'
    validateCandidateBundleMetadata(installedMetadata, candidateTarget)
  } else {
    assert(
      installedBuild === (releasedTarget?.bundleVersion ?? '276'),
      'installed version is not the verified target',
    )
  }
  receipt.upgrade = { installedBuild, freshProcess: true, signatureVerified: true }
  failureOperation = 'first-target-observation'
  const firstEvidence = join(root, 'first-target-evidence')
  await mkdir(firstEvidence, { mode: 0o700 })
  receipt.firstTargetObservation = await observeFirstTargetConnections({
    run: owned.run,
    helper: firstObserverBinary,
    fixtureRoot: root,
    bundlePath: artifact,
    teamIdentifier: team,
    pid: newPid,
    notBeforeMicros: upgradeNotBeforeMicros,
    expectedStartMicros: firstTargetIdentity.startMicros,
    profile,
    vaultPath: seeded.path,
    remote: seeded.remote,
    evidenceDirectory: firstEvidence,
    email: 'holi-upgrade-fixture@example.invalid',
    signal: abort.signal,
  })
  const providerDiagnosticScreenshots =
    receipt.firstTargetObservation.partialDiagnostics?.screenshots
  if (Array.isArray(providerDiagnosticScreenshots)) {
    const allowed = new Set([
      'first-target-google-connected.png',
      'first-target-github-account.png',
      'first-target-speech-service.png',
      'first-target-ui-unasserted.png',
    ])
    for (const name of providerDiagnosticScreenshots) {
      assert(allowed.has(name), 'unexpected provider diagnostic image')
      await copyFile(join(firstEvidence, name), join(evidence, name))
    }
  }
  await checkpoint('first-target-observation')
  assert(
    receipt.firstTargetObservation.outcome === 'observed',
    'first-target observation incomplete',
  )
  for (const screenshot of receipt.firstTargetObservation.screenshots) {
    await copyFile(join(firstEvidence, screenshot), join(evidence, screenshot))
  }
  const beforeRefresh = providers.stats.requests.filter(
    (request) => request.path === '/token',
  ).length
  const agenda = await command(
    join(profile, 'bin', 'holi'),
    ['google', 'agenda', '--json', '--vault', seeded.remote],
    {
      cwd: seeded.path,
      env: { HOME: homedir(), PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
      timeout: 15_000,
    },
  )
  assert(Array.isArray(JSON.parse(agenda.stdout)), 'updated account could not read its calendar')
  const afterRefresh = providers.stats.requests.filter(
    (request) => request.path === '/token',
  ).length
  assert(afterRefresh > beforeRefresh, 'updated account did not refresh its expired access token')
  receipt.providerRequests = providers.stats.requests
  receipt.restored = {
    googleAccountStateStored: true,
    ownClientSelected: true,
    expiredTokenRefreshed: true,
  }
  receipt.newProcessObserved = true
  const proof = JSON.parse(
    (
      await owned.run(firstObserverBinary, [], {
        input: JSON.stringify({
          action: 'identify',
          fixtureRoot: root,
          bundlePath: artifact,
          teamIdentifier: team,
          pid: newPid,
          notBeforeMicros: upgradeNotBeforeMicros,
          expectedStartMicros: receipt.firstTargetObservation.startMicros,
        }),
        signal: abort.signal,
        label: 'confirm first-target exit ownership',
      })
    ).output,
  )
  assert(
    proof.outcome === 'identified' &&
      proof.pid === newPid &&
      proof.startMicros === receipt.firstTargetObservation.startMicros,
    'first target changed before cleanup',
  )
  process.kill(newPid, 'SIGTERM')
  await wait('first-relaunch-exit', async () => (await ownAppPids()).length === 0, 30_000)
  const audit = owned.start(
    join(artifact, 'Contents', 'MacOS', 'Holi'),
    ['--inspect-brk=127.0.0.1:0'],
    {
      cwd: root,
      env: {
        HOME: homedir(),
        PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
        TMPDIR: tmpdir(),
        ...providers.env,
      },
    },
  )
  await attach(audit)
  await evaluate(
    `(() => {
    const { app } = require('electron');
    const fs = require('node:fs/promises');
    const original = fs.readFile;
    let release;
    const inspected = new Promise(resolve => { release = resolve; });
    globalThis.__holi565Audit = null;
    fs.readFile = async function(file, ...args) {
      if (String(file) === ${JSON.stringify(join(profile, 'github-auth.enc'))}) await inspected;
      return original.call(this, file, ...args);
    };
    app.once('ready', async () => {
      fs.readFile = original;
      try {
        globalThis.__holi565Audit = await require(${JSON.stringify(join(bundle, 'producer.cjs'))}).inspectConnections(${JSON.stringify(profile)}, ${JSON.stringify(seeded.remote)});
      } catch { globalThis.__holi565Audit = { failed: true }; }
      finally { release(); }
    });
    return { version: app.getVersion() };
  })()`,
  )
  await inspector.resume()
  receipt.nativeDecryptionCompatibility = {
    readerSource: 'checkout-bundled',
    host: 'updated-electron',
    outcomes: await wait('updated-electron-native-readers', () =>
      evaluate('globalThis.__holi565Audit'),
    ),
  }
  assert(
    ['github', 'google', 'client', 'vaultBinding', 'speech'].every(
      (key) => receipt.nativeDecryptionCompatibility.outcomes[key] === true,
    ),
    'a native credential reader did not restore its fixture connection',
  )
  await checkpoint('completed-stored-google-account-state')
}

try {
  await main()
} catch (error) {
  // Snapshot before cleanup drains/closes the inspector, including the 120s panel timeout.
  if (uiDiagnosticsActive && inspector && evidence) {
    await captureUpgradeUiRequests({
      execute: (expression) => inspector.evaluate(expression),
      receipt,
      persist: () => checkpoint(receipt.phase),
    }).catch(() => {})
  }
  if (evidence) {
    receipt.error = formatUpgradeFailure(failureOperation, error)
    receipt.failure =
      error instanceof assert.AssertionError
        ? 'workflow assertion failed'
        : receipt.timedOut
          ? 'workflow phase timeout'
          : 'workflow command failed'
    await checkpoint(receipt.phase).catch(() => {})
  }
  console.error('Connection upgrade did not complete; see sanitised result.json')
  process.exitCode = 1
} finally {
  const cleanup = await cleanupUpgradeFixture({
    resources: {
      installerGuardReady,
      installer,
      artifact,
      firstTargetPid,
      firstObserverBinary,
      upgradeNotBeforeMicros,
      firstTargetIdentity,
      team,
      root,
      inspector,
      launchKeys,
      providers,
      feed,
      appStarted,
      ownsProfile,
      profile,
      vaultRoot,
    },
    owned,
    command,
    runtimePids: ownRuntimePids,
  })
  Object.assign(receipt, cleanup.report)
  if (evidence) await checkpoint(receipt.phase).catch(() => {})
  if (cleanup.failed) {
    console.error('Owned upgrade fixture cleanup failed; see sanitised cleanup receipt')
    process.exitCode = 1
  }
}
