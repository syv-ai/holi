/**
 * The orb's shading as dots: a glass bead lit from the top left, quantised
 * with the weather landscape's ordered 4×4 Bayer dither on its 2px grid
 * (`plugins/weather/renderer/landscape`). Two masks, `light` (the glint up
 * top and the caustic glow at the bottom right, where light passes through
 * the glass) and `shade`, each an SVG of one square per lit cell; `dock.css`
 * fills them with its own colours, so they hold no colour of their own.
 */

/** The landscape's 4×4 Bayer matrix, row by row. */
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5] as const

/** Where the light comes from: up, left and toward the viewer. */
const LIGHT = (() => {
  const [x, y, z] = [-0.5, -0.66, 0.56]
  const n = Math.hypot(x, y, z)
  return [x / n, y / n, z / n] as const
})()

/** The smallest body, in cells, that shows the caustic glow. */
const CAUSTIC_CELLS = 14

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v))

/** How much of each kind a cell holds, 0 to 1, at `x`, `y` on the disc
 *  (-1 to 1, y down), or null outside it. `caustics` off for a small body,
 *  where so few cells read as noise. */
export function shadeAt(
  x: number,
  y: number,
  caustics = true,
): { light: number; shade: number } | null {
  const r2 = x * x + y * y
  if (r2 > 1) return null
  const z = Math.sqrt(1 - r2)
  const lit = x * LIGHT[0] + y * LIGHT[1] + z * LIGHT[2]
  const glint = clamp01((lit - 0.84) / 0.14)
  // A crescent inside the far rim, the way a glass bead gathers light.
  const r = Math.sqrt(r2)
  const caustic = caustics
    ? clamp01((r - 0.7) / 0.15) * clamp01((1 - r) / 0.1) * clamp01(0.1 - lit * 1.6)
    : 0
  const shade = clamp01((0.45 - lit) / 0.6) * 0.75
  return { light: Math.max(glint, caustic * 0.5), shade: shade * (1 - caustic) }
}

/** The two masks for a body `cells` cells across, as CSS `url()` values. */
export function orbDither(cells: number): { light: string; shade: string } {
  let light = ''
  let shade = ''
  for (let j = 0; j < cells; j++) {
    for (let i = 0; i < cells; i++) {
      const at = shadeAt(
        ((i + 0.5) / cells) * 2 - 1,
        ((j + 0.5) / cells) * 2 - 1,
        cells >= CAUSTIC_CELLS,
      )
      if (at === null) continue
      const threshold = (BAYER[(i % 4) + (j % 4) * 4]! + 0.5) / 16
      const square = `M${i} ${j}h1v1h-1z`
      if (at.light > threshold) light += square
      else if (at.shade > threshold) shade += square
    }
  }
  const svg = (d: string): string =>
    `url("data:image/svg+xml,${encodeURIComponent(
      `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 ${cells} ${cells}' shape-rendering='crispEdges'><path d='${d}'/></svg>`,
    )}")`
  return { light: svg(light), shade: svg(shade) }
}

const made = new Map<number, { light: string; shade: string }>()

/** `orbDither`, made once per size. */
export function orbDitherFor(cells: number): { light: string; shade: string } {
  let masks = made.get(cells)
  if (masks === undefined) {
    masks = orbDither(cells)
    made.set(cells, masks)
  }
  return masks
}
