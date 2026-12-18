export const FILL_WARM_AT = 60
const FILL_FULL_AT = 99

export function fillColour(percent: number): string | null {
  if (percent < FILL_WARM_AT) return null
  const span = FILL_FULL_AT - FILL_WARM_AT
  const t = Math.round((Math.min(percent - FILL_WARM_AT, span) / span) * 100)
  return `color-mix(in oklab, var(--fill-full) ${t}%, var(--fill-warm))`
}
