import { describe, expect, it } from 'vitest'
import { createMdxExecutionProgram } from '../src/main/mdx-execution-program'

const graph = {
  id: 'opaque',
  generation: 4,
  entry: 'folder/main.mjs',
  modules: [
    {
      path: 'folder/main.mjs',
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

describe('MDX execution program', () => {
  it('publishes exact module/runtime bytes with scoped resolution and a hash-authorized bootstrap', () => {
    const runtime = Buffer.from('export default 1')
    const result = createMdxExecutionProgram(graph, runtime)
    const folderModule = 'https://mdx-execution.invalid/opaque/4/module/folder/main.mjs'
    const otherModule = 'https://mdx-execution.invalid/opaque/4/module/other/main.mjs'
    expect(result.resources.get(folderModule)?.bytes.toString()).toBe(graph.modules[0].code)
    expect(result.resources.get(otherModule)?.bytes.toString()).toBe(graph.modules[1].code)
    expect([...result.resources.values()].some((resource) => resource.bytes.equals(runtime))).toBe(
      true,
    )
    expect(result.bootstrap).toContain(folderModule)
    expect(result.bootstrap).toContain('\\u003c/script>')
    expect(result.csp).toContain("'sha256-")
    expect(result.csp).not.toContain('unsafe-inline')
    expect(result.csp).toContain("style-src 'none'")
    expect(result.documentUrl).toContain('/opaque/4/index.html')
    const map = result.bootstrap.match(/<script type="importmap">([\s\S]*?)<\/script>/)?.[1]
    expect(map).toBeTruthy()
    const scopes = JSON.parse(map!).scopes as Record<string, Record<string, string>>
    expect(
      scopes[folderModule]['https://mdx-execution.invalid/opaque/4/module/folder/value.js'],
    ).toContain('/folder/value.js')
    expect(
      scopes[otherModule]['https://mdx-execution.invalid/opaque/4/module/other/value.js'],
    ).toContain('/other/value.js')
  })
})
