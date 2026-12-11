import { describe, expect, it } from 'vitest'
import type { Task } from '@holi/shared'
import { rankAt, sortCell } from '@/lib/board-order'

const task = (title: string, order?: number): Task =>
  ({
    path: `task.${title}.md`,
    title,
    status: 'todo',
    tags: [],
    description: '',
    order,
  }) as unknown as Task

describe('sortCell', () => {
  it('puts a ranked card where its rank says', () => {
    const sorted = sortCell([task('b', 2), task('a', 1)])
    expect(sorted.map((t) => t.title)).toEqual(['a', 'b'])
  })

  it('sorts an unranked card last, not first', () => {
    const sorted = sortCell([task('new'), task('placed', 2)])
    expect(sorted.map((t) => t.title)).toEqual(['placed', 'new'])
  })

  it('breaks a tie by title, so the board never shuffles on its own', () => {
    const sorted = sortCell([task('beta'), task('alpha')])
    expect(sorted.map((t) => t.title)).toEqual(['alpha', 'beta'])
  })
})

describe('rankAt', () => {
  const cell = [task('a', 1), task('b', 2), task('c', 3)]
  const rank = (...args: Parameters<typeof rankAt>) => rankAt(...args)!.at(-1)!.order

  it('ranks a card dropped into an empty cell', () => {
    expect(rankAt([], 'task.x.md', 0)).toEqual([{ path: 'task.x.md', order: 1 }])
  })

  it('ranks above the head, between neighbours, and below the tail of another cell', () => {
    expect(rank(cell, 'task.x.md', 0)).toBeLessThan(1)
    const middle = rank(cell, 'task.x.md', 1)
    expect(middle).toBeGreaterThan(1)
    expect(middle).toBeLessThan(2)
    expect(rank(cell, 'task.x.md', 3)).toBeGreaterThan(3)
  })

  it('writes one file when the cell is ranked', () => {
    expect(rankAt(cell, 'task.x.md', 1)).toHaveLength(1)
  })

  it('writes nothing for a same-cell drop back into its own place', () => {
    expect(rankAt(cell, 'task.b.md', 1)).toBeNull()
  })

  it('lands between two unranked cards by ranking the ones above it', () => {
    const mixed = [task('a', 5), task('b'), task('c')]
    const writes = rankAt(mixed, 'task.x.md', 2)!
    const after = sortCell(
      [...mixed, task('x')].map((t) => {
        const w = writes.find((r) => r.path === t.path)
        return w ? { ...t, order: w.order } : t
      }),
    )
    expect(after.map((t) => t.title)).toEqual(['a', 'b', 'x', 'c'])
    expect(writes.map((w) => w.path)).toEqual(['task.b.md', 'task.x.md'])
  })

  it('moves a same-cell card between its new neighbours', () => {
    expect(rank(cell, 'task.a.md', 2)).toBeGreaterThan(3)
    const up = rank(cell, 'task.c.md', 1)
    expect(up).toBeGreaterThan(1)
    expect(up).toBeLessThan(2)
  })
})
