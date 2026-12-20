export type ZoomStep = 'in' | 'out' | 'reset'

const STEPS = [
  0.25,
  1 / 3,
  0.5,
  2 / 3,
  0.75,
  0.8,
  0.9,
  1,
  1.1,
  1.25,
  1.5,
  1.75,
  2,
  2.5,
  3,
  4,
  5,
] as const
const SMALLEST = STEPS[0]
const LARGEST = STEPS[STEPS.length - 1]!
const EPSILON = 0.001

export function stepZoom(factor: number, step: ZoomStep): number {
  if (step === 'reset') return 1
  if (step === 'in') return STEPS.find((s) => s > factor + EPSILON) ?? LARGEST
  return [...STEPS].reverse().find((s) => s < factor - EPSILON) ?? SMALLEST
}

export function savedZoom(raw: unknown): number {
  const factor =
    typeof raw === 'object' && raw !== null ? (raw as { factor?: unknown }).factor : undefined
  if (typeof factor !== 'number' || !Number.isFinite(factor)) return 1
  return Math.min(LARGEST, Math.max(SMALLEST, factor))
}

export const zoomPercent = (factor: number): string => `${Math.round(factor * 100)}%`
