const ESTIMATE = /^(\d+(?:\.\d+)?)(m|h|d|w)$/

const MINUTES: Record<string, number> = { m: 1, h: 60, d: 8 * 60, w: 5 * 8 * 60 }

export function isEstimate(value: string): boolean {
  const match = ESTIMATE.exec(value)
  return match !== null && Number(match[1]) > 0
}

export function estimateMinutes(value: string | undefined): number | null {
  if (value === undefined) return null
  const match = ESTIMATE.exec(value)
  if (match === null) return null
  const amount = Number(match[1])
  return amount > 0 ? amount * MINUTES[match[2]!]! : null
}

export function formatEstimate(minutes: number): string {
  const units: [string, number][] = [
    ['w', MINUTES.w!],
    ['d', MINUTES.d!],
    ['h', MINUTES.h!],
  ]
  for (const [unit, size] of units) {
    if (minutes >= size) return `${Math.round((minutes / size) * 10) / 10}${unit}`
  }
  return `${Math.round(minutes)}m`
}
