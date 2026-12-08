import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { runExternalExecutionNativeAcceptance } from './mdx-external-execution-native-smoke.mjs'
import { fixtureOrigins } from './mdx-native-fixture-constants.mts'
import {
  requireOnlyDestinations,
  requireRoutes,
  requireTransport,
} from './mdx-native-network-assertions.mjs'

const [raw, , cdn] = fixtureOrigins
const assets = 'apps/desktop/scripts/fixtures/mdx-external'
const rawBase = (sha) => `${raw}/syv-ai/holi/${sha}/${assets}`
const entry = (sha) => `${rawBase(sha)}/css-counter.jsx`
const font = `${cdn}/gh/syv-ai/holi@b467768688045660bcaa62d4dcd876b92668ce15/${assets}/tiny.woff2`
const digests = {
  'tiny.woff2': '19f9c92546aa300c312235e3125af1b81394d8db9a4bc4a425cd5b641d2d54e1',
  'density-one.png': '2f59aa28aad18d43053ee1658d7ce040d0eee8d832c2700eef82918eb7d62f0f',
  'density-two.png': '1d4c74d06d58e93718411eb91f47c055db2eb58646c951a13f32e2d0e90bb968',
}
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')

export function cssExecutionSource(sha) {
  return `import { Counter } from '${entry(sha)}'\nimport './policy.js'\n\n<Counter />\n`
}

export async function seedMdxCssStreamFixtures(vault, sha) {
  const cdnBase = `${cdn}/gh/syv-ai/holi@${sha}/${assets}`
  await Promise.all(
    [
      ['notes/stream-font.mdx', '# Font cancellation sibling\n'],
      ['notes/stream-image.mdx', '# Image cancellation sibling\n'],
      [
        'notes/stream-font.css',
        `@font-face { font-family: Stream; src: url('${cdnBase}/stream.woff2'); }`,
      ],
      ['notes/stream-image.css', `p { background-image: url('${cdnBase}/density-one.png'); }`],
    ].map(([path, text]) => writeFile(join(vault, path), text)),
  )
}

