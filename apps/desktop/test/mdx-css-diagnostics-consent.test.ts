import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { createMdxExternalNetworkFixture } from './fixtures/mdx-external-network'
import { within } from './fixtures/fixture-deadline'
import { gate, resourceRig } from './fixtures/mdx-router'

const source = "import './local.css'"

async function fixture() {
  const { mdx, acquire, root } = await resourceRig(true)
  await writeFile(join(root, 'local.css'), '@import "https://one.example/start.css";')
  const network = await createMdxExternalNetworkFixture()
  const owner = await acquire()
  onTestFinished(async () => {
    await mdx.releaseDiagnosticsLease(owner)
    await network.close()
  })
  const compile = (generation: number) => mdx.compile({ ...owner, generation, source })
  const approve = async (origin: string) => {
    const { pending } = await mdx.externalResources(owner)
    const request = pending.find((candidate) => candidate.origin === origin)
    expect(request).toBeDefined()
    await mdx.approveExternalResource({ ...owner, requestId: request!.id })
  }
  return { mdx, owner, network, compile, approve }
}

it('publishes stylesheet sources and binary bytes with mappings from original specifiers to final URL identities', async () => {
  const { mdx, owner, network, compile: inspect, approve } = await fixture()
  const origin = 'https://one.example'
  const cdn = 'https://two.example'
  const localCss = `@import "${origin}/start.css";`
  const mainCss = [
    '@import "nested/base.css";',
    'a { background: url(../images/photo.png?v=1) }',
    'b { background: url(../images/./photo.png?v=1) }',
    'c { background: url(../images/photo.png?v=2) }',
  ].join('\n')
  const baseCss = '@font-face { font-family: fixture; src: url(../../fonts/body.woff2) }'
  const font = Buffer.from([0xff, 0xfe, 0x80])
  const photo1 = Buffer.from([0x89, 0x50, 0xff])
  const photo2 = Buffer.from([0x89, 0x50, 0xfe])
  network.routes.respond = (req, res) => {
    switch (req.url) {
      case '/start.css':
        res.writeHead(302, { Location: '/release/styles/main.css' })
        res.end()
        break
      case '/release/styles/main.css':
        res.setHeader('Content-Type', 'text/css')
        res.end(mainCss)
        break
      case '/release/styles/nested/base.css':
        res.setHeader('Content-Type', 'text/css')
        res.end(baseCss)
        break
      case '/release/fonts/body.woff2':
        res.setHeader('Content-Type', 'font/woff2')
        res.end(font)
        break
      case '/release/images/photo.png?v=1':
        res.writeHead(302, { Location: `${cdn}/cdn/photo.png?v=1` })
        res.end()
        break
      case '/cdn/photo.png?v=1':
      case '/release/images/photo.png?v=2':
        res.setHeader('Content-Type', 'image/png')
        res.end(req.url === '/cdn/photo.png?v=1' ? photo1 : photo2)
        break
      default:
        res.writeHead(404)
        res.end()
    }
  }
  const compile = (generation: number) => mdx.compileModules({ ...owner, generation, source })
  const blocked = await compile(1)
  expect(blocked.artifact).toBeUndefined()
  expect(await inspect(2)).not.toEqual([])
  expect(network.dials).toEqual([])
  await approve(origin)
  const blockedAsset = await compile(3)
  expect(blockedAsset.artifact).toBeUndefined()
  expect(network.dns4.mock.calls.map(([host]) => host)).not.toContain('two.example')
  expect(network.dns6.mock.calls.map(([host]) => host)).not.toContain('two.example')
  await approve(cdn)
  const previousContacts = network.requests.length
  const result = await compile(4)
  expect(result.diagnostics).toEqual([])
  expect(result.artifact).toBeDefined()
  const publication = { ...owner, ...result.artifact! }
  const graph = await mdx.acquireArtifact(publication)
  expect(graph.modules.map(({ path }) => path)).toEqual(['page.mdx'])
  expect(graph.modules[0]!.imports['./local.css']).toEqual({ path: 'local.css' })
  const main = `${origin}/release/styles/main.css`
  const base = `${origin}/release/styles/nested/base.css`
  const fontUrl = `${origin}/release/fonts/body.woff2`
  const image1 = `${cdn}/cdn/photo.png?v=1`
  const image2 = `${origin}/release/images/photo.png?v=2`
  expect(graph.resources).toHaveLength(6)
  expect(graph.resources).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        path: 'local.css',
        kind: 'stylesheet',
        source: localCss,
        imports: { [`${origin}/start.css`]: { path: main } },
      }),
      expect.objectContaining({
        path: main,
        kind: 'stylesheet',
        source: mainCss,
        imports: {
          'nested/base.css': { path: base },
          '../images/photo.png?v=1': { path: image1 },
          '../images/./photo.png?v=1': { path: image1 },
          '../images/photo.png?v=2': { path: image2 },
        },
      }),
      expect.objectContaining({
        path: base,
        kind: 'stylesheet',
        source: baseCss,
        imports: { '../../fonts/body.woff2': { path: fontUrl } },
      }),
      { path: fontUrl, kind: 'binary', mime: 'font/woff2', base64: font.toString('base64') },
      { path: image1, kind: 'binary', mime: 'image/png', base64: photo1.toString('base64') },
      { path: image2, kind: 'binary', mime: 'image/png', base64: photo2.toString('base64') },
    ]),
  )
  expect(
    network.requests
      .slice(previousContacts)
      .map((req) => req.url)
      .sort(),
  ).toEqual(
    [
      '/start.css',
      '/release/styles/main.css',
      '/release/styles/nested/base.css',
      '/release/fonts/body.woff2',
      '/release/images/photo.png?v=1',
      '/cdn/photo.png?v=1',
      '/release/images/photo.png?v=2',
    ].sort(),
  )
  const { approved } = await mdx.externalResources(owner)
  const grant = approved.find(({ origin }) => origin === cdn)!
  await mdx.revokeExternalResource({ ...owner, grantId: grant.id })
  await expect(mdx.acquireArtifact(publication)).rejects.toThrow()
})

