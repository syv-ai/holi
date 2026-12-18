export function readStoredSize(
  key: string,
  fallback: number,
  min: number,
  max = Number.POSITIVE_INFINITY,
): number {
  try {
    const raw = Number(localStorage.getItem(key))
    return Number.isFinite(raw) && raw >= min && raw <= max ? raw : fallback
  } catch {
    return fallback
  }
}

export function writeStoredSize(key: string, size: number): void {
  try {
    localStorage.setItem(key, String(Math.round(size)))
  } catch {}
}
