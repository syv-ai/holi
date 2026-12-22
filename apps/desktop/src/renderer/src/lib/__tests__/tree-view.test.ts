import { describe, expect, it } from 'vitest'

import { canMoveInto, nameStemEnd } from '@/lib/tree-view'

describe('canMoveInto', () => {
  it('refuses a no-op and a folder into itself or below itself', () => {
    expect(canMoveInto(['a/x.md'], 'a')).toBe(false)
    expect(canMoveInto(['a'], 'a')).toBe(false)
    expect(canMoveInto(['a'], 'a/b')).toBe(false)
  })
  it('allows a real move, and a sibling that only shares a prefix', () => {
    expect(canMoveInto(['a/x.md'], 'a/b')).toBe(true)
    expect(canMoveInto(['a/x.md'], '')).toBe(true)
    expect(canMoveInto(['a'], 'ab')).toBe(true)
  })
})

describe('nameStemEnd', () => {
  const stem = (name: string) => name.slice(0, nameStemEnd(name))

  it('ends the part a rename replaces before the extension', () => {
    expect(stem('Plan.md')).toBe('Plan')
    expect(stem('archive.tar.gz')).toBe('archive.tar')
    expect(stem('Makefile')).toBe('Makefile')
    expect(stem('.gitignore')).toBe('.gitignore')
  })

  it('keeps the local marker out of it, so typing a new name does not share the file', () => {
    expect(stem('Untitled.local.md')).toBe('Untitled')
    expect(stem('deck 2.local.pdf')).toBe('deck 2')
    expect(stem('x.local.tar.gz')).toBe('x')
    expect(stem('.local.md')).toBe('')
  })
})
