import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { MDX_RESOURCE_PURPOSE } from '../../../packages/shared/src/mdx-diagnostics.ts'
import { assertMdxNativeApprovalOrder } from './mdx-native-approval-receipt.mts'
import { fixtureOrigins } from './mdx-native-fixture-constants.mts'
import {
  requireOnlyDestinations,
  requireResponse,
  requireRoutes,
  requireTransport,
} from './mdx-native-network-assertions.mjs'
import { createMdxNativeResourceControls } from './mdx-native-resource-controls.mjs'
import { createMdxSmokeClient } from './mdx-native-smoke-client.mjs'

const [raw, redirect, cdn] = fixtureOrigins
const remote = 'fixture/isolated-mdx'
const path = 'notes/fixture.mdx'
const allow = (origin) => `Allow ${origin}`
const retired = /MDX (?:artifact|execution|lease) unavailable|MDX context changed/i

function entryUrl(sha) {
  return `${raw}/syv-ai/holi/${sha}/apps/desktop/scripts/fixtures/mdx-external/counter.jsx`
}

export function externalExecutionSource(sha) {
  return `import { Counter } from '${entryUrl(sha)}'\nimport './policy.js'\n\n<Counter />\n`
}

export async function runExternalExecutionNativeAcceptance(
  page,
  { vault, source, isolation, ui, checks, report, saveImage, saveVideo },
  css = null,
) {
  const mediaRoutes = report.documentMedia
    ? ['media-image', 'css-density-two', 'media-wav', 'media-mp3']
    : []
  const rawRoutes = css?.rawRoutes ?? ['counter', 'counter-label', ...mediaRoutes]
  const upstreamRoutes = [...rawRoutes, 'redirect']
  const routes = [
    ...upstreamRoutes,
    'cdn',
    ...(css?.cdnRoutes ?? []),
    ...(report.documentMedia ? ['media-webm', 'media-mp4'] : []),
  ]
  const revokedOrigin = css ? cdn : raw
  const remainingOrigins = fixtureOrigins.filter((origin) => origin !== revokedOrigin)
  const name = css ? 'css-execution' : 'external-execution'
  const { call, wire, rpc, refuse } = createMdxSmokeClient(page)
  const { button, click, openResources } = createMdxNativeResourceControls(page, ui)
  const { evaluate } = page
  const probe = (action, input = {}) =>
    evaluate(`window.holiSmoke.call('smoke:execution', ${JSON.stringify({ action, ...input })})`)
  const status = () => call('status', { remote }, 'query')
  const previewError = () =>
    ui.waitFor(
      () =>
        evaluate(`Array.from(document.querySelectorAll('[data-mdx-preview] [role="alert"]')).some(
          element => /requires consent/i.test(element.textContent))`),
      'Preview refuses to execute without origin consent',
    )
  const pendingConsent = async () => {
    if (!css) return
    await ui.waitFor(
      () =>
        evaluate(
          'window.__mdxSmoke.diagnostics().some(({ message }) => /requires consent/i.test(message))',
        ),
      'Source diagnostics report pending resource consent',
    )
    assert.equal(await probe('current'), null)
  }
  const recordGuest = async (count, dark, mount) => {
    try {
      return await ui.waitFor(
        async () => {
          try {
            if (mount) {
              const result = await rpc(wire('executionState', mount.presentation, 'query'))
              mount.last.executionState = result.ok ? result.data : { refused: result.message }
            }
            const guest = await probe('current')
            if (mount) mount.last.guest = guest
            if (!guest && !mount) return null
            const loading = await evaluate(
              `!!document.querySelector('[aria-label="Loading preview"]')`,
            )
            if (mount) mount.last.fileViewLoading = loading
            if (!guest || (loading && !mount)) return null
            const state = await probe('state', guest)
            if (mount) mount.last.guestState = state
            return !loading &&
              state.dark === dark &&
              state.counter === `External counter ${count} usean` &&
              state.counterLabel === 'External counter'
              ? guest
              : null
          } catch (error) {
            if (mount) mount.last.probeError = String(error)
            throw error
          }
        },
        `external counter ${count}, ${dark ? 'dark' : 'light'}, in attached native guest`,
      )
    } catch (error) {
      if (!mount) throw error
      throw new Error(`${mount.phase}: ${error.message}; observed=${JSON.stringify(mount.last)}`, {
        cause: error,
      })
    }
  }
  const history = fixtureOrigins.map((origin) => ['approval', origin])
  history.push(['revocation', revokedOrigin])
  if (css) history.push(['approval', revokedOrigin])
  const snapshots = (report.snapshots = {})
  const captureNetwork = async (label, approvals) => {
    const { network, resourcePushes, consentVersion } = await ui.windowStatus(page)
    snapshots[label] = { network, resourcePushes, consentVersion }
    assert.deepEqual(assertMdxNativeApprovalOrder(network), history.slice(0, approvals), label)
    return network
  }
  const verifyFetches = (now, before, allowed, sent, label) => {
    requireOnlyDestinations(now, before, allowed, label)
    requireTransport(now, before, allowed)
    requireRoutes(now, before, sent)
    for (const route of sent)
      requireResponse(
        { responses: now.responses.slice(before.responses.length) },
        route,
        route === 'redirect'
          ? (status) => [301, 302, 303, 307, 308].includes(status)
          : (status) => status === 200,
      )
  }
  const idleNetwork = (now, before, label) => {
    requireOnlyDestinations(now, before, [], label)
    assert.deepEqual(now.requests, before.requests, label)
    assert.deepEqual(now.responses, before.responses, label)
  }
  const frames = []
  const capture = (report.capture = {
    source:
      'current native owner capturePage, composited with native guest CDP surface screenshot when attached',
    frames: 0,
    encoded: false,
    images: [],
  })
  let started
  const frame = async (filename, guest = null, cssPixels = false) => {
    await ui.settledPaint(page)
    const placement = await probe('current')
    assert.equal(placement?.id ?? null, guest?.id ?? null)
    const state = guest && (await probe('state', guest))
    const rect = await evaluate('({x:0,y:0,width:innerWidth,height:innerHeight})')
    const { png, size, guestSha256, pixels } = await ui.untilDeadline(
      () => probe('capture-placement', { rect, cssPixels }),
      performance.now() + 10000,
      'native owner and guest capture',
    )
    assert.deepEqual(await probe('current'), placement, 'Native placement changed during capture')
    if (guest)
      assert.deepEqual(await probe('state', guest), state, 'Guest state changed during capture')
    assert.equal(!!guestSha256, !!guest, 'Capture does not match the observed native surfaces')
    capture.size ??= size
    assert.deepEqual(size, capture.size, 'Native capture dimensions changed')
    const image = Buffer.from(png, 'base64')
    const time = performance.now()
    started ??= time
    if (saveVideo) capture.frames = frames.push({ image, timestamp: (time - started) / 1000 })
    if (filename) {
      await saveImage(filename, image)
      capture.images.push({
        filename,
        guestBounds: placement?.bounds ?? null,
        ...(css &&
          state && {
            guestSha256,
            dark: state.dark,
            counter: state.counter,
            heading: state.heading,
          }),
      })
    }
    return { image, guestSha256, pixels }
  }
  const stalePlacement = async (intent) => {
    await refuse(
      rpc(wire('executionState', intent, 'query')),
      'Retired execution state survived',
      retired,
    )
    await refuse(
      rpc(wire('acquireArtifact', intent, 'query')),
      'Retired graph was readable',
      retired,
    )
    await refuse(
      rpc(wire('presentExecution', { ...intent, epoch: intent.epoch + 1, revision: 1 })),
      'Retired graph could start a new guest',
      retired,
    )
    assert.equal(await probe('current'), null)
  }

  report.source = {
    path,
    url: css?.url ?? entryUrl(report.fixtureSha),
    sha256: createHash('sha256').update(source).digest('hex'),
  }
  report.stage = 'legacy consent and vault trust'
  assert.equal(isolation.ambientCookieHosts, fixtureOrigins.length)
  assert.equal(await evaluate('window.__mdxSmoke.source()'), source)
  assert.equal((await status()).trusted, false)
  const baseline = await captureNetwork('beforeVaultTrust', 0)
  requireOnlyDestinations(baseline, baseline, [], 'initial aggregate accounting')
  assert.equal(baseline.sequence, 0, 'Main transport was active before approval')
  assert.equal(snapshots.beforeVaultTrust.consentVersion, 1)
  await evaluate(
    `window.__mdxSmoke.theme('light'); window.__mdxSmoke.originalEditor = window.__mdxSmoke.editor(); true`,
  )
  await click('Review MDX trust')
  await click('Approve vault')

  report.stage = 'fresh approvals'
  await openResources(allow(raw))
  await pendingConsent()
  idleNetwork(
    await captureNetwork('rawPending', 0),
    baseline,
    'legacy approvals cannot authorize code',
  )
  assert.equal(await probe('current'), null)
  const purposeCopy = await evaluate(
    `document.querySelector('[aria-label="MDX resources"]')?.textContent`,
  )
  assert.match(purposeCopy, /external modules to execute[\s\S]*in MDX Preview/)
  if (css || report.documentMedia)
    assert.match(
      purposeCopy,
      /stylesheets, fonts, images, and supported audio\/video[\s\S]*to load/,
    )
  await frame(`${name}-consent.png`)
  await evaluate(`(() => {
    const events = []
    const record = (event) => {
      const target = event.target instanceof Element ? event.target.closest('button,[role="button"]') : null
      events.push({
        type: event.type,
        trusted: event.isTrusted,
        target: target ? {
          role: target.getAttribute('role'),
          label: (target.getAttribute('aria-label') || target.textContent || '').trim().slice(0, 120),
        } : null,
        x: Number.isFinite(event.clientX) ? event.clientX : null,
        y: Number.isFinite(event.clientY) ? event.clientY : null,
        time: performance.now(),
        active: document.activeElement?.tagName ?? null,
        visibility: document.visibilityState,
      })
      if (events.length > 30) events.shift()
    }
    window.__mdxConsentInput = events
    for (const type of ['pointerdown', 'pointerup', 'click', 'focusin', 'visibilitychange'])
      document.addEventListener(type, record, true)
  })()`)
  try {
    await click(allow(raw))
    await openResources(allow(redirect))
    report.rawApprovalInput = await ui
      .untilDeadline(
        () => evaluate('window.__mdxConsentInput ?? []'),
        performance.now() + 1000,
        'native approval input receipt',
      )
      .catch((receiptError) => ({ error: String(receiptError).slice(0, 500) }))
  } catch (error) {
    const deadline = performance.now() + 4000
    const diagnostic = (report.rawApprovalFailure = { queries: {} })
    const queries = [
      ['input', () => evaluate('window.__mdxConsentInput ?? []')],
      ['status', status],
      ['probeCurrent', () => probe('current')],
      ['window', () => ui.windowStatus(page, deadline)],
    ]
    for (const [name, query] of queries) {
      const remaining = deadline - performance.now()
      if (remaining <= 0) {
        diagnostic.timedOut = true
        break
      }
      try {
        diagnostic.queries[name] = await ui.untilDeadline(
          query,
          deadline,
          `approval failure ${name}`,
        )
      } catch (diagnosticError) {
        diagnostic.queries[name] = { error: String(diagnosticError).slice(0, 500) }
        if (performance.now() >= deadline) {
          diagnostic.timedOut = true
          break
        }
      }
    }
    throw error
  }
  if (css) {
    await openResources(allow(cdn))
    await openResources(allow(redirect))
  }
  await pendingConsent()
  const rawApproved = await captureNetwork('redirectPending', 1)
  assert.equal(snapshots.redirectPending.consentVersion, 2)
  verifyFetches(rawApproved, baseline, [raw], rawRoutes, 'raw origin only')
  if (css) await frame(`${name}-transitive-pending.png`)
  else if (saveVideo) await frame()
  const redirectDeadline = performance.now() + 30000
  await click(allow(redirect), redirectDeadline)
  if (css || report.documentMedia) {
    await ui.waitFor(
      async () => {
        const { network } = await ui.windowStatus(page)
        return (
          network.events.some(({ kind, origin }) => kind === 'approval' && origin === redirect) &&
          network.responses
            .slice(rawApproved.responses.length)
            .some(({ route }) => route === 'redirect')
        )
      },
      'saved redirect-origin approval and public redirect response',
      { deadline: redirectDeadline },
    )
  }
  await openResources(allow(cdn), css ? redirectDeadline : undefined)
  await pendingConsent()
  const redirectApproved = await captureNetwork('cdnPending', 2)
  verifyFetches(
    redirectApproved,
    rawApproved,
    [raw, redirect],
    upstreamRoutes,
    'no CDN before approval',
  )
  if (css) await frame(`${name}-redirect-target-pending.png`)
  else if (saveVideo) await frame()
  await click(allow(cdn))
  await ui.waitFor(async () => {
    report.lastDiagnostics = await evaluate('window.__mdxSmoke.diagnostics()')
    return ui.cleanDiagnostics(page)
  }, 'all approved imports pass FileView diagnostics')
  const approved = await captureNetwork('allApproved', 3)
  verifyFetches(approved, redirectApproved, fixtureOrigins, routes, 'all origins approved')
  assert(snapshots.allApproved.resourcePushes > snapshots.cdnPending.resourcePushes)
  checks.push(
    css
      ? 'the nested stylesheet independently discovers the CDN while the redirect is still blocked; saved approvals gate all observed DNS, TLS and HTTP transport'
      : 'legacy grants cannot authorize code; three fresh native approvals gate each DNS, TLS and HTTP route, including the query-bearing helper and verified redirect',
  )

  report.stage = 'external native input and themes'
  if (!(await button('Preview'))) {
    for (const type of ['keyDown', 'keyUp'])
      await page.call('Input.dispatchKeyEvent', {
        type,
        key: 'Escape',
        code: 'Escape',
        windowsVirtualKeyCode: 27,
      })
  }
  await click('Preview')
  const first = await recordGuest(0, false)
  const published = await evaluate('window.holiSmoke.lastPresentation()')
  assert.deepEqual(await call('executionState', published, 'query'), { kind: 'ready' })
  const ready = await captureNetwork('executableGraphReady', 3)
  verifyFetches(ready, approved, fixtureOrigins, routes, 'FileView executable compilation')
  const state = await probe('state', first)
  assert.deepEqual(state.globals, Array(8).fill('undefined'))
  assert(state.independentWindow)
  report.storage = await probe('storage', first)
  assert.equal(report.storage.origin, 'null')
  assert.equal(report.storage.cookies, 0)
  assert.deepEqual(Object.values(report.storage.denials), Array(10).fill('SecurityError'))
  const cssProof = css && (await css.inspect({ probe, call, wire, evaluate, published, first }))
  if (css) report.css = cssProof.evidence
  if (report.documentMedia) {
    report.stage = 'native document media'
    const images = await ui.waitFor(async () => {
      const observed = await probe('media-observation', first)
      report.lastMediaObservation = observed
      return (
        observed.images.length === 3 &&
        observed.images.every((image) => image.complete && image.naturalWidth > 0) &&
        observed.media.length === 4 &&
        observed.media.every((media) => media.readyState >= 2 && Number.isFinite(media.duration)) &&
        observed
      )
    }, 'published images and media metadata decode')
    assert.equal(images.images.length, 3)
    const [picture, inline, reference] = images.images
    for (const image of images.images) {
      assert.equal(image.alt, 'Blue fixture')
      assert.equal(image.complete, true)
      assert(image.naturalWidth > 0)
      const current = new URL(image.currentSrc)
      const source = new URL(image.src)
      assert.equal(current.origin, 'https://mdx-execution.invalid')
      assert.equal(source.origin, 'https://mdx-execution.invalid')
      assert.match(current.pathname, /^\/publication-[a-f0-9]{64}\/\d+\/resource\/image\/\d+$/)
      assert.match(source.pathname, /^\/publication-[a-f0-9]{64}\/\d+\/resource\/image\/\d+$/)
    }
    assert.notEqual(picture.currentSrc, picture.src)
    assert.equal(picture.sources.length, 1)
    assert.equal(picture.currentSrc, picture.sources[0].split(/\s+/)[0])
    assert.match(
      picture.sources[0],
      /mdx-execution\.invalid\/publication-[a-f0-9]{64}\/\d+\/resource\/image\/\d+ 2x/,
    )
    assert.equal(inline.currentSrc, inline.src)
    assert.equal(reference.currentSrc, reference.src)
    assert.equal(inline.src, reference.src)
    assert.equal(inline.src, picture.src)
    const graph = await call('acquireArtifact', published, 'query')
    const fixtureDirectory = 'apps/desktop/scripts/fixtures/mdx-external'
    const audioBase = `${raw}/syv-ai/holi/${report.fixtureSha}/${fixtureDirectory}`
    const videoBase = `${cdn}/gh/syv-ai/holi@${report.fixtureSha}/${fixtureDirectory}`
    const expectedMedia = [
      [`${audioBase}/media-tone.wav`, 'audio/wav'],
      [`${audioBase}/media-tone.mp3`, 'audio/mpeg'],
      [`${videoBase}/media-motion.webm`, 'video/webm'],
      [`${videoBase}/media-motion.mp4`, 'video/mp4'],
    ].map(([path, mime]) => {
      const index = graph.resources.findIndex((resource) => resource.path === path)
      assert(index >= 0, 'Declared media resource is absent from its publication')
      assert.equal(graph.resources[index].mime, mime)
      return `https://mdx-execution.invalid/publication-${encodeURIComponent(graph.id)}/${graph.generation}/resource/media/${index}`
    })
    assert.deepEqual(
      images.media.map(({ src }) => src),
      expectedMedia,
    )
    report.media = { images: images.images, controls: [] }
    await frame('document-media-first-render.png', first)
    if (saveVideo) {
      await saveVideo('document-media-first-render.webm', frames)
      capture.encoded = true
    }
    for (let index = 0; index < expectedMedia.length; index += 1) {
      report.media.controls.push(await probe('media-control', { ...first, index }))
      const refreshed = await probe('media-observation', first)
      const observed = refreshed.media[index]
      assert.equal(observed.paused, index < 2 ? true : false)
      assert(observed.currentTime > 0)
      assert(Number.isFinite(observed.duration) && observed.duration > 0)
      assert(observed.readyState >= 2)
      assert(observed.trustedEvents.some(({ type, trusted }) => type === 'playing' && trusted))
      assert(observed.trustedEvents.some(({ type, trusted }) => type === 'pause' && trusted))
      assert(observed.trustedEvents.some(({ type, trusted }) => type === 'seeked' && trusted))
      if (index >= 2) assert(observed.decodedFrames > 1)
    }
    await probe('media-scroll', { ...first, selector: 'picture img' })
    await frame(`${name}-media-image-light.png`, first, !!css)
    await probe('media-scroll', { ...first, selector: 'video:nth-of-type(2)' })
    await frame(`${name}-media-light.png`, first, !!css)
    await evaluate('window.__mdxSmoke.theme("dark")')
    assert.equal((await recordGuest(0, true)).id, first.id)
    await probe('media-scroll', { ...first, selector: 'picture img' })
    await frame(`${name}-media-image-dark.png`, first, !!css)
    await probe('media-scroll', { ...first, selector: 'video:nth-of-type(2)' })
    await frame(`${name}-media-dark.png`, first, !!css)
    await evaluate('window.__mdxSmoke.theme("light")')
    assert.equal((await recordGuest(0, false)).id, first.id)
    checks.push(
      'published-local image candidates and all four audio/video fixtures load; native controls play, advance, pause, seek and decode video frames before guest retirement',
    )
  }
  const beforeClick = await frame(`${name}-before-click.png`, first, !!css)
  cssProof?.assertPixels('beforeClick', beforeClick.pixels, false)
  report.nativeClick = await probe('click', first)
  assert.deepEqual(report.nativeClick, [{ trusted: true, active: true }])
  assert.equal((await recordGuest(1, false)).id, first.id)
  const light = await frame(`${name}-light.png`, first, !!css)
  cssProof?.assertPixels('light', light.pixels, false)
  assert.notEqual(
    beforeClick.guestSha256,
    light.guestSha256,
    'Native guest pixels did not change after the counter click',
  )
  await evaluate('window.__mdxSmoke.theme("dark")')
  assert.equal((await recordGuest(1, true)).id, first.id)
  const dark = await frame(`${name}-dark.png`, first, !!css)
  cssProof?.assertPixels('dark', dark.pixels, true)
  if (css)
    checks.push(
      'CDP proves exact rewritten CSS, the selected image and custom glyphs; native light and dark pixels preserve the trusted counter state',
    )
  assert(!light.image.equals(dark.image), 'Light and dark native captures were identical')
  checks.push(
    'the native external counter receives pointer input, increments, and retains state across live theme changes in an opaque memory-only guest',
  )

  report.stage = 'offline guest policy'
  const beforePolicy = await captureNetwork('beforeGuestPolicy', 3)
  idleNetwork(beforePolicy, ready, 'guest interaction must not use main transport')
  report.policy = await probe('policy', first)
  assert.equal((await recordGuest(2, true)).id, first.id)
  const policyDone = await captureNetwork('afterGuestPolicy', 3)
  const controlAccepted = report.policy.controlAcceptedTcp
  assert(Number.isSafeInteger(controlAccepted) && controlAccepted >= 2)
  const withLocalControls = structuredClone(beforePolicy)
  withLocalControls.destinations.unattributed.socketResources += controlAccepted
  withLocalControls.socket += controlAccepted
  idleNetwork(
    policyDone,
    withLocalControls,
    'policy window accounts for matched loopback accepts only',
  )
  checks.push(
    'external guest denies egress and privileged browser capabilities under the existing Chromium NetLog, listener and matched controls',
  )

  report.stage = 'source retention and replacement'
  await click('Source')
  await ui.waitFor(
    () => probe('closed', first),
    'Source toggle destroys and detaches the hidden guest',
  )
  if (report.documentMedia) {
    report.media.retirement = {
      destroyed: await probe('closed', first),
      current: await probe('current'),
    }
    assert.deepEqual(report.media.retirement, { destroyed: true, current: null })
  }
  assert(await evaluate('window.__mdxSmoke.originalEditor === window.__mdxSmoke.editor()'))
  assert.equal(await evaluate('window.__mdxSmoke.source()'), source)
  await ui.waitFor(() => ui.cleanDiagnostics(page), 'Source diagnostics settle before replacement')
  await stalePlacement(published)
  await click('Preview')
  const guest = await recordGuest(0, true)
  assert.notEqual(guest.id, first.id)
  const intent = await evaluate('window.holiSmoke.lastPresentation()')
  assert.notEqual(intent.id, published.id)
  assert.deepEqual(await call('executionState', intent, 'query'), { kind: 'ready' })
  if (cssProof) {
    const replacement = await css.inspect({
      probe,
      call,
      wire,
      evaluate,
      published: intent,
      first: guest,
    })
    assert.notEqual(replacement.evidence.publication, cssProof.evidence.publication)
    report.css.replacement = replacement.evidence
    report.css.replacement.staleRequests = await cssProof.rejectInReplacement(guest)
    const replacementFrame = await frame(`${name}-replacement.png`, guest, true)
    replacement.assertPixels('replacement', replacementFrame.pixels, true)
  } else await frame(null, guest)
  const beforeRevoke = await captureNetwork('beforeRevocation', 3)
  verifyFetches(
    beforeRevoke,
    policyDone,
    fixtureOrigins,
    routes,
    'replacement after Source roundtrip',
  )
  checks.push(
    'switching to retained Source cancels and retires the external publication; Preview creates a fresh native guest',
  )

  report.stage = 'live origin revocation'
  const owner = await status()
  assert(owner.trusted && owner.context)
  const sibling = await call('acquireDiagnosticsLease', {
    remote,
    path: 'notes/probe.mdx',
    context: owner.context,
  })
  try {
    const { approved: grants } = await call('externalResources', sibling, 'query')
    assert.deepEqual(grants.map(({ origin }) => origin).sort(), [...fixtureOrigins].sort())
    assert(grants.every(({ purpose }) => purpose === MDX_RESOURCE_PURPOSE))
    const grant = grants.find(({ origin }) => origin === revokedOrigin)
    assert(grant)
    assert.equal((await probe('current')).id, guest.id)
    const revoke = async () => {
      assert.deepEqual(await call('revokeExternalResource', { ...sibling, grantId: grant.id }), {
        ok: true,
      })
    }
    if (css) {
      await css.revokeWithStreams({
        page,
        ui,
        call,
        wire,
        refuse,
        owner,
        revoke,
        report,
        captureNetwork,
        beforeRevoke,
        assertLive: async () => assert.equal((await probe('current'))?.id, guest.id),
      })
    } else await revoke()
    await ui.waitFor(
      () => probe('closed', guest),
      'origin revocation destroys and detaches the live guest',
    )
    const remaining = await call('externalResources', sibling, 'query')
    assert.deepEqual(
      remaining.approved.map(({ origin }) => origin).sort(),
      [...remainingOrigins].sort(),
    )
  } finally {
    await call('releaseDiagnosticsLease', sibling)
  }
  assert.equal((await status()).trusted, true, 'Origin revocation withdrew vault trust')
  await stalePlacement(intent)
  await previewError()
  const inspected = (await ui.windowStatus(page)).inspectedSources
  await click('Retry')
  await ui.waitFor(
    async () => (await ui.windowStatus(page)).inspectedSources > inspected,
    'Retry recompiles without stale access',
  )
  await previewError()
  await frame(`${name}-revoked.png`)
  await click('Source')
  await openResources(allow(revokedOrigin))
  await pendingConsent()
  const blockedAgain = await captureNetwork('newConsentRequired', 4)
  if (css) {
    verifyFetches(
      blockedAgain,
      report.streamCancellation.networkWhilePaused,
      remainingOrigins,
      upstreamRoutes,
      'only still-approved upstream routes may retry after nested-origin revocation',
    )
    assert(blockedAgain.sequence > beforeRevoke.sequence)
  } else {
    idleNetwork(
      blockedAgain,
      beforeRevoke,
      'revocation and fresh consent request do not use stale traffic',
    )
  }
  await frame(`${name}-consent-required-again.png`)
  checks.push(
    css
      ? 'revoking the nested resource origin cancels the real font and image streams and retires the visible CSS graph across leases; only still-approved upstream routes can retry'
      : 'revoking only the raw origin through a second owned lease retires the live guest across leases, denies stale reads and placements, and requires fresh consent without traffic',
  )

  report.stage = 'editable Source and local recovery'
  await click('MDX resources')
  assert(await evaluate('window.__mdxSmoke.originalEditor === window.__mdxSmoke.editor()'))
  await ui.findInFile(page, '<Counter />')
  for (const type of ['keyDown', 'keyUp'])
    await page.call('Input.dispatchKeyEvent', {
      type,
      key: 'a',
      code: 'KeyA',
      windowsVirtualKeyCode: 65,
      modifiers: process.platform === 'darwin' ? 4 : 2,
    })
  const recovery = '# Local preview recovered\n'
  await page.call('Input.insertText', { text: recovery })
  await ui.waitFor(
    async () => (await readFile(join(vault, path), 'utf8')) === recovery,
    'native Source edit saved to isolated vault',
  )
  assert.equal(await evaluate('window.__mdxSmoke.source()'), recovery)
  await click('Preview')
  const local = await ui.waitFor(async () => {
    const guest = await probe('current')
    if (!guest) return null
    const state = await probe('state', guest)
    return state.heading === 'Local preview recovered' && !state.counter && guest
  }, 'local Preview renders after editing the retained editor')
  assert.notEqual(local.id, guest.id)
  await frame(`${name}-recovered.png`, local)
  if (saveVideo) {
    await ui.delay(500)
    await frame(null, local)
    await saveVideo(`${name}.webm`, frames)
    capture.encoded = true
  }
  checks.push(
    'trusted Source input saves the repair and local Preview recovers with no public transport',
  )

  report.stage = 'account and vault ownership'
  const localIntent = await evaluate('window.holiSmoke.lastPresentation()')
  const selectAccount = (id) => evaluate(`window.holiSmoke.call('smoke:select-account', ${id})`)
  const alternate = 'fixture/isolated-mdx-b'
  const openVault = async (remote) =>
    assert((await rpc({ path: 'vaults.open', type: 'mutation', input: { remote } })).ok)
  const ownershipPath = 'notes/probe.mdx'
  const acquireOwner = async () => {
    const owner = await status()
    assert(owner.trusted && owner.context)
    return call('acquireDiagnosticsLease', {
      remote,
      path: ownershipPath,
      context: owner.context,
    })
  }
  const requireGrants = async (lease, expected) => {
    const { approved } = await call('externalResources', lease, 'query')
    assert.deepEqual(approved.map(({ origin }) => origin).sort(), [...expected].sort())
  }
  assert.deepEqual(await call('executionState', localIntent, 'query'), { kind: 'ready' })
  if (css) {
    await click('Source')
    await ui.waitFor(
      () => probe('closed', local),
      'local recovery guest detached before CSS ownership proof',
    )
    await stalePlacement(localIntent)
    const placementPath = 'notes/native-css-placement.txt'
    await writeFile(join(vault, placementPath), '')
    await evaluate(`window.__mdxSmoke.open(${JSON.stringify(placementPath)})`)
    await ui.waitFor(async () => {
      const parked = await evaluate(`window.__mdxSmoke.path === ${JSON.stringify(placementPath)} &&
        !!document.querySelector('[data-file-editor="${placementPath}"] .cm-editor') &&
        !document.querySelector('[data-mdx-preview]')`)
      if (!parked) return false
      const resources = await rpc(wire('externalResources', localIntent, 'query'))
      return resources.ok === false && retired.test(resources.message)
    }, 'FileView releases the recovery lease and opens a blank non-MDX placement surface')
    assert.deepEqual(await call('releaseDiagnosticsLease', localIntent), { ok: true })
    assert.equal(await probe('current'), null)
    const afterRecovery = await captureNetwork('afterRecovery', 4)
    idleNetwork(afterRecovery, blockedAgain, 'local recovery adds no transport')
    await writeFile(join(vault, ownershipPath), source)
    const ownershipSource = await readFile(join(vault, ownershipPath), 'utf8')
    assert.equal(ownershipSource, source)
    const lifetimes = (report.css.ownership = {})
    const retiredGraphs = []
    const compileCss = (lease, generation) =>
      call('compileModules', { ...lease, generation, source: ownershipSource })
    const mountCss = async (lease, { artifact, diagnostics }, phase) => {
      assert.deepEqual(diagnostics, [])
      assert(artifact, `${phase}: no complete CSS publication`)
      const presentation = {
        ...lease,
        ...artifact,
        epoch: 1,
        revision: 1,
        bounds: localIntent.bounds,
        theme: localIntent.theme,
      }
      const evidence = (lifetimes[phase] = { mount: {} })
      assert.equal(await probe('current'), null, `${phase}: competing native placement`)
      evidence.mount.presented = await call('presentExecution', presentation)
      assert.deepEqual(evidence.mount.presented, { kind: 'loading' })
      const native = await recordGuest(0, presentation.theme === 'dark', {
        phase,
        presentation,
        last: evidence.mount,
      })
      assert.deepEqual(await call('executionState', presentation, 'query'), { kind: 'ready' })
      const proof = await css.inspect({
        probe,
        call,
        wire,
        evaluate,
        published: presentation,
        first: native,
      })
      Object.assign(evidence, { guestId: native.id, ...proof.evidence })
      evidence.staleRequests = []
      for (const prior of retiredGraphs) {
        assert.notEqual(proof.evidence.publication, prior.evidence.publication)
        evidence.staleRequests.push(...(await prior.rejectInReplacement(native)))
      }
      assert.equal(await probe('seed-storage', native), 1)
      evidence.liveSession = await probe('css-session', native)
      assert.deepEqual(evidence.liveSession, { closed: false, handlesHttps: true, cookies: 1 })
      assert.equal((await probe('current'))?.id, native.id)
      return { native, presentation, proof, evidence }
    }
    const retireCss = async ({ native, presentation, evidence, proof }, phase) => {
      await ui.waitFor(() => probe('closed', native), `${phase}: CSS guest destruction and detach`)
      await stalePlacement(presentation)
      await refuse(
        rpc(wire('externalResources', presentation, 'query')),
        `${phase}: retired CSS resource lease survived`,
        retired,
      )
      assert.deepEqual(await call('releaseDiagnosticsLease', presentation), { ok: true })
      evidence.retiredSession = await probe('css-session', native)
      assert.deepEqual(evidence.retiredSession, { closed: true, handlesHttps: false, cookies: 0 })
      retiredGraphs.push(proof)
    }
    const accountLease = await acquireOwner()
    await requireGrants(accountLease, remainingOrigins)
    const pending = await compileCss(accountLease, 1)
    assert(
      !pending.artifact &&
        pending.diagnostics.some(({ message }) => /requires consent/i.test(message)),
    )
    const awaitingConsent = await captureNetwork('ownershipConsentPending', 4)
    verifyFetches(
      awaitingConsent,
      afterRecovery,
      remainingOrigins,
      upstreamRoutes,
      'ownership graph requires fresh CDN consent',
    )
    const offers = await call('externalResources', accountLease, 'query')
    assert.deepEqual(
      offers.pending.map(({ origin }) => origin),
      [cdn],
    )
    assert.deepEqual(
      await call('approveExternalResource', { ...accountLease, requestId: offers.pending[0].id }),
      { ok: true },
    )
    const account = await mountCss(accountLease, await compileCss(accountLease, 2), 'account')
    const beforeAccount = await captureNetwork('beforeAccountSwitch', 5)
    verifyFetches(
      beforeAccount,
      awaitingConsent,
      fixtureOrigins,
      routes,
      'CSS graph before account switch',
    )
    assert.equal((await probe('current'))?.id, account.native.id)
    assert.equal(await selectAccount(508), true)
    await retireCss(account, 'account switch')
    assert.equal((await status()).trusted, false)
    assert.equal(await selectAccount(507), true)
    idleNetwork(
      await captureNetwork('afterAccountSwitch', 5),
      beforeAccount,
      'account switches add no transport',
    )

    const vaultLease = await acquireOwner()
    await requireGrants(vaultLease, fixtureOrigins)
    const vaultGraph = await mountCss(vaultLease, await compileCss(vaultLease, 1), 'vault')
    const beforeVault = await captureNetwork('beforeVaultSwitch', 5)
    verifyFetches(
      beforeVault,
      beforeAccount,
      fixtureOrigins,
      routes,
      'CSS graph before vault switch',
    )
    assert.equal((await probe('current'))?.id, vaultGraph.native.id)
    await openVault(alternate)
    await retireCss(vaultGraph, 'vault switch')
    assert.equal((await call('status', { remote: alternate }, 'query')).trusted, false)
    await openVault(remote)
    idleNetwork(
      await captureNetwork('afterVaultSwitch', 5),
      beforeVault,
      'vault switches add no transport',
    )

    const quitLease = await acquireOwner()
    const quitting = await mountCss(quitLease, await compileCss(quitLease, 1), 'quit')
    verifyFetches(
      await captureNetwork('beforeQuit', 5),
      beforeVault,
      fixtureOrigins,
      routes,
      'CSS graph before quit',
    )
    report.rendererErrors = await evaluate('window.__mdxSmoke.errors')
    assert.deepEqual(report.rendererErrors, [])
    report.stage = 'graceful quit with a live CSS publication'
    assert.equal(await probe('quit', quitting.native), true)
    assert.equal(await probe('css-quit-drained'), true)
    await retireCss(quitting, 'app quit')
    checks.push(
      'account switch, vault switch and app quit each retire a live CSS graph, refuse stale publications and leases, and drain the native guest and session',
    )
    assert.equal(await probe('finish-css-quit'), true)
    return
  }
  assert.equal(await selectAccount(508), true)
  await ui.waitFor(
    () => probe('closed', local),
    'account change destroys and detaches the recovery guest',
  )
  await stalePlacement(localIntent)
  assert.equal((await status()).trusted, false)
  assert.equal(await selectAccount(507), true)
  const priorVault = await acquireOwner()
  try {
    await requireGrants(priorVault, remainingOrigins)
    await openVault(alternate)
    await refuse(
      rpc(wire('externalResources', priorVault, 'query')),
      'Previous vault retained a resource lease',
      retired,
    )
    assert.equal((await call('status', { remote: alternate }, 'query')).trusted, false)
  } finally {
    await call('releaseDiagnosticsLease', priorVault)
  }
  checks.push(
    'account replacement destroys the local guest, switching back preserves only unrevoked grants, and vault switching invalidates the old resource lease',
  )
  idleNetwork(
    await captureNetwork('beforeQuit', 4),
    blockedAgain,
    'recovery and ownership switches add no transport',
  )
  report.rendererErrors = await evaluate('window.__mdxSmoke.errors')
  assert.deepEqual(report.rendererErrors, [])
  report.stage = 'graceful quit after ownership and guest retirement'
  assert.equal(await probe('quit'), true)
}
