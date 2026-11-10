import { describe, expect, it } from 'vitest'
import { orbDither, shadeAt } from '../renderer/dock/orb-dither'

/** The lit cells of a mask, from its path's squares. */
function cellsOf(mask: string): [number, number][] {
  const svg = decodeURIComponent(mask.slice('url("data:image/svg+xml,'.length, -'")'.length))
  return [...svg.matchAll(/M(\d+) (\d+)h1v1h-1z/g)].map((m) => [Number(m[1]), Number(m[2])])
}

describe('orb dither', () => {
  it('leaves the corners outside the disc empty', () => {
    expect(shadeAt(0.95, 0.95)).toBeNull()
    expect(shadeAt(0, 0)).not.toBeNull()
  })

  it('lights the top left and shades the bottom right', () => {
    const n = 16
    const { light, shade } = orbDither(n)
    const lit = cellsOf(light)
    const dark = cellsOf(shade)
    expect(lit.length).toBeGreaterThan(0)
    expect(dark.length).toBeGreaterThan(0)
    const mean = (cells: [number, number][]) =>
      cells.reduce((s, [x, y]) => s + x + y, 0) / cells.length / 2
    // The glint pulls the lit cells' mean up and left of the middle; the
    // shade's mean sits down and right of it.
    expect(mean(lit)).toBeLessThan(mean(dark))
    expect(mean(dark)).toBeGreaterThan(n / 2)
  })

  it('never puts a cell in both masks', () => {
    const { light, shade } = orbDither(10)
    const lit = new Set(cellsOf(light).map(([x, y]) => `${x},${y}`))
    expect(cellsOf(shade).some(([x, y]) => lit.has(`${x},${y}`))).toBe(false)
  })
})
