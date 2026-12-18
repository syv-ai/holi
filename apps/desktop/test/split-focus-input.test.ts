import { describe, expect, it } from 'vitest'
import { createSplitFocusInput } from '../src/main/split-focus-input'
import type { NativeSplitFocus, SplitFocusContext } from '@holi/shared'

const input = {
  type: 'keyDown',
  key: 'ArrowRight',
  code: 'ArrowRight',
  alt: true,
  control: false,
  meta: false,
  shift: false,
  isComposing: false,
  isAutoRepeat: true,
}

describe('native split focus admission', () => {
  it('leaves unadmitted input alone and revokes queued delivery across context and source replacement', () => {
    let context: SplitFocusContext | null = null
    let source = 'one.html'
    let presented = true
    const delivered: NativeSplitFocus[] = []
    const queued: (() => void)[] = []
    const adapter = createSplitFocusInput({
      context: () => context,
      source: () => (presented ? source : null),
      deliver: (event, valid) =>
        queued.push(() => {
          if (valid()) delivered.push(event)
        }),
    })
    expect(adapter(input)).toBe(false)
    context = { revision: '1', members: ['one.html', 'two.md'], keys: ['⌥→'] }
    expect(adapter({ ...input, shift: true })).toBe(false)
    expect(adapter(input)).toBe(true)
    queued.shift()!()
    expect(delivered).toHaveLength(1)
    expect(delivered[0]).toMatchObject({
      source: 'one.html',
      revision: '1',
      input: { repeat: true, code: 'ArrowRight', isComposing: false },
    })
    adapter(input)
    context = { ...context, revision: '2' }
    queued.shift()!()
    expect(delivered).toHaveLength(1)
    adapter(input)
    source = 'two.md'
    queued.shift()!()
    expect(delivered).toHaveLength(1)
    adapter(input)
    presented = false
    queued.shift()!()
    expect(delivered).toHaveLength(1)
    expect(adapter(input)).toBe(false)
  })
})
