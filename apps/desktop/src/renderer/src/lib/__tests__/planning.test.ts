import { describe, expect, it } from 'vitest'
import type { StatusDef } from '@holi/shared'

import { boardColumns } from '../planning'

const STATUSES: StatusDef[] = [
  { id: 'next', name: 'Next', category: 'unstarted' },
  { id: 'now', name: 'Now', category: 'started' },
  { id: 'shipped', name: 'Shipped', category: 'completed' },
]

const ids = (statuses: readonly StatusDef[]) => statuses.map((s) => s.id)

describe('boardColumns', () => {
  it('shows every status, in the vault’s order, when none is hidden', () => {
    expect(ids(boardColumns(STATUSES, []))).toEqual(['next', 'now', 'shipped'])
  })

  it('leaves out the hidden ones and keeps the order', () => {
    expect(ids(boardColumns(STATUSES, ['now']))).toEqual(['next', 'shipped'])
  })

  it('ignores an id the vault does not list', () => {
    expect(ids(boardColumns(STATUSES, ['gone', 'next']))).toEqual(['now', 'shipped'])
  })

  it('shows every status when every one is hidden', () => {
    expect(ids(boardColumns(STATUSES, ['next', 'now', 'shipped']))).toEqual(ids(STATUSES))
  })
})