it.each([
  'image-set',
  '-webkit-image-set',
  String.raw`im\61 ge-set`,
  String.raw`-webkit-im\61 ge-set`,
])('requires fresh consent before contact with a string candidate in nested %s', async (name) => {
  const { mdx, owner, network, compile, approve } = await fixture()
  network.routes.respond = (req, res) => {
    if (req.url === '/start.css') {
      res.setHeader('Content-Type', 'text/css')
      res.end('@import "./nested.css";')
    } else if (req.url === '/nested.css') {
      res.setHeader('Content-Type', 'text/css')
      res.end(`a { background: ${name}("https://two.example/photo.png" 1x) }`)
    } else if (req.headers.host === 'two.example' && req.url === '/photo.png') {
      res.setHeader('Content-Type', 'image/png')
      res.end(Buffer.from([0x89, 0xff]))
    } else {
      res.writeHead(404)
      res.end()
    }
  }
  await compile(1)
  expect(network.dials).toEqual([])
  await approve('https://one.example')
  expect(await compile(2)).not.toEqual([])
  expect((await mdx.externalResources(owner)).pending).toMatchObject([
    { origin: 'https://two.example' },
  ])
  expect(network.dns4.mock.calls.map(([host]) => host)).not.toContain('two.example')
  expect(network.dns6.mock.calls.map(([host]) => host)).not.toContain('two.example')
  expect(network.names).not.toContain('two.example')
  expect(network.requests.map((req) => req.headers.host)).not.toContain('two.example')

  await approve('https://two.example')
  expect(await compile(3)).toEqual([])
  expect(network.requests.filter((req) => req.headers.host === 'two.example')).toHaveLength(1)
  expect((await mdx.externalResources(owner)).pending).toEqual([])
})

it('refuses to publish a nested stylesheet with an unhandled escaped import', async () => {
  const { mdx, owner, network, compile, approve } = await fixture()
  network.routes.respond = (_, res) => {
    res.setHeader('Content-Type', 'text/css')
    res.end(String.raw`@i\6d port "https://two.example/leaf.css";`)
  }
  await compile(1)
  await approve('https://one.example')
  const result = await mdx.compileModules({ ...owner, generation: 2, source })
  expect(result.diagnostics).not.toEqual([])
  expect(result.artifact).toBeUndefined()
  expect(network.requests.map((req) => req.headers.host)).toEqual(['one.example'])
})

