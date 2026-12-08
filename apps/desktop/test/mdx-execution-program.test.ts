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

const root = 'https://mdx-execution.invalid/opaque/4/'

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
          { bytes: Buffer.from(graph.modules[0]!.code), mime: 'text/javascript; charset=utf-8' },
        ],
        [
          `${root}module/other/main.mjs`,
          { bytes: Buffer.from(graph.modules[1]!.code), mime: 'text/javascript; charset=utf-8' },
        ],
        [
          folderValue,
          {
            bytes: Buffer.from('export default "</script>"'),
            mime: 'text/javascript; charset=utf-8',
          },
        ],
        [
          otherValue,
          { bytes: Buffer.from('export default 2'), mime: 'text/javascript; charset=utf-8' },
        ],
        [runtimeUrl, { bytes: runtime, mime: 'text/javascript; charset=utf-8' }],
        [launcherUrl, launcher],
      ]),
    )
    expect(result.bootstrap.match(/<script\b/g)).toHaveLength(1)
    expect(result.bootstrap).not.toContain('export default')
    const hash = `'sha256-${createHash('sha256').update(importMap).digest('base64')}'`
    const directives = result.csp.split(';').map((directive) => directive.trim().split(/\s+/))
    expect(directives).toContainEqual(['script-src', hash, 'https://mdx-execution.invalid'])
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
