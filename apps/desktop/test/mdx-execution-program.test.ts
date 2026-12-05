import { describe, expect, it } from 'vitest'
import { createMdxExecutionProgram } from '../src/main/mdx-execution-program'

const graph = {
  id: 'opaque', generation: 4, entry: 'folder/main.mjs',
  modules: [{
    path: 'folder/main.mjs', code: 'import React from "react"; export default 1',
    imports: { react: { runtime: 'react' as const } },
  }],
}

describe('MDX execution program', () => {
  it('serves exact graph bytes only at mapped opaque URLs and escapes HTML delimiters', () => {
    const code = 'const marker = "</script>"'
    const result = createMdxExecutionProgram({ ...graph, modules: [{ ...graph.modules[0], code }] }, {
      react: Buffer.from('react'), reactDom: Buffer.from('jsx'),
    })
    expect([...result.resources.values()].find((resource) => resource.bytes.toString() === code)?.bytes.toString()).toBe(code)
    expect(result.bootstrap).toContain('\\u003c/script>')
    expect(result.bootstrap).toContain('default-src \'none\'')
    expect([...result.resources.keys()]).toContain('https://mdx-execution.invalid/opaque/4/module/folder%2Fmain.mjs')
  })
})