it.each([
  ['video/mp4', '00000018667479706d703432000000006d70343269736f6d'],
  ['image/jpeg', 'ffd8ff'],
])('refuses a redirected PNG served as %s instead of relabeling it', async (contentType, body) => {
  const { mdx, owner, network, compile, approve } = await fixture()
  network.routes.respond = (req, res) => {
    switch (req.url) {
      case '/start.css':
        res.setHeader('Content-Type', 'text/css')
        res.end('a { background: url(./photo.png) }')
        break
      case '/photo.png':
        res.writeHead(302, { Location: '/final.png', 'Content-Type': 'image/png' })
        res.end()
        break
      case '/final.png':
        res.setHeader('Content-Type', contentType)
        res.end(Buffer.from(body, 'hex'))
        break
      default:
        res.writeHead(404)
        res.end()
    }
  }
  await compile(1)
  await approve('https://one.example')
  const result = await mdx.compileModules({ ...owner, generation: 2, source })
  expect(network.requests.map((req) => req.url)).toEqual(['/start.css', '/photo.png', '/final.png'])
  expect(result.diagnostics).not.toEqual([])
  expect(result.artifact).toBeUndefined()
})

it.each(['reference', 'redirect'])(
  'refuses a publication with a fragment in an external SVG %s',
  async (location) => {
    const { mdx, owner, network, compile, approve } = await fixture()
    network.routes.respond = (req, res) => {
      if (req.url === '/start.css') {
        res.setHeader('Content-Type', 'text/css')
        const asset = location === 'reference' ? './icon.svg#detail' : './alias.svg'
        res.end(`a { background: url("${asset}") }`)
      } else if (req.url === '/alias.svg') {
        res.writeHead(302, { Location: './icon.svg#detail' })
        res.end()
      } else if (req.url === '/icon.svg') {
        res.setHeader('Content-Type', 'image/svg+xml')
        res.end('<svg xmlns="http://www.w3.org/2000/svg"><view id="detail"/></svg>')
      } else {
        res.writeHead(404)
        res.end()
      }
    }
    await compile(1)
    await approve('https://one.example')
    const result = await mdx.compileModules({ ...owner, generation: 2, source })
    expect(result.diagnostics).not.toEqual([])
    expect(result.artifact).toBeUndefined()
    expect(network.requests.map((req) => req.url)).toEqual(
      location === 'reference' ? ['/start.css'] : ['/start.css', '/alias.svg'],
    )
  },
)

it('revoking consent cancels a streaming font discovered through the expanded CSS graph', async () => {
  const { mdx, owner, network, compile, approve } = await fixture()
  const receiving = gate()
  const closed = gate()
  network.routes.respond = (req, res) => {
    if (req.url === '/start.css') {
      res.setHeader('Content-Type', 'text/css')
      res.end('@import "./nested.css";')
    } else if (req.url === '/nested.css') {
      res.setHeader('Content-Type', 'text/css')
      res.end('@font-face { font-family: fixture; src: url(./body.woff2) }')
    } else if (req.url === '/body.woff2') {
      req.socket.once('close', () => closed.resolve())
      res.setHeader('Content-Type', 'font/woff2')
      res.write(Buffer.from([0xff, 0xfe]), () => receiving.resolve())
    } else {
      res.writeHead(404)
      res.end()
    }
  }
  await compile(1)
  await approve('https://one.example')
  // Attach the rejection handler before revocation can cancel the in-flight compile.
  const compiling = expect(compile(2)).rejects.toThrow()
  await within(receiving.promise, 3_000, 'receive nested font bytes')
  const { approved } = await mdx.externalResources(owner)
  const grant = approved.find((candidate) => candidate.origin === 'https://one.example')!
  await Promise.all([
    mdx.revokeExternalResource({ ...owner, grantId: grant.id }),
    within(closed.promise, 2_000, 'disconnect revoked font response'),
    compiling,
  ])
  const contacts = network.requests.length
  expect(await compile(3)).not.toEqual([])
  expect(network.requests).toHaveLength(contacts)
  expect(await mdx.externalResources(owner)).toMatchObject({
    approved: [],
    pending: [{ origin: 'https://one.example' }],
  })
})
