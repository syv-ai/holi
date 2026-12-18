import type { SnapshotClaim } from './types'

export type Normalizer = Pick<SnapshotClaim, 'match' | 'normalize'>

export function normalizeText(
  text: string,
  path: string,
  normalizers: readonly Normalizer[],
): string {
  if (text.includes('\r')) return text

  const tidied = tidyWhitespace(text)
  const claim = normalizers.find((c) => c.normalize !== undefined && c.match(path))
  return claim?.normalize !== undefined ? claim.normalize(tidied) : tidied
}

export function differsBeyondTidy(
  base: string,
  next: string,
  path: string,
  normalizers: readonly Normalizer[] = [],
): boolean {
  if (base === next) return false
  if (!path.endsWith('.md')) return true
  return normalizeText(base, path, normalizers) !== normalizeText(next, path, normalizers)
}

const BARE_MARKER =
  /^[ \t]*(?:>[ \t]?)*[ \t]*(?:(?:[-*+]|\d{1,9}[.)]|[A-Za-z][.)])(?:[ \t]+\[[ xX]?\])?|#{1,6})[ \t]+$/

function tidyWhitespace(text: string): string {
  const lines = text.split('\n')
  let inFence = false
  let fenceMarker = ''

  const out = lines.map((line) => {
    const fence = /^\s*(`{3,}|~{3,})/.exec(line)
    if (fence !== null) {
      const marker = fence[1]![0]!
      if (!inFence) {
        inFence = true
        fenceMarker = marker
      } else if (marker === fenceMarker) {
        inFence = false
      }
      return line
    }
    if (inFence) return line
    if (BARE_MARKER.test(line)) return line.replace(/[ \t]+$/, ' ')
    if (/\S {2,}$/.test(line)) return line
    return line.replace(/[ \t]+$/, '')
  })

  const joined = out.join('\n')
  if (inFence) return joined
  return joined.endsWith('\n') ? joined.replace(/\n+$/, '\n') : `${joined}\n`
}
