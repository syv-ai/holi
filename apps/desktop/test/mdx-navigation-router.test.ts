import { describe, expect, it } from 'vitest'

import { resolveMdxNavigation } from '../src/main/mdx-navigation'

describe('MDX guest link destinations', () => {
  it('resolves a source-relative markdown link and its heading', () => {
    const result = resolveMdxNavigation('../notes/target.md#next-steps', 'docs/source.mdx', {
      docs: [{ path: 'notes/target.md' }],
      files: [],
      claimed: {},
    })

    expect(result).toEqual({ kind: 'local', path: 'notes/target.md', heading: 'next-steps' })
  })

  it('uses the existing external URL scheme allowlist', () => {
    const snapshot = { docs: [], files: [], claimed: {} }

    expect(resolveMdxNavigation('https://github.com/syv-ai/holi', 'source.mdx', snapshot)).toEqual({
      kind: 'external',
      url: 'https://github.com/syv-ai/holi',
    })
    expect(resolveMdxNavigation('javascript:alert(1)', 'source.mdx', snapshot)).toBeNull()
    expect(resolveMdxNavigation('file:///etc/passwd', 'source.mdx', snapshot)).toBeNull()
  })
})
