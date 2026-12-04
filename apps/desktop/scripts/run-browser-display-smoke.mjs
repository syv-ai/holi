import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { createOwnedProcesses } from './owned-processes.mjs'
import { createRequire } from 'node:module'
import { constants, readdirSync } from 'node:fs'
import { cp, mkdir, mkdtemp, rm, writeFile, readFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const evidence = resolve(
  process.argv.slice(2).find((argument) => argument !== '--') ??
    join(tmpdir(), `holi-553-evidence-${Date.now()}-${process.pid}`),
)
const fixture = join(desktop, 'scripts/browser-display-fixture')
const appHintsOnly = process.env.HOLI_509_APP_HINTS_ONLY === '1'
const appHintVideo = appHintsOnly && process.env.HOLI_509_RECORD_VIDEO === '1'
const childHintsAcceptance = process.env.HOLI_758_CHILD_HINTS === '1'
const childVimAcceptance = process.env.HOLI_671_CHILD_VIM === '1' || childHintsAcceptance
const hintsAcceptance = process.env.HOLI_524_HINTS === '1' || childHintsAcceptance
const toolbarAcceptance = !appHintsOnly && (process.env.HOLI_553_UI === '1' || hintsAcceptance)
const recordingPath = join(evidence, 'interaction.mp4')
const abortController = new AbortController()
const ownedProcesses = createOwnedProcesses({
  signal: abortController.signal,
  onChange: (pids) => console.log('browser display owned processes:', JSON.stringify(pids)),
})
let cancellationSignal
const onSignal = (signal) => {
  cancellationSignal ??= signal
  abortController.abort()
}
process.on('SIGINT', onSignal.bind(null, 'SIGINT'))
process.on('SIGTERM', onSignal.bind(null, 'SIGTERM'))
const ensureActive = () => {
  if (abortController.signal.aborted) throw new Error(`received ${cancellationSignal}`)
}
const runExternal = (command, args, options = {}) =>
  ownedProcesses.run(command, args, {
    ...options,
    signal: abortController.signal,
    timeoutMs: options.timeoutMs ?? 60_000,
    label: command,
  })
await mkdir(evidence, { recursive: true })
assert.equal(
  readdirSync(evidence).length,
  0,
  `native smoke evidence directory must be fresh: ${evidence}`,
)
const root = await mkdtemp(join(tmpdir(), 'holi-523-smoke-'))
const ownedAppName = `HoliSmoke-app-hints-${process.pid}-${randomUUID()}.app`
const ownedApp = join(root, ownedAppName)
let child
let closed
let log = ''
let failure
try {
  ensureActive()
  if (appHintVideo) {
    for (const executable of ['ffmpeg', 'ffprobe'])
      await runExternal(executable, ['-version'], { timeoutMs: 10_000 })
  }
  const fixtureRoot = join(root, 'app-frame-renderer')
  console.log('browser display build started')
  await runExternal(
    process.execPath,
    [join(desktop, 'scripts/browser-display-smoke-build.mjs'), root, evidence],
    { timeoutMs: 120_000 },
  )
  ensureActive()
  const electron = createRequire(import.meta.url)('electron')
  let launchBinary = electron
  if (process.platform === 'darwin') {
    const electronBundle = resolve(dirname(electron), '..', '..')
    await cp(electronBundle, ownedApp, {
      recursive: true,
      verbatimSymlinks: true,
      mode: constants.COPYFILE_FICLONE,
    }).catch(async (cloneError) => {
      await rm(ownedApp, { recursive: true, force: true })
      try {
        await cp(electronBundle, ownedApp, { recursive: true, verbatimSymlinks: true })
      } catch (copyError) {
        throw new AggregateError(
          [cloneError, copyError],
          'Could not create the owned Electron app copy',
        )
      }
    })
    const infoPlist = join(ownedApp, 'Contents', 'Info.plist')
    const bundleIdentifier = `com.holi.smoke.app-hints.${process.pid}.${randomUUID()}`
    await runExternal(
      '/usr/libexec/PlistBuddy',
      ['-c', `Set :CFBundleIdentifier ${bundleIdentifier}`, infoPlist],
      { timeoutMs: 10_000 },
    )
    await runExternal('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', ownedApp], {
      timeoutMs: 30_000,
    })
    launchBinary = join(ownedApp, 'Contents', 'MacOS', 'Electron')
  }
  const env = {
    ...process.env,
    NODE_PATH: [join(desktop, 'node_modules'), process.env.NODE_PATH]
      .filter(Boolean)
      .join(delimiter),
    HOLI_671_CHILD_VIM: childVimAcceptance ? '1' : '0',
    HOLI_473_ROOT: root,
    HOLI_473_EVIDENCE: evidence,
    HOLI_473_RENDERER: join(fixtureRoot, 'index.html'),
    HOLI_473_PRELOAD: join(root, 'production-preload.cjs'),
    HOLI_472_ROOT: root,
    HOLI_472_EVIDENCE: evidence,
    HOLI_553_RENDERER: join(root, 'renderer'),
    HOLI_553_PRELOAD: join(fixture, 'preload.cjs'),
    HOLI_553_SHA: execFileSync('git', ['rev-parse', 'HEAD'], {
      encoding: 'utf8',
      timeout: 10_000,
    }).trim(),
    HOLI_553_WORKTREE: execFileSync('git', ['rev-parse', '--show-toplevel'], {
      encoding: 'utf8',
      timeout: 10_000,
    }).trim(),
    HOLI_553_STATUS: execFileSync('git', ['status', '--porcelain'], {
      encoding: 'utf8',
      timeout: 10_000,
    }).trim(),
    HOLI_509_SOURCE_HASH: createHash('sha256')
      .update(
        [
          'scripts/app-hint-interactions.ts',
          'scripts/app-hint-recorder.ts',
          'scripts/app-frame-smoke.ts',
          'scripts/run-browser-display-smoke.mjs',
          'scripts/app-frame-renderer-fixture.tsx',
          'scripts/app-frame-renderer-fixture.css',
          'scripts/app-frame-renderer-fixture-api.ts',
          'src/plugins/apps/renderer/app-frame.tsx',
          'src/renderer/src/features/shell/host-hint-layer.tsx',
          'src/renderer/src/lib/host-hints.ts',
        ]
          .map((path) => `${path}\0${readFileSync(join(desktop, path))}`)
          .join('\0'),
      )
      .digest('hex'),
    HOLI_553_SOURCE_HASH: createHash('sha256')
      .update(
        [
          'apps/desktop/src/plugins/browser/main/page-script.js',
          'apps/desktop/src/plugins/browser/main/pages.ts',
          'apps/desktop/src/plugins/browser/main/child-frame-vim.ts',
          'apps/desktop/src/plugins/browser/main/frame-addressing.ts',
          'apps/desktop/src/plugins/browser/main/frame-context-runtime.ts',
          'apps/desktop/src/plugins/browser/main/frame-context-metadata.ts',
          'apps/desktop/src/plugins/browser/main/frame-context-native-probes.ts',
          'apps/desktop/src/plugins/browser/main/frame-context-session-owner.ts',
          'apps/desktop/src/plugins/browser/main/frame-context-cancellation.ts',
          'apps/desktop/src/plugins/browser/main/frame-hint-measure.ts',
          'apps/desktop/src/plugins/browser/main/capabilities.ts',
          'apps/desktop/src/plugins/browser/renderer/browser-hints.ts',
          'apps/desktop/src/renderer/src/features/shell/host-hint-layer.tsx',
          'apps/desktop/src/renderer/src/lib/host-hints.ts',
          'packages/shared/src/hint-presentation.ts',
          'apps/desktop/scripts/browser-display-fixture/entry.tsx',
          'apps/desktop/scripts/browser-display-smoke.ts',
          'apps/desktop/scripts/browser-display-fixture/toolbar-sequence.ts',
          'apps/desktop/scripts/browser-display-fixture/hints-sequence.ts',
          'apps/desktop/scripts/run-browser-display-smoke.mjs',
          'apps/desktop/scripts/browser-display-smoke-build.mjs',
        ]
          .map((path) => `${path}\0${readFileSync(join(desktop, '..', '..', path))}`)
          .join('\0'),
      )
      .digest('hex'),
  }
  delete env.ELECTRON_RUN_AS_NODE
  ensureActive()
  const launch = ownedProcesses.start(
    launchBinary,
    [...(childVimAcceptance ? ['--site-per-process'] : []), root],
    { env },
  )
  child = launch.child
  child.stdout.on('data', (chunk) => {
    log += chunk
    process.stdout.write(chunk)
  })
  child.stderr.on('data', (chunk) => {
    log += chunk
    process.stderr.write(chunk)
  })
  let timeout
  let code
  closed = launch.exited
  const abortWait = new Promise((_, reject) => {
    const abort = () => reject(new Error('Electron smoke cancelled'))
    if (abortController.signal.aborted) abort()
    else abortController.signal.addEventListener('abort', abort, { once: true })
  })
  try {
    const exit = await Promise.race([
      closed,
      abortWait,
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error('Electron smoke timed out')), 150_000)
      }),
    ])
    code = exit.code
  } finally {
    clearTimeout(timeout)
  }
  assert.equal(code, 0, 'native Electron browser display smoke failed')
  const result = JSON.parse(await readFile(join(evidence, 'result.json'), 'utf8'))
  assert.equal(result.ok, true)
  for (const check of [
    ...(appHintsOnly
      ? []
      : [
          'production-host-and-browser-activations',
          'electron43-webrequest-native-window-and-frame-provenance',
          'queued-native-action-expires-on-tab-hide',
          'queued-action-expires-across-return',
          'hidden-native-input-and-placement-are-inert',
          'hidden-popup-keeps-data-without-presentation',
          'stopping-a-preserves-b-native-view-and-capabilities',
          'departure-detaches-synchronously',
          'displayed-page-attached-with-loaded-content',
          ...(toolbarAcceptance
            ? [
                'production-host-and-browser-activations',
                'queued-native-action-expires-on-tab-hide',
                'queued-action-expires-across-return',
                'hidden-native-input-and-placement-are-inert',
                'hidden-popup-keeps-data-without-presentation',
                'stopping-a-preserves-b-native-view-and-capabilities',
                'departure-detaches-synchronously',
                'displayed-page-attached-with-loaded-content',
                'native-browser-vim-mode-navigation-insertion-undo-redo',
                'production-browser-surface-I-A-native-insertion-and-actual-mode',
                'native-same-vault-two-pane-tabs-own-input-and-mode-independently',
                'production-preference-disables-and-reenables-native-page',
                'production-overlay-restores-vim-with-fresh-attachment',
                'plaintext-host-rearms-after-overlay',
                'production-visible-hide-return-rearms-field',
                'plaintext-host-rearms-after-hide-return',
                'native-shell-zoom-keeps-mode-and-field-input',
                'native-reload-rejects-old-document-arm-and-reconfigures',
                'plaintext-host-rearms-after-reload',
                'native-navigation-reinitializes-current-document',
                'plaintext-host-rearms-after-navigation',
                'native-A-B-A-identical-tab-ids-retain-own-vim-context',
                'native-same-id-replacement-gets-fresh-vim-owner',
                'native-composition-preserves-unmodified-insert-path',
                'production-toolbar-native-interaction-light-dark-and-trusted-recording',
                'native-rich-contenteditable-recorded',
                'production-multiline-paragraph-div-br-inline-contenteditable-edit-history',
                'native-baseline-and-vim-rich-link-start-affinity-undo-redo',
                'plaintext-host-replacement-releases-old-owner',
              ]
            : []),
          'native-h-l-w-b-e-0-caret-dollar-and-i-a',
          'native-shift-selection-preserved-in-vim-normal-mode',
          'native-same-document-navigation-rearms-insert-mode',
          'native-aborted-navigation-recovers-surviving-document-configuration',
          'native-grapheme-safe-horizontal-motion',
          'native-j-k-vertical-column',
          'unsupported-password-number-readonly-contenteditable-shadow-frame-passthrough',
          'native-plaintext-only-motion-insert-and-native-undo-redo',
          'native-plaintext-selection-i-keeps-insert-before-selection-behavior',
          'native-rich-inline-motion-insert-undo-redo-preserves-formatting-and-link',
          'rich-css-loss-and-restoration-retains-native-key-ownership',
          'rich-href-loss-and-restoration-retains-native-key-ownership',
          'rich-inert-transition-releases-native-key-ownership',
          'native-rich-inline-ime-composition-retains-formatting-and-link',
          'native-plaintext-ime-composition-remains-native',
          'plaintext-live-preference-off-passes-native-typing',
          'plaintext-shape-loss-and-restoration-invalidates-normal-ownership',
          'plaintext-outside-selection-escape-passthrough-and-reset',
          'native-empty-host-and-contenteditable-disable-passthrough',
          'native-ime-composition-in-insert-mode',
          'preference-disable-reenable-controls-native-vim',
          'native-normal-escape-preserves-search-value',
          'native-leading-newline-line-start',
          'stale-vim-disable-request-rejected',
          'vim-rearms-after-native-reattachment',
          'hidden-authorized-page-read-type-and-press-work',
          'duplicate-page-ids-have-distinct-native-views',
          'return-requires-fresh-owner-placement',
          'same-id-reincarnation-rejects-stale-placement',
          'departure-to-null-removes-replacement',
          'pending-reconcile-stop-detaches-to-b',
          'pending-reconcile-stop-detaches-to-null',
          'pending-reconcile-stop-all-detaches-to-b',
          'pending-reconcile-stop-all-detaches-to-null',
        ]),
    'leased-real-app-frame-owner-a-resources',
    'production-injected-app-hints-filter-and-activate-a',
    'production-injected-app-hints-filter-and-activate-b',
    'production-command-runner-waits-for-command-script-a',
    'production-command-runner-waits-for-command-script-b',
    'actual-vault-app-screenshot-a',
    'native-svg-replacement-revokes-before-subsequent-capability-use-a',
    'revoked-app-lease-denied-a',
    'leased-real-app-frame-owner-b-resources',
    'actual-vault-app-screenshot-b',
    'production-app-frame-hostbridge-trpc-preload-and-main-app-door-read-a',
    'production-app-frame-native-f-hint-label-keys-activate-repeatedly-through-host-layer',
    'production-app-frame-open-closed-and-nested-shadow-editors-preserve-native-f',
    'production-app-frame-vim-off-preserves-native-guest-input-typing',
    'production-app-frame-mutation-overlay-hidden-show-reload-focus-cycle-discards-stale-hints',
    'production-app-frame-vim-disable-removes-native-hint-labels',
    'production-app-frame-wrong-source-message-has-no-capability-side-effect',
    'production-app-frame-old-nonce-after-replacement-has-no-side-effect-or-reply',
    'production-app-frame-hostbridge-trpc-preload-and-main-app-door-read-b',
    'production-app-frame-hidden-after-real-capture-rejects-stale-preview',
    'production-app-frame-fresh-visible-capture-saved-native-preview',
    'production-app-frame-overlay-without-layout-event-rejects-stale-capture-and-recovers',
    'production-app-frame-a-to-b-to-a-invalidates-delayed-real-capture',
    'production-app-frame-navigation-replacement-cannot-reach-hostbridge',
    'native-child-dom-removal-revokes-lease-and-suppresses-queued-bridge-reply',
    'root-renderer-reload-revokes-old-lease-and-fresh-frame-reads-own-note',
    'integrated-stop-a-rejects-held-resource-capture-and-door-preserves-b-native-lease',
    'integrated-restart-disable-reenable-a-preserves-b-app-door-and-native-origin',
    'native-svg-replacement-revokes-before-subsequent-capability-use-b',
    'revoked-app-lease-denied-b',
    'production-command-runner-result-a',
    'production-command-runner-result-b',
    'legacy-unleased-app-url-denied-a',
    'legacy-unleased-app-url-denied-b',
    'foreign-window-app-request-denied-a',
    'foreign-window-app-request-denied-b',
  ])
    assert(result.checks.includes(check), `missing native check: ${check}`)
  if (childVimAcceptance) {
    for (const check of [
      'native-child-vim-same-origin-frame-insert-report',
      'native-child-vim-nested-oopif-and-duplicate-owner-isolation',
      'native-child-vim-replacement-reset-and-preference-passthrough',
      'native-child-vim-late-mode-result-cannot-outlive-disable',
      'native-child-vim-held-normal-result-rejected-after-focus-aba',
      'native-child-vim-stale-disable-rejected-after-enable',
    ])
      assert(result.checks.includes(check), `missing native child editing check: ${check}`)
    const receipt = JSON.parse(await readFile(join(evidence, 'child-vim.json'), 'utf8'))
    assert.equal(receipt.ok, true)
    assert.equal(receipt.source, env.HOLI_553_SHA)
    assert.equal(receipt.sourceHash, env.HOLI_553_SOURCE_HASH)
    assert.equal(receipt.worktreeStatus, env.HOLI_553_STATUS)
    for (const theme of ['light', 'dark'])
      assert((await readFile(join(evidence, `child-vim-${theme}.png`))).length > 0)
  }
  assert(
    result.checks.length >= (toolbarAcceptance ? 47 : 30),
    'native smoke produced too few assertions',
  )
  if (appHintsOnly) assert.equal(result.checks.length, 34, 'app hint smoke must pass all 34 checks')
  if (hintsAcceptance) {
    const browserHintChecks = [
      'native-page-f-discovers-production-page-and-host-labels',
      'native-checkbox-and-aria-switch-discovery-with-trusted-activation',
      'body-button-link-focus-request-hints-with-trusted-activation',
      'waapi-target-movement-revokes-page-and-host-labels',
      'native-escape-retires-delayed-action-and-routes-exact-host-cancellation',
      'native-host-escape-cancels-selected-delayed-browser-action',
      'transparent-targets-and-ancestors-excluded-and-opacity-mutation-revokes',
      'native-prediscovery-escape-cancels-request-without-host-fallback',
      'installed-kbd-light-dark-and-custom-theme-presentation-matches-page',
      'native-prediscovery-overflow-releases-escape-input-and-fresh-capture',
      'page-label-activation-produces-trusted-native-button-click',
      'supported-field-handoff-enters-insert-and-receives-native-typing',
      'native-prefix-backspace-and-escape-clear-request-scoped-labels',
      'overlay-change-invalidates-page-and-host-labels',
      ...(childHintsAcceptance
        ? [
            'child-frame-ancestor-overflow-clipping-target-absent',
            'child-frame-page-overlay-occlusion-target-absent',
            'child-frame-unsupported-iframe-transform-target-absent',
            'direct-child-same-trusted-input-and-sibling-isolation',
            'nested-same-origin-frame-trusted-activation-and-document-isolation',
            'direct-child-same-peer-trusted-input-and-sibling-isolation',
            'child-frame-content-box-scaled-trusted-target-and-peer-isolation',
            'child-frame-border-box-scaled-trusted-target-and-peer-isolation',
            'direct-child-cross-a-trusted-input-and-sibling-isolation',
            'direct-child-cross-b-trusted-input-and-sibling-isolation',
            'nested-oopif-target-uses-trusted-input-in-intended-document',
            'direct-oopif-origin-f-backspace-escape',
            'direct-child-delayed-selection-cancelled-before-native-input',
            'direct-child-delayed-layout-translation-activation-retired',
            'direct-child-delayed-page-zoom-activation-retired',
            'direct-child-delayed-hide-return-activation-retired',
            'direct-child-delayed-displayed-a-b-a-activation-retired',
            'direct-child-delayed-child-navigation-activation-retired',
            'direct-child-cancel-after-delivered-press-drains-without-activation',
            'direct-child-rejected-press-ack-drains-and-next-click-works',
          ]
        : []),
      'hide-return-invalidates-old-page-and-host-labels',
      'page-dom-mutation-invalidates-visible-labels-and-actions',
      'native-page-scroll-invalidates-page-and-host-labels',
      'shell-zoom-invalidates-page-and-host-labels',
      'preference-off-insert-and-modified-keys-pass-through',
      'page-label-activation-produces-trusted-native-link-click',
      'native-page-light-dark-and-shell-evidence-captured',
      'hint-owned-navigation-replacement-rearms-current-document',
    ]
    for (const check of browserHintChecks)
      assert(result.checks.includes(check), `missing browser hint check: ${check}`)
    const hints = JSON.parse(await readFile(join(evidence, 'hints-result.json'), 'utf8'))
    assert.equal(hints.ok, true)
    assert.equal(hints.source, env.HOLI_553_SHA)
    assert.equal(hints.sourceHash, env.HOLI_553_SOURCE_HASH)
    assert.deepEqual(hints.runtimeErrors, [])
    if (childHintsAcceptance) {
      assert(
        hints.checks.includes('nested-oopif-target-uses-trusted-input-in-intended-document'),
        'child hint receipt is missing trusted nested-frame activation',
      )
      assert(
        ['child-hints-light.png', 'child-hints-dark.png'].every((name) =>
          hints.evidence.includes(name),
        ),
        'child hint receipt is missing child theme captures',
      )
      const childChecks = hints.checks.filter((check) => /child|nested-oopif/.test(check))
      assert(childChecks.length > 0, 'child hint receipt has no executed child checks')
      const childReceipt = {
        ok: true,
        source: hints.source,
        sourceHash: hints.sourceHash,
        checks: childChecks,
        screenshots: ['child-hints-light.png', 'child-hints-dark.png'],
      }
      await writeFile(join(evidence, 'child-hints.json'), JSON.stringify(childReceipt, null, 2))
      assert.equal(childReceipt.source, env.HOLI_553_SHA)
      assert.equal(childReceipt.sourceHash, env.HOLI_553_SOURCE_HASH)
      for (const name of childReceipt.screenshots)
        assert(
          (await stat(join(evidence, name))).size > 0,
          `missing child hint screenshot: ${name}`,
        )
    }
    const hintVideo = await runExternal(
      'ffmpeg',
      [
        '-y',
        '-framerate',
        '8',
        '-i',
        join(evidence, 'hints-frames/%05d.png'),
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart',
        join(evidence, 'hints-interaction.mp4'),
      ],
      { timeoutMs: 60_000 },
    )
    assert.equal(hintVideo.code, 0, `hints video encoding failed: ${hintVideo.output}`)
    assert((await stat(join(evidence, 'hints-interaction.mp4'))).size > 0)
    for (const name of hints.evidence)
      assert((await stat(join(evidence, name))).size > 0, `missing hints evidence: ${name}`)
  }
  let recording
  if (toolbarAcceptance) {
    recording = JSON.parse(await readFile(join(evidence, 'recording.json'), 'utf8'))
    assert(
      recording.frames > 0 &&
        recording.finalValue === 'one native two three!' &&
        recording.trusted.length > 10 &&
        recording.trusted.every((event) => event.trusted),
      'recording lacks trusted native input',
    )
    assert.equal(recording.source, env.HOLI_553_SHA, 'recording source HEAD mismatch')
    assert.equal(recording.sourceHash, env.HOLI_553_SOURCE_HASH, 'recording source hash mismatch')
    assert.equal(recording.worktree, env.HOLI_553_WORKTREE, 'recording worktree mismatch')
    assert.equal(
      recording.worktreeStatus,
      env.HOLI_553_STATUS,
      'recording worktree status mismatch',
    )
    const affinity = JSON.parse(await readFile(join(evidence, 'rich-affinity.json'), 'utf8'))
    assert.equal(affinity.baselineMode, 'disabled')
    assert.deepEqual(affinity.vimMarkup, affinity.markup)
    assert.deepEqual(affinity.vimAfterSelection, affinity.afterSelection)
    assert.deepEqual(affinity.beforeSelection, {
      node: '#text',
      parent: 'A',
      offset: 0,
      text: 'café🙂 link',
      collapsed: true,
    })
  }
  assert(
    typeof result.electron === 'string' && result.electron.length > 0,
    'missing Electron version',
  )
  assert(
    result.roots && result.roots.profile && result.roots.vaultA && result.roots.vaultB,
    'missing isolated roots',
  )
  assert.deepEqual(
    result.screenshots,
    [
      ...(appHintsOnly
        ? []
        : ['browser-before.png', 'browser-dark.png', 'shell-before.png', 'browser-after.png']),
      'vault-app-a.png',
      'vault-app-b.png',
      'app-frame-read-a.png',
      'app-frame-read-b.png',
      'app-frame-b-after-a-teardown.png',
      'app-hints-light.png',
      'app-hints-dark.png',
    ],
    'native smoke screenshot list is incomplete',
  )
  for (const name of result.screenshots) {
    assert((await stat(join(evidence, name))).size > 0, `missing screenshot: ${name}`)
  }
  if (appHintVideo) {
    const metadataPath = join(evidence, 'app-hints-recording.json')
    const recording = JSON.parse(await readFile(metadataPath, 'utf8'))
    assert.equal(recording.interactionCompleted, true)
    assert.deepEqual(recording.finalOutcomes, {
      actionCount: '2',
      inputValue: 'native',
      vimEnabled: false,
      hintsVisible: false,
    })
    assert.equal(recording.source, env.HOLI_553_SHA)
    assert.equal(recording.sourceHash, env.HOLI_509_SOURCE_HASH)
    assert.equal(recording.worktree, env.HOLI_553_WORKTREE)
    assert.equal(recording.worktreeStatus, env.HOLI_553_STATUS)
    assert(recording.frames >= 80 && recording.frames <= 900, 'implausible owned frame count')
    assert(recording.elapsedMs >= 10_000 && recording.elapsedMs <= 90_000)
    const videoPath = join(evidence, 'app-hints-interaction.mp4')
    const video = await runExternal(
      'ffmpeg',
      [
        '-y',
        '-f',
        'concat',
        '-safe',
        '1',
        '-i',
        join(root, 'app-hint-frames/frames.ffconcat'),
        '-fps_mode',
        'vfr',
        '-c:v',
        'libx264',
        '-crf',
        '25',
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart',
        videoPath,
      ],
      { timeoutMs: 60_000 },
    )
    assert.equal(video.code, 0, `owned video encoding failed: ${video.error ?? video.output}`)
    const size = (await stat(videoPath)).size
    assert(size > 0 && size <= 10 * 1024 * 1024, 'owned video must fit the 10 MB attachment limit')
    const probe = JSON.parse(
      (
        await runExternal(
          'ffprobe',
          [
            '-v',
            'error',
            '-select_streams',
            'v:0',
            '-count_frames',
            '-show_entries',
            'stream=width,height,nb_read_frames,duration:format=duration',
            '-of',
            'json',
            videoPath,
          ],
          { timeoutMs: 10_000 },
        )
      ).output,
    )
    const stream = probe.streams[0]
    assert(stream && Number(stream.nb_read_frames) >= recording.frames)
    assert(Number(stream.nb_read_frames) <= recording.frames + 1)
    assert(Math.abs(Number(probe.format.duration) * 1000 - recording.elapsedMs) < 250)
    assert.equal(stream.width, recording.dimensions.width)
    assert.equal(stream.height, recording.dimensions.height)
    await writeFile(
      metadataPath,
      JSON.stringify(
        {
          ...recording,
          checks: result.checks,
          screenshots: result.screenshots,
          electron: result.electron,
          video: { filename: 'app-hints-interaction.mp4', bytes: size, ...probe },
        },
        null,
        2,
      ),
    )
    console.log(`PASS owned app hint video: ${recording.frames} frames, ${size} bytes`)
  }
  if (toolbarAcceptance) {
    for (const name of ['ui-light.png', 'ui-dark.png'])
      assert((await stat(join(evidence, name))).size > 0, `missing screenshot: ${name}`)
    assert(
      (await stat(join(evidence, 'recording.json'))).size > 0,
      'missing native input recording',
    )
    const fps = recording.frames / (recording.elapsedMs / 1000)
    const video = await runExternal(
      'ffmpeg',
      [
        '-y',
        '-framerate',
        String(fps),
        '-i',
        join(evidence, 'frames/%05d.png'),
        '-frames:v',
        String(recording.frames),
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart',
        recordingPath,
      ],
      { timeoutMs: 60_000 },
    )
    assert.equal(video.code, 0, `video encoding failed: ${video.output}`)
    assert((await stat(recordingPath)).size > 0, 'video artifact is empty')
  }
} catch (error) {
  failure = error
} finally {
  const cleanupFailures = []
  const attempt = async (label, work) => {
    try {
      await work()
    } catch (error) {
      cleanupFailures.push(label + ': ' + error.message)
    }
  }
  // Windows needs taskkill's tree semantics; the shared helper is PID-only there.
  if (process.platform === 'win32') {
    for (const pid of ownedProcesses.remainingPids) {
      await attempt('Windows process tree ' + pid, async () => {
        await new Promise((resolveKill, reject) => {
          const kill = spawn('taskkill', ['/pid', String(pid), '/t', '/f'], { stdio: 'ignore' })
          kill.once('error', reject)
          kill.once('close', resolveKill)
        })
      })
    }
  }
  await attempt('owned process shutdown', () => ownedProcesses.stopAll())
  await attempt('log receipt', () => writeFile(join(evidence, 'electron-smoke.log'), log))
  let runtimeRemoved = false
  let ownedAppRemoved = false
  if (ownedProcesses.size === 0) {
    await attempt('runtime removal', async () => {
      await rm(root, { recursive: true, force: true })
      runtimeRemoved = true
    })
    await attempt('owned app check', async () => {
      ownedAppRemoved = await stat(ownedApp).then(
        () => false,
        (error) => {
          if (error.code === 'ENOENT') return true
          throw error
        },
      )
    })
  }
  await writeFile(
    join(evidence, 'cleanup.json'),
    JSON.stringify(
      {
        runtimeRemoved,
        ownedAppRemoved,
        root,
        ownedApp,
        launcherPid: child?.pid ?? null,
        cancellationSignal: cancellationSignal ?? null,
        failures: cleanupFailures,
        remainingPids: ownedProcesses.remainingPids,
      },
      null,
      2,
    ),
  )
  if (cleanupFailures.length) {
    const cleanupError = new Error('cleanup failed: ' + cleanupFailures.join('; '))
    failure = failure ? new AggregateError([failure, cleanupError], failure.message) : cleanupError
  }
}
if (failure) throw failure
