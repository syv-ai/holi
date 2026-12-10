import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createMdxSmokeClient } from './mdx-native-smoke-client.mjs'

const remote = 'fixture/isolated-mdx'
const path = 'notes/fixture.mdx'
const bounds = { x: 360, y: 120, width: 640, height: 360 }
const moved = { ...bounds, x: 386, width: 600 }
const stale = /unavailable|cancel|supersed|current/i
const unauthorized = /only to the current Holi application document/i
const empty = {
  origin: 'null',
  cookies: 0,
  denials: Object.fromEntries(
    ['local', 'session', 'cookie', 'database', 'cache'].flatMap((storage) =>
      ['Read', 'Write'].map((operation) => [storage + operation, 'SecurityError']),
    ),
  ),
}

const sha256 = (contents) => createHash('sha256').update(contents).digest('hex')

async function proveOrderedPresentation({ openEpoch, call, probe, ui, saveImage, saveVideo }) {
  const idle = { kind: 'idle' }
  const loading = { kind: 'loading' }
  const ready = { kind: 'ready' }
  const failure = { kind: 'error', reason: 'guest' }
  const initial = { x: 410, y: 145, width: 590, height: 330 }
  const relocated = { x: 350, y: 225, width: 550, height: 300 }
  const rect = { x: 320, y: 92, width: 700, height: 460 }
  const placement = (reference, revision, bounds, theme) => ({
    ...reference,
    revision,
    bounds,
    theme,
  })
  const send = async ({ lease, generation, id, epoch, ...intent }, expected) => {
    const state = await call('presentExecution', { lease, generation, id, epoch, ...intent })
    const receipt = { epoch, ...intent, state }
    assert.deepEqual(state, expected, JSON.stringify(receipt))
    return receipt
  }
  const stateOf = (ref) => call('executionState', ref, 'query')
  const waitState = async (ref, expected) => {
    const state = await ui.waitFor(async () => {
      const state = await stateOf(ref)
      return state.kind !== 'loading' && state
    }, `epoch ${ref.epoch} leaves loading`)
    assert.deepEqual(state, expected)
    return state
  }
  const pausedGuest = async (ref, index) => {
    const launches = await ui.waitFor(
      async () => {
        const launches = await probe('startup')
        return launches[index]?.pauses && launches
      },
      `epoch ${ref.epoch} evaluates its startup dependency`,
      5000,
    )
    assert.equal(launches.length, index + 1, 'An unexpected guest started')
    const launch = launches[index]
    assert.deepEqual(launch, {
      id: launch.id,
      pauses: 1,
      release: null,
      destroyed: false,
      attachments: [],
    })
    assert.deepEqual(await stateOf(ref), loading)
    assert.equal(await probe('current'), null, 'Guest attached before rendering')
    return { id: launch.id }
  }
  const visible = async (ref, guest, bounds, theme, counter) => {
    const state = await stateOf(ref)
    const current = await probe('current')
    assert.deepEqual(state, ready)
    assert.deepEqual(current, { id: guest.id, bounds })
    const observed = await probe('state', guest)
    assert.equal(observed.theme, theme)
    assert.equal(observed.dark, theme === 'dark')
    assert.equal(observed.counter, counter)
    return {
      ...current,
      theme: observed.theme,
      firstTheme: observed.firstTheme,
      counter: observed.counter,
      state,
    }
  }
  const retired = async (ref, guest, expected = idle) => {
    const current = await probe('current')
    const state = await stateOf(ref)
    const destroyed = await probe('closed', guest)
    assert.equal(current, null)
    assert.deepEqual(state, expected)
    assert(destroyed, 'Retirement did not destroy the guest')
    return { id: guest.id, current, state, destroyed }
  }
  const frames = []
  const evidence = []
  const started = performance.now()
  const frame = async (filename, color) => {
    const capture = () => probe('capture-placement', { rect })
    const { png, sample } = color
      ? await ui.waitFor(
          async () => {
            const captured = await capture()
            return (
              captured.sample?.every((channel, i) => Math.abs(channel - color[i]) <= 4) && captured
            )
          },
          'native guest pixels in the expected theme',
          5000,
        )
      : await capture()
    if (!color) assert.equal(sample, undefined, 'Retired frame still contains a native guest')
    const image = Buffer.from(png, 'base64')
    const timestamp = (performance.now() - started) / 1000
    frames.push({ image, timestamp })
    if (!filename) return
    await saveImage(filename, image)
    evidence.push({ filename, timestamp, ...(sample && { rgb: sample }) })
    await ui.delay(1000)
  }

  await probe('watch-startup')
  try {
    const hidden = openEpoch()
    const hiddenStart = await send(placement(hidden, 1, bounds, 'light'), loading)
    const hiddenGuest = await pausedGuest(hidden, 0)
    const hideWhilePending = await send(placement(hidden, 2, null, 'light'), idle)
    const hiddenGuestRetired = await retired(hidden, hiddenGuest)
    const hiddenReopen = await send(placement(hidden, 3, bounds, 'dark'), idle)

    const shown = openEpoch()
    const show = await send(placement(shown, 1, bounds, 'light'), loading)
    const shownGuest = await pausedGuest(shown, 1)
    const latestPending = placement(shown, 4, initial, 'dark')
    const pendingUpdate = await send(latestPending, loading)
    const duplicatePending = await send(latestPending, loading)
    assert.deepEqual(await pausedGuest(shown, 1), shownGuest)
    await probe('release-startup', { ...shownGuest, outcome: 'render' })
    await waitState(shown, ready)
    const firstAttachment = await visible(shown, shownGuest, initial, 'dark', 'Count: 0')
    assert.equal(firstAttachment.firstTheme, 'dark')
    assert.deepEqual((await probe('startup'))[1].attachments, [
      { bounds: initial, acknowledgedTheme: 'dark' },
    ])
    await frame('execution-ordered-first-attachment.png', [23, 35, 57])

    await probe('click', shownGuest)
    await ui.waitFor(
      async () => (await probe('state', shownGuest)).counter === 'Count: 1',
      'trusted guest state before relocation',
    )
    const move = placement(shown, 5, relocated, 'light')
    const relocation = await send(move, ready)
    await ui.waitFor(
      async () => (await probe('state', shownGuest)).theme === 'light',
      'relocated guest light theme',
    )
    const afterRelocation = await visible(shown, shownGuest, relocated, 'light', 'Count: 1')
    await frame('execution-ordered-relocated.png', [239, 246, 255])

    const ignored = []
    for (const [intent, expected] of [
      [move, ready],
      [placement(shown, 2, bounds, 'dark'), ready],
      [placement(shown, 3, null, 'dark'), ready],
      [placement(hidden, 99, bounds, 'dark'), idle],
      [placement(hidden, 100, null, 'dark'), idle],
    ]) {
      ignored.push({
        intent: await send(intent, expected),
        observed: await visible(shown, shownGuest, relocated, 'light', 'Count: 1'),
      })
    }
    await probe('click', shownGuest)
    await ui.waitFor(
      async () => (await probe('state', shownGuest)).counter === 'Count: 2',
      'trusted guest input after stale hide',
    )
    const afterStaleHide = await visible(shown, shownGuest, relocated, 'light', 'Count: 2')
    await frame('execution-ordered-stale-hide-refused.png', [239, 246, 255])
    const finalHide = await send(placement(shown, 6, null, 'light'), idle)
    const shownGuestRetired = await retired(shown, shownGuest)
    const shownReopen = await send(placement(shown, 7, relocated, 'light'), idle)
    await frame('execution-ordered-retired.png')
    await frame()
    await saveVideo('execution-ordered-presentation.webm', frames)

    const failed = openEpoch()
    const failedStart = await send(placement(failed, 1, bounds, 'light'), loading)
    const failedGuest = await pausedGuest(failed, 2)
    await probe('release-startup', { ...failedGuest, outcome: 'fail' })
    await waitState(failed, failure)
    await ui.waitFor(() => probe('closed', failedGuest), 'failed startup guest destruction')
    const failedUpdate = await send(placement(failed, 2, relocated, 'dark'), failure)
    const failedGuestRetired = await retired(failed, failedGuest, failure)

    const retry = openEpoch()
    const retryStart = await send(placement(retry, 1, relocated, 'dark'), loading)
    const retryGuest = await pausedGuest(retry, 3)
    await probe('arm-render-pause', retryGuest)
    await probe('release-startup', { ...retryGuest, outcome: 'render' })
    await ui.waitFor(() => probe('render-paused', retryGuest), 'first mount before attachment')
    assert.equal(await probe('current'), null)
    assert.deepEqual(await stateOf(retry), loading)
    const mounted = await probe('state', retryGuest)
    assert.equal(mounted.firstTheme, 'dark')
    assert.equal(mounted.theme, 'dark')
    assert.equal(mounted.dark, true)
    const lateTheme = await send(placement(retry, 2, relocated, 'light'), loading)
    let themeRaceSnapshot
    let nativeThemeEvent
    try {
      await probe('start-native-theme-gate', retryGuest)
      await probe('pause-native-theme', retryGuest)
      await send(placement(retry, 3, relocated, 'light'), loading)
      themeRaceSnapshot = await probe('native-theme-snapshot', retryGuest)
      await probe('release-render', retryGuest)
      const stateDuringNativeThemeRace = await stateOf(retry)
      assert.deepEqual(
        { state: stateDuringNativeThemeRace, ...themeRaceSnapshot },
        { state: loading, theme: 'dark', dark: true, nativeDark: false },
        `Late native theme race snapshot: ${JSON.stringify({ state: stateDuringNativeThemeRace, ...themeRaceSnapshot })}`,
      )
    } finally {
      await probe('resume-native-theme', retryGuest)
    }
    nativeThemeEvent = await probe('drain-native-theme-gate', retryGuest)
    assert.deepEqual(nativeThemeEvent, { dark: false, trusted: true })
    await waitState(retry, ready)
    const retryReady = await visible(retry, retryGuest, relocated, 'light', 'Count: 0')
    assert.equal(retryReady.firstTheme, 'dark')
    const retryHide = await send(placement(retry, 4, null, 'light'), idle)
    const retryGuestRetired = await retired(retry, retryGuest)
    const launches = await probe('startup')
    assert.deepEqual(launches, [
      { ...hiddenGuest, pauses: 1, release: null, destroyed: true, attachments: [] },
      {
        ...shownGuest,
        pauses: 1,
        release: 'render',
        destroyed: true,
        attachments: [{ bounds: initial, acknowledgedTheme: 'dark' }],
      },
      { ...failedGuest, pauses: 1, release: 'fail', destroyed: true, attachments: [] },
      {
        ...retryGuest,
        pauses: 1,
        release: 'render',
        destroyed: true,
        attachments: [{ bounds: relocated, acknowledgedTheme: 'light' }],
      },
    ])
    return {
      pendingHide: { hiddenStart, hideWhilePending, hiddenGuestRetired, hiddenReopen },
      ordered: {
        show,
        pendingUpdate,
        duplicatePending,
        firstAttachment,
        relocation,
        afterRelocation,
        ignored,
        afterStaleHide,
        finalHide,
        shownGuestRetired,
        shownReopen,
      },
      recovery: {
        failedStart,
        failedUpdate,
        failedGuestRetired,
        retryStart,
        mounted,
        lateTheme,
        retryReady,
        retryHide,
        retryGuestRetired,
      },
      launches,
      evidence: {
        capture: 'native owner and guest capturePage composited at observed view bounds',
        rect,
        frames: evidence,
        video: 'execution-ordered-presentation.webm',
      },
    }
  } finally {
    await probe('finish-startup')
  }
}

