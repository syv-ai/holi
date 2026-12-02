/**
 * A panel size this machine remembers (the sidebar's width, Mail's list
 * column): read once as the panel's starting size, written when a drag ends.
 * localStorage, not vault settings, because it is about this screen.
 */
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
  } catch {
    // Storage off (a private window): the size lasts the session only.
  }
}