async function inspectCss(sha, { probe, call, wire, evaluate, published, first }) {
  const graph = await call('acquireArtifact', published, 'query')
  const foreign = await evaluate(
    `window.holiSmoke.call('smoke:other-document', ${JSON.stringify(wire('acquireArtifact', published, 'query'))})`,
  )
  assert.equal(foreign.ok, false, 'Another WebContents acquired the live CSS graph')
  const root = `${rawBase(sha)}/execution.css`
  const nested = `${rawBase(sha)}/execution-nested.css`
  const one = `${rawBase(sha)}/density-one.png`
  const two = `${rawBase(sha)}/density-two.png`
  const paths = [root, nested, font, one, two]
  assert.deepEqual(graph.resources.map(({ path }) => path).sort(), paths.sort())
  assert.deepEqual(
    graph.modules.find(({ path }) => path === entry(sha))?.imports['./execution.css'],
    { path: root },
  )
  const { url, scale, background, fonts, loaded } = await probe('css-resources', first)
  const publication = new URL('./', url).href
  assert.equal(new URL(publication).origin, 'https://mdx-execution.invalid')
  assert(publication.includes(`/publication-${graph.id}/${graph.generation}/`))
  assert(Number.isFinite(scale) && scale > 0)
  const selected = scale <= 1 ? one : two
  const mime = new Map([
    [root, 'text/css'],
    [nested, 'text/css'],
    [font, 'font/woff2'],
    [one, 'image/png'],
    [two, 'image/png'],
  ])
  const resources = new Map(
    graph.resources.map((resource, index) => {
      const requestClass =
        resource.kind === 'stylesheet' ? 'stylesheet' : resource.mime.split('/')[0]
      return [
        resource.path,
        {
          ...resource,
          requestClass,
          url: new URL(`resource/${requestClass}/${index}`, publication).href,
        },
      ]
    }),
  )
  assert.deepEqual(resources.get(root).imports, { './execution-nested.css': { path: nested } })
  assert.deepEqual(resources.get(nested).imports, {
    [font]: { path: font },
    './density-one.png': { path: one },
    './density-two.png': { path: two },
  })
  for (const [path, resource] of resources) {
    assert.equal(resource.kind, path === root || path === nested ? 'stylesheet' : 'binary')
    if (resource.kind === 'binary') {
      assert.equal(resource.mime, mime.get(path))
      assert.equal(digest(Buffer.from(resource.base64, 'base64')), digests[path.split('/').at(-1)])
    }
  }
  const requested = [root, nested, font, selected]
  assert.deepEqual(
    loaded.map(({ url }) => url).sort(),
    requested.map((path) => resources.get(path).url).sort(),
  )
  const receipts = requested.map((path) => {
    const resource = resources.get(path)
    const { css, ...response } = loaded.find(({ url }) => url === resource.url)
    assert.equal(response.status, 200)
    assert.equal(response.type.toLowerCase(), resource.requestClass)
    assert.equal(response.mime, mime.get(path))
    if (path === root) assert(css.includes(`@import "${resources.get(nested).url}" screen;`))
    else if (path === nested) {
      assert(css.includes(`url("${resources.get(font).url}")`))
      assert(
        css.includes(
          `image-set("${resources.get(one).url}" 1x, url("${resources.get(two).url}") 2x)`,
        ),
      )
      assert(
        background.includes(resources.get(one).url) && background.includes(resources.get(two).url),
      )
    } else assert.equal(response.sha256, digests[path.split('/').at(-1)])
    return { path, ...response }
  })
  assert(
    fonts.length > 0 &&
      fonts.every(
        ({ isCustomFont, glyphCount, familyName, postScriptName }) =>
          isCustomFont && glyphCount > 0 && /geist/i.test(`${familyName} ${postScriptName}`),
      ),
    'CDP reported no Geist glyphs or rendered fallback glyphs in the fixture heading',
  )
  const evidence = {
    scale,
    chosen: selected,
    publication,
    resources: receipts,
    fonts,
    pixels: {},
    foreignOwnerRejected: true,
  }
  const stylesUrl = resources.get(root).url
  const fontUrl = resources.get(font).url
  const imageUrl = resources.get(selected).url
  evidence.denied = await probe('css-denials', {
    ...first,
    variants: [
      { url: `${stylesUrl}?`, kind: 'stylesheet' },
      { url: `${fontUrl}?extra=1`, kind: 'font' },
      { url: `${imageUrl}?extra=1`, kind: 'image' },
      { url: stylesUrl, kind: 'image' },
      { url: imageUrl, kind: 'stylesheet' },
    ],
  })
  return {
    evidence,
    async rejectInReplacement(replacement) {
      return probe('css-denials', {
        ...replacement,
        variants: [
          { url: stylesUrl, kind: 'stylesheet' },
          { url: fontUrl, kind: 'font' },
          { url: imageUrl, kind: 'image' },
        ],
      })
    },
    assertPixels(phase, pixels, dark) {
      const expected = [
        dark ? [23, 35, 57] : [228, 239, 251],
        selected === one ? [19, 151, 82] : [38, 97, 219],
      ]
      assert.equal(pixels.length, expected.length)
      for (const [index, color] of pixels.entries()) {
        assert.equal(color.length, 3)
        assert(
          color.every((channel, i) => Math.abs(channel - expected[index][i]) <= 4),
          `${phase}: got native CSS pixels ${JSON.stringify(pixels)}, expected ${JSON.stringify(expected)}`,
        )
      }
      evidence.pixels[phase] = { card: pixels[0], candidate: pixels[1] }
    },
  }
}

