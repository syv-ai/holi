import { describe, expect, it } from 'vitest'
import { isWholeIdentifier, quoteIdentifier } from '../src/untrusted'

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
