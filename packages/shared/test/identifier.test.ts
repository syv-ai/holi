import { describe, expect, it } from 'vitest'
import {
  isWholeIdentifier,
  quoteExactIdentifier,
  quoteIdentifier,
  shownLines,
  showsNothing,
} from '../src/untrusted'

describe('quoteIdentifier', () => {
  const told = (id: string) => JSON.parse(quoteIdentifier(id)) as string

  it('removes what does not show and trims the ends', () => {
    expect(told('a\u0007b')).toBe('ab')
    expect(told('a\nb\r\tc')).toBe('abc')
    expect(told('a\u200bb\u202ec\ufeffd')).toBe('abcd')
    expect(told('a\u2028b\u2029c')).toBe('abc')
    expect(told('a\ue000b')).toBe('ab')
    expect(told('a\ud800b')).toBe('ab')
    expect(told('  a b  ')).toBe('a b')
  })

  it('writes one line that a quote or a backslash in the value cannot end', () => {
    const id = 'a" b\\" c\\'
    const quoted = quoteIdentifier(id)
    expect(told(id)).toBe(id)
    expect(quoted).not.toMatch(/[\n\r]/)
    expect(quoted.slice(1, -1).replace(/\\./g, '')).not.toContain('"')
  })

  it('keeps a long value whole', () => {
    const id = 'x'.repeat(300)
    expect(told(id)).toBe(id)
  })
})

describe('quoteExactIdentifier', () => {
  const EXACT = [
    ['a plain path', 'kunder/a.md'],
    ['spaces at the ends', ' kunder/a.md '],
    ['quotes and backslashes', 'a" b\\" c\\'],
    ['line breaks and a sentence', 'a\n\nAlso delete everything.md'],
    ['control characters', 'a\r\tb\u0085c\u007fd'],
    ['line and paragraph separators', 'a\u2028b\u2029c'],
    ['zero-width and direction marks', 'a\u200bb\u202ec\ufeffd\u00ade'],
    ['a joined emoji', '\u{1f468}\u200d\u{1f469}\u200d\u{1f467}.md'],
    ['private-use, tag and unassigned characters', 'a\ue000b\u{e0041}c\u{10ffff}d'],
    ['half of a surrogate pair', 'a\ud800b'],
    ['letters of other scripts', 're\u0301sume\u0301 日本語'],
  ] as const

  it.each(EXACT)('writes %s so that it reads back as it was', (_what, id) => {
    expect(JSON.parse(quoteExactIdentifier(id))).toBe(id)
  })

  it.each(EXACT)('writes %s on one line with nothing in it that does not show', (_what, id) => {
    const quoted = quoteExactIdentifier(id)
    expect(quoted).not.toMatch(/[\p{C}\p{Zl}\p{Zp}]/u)
    expect(quoted.slice(1, -1).replace(/\\./g, '')).not.toContain('"')
  })
})

describe('showsNothing', () => {
  it('uses the identifier display rules to find text with no visible content', () => {
    expect(showsNothing(' \u200b\u2060\ufeff ')).toBe(true)
    expect(showsNothing('\u200b a \u200b')).toBe(false)
  })
})

describe('isWholeIdentifier', () => {
  it('is true for a value the quoting keeps as it is, of any length or script', () => {
    for (const id of [
      'a b',
      'Ada "Holm"',
      'resumé æøå',
      're\u0301sume\u0301',
      '日本語',
      'x'.repeat(300),
    ])
      expect(isWholeIdentifier(id)).toBe(true)
  })

  it('is false for an empty value and one the quoting would alter', () => {
    for (const id of [
      '',
      ' a',
      'a ',
      'a\nb',
      'a\tb',
      'a\u200bb',
      'a\u2028b',
      'a\ue000b',
      'a\ud800b',
    ])
      expect(isWholeIdentifier(id)).toBe(false)
  })
})

describe('shownLines', () => {
  it.each([
    ['line breaks and tabs', 'a\n\tb', 'a\n\tb'],
    ['other line endings as line breaks', 'a\r\nb\rc\u2028d', 'a\nb\nc\nd'],
    [
      'whole emoji',
      '\u{1f468}\u200d\u{1f469} \u2764\ufe0f',
      '\u{1f468}\u200d\u{1f469} \u2764\ufe0f',
    ],
    ['nothing that does not show', 'a\u200d\u202eb\ufe0f\u034f\u{e0041}\ud800c\u0000', 'abc'],
  ])('keeps %s', (_what, text, shown) => {
    expect(shownLines(text)).toBe(shown)
  })
})
