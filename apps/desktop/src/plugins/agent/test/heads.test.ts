/** The chat heads' rules: their order, which show, and what puts up a bubble. */
import { describe, expect, test } from 'vitest'
import { arrivals, firstLine, inOrder, keepOrder, shownHeads } from '../renderer/dock/heads'
import type { SessionRow, SessionRowState } from '../renderer/state/session-list'

const row = (key: string, state: SessionRowState = 'idle'): SessionRow => ({
  item: { key, jobId: key, title: key, state: 'idle', updatedAt: 0 },
  state,
  current: false,
})

describe('keepOrder', () => {
  test('a head that opens joins at the end; the rest keep their places', () => {
    expect(keepOrder(['a', 'b'], ['c', 'a', 'b'])).toEqual(['a', 'b', 'c'])
  })

  test('a head that closes leaves', () => {
    expect(keepOrder(['a', 'b', 'c'], ['c', 'a'])).toEqual(['a', 'c'])
  })

  test('the same order back when nothing changed', () => {
    const order = ['a', 'b']
    expect(keepOrder(order, ['b', 'a'])).toBe(order)
  })
})

test('inOrder puts rows in the heads’ order, unknown ones last', () => {
  const rows = [row('c'), row('a'), row('b')]
  expect(inOrder(rows, ['b', 'a']).map((r) => r.item.key)).toEqual(['b', 'a', 'c'])
})

describe('shownHeads', () => {
  test('all show while they fit', () => {
    const { shown, hidden } = shownHeads([row('a'), row('b')], 3)
    expect(shown.map((r) => r.item.key)).toEqual(['a', 'b'])
    expect(hidden).toEqual([])
  })

  test('past the limit, what needs you and what finished show first, in their order', () => {
    const rows = [
      row('a', 'idle'),
      row('b', 'working'),
      row('c', 'done'),
      row('d', 'needs-you'),
      row('e', 'idle'),
    ]
    const { shown, hidden } = shownHeads(rows, 3)
    expect(shown.map((r) => r.item.key)).toEqual(['b', 'c', 'd'])
    expect(hidden.map((r) => r.item.key)).toEqual(['a', 'e'])
  })
})

describe('arrivals', () => {
  const prev = (entries: [string, SessionRowState][]) => new Map(entries)

  test('a turn that ended, and a question that came up', () => {
    expect(
      arrivals(
        prev([
          ['a', 'working'],
          ['b', 'working'],
          ['c', 'idle'],
        ]),
        [row('a', 'done'), row('b', 'idle'), row('c', 'needs-you')],
      ),
    ).toEqual([
      { key: 'a', kind: 'done' },
      { key: 'b', kind: 'done' },
      { key: 'c', kind: 'needs-you' },
    ])
  })

  test('nothing for a row not seen before, or one whose state stayed', () => {
    expect(arrivals(prev([['a', 'done']]), [row('a', 'done'), row('b', 'needs-you')])).toEqual([])
  })

  test('nothing for an answered question going back to work, or a read one going idle', () => {
    expect(
      arrivals(
        prev([
          ['a', 'needs-you'],
          ['b', 'done'],
        ]),
        [row('a', 'working'), row('b', 'idle')],
      ),
    ).toEqual([])
  })
})

test('firstLine takes the first words said, plain and cut', () => {
  expect(firstLine('\n  Done. I merged `a.md` into **b.md**.\nMore.')).toBe(
    'Done. I merged a.md into b.md.',
  )
  expect(firstLine('x'.repeat(200), 10)).toBe(`${'x'.repeat(9)}…`)
})