async function revokeWithStreams({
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
  assertLive,
}) {
  const kinds = ['font', 'image']
  const routes = kinds.map((kind) => `css-stream-${kind}`)
  const smoke = (name, kind) =>
    page.evaluate(`window.holiSmoke.call('smoke:${name}', ${JSON.stringify(kind)})`)
  const leases = []
  const streams = (report.streamCancellation = {
    before: null,
    after: null,
    compileRejected: false,
  })
  const observe = () => Promise.all(kinds.map((kind) => smoke('stream-status', kind)))
  try {
    const operations = []
    for (const kind of kinds) {
      const lease = await call('acquireDiagnosticsLease', {
        remote: 'fixture/isolated-mdx',
        path: `notes/stream-${kind}.mdx`,
        context: owner.context,
      })
      leases.push(lease)
      const route = await smoke('arm-stream', kind)
      assert(route.startsWith(`${cdn}/gh/`))
      operations.push(
        wire('compileModules', {
          ...lease,
          generation: 1,
          source: `import './stream-${kind}.css'`,
        }),
      )
    }
    const started = performance.now()
    const deadline = started + 6500
    await ui.untilDeadline(
      () =>
        page.evaluate(
          `void (window.__mdxCssStreams = ${JSON.stringify(operations)}.map(operation => window.holi.trpc(operation)))`,
        ),
      deadline,
      'start two native CSS resource streams',
    )
    streams.before = await ui.waitFor(
      async () => {
        const values = await observe()
        return values.every((item) => item?.active || item?.closed) && values
      },
      'verified incomplete font and image streams',
      { deadline },
    )
    const verified = (items) =>
      items.every(
        (item) => item.requests === 1 && item.receivedBody && item.verifiedPeer && item.active,
      )
    assert(verified(streams.before), 'Both approved TLS bodies must still be incomplete and paused')
    streams.networkWhilePaused = await ui.untilDeadline(
      () => captureNetwork('streamsPaused', 3),
      deadline,
      'font and image transport receipts',
    )
    requireOnlyDestinations(
      streams.networkWhilePaused,
      beforeRevoke,
      [cdn],
      'stalled font and image only',
    )
    requireTransport(streams.networkWhilePaused, beforeRevoke, [cdn])
    requireRoutes(streams.networkWhilePaused, beforeRevoke, routes)
    await ui.untilDeadline(
      assertLive,
      deadline,
      'CSS guest still attached while streams are paused',
    )
    streams.atRevocation = await ui.untilDeadline(
      observe,
      deadline,
      'streams active immediately before revocation',
    )
    assert(verified(streams.atRevocation))
    const revocation = ui.untilDeadline(
      revoke,
      deadline,
      'retire CSS publication and streams through owned grant',
    )
    void revocation.catch(() => {})
    streams.after = await ui.waitFor(
      async () => {
        const values = await observe()
        return values.every((item) => item?.closed) && values
      },
      'both revoked TLS sockets close',
      { deadline: Math.min(performance.now() + 2000, started + 8000) },
    )
    streams.closeObservedWithinMs = Math.ceil(performance.now() - started)
    assert(
      streams.closeObservedWithinMs < 8000,
      'Independent transport timeout is not cancellation evidence',
    )
    assert(
      streams.after.every(
        (item) => item.requests === 1 && item.abortError && item.incompleteAtClose && !item.active,
      ),
    )
    await revocation
    await Promise.all(
      kinds.map((kind, index) =>
        refuse(
          page.evaluate(`window.__mdxCssStreams[${index}]`),
          `Revoked ${kind} stream must not publish`,
          /abort|cancel|supersed|unavailable|invalidated/i,
        ),
      ),
    )
    streams.compileRejected = true
  } finally {
    streams.lastObservation = await observe().catch(() => null)
    await Promise.all(leases.map((lease) => call('releaseDiagnosticsLease', lease)))
  }
}

export function runCssExecutionNativeAcceptance(page, options) {
  const { fixtureSha } = options.report
  return runExternalExecutionNativeAcceptance(page, options, {
    url: entry(fixtureSha),
    rawRoutes: ['css-counter', 'css-root', 'css-nested', 'css-density-one', 'css-density-two'],
    cdnRoutes: ['css-font'],
    inspect: (input) => inspectCss(fixtureSha, input),
    revokeWithStreams,
  })
}
