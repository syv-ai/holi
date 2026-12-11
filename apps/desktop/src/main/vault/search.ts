import { readFile } from 'node:fs/promises'
import {
  appBundleOf,
  isAgentSurfacePath,
  isAppPrivatePath,
  isMachineStatePath,
  type DocMeta,
} from '@holi/shared'
import { exactPath } from '@holi/shared/path-safety-node'

export interface SearchHit {
  path: string
  match: 'name' | 'body'
  snippet?: string
}

/** @public */
export const SEARCH_LIMIT = 50
const SNIPPET_RADIUS = 60

export function isSearchable(path: string): boolean {
  if (isAgentSurfacePath(path) || isMachineStatePath(path)) return false
  const bundle = appBundleOf(path)
  return bundle === null || !isAppPrivatePath(path.slice(bundle.length + 1))
}

function snippetAround(text: string, at: number, length: number): string {
  const start = Math.max(0, at - SNIPPET_RADIUS)
  const end = Math.min(text.length, at + length + SNIPPET_RADIUS)
  const inner = text.slice(start, end).replace(/\s+/g, ' ').trim()
  return `${start > 0 ? '…' : ''}${inner}${end < text.length ? '…' : ''}`
}

export async function searchVault(
  root: string,
  docs: DocMeta[],
  q: string,
  include: (path: string) => boolean,
): Promise<SearchHit[]> {
  const needle = q.toLowerCase()
  const candidates = docs
    .map((d) => d.path)
    .filter(include)
    .sort((a, b) => a.localeCompare(b))

  const hits: SearchHit[] = []
  for (const path of candidates) {
    if ((path.split('/').at(-1) ?? path).toLowerCase().includes(needle)) {
      hits.push({ path, match: 'name' })
      if (hits.length >= SEARCH_LIMIT) return hits
    }
  }
  const named = new Set(hits.map((h) => h.path))
  const unnamed = candidates.filter((path) => !named.has(path))
  return [...hits, ...(await searchBodies(root, unnamed, q, SEARCH_LIMIT - hits.length))]
}

export async function searchBodies(
  root: string,
  paths: readonly string[],
  q: string,
  limit = SEARCH_LIMIT,
): Promise<SearchHit[]> {
  const needle = q.toLowerCase()
  const hits: SearchHit[] = []
  for (const path of paths) {
    if (hits.length >= limit) break
    const abs = await exactPath(root, path)
    const text = abs === null ? null : await readFile(abs, 'utf8').catch(() => null)
    if (text === null) continue
    const at = text.toLowerCase().indexOf(needle)
    if (at === -1) continue
    hits.push({ path, match: 'body', snippet: snippetAround(text, at, needle.length) })
  }
  return hits
}
