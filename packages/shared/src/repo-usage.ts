export const REPO_SIZE_LIMIT_KB = 10 * 1024 * 1024

export function repoUsagePercent(sizeKb: number): number {
  return Math.round((Math.max(sizeKb, 0) / REPO_SIZE_LIMIT_KB) * 100)
}

export function formatRepoSize(sizeKb: number): string {
  const units = ['KB', 'MB', 'GB']
  let value = Math.max(sizeKb, 0)
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${value < 10 && unit > 0 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`
}
