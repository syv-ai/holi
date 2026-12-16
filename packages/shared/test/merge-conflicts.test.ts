import { describe, expect, it } from 'vitest'
import {
  formatMergeConflict,
  hasMergeConflicts,
  merge3WithMarkers,
  readMergeConflicts,
  replaceMergeConflict,
} from '../src/merge3'

describe('merge3WithMarkers', () => {
  it('keeps disjoint changes and marks overlapping alternatives', () => {
    const result = merge3WithMarkers(
      'top\ncommon\nkeep\nbottom',
      'top\nlocal\nkeep\nbottom',
      'top\nincoming\nkeep\nnew bottom',
    )
    expect(result.text).toBe(
      `top\n${formatMergeConflict('local', 'incoming', 'common')}\nkeep\nnew bottom`,
    )
    expect(result.conflicts).toHaveLength(1)
    expect(result.conflicts[0]?.local).toBe('local')
    expect(result.conflicts[0]?.incoming).toBe('incoming')
    expect(result.text.slice(result.conflicts[0]!.from, result.conflicts[0]!.to)).toContain(
      '=======',
    )
  })

  it('does not split nested conflict markers inside an alternative', () => {
    const nested = formatMergeConflict('inner local', 'inner incoming')
    const parsed = readMergeConflicts(formatMergeConflict(nested, 'outer incoming'))
    expect(parsed).toHaveLength(1)
    expect(parsed[0]?.local).toBe(nested)
  })

  it('combines identical edits without creating conflicts', () => {
    expect(merge3WithMarkers('a\nb', 'a\nx', 'a\nx')).toEqual({ text: 'a\nx', conflicts: [] })
  })

  it('reads multiple conflicts and only replaces an unchanged marked range', () => {
    const text = `before\n${formatMergeConflict('one', 'uno')}\nmiddle\n${formatMergeConflict('two', 'dos')}\nafter`
    const conflicts = readMergeConflicts(text)
    expect(conflicts).toHaveLength(2)
    expect(hasMergeConflicts(text)).toBe(true)
    const updated = replaceMergeConflict(text, conflicts[0]!, 'resolved')
    expect(updated).toBe(`before\nresolved\nmiddle\n${formatMergeConflict('two', 'dos')}\nafter`)
    expect(
      replaceMergeConflict(text.replace('one', 'changed'), conflicts[0]!, 'resolved'),
    ).toBeNull()
    expect(hasMergeConflicts('plain text')).toBe(false)
  })
})
