import { describe, expect, it } from 'vitest'
import { needsRenumber, rankBetween } from '../src/rank'

describe('rankBetween', () => {
  it('lands strictly between its neighbours', () => {
    const rank = rankBetween(1, 2)
    expect(rank).toBeGreaterThan(1)
    expect(rank).toBeLessThan(2)
  })

  it('goes above the top card and below the bottom one', () => {
    expect(rankBetween(null, 4)).toBeLessThan(4)
    expect(rankBetween(6, null)).toBeGreaterThan(6)
  })

  it('starts somewhere a card can be dropped above', () => {
    expect(rankBetween(null, null)).toBeGreaterThan(0)
  })
})

describe('needsRenumber', () => {
  it('says nothing about a column that has room left', () => {
    expect(needsRenumber([1, 2, 3])).toBe(false)
  })

  it('catches a gap that has been dropped into until it closed', () => {
    let lo = 1
    const hi = 2
    for (let i = 0; i < 40; i++) lo = rankBetween(lo, hi)
    expect(needsRenumber([lo, hi])).toBe(true)
  })
})
