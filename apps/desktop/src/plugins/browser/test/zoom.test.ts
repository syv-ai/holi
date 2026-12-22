import { describe, expect, it } from 'vitest'
import { savedZoom, stepZoom, zoomPercent } from '../shared/zoom'

describe('stepZoom', () => {
  it('moves through the browser zoom steps', () => {
    expect(stepZoom(1, 'in')).toBe(1.1)
    expect(stepZoom(1.1, 'in')).toBe(1.25)
    expect(stepZoom(1, 'out')).toBe(0.9)
    expect(stepZoom(0.75, 'out')).toBeCloseTo(2 / 3)
  })

  it('steps from a level between two steps to the next one', () => {
    expect(stepZoom(1.15, 'in')).toBe(1.25)
    expect(stepZoom(1.15, 'out')).toBe(1.1)
  })

  it('stops at the smallest and largest step', () => {
    expect(stepZoom(5, 'in')).toBe(5)
    expect(stepZoom(0.25, 'out')).toBe(0.25)
  })

  it('resets to actual size', () => {
    expect(stepZoom(2.5, 'reset')).toBe(1)
  })
})

describe('savedZoom', () => {
  it('reads a saved level and keeps it within the bounds', () => {
    expect(savedZoom({ factor: 1.25 })).toBe(1.25)
    expect(savedZoom({ factor: 9 })).toBe(5)
    expect(savedZoom({ factor: 0.1 })).toBe(0.25)
  })

  it('answers actual size for a missing or malformed file', () => {
    expect(savedZoom(null)).toBe(1)
    expect(savedZoom({ factor: 'big' })).toBe(1)
    expect(savedZoom({ factor: Number.NaN })).toBe(1)
  })
})

describe('zoomPercent', () => {
  it('shows a level as a whole percentage', () => {
    expect(zoomPercent(1)).toBe('100%')
    expect(zoomPercent(2 / 3)).toBe('67%')
  })
})
