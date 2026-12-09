import { createHash } from 'node:crypto'
import type { MdxArtifactGraph } from '@holi/shared'
import { parse } from 'acorn'
import { describe, expect, it } from 'vitest'
import { createMdxExecutionProgram } from '../src/main/mdx-execution-program'

const graph: MdxArtifactGraph = {
  id: 'opaque',
  generation: 4,
  entry: "folder/main's.mjs",
  modules: [
    {
      path: "folder/main's.mjs",
      code: 'import value from "./value.js"; export default value',
      imports: { './value.js': { path: 'folder/value.js' } },
    },
    {
      path: 'other/main.mjs',
      code: 'import value from "./value.js"; export default value',
      imports: { './value.js': { path: 'other/value.js' } },
    },
    { path: 'folder/value.js', code: 'export default "</script>"', imports: {} },
    { path: 'other/value.js', code: 'export default 2', imports: {} },
  ],
}

const root = 'https://mdx-execution.invalid/publication-opaque/4/'

function importMapSource(bootstrap: string) {
  const script = bootstrap.match(/<script type="importmap">([\s\S]*?)<\/script>/)?.[1]
  if (!script) throw new Error('Missing import map')
  return script
}

describe('MDX execution program', () => {
  it('publishes the graph without running it during the document load', () => {
    const runtime = Buffer.from('export default 1')
    const result = createMdxExecutionProgram(graph, runtime)
    const entryUrl = `${root}module/folder/main's.mjs`
    const folderValue = `${root}module/folder/value.js`
    const otherValue = `${root}module/other/value.js`
    const runtimeUrl = `${root}runtime.js`
    const importMap = importMapSource(result.bootstrap)
    const launcherUrl = `${root}launch.js`
    const launcher = result.resources.get(launcherUrl)!

    expect(result.documentUrl).toBe(`${root}index.html`)
    expect(JSON.parse(importMap)).toEqual({
      imports: { 'holi:runtime': runtimeUrl },
      scopes: {
        [entryUrl]: { [folderValue]: folderValue },
        [`${root}module/other/main.mjs`]: { [otherValue]: otherValue },
        [folderValue]: {},
        [otherValue]: {},
      },
    })
    const imports = parse(launcher.bytes.toString(), {
      ecmaVersion: 'latest',
      sourceType: 'module',
    }).body.flatMap((statement) =>
      statement.type === 'ImportDeclaration' ? [statement.source.value] : [],
    )
    expect(imports).toEqual(expect.arrayContaining([entryUrl, 'holi:runtime']))
    expect(launcher.mime).toBe('text/javascript; charset=utf-8')
    expect(result.resources).toEqual(
      new Map([
        [
          entryUrl,
          {
            bytes: Buffer.from(graph.modules[0]!.code),
            mime: 'text/javascript; charset=utf-8',
            requestClass: 'script',
          },
        ],
        [
          `${root}module/other/main.mjs`,
          {
            bytes: Buffer.from(graph.modules[1]!.code),
            mime: 'text/javascript; charset=utf-8',
            requestClass: 'script',
          },
        ],
        [
          folderValue,
          {
            bytes: Buffer.from('export default "</script>"'),
            mime: 'text/javascript; charset=utf-8',
            requestClass: 'script',
          },
        ],
        [
          otherValue,
          {
            bytes: Buffer.from('export default 2'),
            mime: 'text/javascript; charset=utf-8',
            requestClass: 'script',
          },
        ],
        [
          runtimeUrl,
          { bytes: runtime, mime: 'text/javascript; charset=utf-8', requestClass: 'script' },
        ],
        [launcherUrl, launcher],
      ]),
    )
    expect(result.bootstrap.match(/<script\b/g)).toHaveLength(1)
    expect(result.bootstrap).not.toContain('export default')
    const hash = `'sha256-${createHash('sha256').update(importMap).digest('base64')}'`
    const directives = result.csp.split(';').map((directive) => directive.trim().split(/\s+/))
    expect(directives).toContainEqual(['script-src', hash, ...result.resources.keys()])
    expect(result.csp.match(/'sha256-[^']+'/g)).toHaveLength(1)
    expect(result.csp).not.toContain('unsafe-inline')
    expect(directives).toContainEqual(['sandbox', 'allow-scripts'])
    expect(directives).toContainEqual(['connect-src', "'none'"])
  })

  it('keeps React imports bare and publishes percent spellings as distinct filesystem names', () => {
    const entry = 'main.mjs'
    const result = createMdxExecutionProgram(
      {
        ...graph,
        entry,
        modules: [
          {
            path: entry,
            code: 'import React from "react"; import { jsx } from "react/jsx-runtime"; export { default } from "./my%20note.js"',
            imports: {
              react: { runtime: 'react' },
              'react/jsx-runtime': { runtime: 'react/jsx-runtime' },
              './my%20note.js': { path: 'my%20note.js' },
            },
          },
          { path: 'my%20note.js', code: 'export default 1', imports: {} },
          { path: 'my note.js', code: 'export default 2', imports: {} },
          { path: '100%.js', code: 'export default 3', imports: {} },
        ],
      },
      Buffer.alloc(0),
    )
    const map = JSON.parse(importMapSource(result.bootstrap))
    expect(map.scopes[`${root}module/main.mjs`]).toEqual({
      react: `${root}runtime.js`,
      'react/jsx-runtime': `${root}runtime.js`,
      [`${root}module/my%20note.js`]: `${root}module/my%2520note.js`,
    })
    expect(result.resources.get(`${root}module/my%2520note.js`)?.bytes.toString()).toBe(
      'export default 1',
    )
    expect(result.resources.get(`${root}module/my%20note.js`)?.bytes.toString()).toBe(
      'export default 2',
    )
    expect(result.resources.get(`${root}module/100%25.js`)?.bytes.toString()).toBe(
      'export default 3',
    )
  })

  it('links distinct external module bytes even when a query contains URL path segments', () => {
    const sources = [
      ['https://cdn.example/pkg.js?data=/../other.js', 'export default 1'],
      ['https://cdn.example/other.js', 'export default 2'],
      ['https://cdn.example/pkg.js?data=another', 'export default 3'],
    ] as const
    const result = createMdxExecutionProgram(
      {
        ...graph,
        entry: 'main.mjs',
        modules: [
          {
            path: 'main.mjs',
            code: sources.map(([url]) => `import ${JSON.stringify(url)}`).join('\n'),
            imports: Object.fromEntries(sources.map(([path]) => [path, { path }])),
          },
          ...sources.map(([path, code]) => ({ path, code, imports: {} })),
        ],
      },
      Buffer.alloc(0),
    )
    const entryUrl = `${root}module/main.mjs`
    const map = JSON.parse(importMapSource(result.bootstrap))
    const requestUrls = sources.map(
      ([specifier]) =>
        new URL(map.scopes[entryUrl][new URL(specifier).href], result.documentUrl).href,
    )
    expect(requestUrls.map((url) => result.resources.get(url)?.bytes.toString())).toEqual(
      sources.map(([, code]) => code),
    )
    expect(new Set(requestUrls).size).toBe(sources.length)
  })

  it('rejects conflicting imports that would share one browser resolution key', () => {
    const entry = 'main.mjs'
    expect(() =>
      createMdxExecutionProgram(
        {
          ...graph,
          entry,
          modules: [
            {
              path: entry,
              code: 'export { first } from "./value.js"; export { second } from "./%2e/value.js"',
              imports: {
                './value.js': { path: 'value.js' },
                './%2e/value.js': { path: '%2e/value.js' },
              },
            },
            { path: 'value.js', code: 'export const first = 1', imports: {} },
            { path: '%2e/value.js', code: 'export const second = 2', imports: {} },
          ],
        },
        Buffer.alloc(0),
      ),
    ).toThrow()
  })
})

describe('MDX document media publication', () => {
  it('publishes canonical image and media imports through one exact class-scoped URL', () => {
    const path = 'assets/clip.mp4'
    const imagePath = 'assets/poster.avif'
    const artifact = {
      ...graph,
      entry: 'page.mdx',
      modules: [
        {
          path: 'page.mdx',
          code: 'import clip from "./assets/clip.mp4"; import alias from "./clip-alias.mp4"; import poster from "./assets/poster.avif"',
          imports: {
            './assets/clip.mp4': { resource: path },
            './clip-alias.mp4': { resource: path },
            './assets/poster.avif': { resource: imagePath },
          },
        },
      ],
      resources: [
        { path, kind: 'binary', mime: 'video/mp4', base64: 'AAECAwQ=' },
        { path: imagePath, kind: 'binary', mime: 'image/avif', base64: 'BQYH' },
      ],
    } as unknown as MdxArtifactGraph
    const result = createMdxExecutionProgram(artifact, Buffer.alloc(0))
    const entryUrl = `${root}module/page.mdx`
    const map = JSON.parse(importMapSource(result.bootstrap))
    const mediaUrl = `${root}resource/media/0`
    const imageUrl = `${root}resource/image/1`
    const mediaShim = map.scopes[entryUrl][new URL('./assets/clip.mp4', entryUrl).href]
    const imageShim = map.scopes[entryUrl][new URL('./assets/poster.avif', entryUrl).href]
    const aliasShim = map.scopes[entryUrl][new URL('./clip-alias.mp4', entryUrl).href]

    expect(mediaShim).toBe(`${root}resource-module/0.js`)
    expect(aliasShim).toBe(mediaShim)
    expect(imageShim).toBe(`${root}resource-module/1.js`)
    expect(result.resources.get(mediaShim)?.bytes.toString()).toBe(`export default "${mediaUrl}";`)
    expect(result.resources.get(imageShim)?.bytes.toString()).toBe(`export default "${imageUrl}";`)
    expect(result.resources.get(mediaUrl)).toMatchObject({
      mime: 'video/mp4',
      requestClass: 'media',
    })
    expect(result.resources.get(mediaUrl)?.bytes).toEqual(Buffer.from([0, 1, 2, 3, 4]))
    expect(result.csp).toContain(`media-src ${mediaUrl}`)
    expect(result.csp).toContain(`img-src ${imageUrl}`)
    expect(result.csp).not.toContain('https://cdn')
  })

  it.each([
    { resource: 'missing.mp4', expected: 'unavailable' },
    { resource: 'font.woff2', expected: 'unavailable' },
    { resource: 'style.css', expected: 'unavailable' },
    { resource: 'script.js', expected: 'unavailable' },
  ])('refuses document media target $resource when it is $expected', ({ resource }) => {
    const artifact = {
      ...graph,
      entry: 'page.mdx',
      modules: [
        {
          path: 'page.mdx',
          code: 'import asset from "./asset"',
          imports: { './asset': { resource } },
        },
      ],
      resources: [
        { path: 'font.woff2', kind: 'binary', mime: 'font/woff2', base64: 'AA==' },
        { path: 'style.css', kind: 'stylesheet', source: '', imports: {} },
        { path: 'script.js', kind: 'binary', mime: 'text/javascript', base64: 'AA==' },
      ],
    } as unknown as MdxArtifactGraph
    expect(() => createMdxExecutionProgram(artifact, Buffer.alloc(0))).toThrow()
  })
})

describe('MDX stylesheet publication', () => {
  const entry = 'page.mdx'
  const rootStyle = 'theme.css'
  const nestedStyle = 'https://cdn.example/theme.css?variant=a/../theme.css'
  const plainStyle = 'https://cdn.example/theme.css'
  const image = 'icon name.png'
  const encoded = 'icon%20name.png'
  const font = 'https://fonts.example/typeface.woff2?revision=1'
  const withStyles: MdxArtifactGraph = {
    ...graph,
    entry,
    modules: [
      {
        path: entry,
        code: 'import "./theme.css"; export default 1',
        imports: { './theme.css': { path: rootStyle } },
      },
    ],
    resources: [
      {
        path: rootStyle,
        kind: 'stylesheet',
        source:
          '@import "./nested.css" layer(theme) supports(display: grid) screen;\n@import url("./plain.css");\n.hero { background-image: image-set("./icon name.png" 1x, url("./icon%20name.png") 2x); }',
        imports: {
          './nested.css': { path: nestedStyle },
          './plain.css': { path: plainStyle },
          './icon name.png': { path: image },
          './icon%20name.png': { path: encoded },
        },
      },
      {
        path: nestedStyle,
        kind: 'stylesheet',
        source: '@font-face { font-family: Holi; src: url("./font.woff2") format("woff2"); }',
        imports: { './font.woff2': { path: font } },
      },
      { path: plainStyle, kind: 'stylesheet', source: ':root { color: red; }', imports: {} },
      { path: image, kind: 'binary', mime: 'image/png', base64: 'AAEC' },
      { path: encoded, kind: 'binary', mime: 'image/png', base64: '/wAB' },
      { path: font, kind: 'binary', mime: 'font/woff2', base64: 'd09GMg==' },
    ],
  }

  it('serves rewritten CSS and original assets at distinct, class-scoped URLs', () => {
    const result = createMdxExecutionProgram(withStyles, Buffer.alloc(0))
    const byBytes = (bytes: Buffer) =>
      [...result.resources].find(([, res]) => res.bytes.equals(bytes))!
    const [imageUrl, imageRes] = byBytes(Buffer.from([0, 1, 2]))
    const [encodedUrl] = byBytes(Buffer.from([255, 0, 1]))
    const [fontUrl, fontRes] = byBytes(Buffer.from('wOF2'))
    const [nestedUrl, nestedRes] = byBytes(
      Buffer.from(`@font-face { font-family: Holi; src: url("${fontUrl}") format("woff2"); }`),
    )
    const [plainUrl] = byBytes(Buffer.from(':root { color: red; }'))
    const [cssUrl, cssRes] = byBytes(
      Buffer.from(
        `@import "${nestedUrl}" layer(theme) supports(display: grid) screen;\n@import url("${plainUrl}");\n.hero { background-image: image-set("${imageUrl}" 1x, url("${encodedUrl}") 2x); }`,
      ),
    )
    expect(imageRes).toMatchObject({ mime: 'image/png', requestClass: 'image' })
    expect(fontRes).toMatchObject({ mime: 'font/woff2', requestClass: 'font' })
    for (const style of [cssRes, nestedRes]) {
      expect(style).toMatchObject({ mime: 'text/css; charset=utf-8', requestClass: 'stylesheet' })
    }
    const map = JSON.parse(importMapSource(result.bootstrap))
    const entryUrl = `${root}module/page.mdx`
    const shimUrl = map.scopes[entryUrl][new URL('./theme.css', entryUrl).href]
    const shim = result.resources.get(shimUrl)!
    expect(shim).toMatchObject({ mime: 'text/javascript; charset=utf-8', requestClass: 'script' })
    expect(
      parse(shim.bytes.toString(), { ecmaVersion: 'latest', sourceType: 'module' }).body.some(
        ({ type }) => type.startsWith('Export'),
      ),
    ).toBe(false)
    const urls = [imageUrl, encodedUrl, fontUrl, nestedUrl, plainUrl, cssUrl, shimUrl]
    expect(new Set(urls).size).toBe(urls.length)
    expect(urls.every((url) => new URL(url).href === url && url.startsWith(root))).toBe(true)
    const directives = Object.fromEntries(
      result.csp.split(';').map((rule) => {
        const [name, ...sources] = rule.trim().split(/\s+/)
        return [name, sources]
      }),
    )
    expect(directives['style-src']).toEqual(expect.arrayContaining([cssUrl, nestedUrl, plainUrl]))
    expect(directives['img-src']).toEqual(expect.arrayContaining([imageUrl, encodedUrl]))
    expect(directives['font-src']).toEqual([fontUrl])
    for (const type of ['style-src', 'img-src', 'font-src']) {
      expect(directives[type]!.every((url) => result.resources.has(url))).toBe(true)
    }
    expect(directives['default-src']).toEqual(["'none'"])
    expect(directives['connect-src']).toEqual(["'none'"])
    expect(directives['frame-src']).toEqual(["'none'"])
    expect(directives['worker-src']).toEqual(["'none'"])
  })

  it('refuses to rewrite an external SVG reference to the unfragmented asset', () => {
    const path = 'https://cdn.example/icon.svg'
    const specifier = `${path}#detail`
    expect(() =>
      createMdxExecutionProgram(
        {
          ...withStyles,
          resources: [
            {
              path: rootStyle,
              kind: 'stylesheet',
              source: `a { background: url("${specifier}"); }`,
              imports: { [specifier]: { path } },
            },
            {
              path,
              kind: 'binary',
              mime: 'image/svg+xml',
              base64: Buffer.from(
                '<svg xmlns="http://www.w3.org/2000/svg"><view id="detail"/></svg>',
              ).toString('base64'),
            },
          ],
        },
        Buffer.alloc(0),
      ),
    ).toThrow()
  })

  it.each([
    { source: 'a { color: red', imports: {} },
    { source: 'a { background: url("./image.png"); }', imports: {} },
    {
      source: 'a { background: url("./image.png"); }',
      imports: { './image.png': { path: 'unpublished.png' } },
    },
    { source: '@import "./image.png";', imports: { './image.png': { path: image } } },
  ])('refuses to publish malformed, unmapped, or wrong-class CSS', ({ source, imports }) => {
    expect(() =>
      createMdxExecutionProgram(
        {
          ...withStyles,
          resources: [
            { path: rootStyle, kind: 'stylesheet', source, imports },
            ...withStyles.resources!.slice(1),
          ],
        },
        Buffer.alloc(0),
      ),
    ).toThrow()
  })
})
