const STEP = 1

export function rankBetween(before: number | null, after: number | null): number {
  if (before === null && after === null) return STEP
  if (before === null) return after! - STEP
  if (after === null) return before + STEP
  return (before + after) / 2
}

const MIN_GAP = 1e-6

export function needsRenumber(ranks: number[]): boolean {
  return ranks.some((rank, i) => i > 0 && rank - ranks[i - 1]! < MIN_GAP)
}
