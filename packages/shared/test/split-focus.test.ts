import { describe, expect, it } from 'vitest'
import { matchNativeSplitFocus } from '../src/split-focus'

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

describe('native split focus', () => {
  it('admits only the enabled exact chord, preserving repeat and physical option-letter input', () => {
    expect(matchNativeSplitFocus(input, ['⌥→'])?.id).toBe('split.next')
    expect(matchNativeSplitFocus({ ...input, key: '¬', code: 'KeyL' }, ['⌥L'])?.id).toBe(
      'split.next',
    )
    expect(matchNativeSplitFocus({ ...input, key: '˙', code: 'KeyH' }, ['⌥H'])?.id).toBe(
      'split.previous',
    )
    for (const change of [
      { shift: true },
      { control: true },
      { meta: true },
      { alt: false },
      { isComposing: true },
      { type: 'keyUp' },
    ]) {
      expect(matchNativeSplitFocus({ ...input, ...change }, ['⌥→'])).toBeNull()
    }
    expect(matchNativeSplitFocus(input, ['⌥L'])).toBeNull()
    expect(matchNativeSplitFocus(input, [])).toBeNull()
  })
})
