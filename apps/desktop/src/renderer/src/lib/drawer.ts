export const DRAWER_WIDTH = { default: 320, min: 150, max: 560 } as const

export function clampDrawerWidth(px: number): number {
  return Math.round(Math.min(DRAWER_WIDTH.max, Math.max(DRAWER_WIDTH.min, px)))
}
