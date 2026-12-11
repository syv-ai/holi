import commandScore from 'command-score'
import { isHiddenPath, SCRATCHPAD_PATH, type VaultSnapshot } from '@holi/shared'

export interface PlaceRow {
  key: string
  kind: 'doc' | 'file' | 'app'
  name: string
  detail?: string
  emoji?: string
  dim?: boolean
  updatedAt?: string
  snippet?: string
}

export interface ActionRow {
  id: string
  label: string
  keywords?: readonly string[]
}

const ROW_CAP = 50

/** @public */
export const RECENT_CAP = 6

function splitPath(path: string): { name: string; detail?: string } {
  const slash = path.lastIndexOf('/')
  return slash < 0 ? { name: path } : { name: path.slice(slash + 1), detail: path.slice(0, slash) }
}

function noteName(name: string): string {
  return name.endsWith('.md') ? name.slice(0, -3) : name
}

export function buildPlaces(
  snapshot: VaultSnapshot,
  apps: readonly { id: string; label: string }[] = [],
): PlaceRow[] {
  const ignored = new Set(snapshot.ignored)
  const path = (key: string, kind: 'doc' | 'file', updatedAt: string): PlaceRow => {
    const { name, detail } = splitPath(key)
    const emoji = snapshot.icons[key]
    return {
      key,
      kind,
      name: kind === 'doc' ? noteName(name) : name,
      ...(detail === undefined ? {} : { detail }),
      ...(emoji === undefined ? {} : { emoji }),
      ...(ignored.has(key) ? { dim: true } : {}),
      updatedAt,
    }
  }
  return [
    ...snapshot.docs
      .filter((d) => !isHiddenPath(d.path))
      .map((d) => path(d.path, 'doc', d.updatedAt)),
    ...snapshot.files
      .filter((f) => f.path !== SCRATCHPAD_PATH && !isHiddenPath(f.path))
      .map((f) => path(f.path, 'file', f.updatedAt)),
    ...apps.map(({ id, label }): PlaceRow => {
      const { detail } = splitPath(id)
      return { key: id, kind: 'app', name: label, ...(detail === undefined ? {} : { detail }) }
    }),
  ]
}

function scorePlace(row: PlaceRow, query: string): number {
  const byName = commandScore(row.name, query)
  return byName > 0 ? byName : commandScore(row.key, query) * 0.5
}

export function rankPlaces(rows: readonly PlaceRow[], query: string, cap = ROW_CAP): PlaceRow[] {
  const q = query.trim()
  if (q === '') {
    return rows
      .filter((r) => r.kind !== 'app')
      .sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''))
      .slice(0, RECENT_CAP)
  }
  return rows
    .map((row) => ({ row, score: scorePlace(row, q) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.row.name.localeCompare(b.row.name))
    .slice(0, cap)
    .map(({ row }) => row)
}

export function textPlaces(
  rows: readonly PlaceRow[],
  shown: readonly PlaceRow[],
  hits: readonly { path: string; snippet?: string }[],
  cap = ROW_CAP,
): PlaceRow[] {
  const byPath = new Map(rows.filter((r) => r.kind === 'doc').map((r) => [r.key, r]))
  const seen = new Set(shown.map((r) => r.key))
  const out: PlaceRow[] = []
  for (const hit of hits) {
    const row = byPath.get(hit.path)
    if (row === undefined || seen.has(hit.path)) continue
    seen.add(hit.path)
    out.push(hit.snippet === undefined ? row : { ...row, snippet: hit.snippet })
    if (out.length >= cap) break
  }
  return out
}

export function rankActions<A extends ActionRow>(actions: readonly A[], query: string): A[] {
  const q = query.trim()
  if (q === '') return [...actions]
  const score = (a: A): number => {
    const byLabel = commandScore(a.label, q)
    if (byLabel > 0) return byLabel
    return Math.max(0, ...(a.keywords ?? []).map((k) => commandScore(k, q))) * 0.5
  }
  return actions
    .map((action) => ({ action, score: score(action) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .map(({ action }) => action)
}

export function actionQuery(query: string): string | null {
  return query.startsWith('>') ? query.slice(1).trimStart() : null
}