export async function runExecutionNativeAcceptance(
  page,
  { vault, source, checks, ui, report, reattach, saveImage, saveVideo },
) {
  let client = createMdxSmokeClient(page)
  const probe = (action, input = {}) =>
    page.evaluate(
      `window.holiSmoke.call('smoke:execution', ${JSON.stringify({ action, ...input })})`,
    )
  const foreign = (channel, operation) =>
    page.evaluate(`window.holiSmoke.call(${JSON.stringify(channel)}, ${JSON.stringify(operation)})`)
  const call = (name, input, type) => client.call(name, input, type)
  let epoch = 0
  let revision = 0
  let theme = 'light'
  const intent = (reference, bounds) => ({ ...reference, revision: ++revision, bounds, theme })
  const present = (reference, bounds) => call('presentExecution', intent(reference, bounds))
  const executionState = (reference) => call('executionState', reference, 'query')
  const status = () => call('status', { remote }, 'query')
  const acquire = async () => {
    const { context } = await status()
    assert(context, 'Missing authorization context')
    return call('acquireDiagnosticsLease', { remote, path, context })
  }
  const approve = async () => call('approve', { remote, context: (await status()).context })
  const publish = async (lease, generation, text = source) => {
    const { artifact, diagnostics } = await call('compileModules', {
      ...lease,
      generation,
      source: text,
    })
    assert.deepEqual(diagnostics, [])
    assert(artifact, 'The complete graph did not produce an executable artifact')
    return { ...lease, ...artifact }
  }
  const mounted = async (artifact, actual = bounds) => {
    const reference = { ...artifact, epoch: ++epoch }
    assert.deepEqual(await present(reference, actual), { kind: 'loading' })
    await ui.waitFor(async () => {
      const state = await executionState(reference)
      assert.notEqual(state.kind, 'error', 'Native execution failed to mount')
      return state.kind === 'ready'
    }, 'native execution is ready')
    const guest = await probe('current')
    assert.deepEqual(guest.bounds, actual)
    const state = await ui.waitFor(async () => {
      const state = await probe('state', guest)
      return state.counter && state.child ? state : null
    }, 'rendered MDX, JSX and both JS dependencies')
    assert.equal(state.counter, 'Count: 0')
    assert.equal(state.label, 'Left dependency')
    assert.equal(state.child, 'Right dependency')
    assert.deepEqual(state.globals, Array(8).fill('undefined'))
    assert(state.independentWindow, 'Guest has a reference to another window')
    assert.deepEqual(await probe('storage', guest), empty)
    return { reference, guest, artifact }
  }
  const denyCreation = (artifact) =>
    client.refuse(
      client.rpc(client.wire('presentExecution', intent({ ...artifact, epoch: ++epoch }, bounds))),
      'Retired artifact could create a native view',
      stale,
    )
  const dead = async ({ guest, reference }, name, state) => {
    await ui.waitFor(() => probe('closed', guest), `${name} WebContents destruction and detach`)
    if (state) {
      assert.equal((await executionState(reference)).kind, state)
      assert.equal((await present(reference, bounds)).kind, state)
    } else {
      await client.refuse(
        client.rpc(client.wire('presentExecution', intent(reference, bounds))),
        'Retired execution reference could place a native view',
        stale,
      )
    }
    checks.push(`${name} destroys the native guest and refuses stale placement`)
  }
  const install = async () => mounted(await publish(await acquire(), 1))
  const initial = await status()
  assert.equal(initial.trusted, false)
  await client.refuse(
    client.rpc(client.wire('acquireDiagnosticsLease', { remote, path, context: initial.context })),
    'Untrusted vault acquired an executable lease',
    stale,
  )
  await approve()
  let lease = await acquire()
  const artifact = await publish(lease, 1)
  report.document = { path, sha256: sha256(source) }
  for (const channel of ['smoke:other-document', 'smoke:subframe']) {
    await client.refuse(
      foreign(
        channel,
        client.wire('presentExecution', intent({ ...artifact, epoch: ++epoch }, bounds)),
      ),
      'Production IPC admitted a foreign window or subframe',
      unauthorized,
    )
  }
  assert.equal(await probe('current'), null)
  checks.push(
    'real foreign WebContents and preloaded subframe cannot create an authorized native view',
  )
  let first = await mounted(artifact)
  for (const channel of ['smoke:other-document', 'smoke:subframe']) {
    for (const [operation, input, type] of [
      ['presentExecution', intent(first.reference, moved)],
      ['presentExecution', intent(first.reference, null)],
      ['executionState', first.reference, 'query'],
    ]) {
      await client.refuse(
        foreign(channel, client.wire(operation, input, type)),
        `Foreign ${operation} was admitted`,
        unauthorized,
      )
      assert.deepEqual(
        await probe('current'),
        { id: first.guest.id, bounds },
        `${channel} ${operation} disturbed the authorized presentation`,
      )
    }
  }
  assert.deepEqual(await probe('current'), { id: first.guest.id, bounds })
  await present(first.reference, moved)
  assert.deepEqual(await probe('current'), { id: first.guest.id, bounds: moved })
  await present(first.reference, bounds)
  checks.push(
    'production IPC mounts and places the packaged MDX/JSX/JS graph with importer-scoped dependencies',
  )
  await saveImage(
    'execution-before-input.png',
    Buffer.from((await probe('capture', { ...first.guest, rect: bounds })).png, 'base64'),
  )
  report.network = await probe('policy', first.guest)
  checks.push(
    'native resource, navigation, download, permission, file transfer and egress denials with matched controls',
  )
  assert.equal((await probe('state', first.guest)).counter, 'Count: 1')
  assert.deepEqual(await probe('storage', first.guest), empty)
  assert.equal(await probe('seed-storage', first.guest), 1)

  const replaced = await mounted(artifact)
  assert(await probe('reused-session', { ...replaced.guest, priorId: first.guest.id }))
  await dead(first, 'replacement presentation', 'idle')
  assert.deepEqual(await present(first.reference, null), { kind: 'idle' })
  assert.deepEqual(await probe('current'), replaced.guest, 'Stale release affected the replacement')
  first = replaced
  checks.push(
    'opaque origin denies storage access; the reused memory-only partition has no default or retired cookies',
  )

  const frames = []
  const started = performance.now()
  const frame = async (name, current, expectedColor) => {
    const { png, sample } = await probe('capture', { id: current?.id, rect: bounds })
    if (expectedColor) {
      assert(
        sample.every((channel, index) => Math.abs(channel - expectedColor[index]) <= 4),
        'Native screenshot did not include the expected guest surface',
      )
    }
    if (name === 'execution-retired.png') assert.notDeepEqual(sample, [23, 35, 57])
    const image = Buffer.from(png, 'base64')
    frames.push({ image, timestamp: (performance.now() - started) / 1000 })
    if (name) await saveImage(name, image)
  }
  const x = (await probe('state', first.guest)).x
  await frame('execution-light.png', first.guest, [239, 246, 255])
  for (let i = 0; i < 5; i++) {
    await ui.delay(100)
    await frame(null, first.guest)
  }
  await ui.waitFor(
    async () => Math.abs((await probe('state', first.guest)).x - x) >= 15,
    'running native animation',
  )
  await probe('click', first.guest)
  await ui.waitFor(
    async () => (await probe('state', first.guest)).counter === 'Count: 1',
    'trusted native input changes the counter',
  )
  for (let i = 0; i < 5; i++) {
    await ui.delay(100)
    await frame(null, first.guest)
  }
  await page.evaluate("window.__mdxSmoke.theme('dark')")
  theme = 'dark'
  await present(first.reference, bounds)
  await ui.waitFor(
    async () => (await probe('state', first.guest)).theme === 'dark',
    'native dark appearance',
  )
  assert.equal((await probe('state', first.guest)).counter, 'Count: 1')
  await frame('execution-dark.png', first.guest, [23, 35, 57])
  await ui.delay(500)
  assert.deepEqual(await present(first.reference, null), { kind: 'idle' })
  assert(await probe('closed', first.guest), 'Execution release acknowledged before destruction')
  await dead(first, 'explicit execution release', 'idle')
  await frame('execution-retired.png')
  await ui.delay(800)
  await frame()
  await saveVideo('execution-counter-retirement.webm', frames)
  report.presentation = {
    trustedClick: true,
    animationAdvanced: true,
    themes: ['light', 'dark'],
    capture: 'native guest compositor surface and owner capturePage',
  }
  checks.push(
    'trusted native input and timed animation are captured through light, dark and retired frames',
  )

  const orderedLease = await acquire()
  const orderedSource = `import './startup.js'\n${source}`
  const orderedArtifact = await publish(orderedLease, 1, orderedSource)
  const { executionAsset } = await ui.windowStatus(page)
  report.orderedPresentation = {
    source: { path, sha256: sha256(orderedSource) },
    dependency: {
      path: 'notes/startup.js',
      sha256: sha256(await readFile(join(vault, 'notes/startup.js'))),
    },
    artifact: { id: orderedArtifact.id, generation: orderedArtifact.generation },
    runtime: executionAsset,
    ...(await proveOrderedPresentation({
      openEpoch: () => ({ ...orderedArtifact, epoch: ++epoch }),
      call,
      probe,
      ui,
      saveImage,
      saveVideo,
    })),
  }
  await call('releaseDiagnosticsLease', orderedLease)
  checks.push(
    'hiding before first render destroys the pending guest without any native attachment',
    'latest pending geometry and theme govern first attachment; stale and duplicate intents preserve the relocated guest',
    'failed startup remains failed for same-epoch geometry and retries only in a new epoch',
  )

  let live = await mounted(artifact)
  const republished = await publish(lease, 1, source + '\n\nReplacement generation\n')
  assert.notEqual(republished.id, artifact.id)
  await dead(live, 'same-generation compilation replacement')
  await denyCreation(artifact)
  live = await mounted(republished)
  await call('cancelCompile', { ...lease, generation: 1 })
  assert(await probe('closed', live.guest), 'Cancellation acknowledged before destruction')
  await dead(live, 'compile cancellation')
  await denyCreation(republished)
  live = await mounted(await publish(lease, 2))
  const failed = await call('compileModules', {
    ...lease,
    generation: 3,
    source: '# Invalid {1 + }',
  })
  assert(
    failed.diagnostics.length > 0 && !failed.artifact,
    'Broken MDX published an executable graph',
  )
  assert(
    await probe('closed', live.guest),
    'Failed compilation returned before prior guest destruction',
  )
  await dead(live, 'failed replacement compilation')
  await denyCreation(live.artifact)
  live = await mounted(await publish(lease, 4))
  await call('releaseDiagnosticsLease', lease)
  assert(await probe('closed', live.guest), 'Lease release acknowledged before destruction')
  await dead(live, 'diagnostics lease release')
  await denyCreation(live.artifact)

  live = await install()
  const dependency = join(vault, 'right/value.js')
  await writeFile(dependency, 'export const value = "Changed dependency"')
  await dead(live, 'outside dependency write')
  await denyCreation(live.artifact)
  await writeFile(dependency, 'export const value = "Right dependency"')

  live = await install()
  const saved = await page.evaluate(`window.holi.trpc({path:'files.write',type:'mutation',
    input:{remote:${JSON.stringify(remote)},path:'left/value.js',bytes:new TextEncoder().encode('export const value = "Changed left"')}})`)
  assert(saved.ok, 'Production path mutation failed')
  await dead(live, 'production dependency mutation')
  await denyCreation(live.artifact)
  await writeFile(join(vault, 'left/value.js'), 'export const value = "Left dependency"')

  live = await install()
  await call('revoke', { remote, context: (await status()).context })
  await dead(live, 'trust revocation')
  await denyCreation(live.artifact)
  await approve()

  const open = async (selected) =>
    assert(
      (await client.rpc({ path: 'vaults.open', type: 'mutation', input: { remote: selected } })).ok,
    )
  live = await install()
  await open('fixture/isolated-mdx-b')
  await dead(live, 'vault context change')
  await denyCreation(live.artifact)
  await open(remote)

  live = await install()
  await page.evaluate('window.executionReloadCanary = true')
  await page.call('Page.reload')
  await ui.waitFor(
    () =>
      page.evaluate(
        `Boolean(!window.executionReloadCanary && window.__mdxSmoke && document.querySelector('.cm-editor'))`,
      ),
    'same-window document reload',
  )
  await dead(live, 'application document reload')
  await denyCreation(live.artifact)

  live = await install()
  await probe('crash', live.guest)
  await dead(live, 'renderer crash', 'error')
  assert(await probe('crashed', live.guest), 'No native render-process-gone signal')
  live = await install()
  await probe('owner')
  page = await reattach()
  client = createMdxSmokeClient(page)
  await dead(live, 'owner window destruction')
  await denyCreation(live.artifact)

  live = await install()
  lease = await acquire()
  const pending = await publish(
    lease,
    1,
    source +
      '\n\nexport const shutdownProbe = console.info("HOLI_NATIVE_SHUTDOWN_SOURCE_EXECUTED")\n',
  )
  await probe('arm-shutdown')
  assert.deepEqual(await present({ ...pending, epoch: ++epoch }, moved), { kind: 'loading' })
  report.shutdown = await probe('shutdown-state')
  assert.deepEqual(report.shutdown, {
    pendingObserved: true,
    allDestroyed: true,
    attachedViews: 0,
    pendingSourceExecuted: false,
  })
  await dead(live, 'shutdown with live and pending native guests')
  await denyCreation(pending)
  assert.deepEqual(await page.evaluate('window.__mdxSmoke.errors'), [])
  await probe('quit')
}
