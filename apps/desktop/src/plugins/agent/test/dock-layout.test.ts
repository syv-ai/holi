/** Where the dock's bubbles sit: the corner, or groups dragged elsewhere,
 *  stepping aside from what the page has under them. */
import { describe, expect, test } from 'vitest'
import {
  moveGroup,
  moveKey,
  orientation,
  place,
  prune,
  type DockGroup,
} from '../renderer/dock/layout'
import { nearestFree } from '../renderer/dock/avoid'

const key = (r: string) => r
const g = (id: string, keys: string[], x = 0.2, y = 0.2): DockGroup => ({ id, x, y, keys })

describe('place', () => {
  test('what no group holds is in the corner, in order', () => {
    const out = place(['a', 'b', 'c'], key, [g('g1', ['b'])])
    expect(out.dock).toEqual(['a', 'c'])
    expect(out.groups).toEqual([{ group: g('g1', ['b']), members: ['b'] }])
  })

  test('a group with nothing left is not drawn, and a key is in one group only', () => {
    const out = place(['a'], key, [g('g1', ['gone']), g('g2', ['a']), g('g3', ['a'])])
    expect(out.groups.map((x) => x.group.id)).toEqual(['g2'])
    expect(out.dock).toEqual([])
  })
})

describe('moveKey', () => {
  test('to a point makes a group of its own there', () => {
    expect(moveKey([], 'a', { kind: 'at', x: 0.4, y: 0.6, id: 'n' })).toEqual([
      g('n', ['a'], 0.4, 0.6),
    ])
  })

  test('into a group joins it at the end, and leaves the one it was in', () => {
    const next = moveKey([g('g1', ['a', 'b']), g('g2', ['c'])], 'a', { kind: 'group', id: 'g2' })
    expect(next).toEqual([g('g1', ['b']), g('g2', ['c', 'a'])])
  })

  test('back to the corner; a group left empty goes', () => {
    expect(moveKey([g('g1', ['a'])], 'a', { kind: 'dock' })).toEqual([])
  })

  test('a point off the edge is kept on the screen', () => {
    const [made] = moveKey([], 'a', { kind: 'at', x: 1.4, y: -0.2, id: 'n' })
    expect(made).toMatchObject({ x: 0.97, y: 0.03 })
  })
})

test('moveGroup moves only that group', () => {
  expect(moveGroup([g('g1', ['a']), g('g2', ['b'])], 'g2', 0.5, 0.5)).toEqual([
    g('g1', ['a']),
    g('g2', ['b'], 0.5, 0.5),
  ])
})

test('prune forgets what is gone, and returns the same list when nothing is', () => {
  const groups = [g('g1', ['a', 'b']), g('g2', ['c'])]
  expect(prune(groups, new Set(['a', 'b', 'c']))).toBe(groups)
  expect(prune(groups, new Set(['a']))).toEqual([g('g1', ['a'])])
})

test('a stack grows up from the lower half, labels on the side with room', () => {
  expect(orientation(0.8, 0.9)).toEqual({ up: true, labelsLeft: true })
  expect(orientation(0.1, 0.1)).toEqual({ up: false, labelsLeft: false })
})

describe('nearestFree', () => {
  const bounds = { width: 400, height: 300 }

  test('a free spot is kept', () => {
    expect(nearestFree({ x: 100, y: 100 }, bounds, () => true)).toEqual({ x: 100, y: 100 })
  })

  test('off a busy band, to the nearest side of it', () => {
    // A toolbar across y 80..120.
    const free = (p: { x: number; y: number }) => p.y < 80 || p.y > 120
    const at = nearestFree({ x: 200, y: 110 }, bounds, free)
    expect(free(at)).toBe(true)
    expect(at.y).toBeGreaterThan(120)
    expect(Math.abs(at.x - 200)).toBeLessThan(20)
  })

  test('kept inside the bounds', () => {
    const at = nearestFree({ x: 390, y: 290 }, bounds, (p) => p.x < 300)
    expect(at.x).toBeLessThan(300)
    expect(at.x).toBeGreaterThanOrEqual(26)
    expect(at.y).toBeLessThanOrEqual(274)
  })

  test('nothing free near: it stays where it was put', () => {
    expect(nearestFree({ x: 200, y: 150 }, bounds, () => false)).toEqual({ x: 200, y: 150 })
  })
})
