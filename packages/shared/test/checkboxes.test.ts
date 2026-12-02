import { describe, expect, it } from 'vitest'
import { openCheckboxes, tickCheckbox } from '../src/checkboxes'

describe('openCheckboxes', () => {
  it('finds open boxes and skips ticked ones', () => {
    const text =
      '# Day\n\n- [ ] call Anna\n- [x] done already\n* [ ] send the offer\n1. [ ] numbered'
    expect(openCheckboxes(text).map((b) => [b.text, b.line])).toEqual([
      ['call Anna', 3],
      ['send the offer', 5],
      ['numbered', 6],
    ])
  })

  it('ignores boxes in frontmatter and code fences', () => {
    const text = '---\ntitle: x\n---\n```md\n- [ ] in code\n```\n- [ ] real'
    expect(openCheckboxes(text).map((b) => b.text)).toEqual(['real'])
  })

  it('counts repeated text', () => {
    const boxes = openCheckboxes('- [ ] a\n- [ ] a')
    expect(boxes.map((b) => b.occurrence)).toEqual([0, 1])
  })

  it('skips an empty box', () => {
    expect(openCheckboxes('- [ ] \n- [ ]   ')).toEqual([])
  })
})

describe('tickCheckbox', () => {
  it('ticks the named occurrence only', () => {
    expect(tickCheckbox('- [ ] a\n- [ ] a', { text: 'a', occurrence: 1 })).toBe('- [ ] a\n- [x] a')
  })

  it('keeps the indent and marker', () => {
    expect(tickCheckbox('  * [ ] nested', { text: 'nested', occurrence: 0 })).toBe('  * [x] nested')
  })

  it('is null when the box is gone', () => {
    expect(tickCheckbox('- [x] a', { text: 'a', occurrence: 0 })).toBeNull()
  })

  it('never ticks a box in code', () => {
    expect(tickCheckbox('```\n- [ ] a\n```', { text: 'a', occurrence: 0 })).toBeNull()
  })
})
