/**
 * Where the dock's bubbles sit: in the dock (the bottom right corner), or in
 * a group the person made by dragging, which stays where they put it. Kept on
 * this machine, by session row key. Pure: the dock draws what `place` says
 * and changes it only through `moveKey` and `moveGroup`.
 */

/** A group of bubbles somewhere over the views. `x` and `y` are where its
 *  first bubble's centre is, as fractions of the layer, so a group keeps its
 *  place when the window is resized. */
export interface DockGroup {
  id: string
  x: number
  y: number
  keys: string[]
}

export interface Placement<T> {
  /** What sits in the dock: everything no group has, in the given order. */
  dock: T[]
  /** The groups that have anything left, each with its members in order. */
  groups: { group: DockGroup; members: T[] }[]
}

const clamp01 = (v: number): number => Math.min(0.97, Math.max(0.03, v))

/** Sort the rows into the dock and the groups. A key no row has any more
 *  (archived, gone) is dropped; a group left empty is not drawn. */
export function place<T>(
  rows: readonly T[],
  keyOf: (row: T) => string,
  groups: readonly DockGroup[],
): Placement<T> {
  const byKey = new Map(rows.map((r) => [keyOf(r), r]))
  const grouped = new Set<string>()
  const out: Placement<T>['groups'] = []
  for (const group of groups) {
    const members = group.keys
      .filter((k) => !grouped.has(k))
      .map((k) => byKey.get(k))
      .filter((r): r is T => r !== undefined)
    for (const m of members) grouped.add(keyOf(m))
    if (members.length > 0) out.push({ group, members })
  }
  return { dock: rows.filter((r) => !grouped.has(keyOf(r))), groups: out }
}

/** Where a dragged bubble lands. */
export type Drop =
  | { kind: 'dock' }
  | { kind: 'group'; id: string }
  | { kind: 'at'; x: number; y: number; id: string }

/** A bubble moved: out of wherever it was, into the dock, a group, or a new
 *  group of its own at a point. Groups it leaves empty go. */
export function moveKey(groups: readonly DockGroup[], key: string, drop: Drop): DockGroup[] {
  const without = groups
    .map((g) => ({ ...g, keys: g.keys.filter((k) => k !== key) }))
    .filter((g) => g.keys.length > 0)
  if (drop.kind === 'dock') return without
  if (drop.kind === 'group') {
    if (!without.some((g) => g.id === drop.id)) return without
    return without.map((g) => (g.id === drop.id ? { ...g, keys: [...g.keys, key] } : g))
  }
  return [...without, { id: drop.id, x: clamp01(drop.x), y: clamp01(drop.y), keys: [key] }]
}

/** A whole group moved to a point. */
export function moveGroup(
  groups: readonly DockGroup[],
  id: string,
  x: number,
  y: number,
): DockGroup[] {
  return groups.map((g) => (g.id === id ? { ...g, x: clamp01(x), y: clamp01(y) } : g))
}

/** Forget keys no row has any more, so the stored layout does not grow. */
export function prune(groups: readonly DockGroup[], present: ReadonlySet<string>): DockGroup[] {
  const next = groups
    .map((g) => ({ ...g, keys: g.keys.filter((k) => present.has(k)) }))
    .filter((g) => g.keys.length > 0)
  const same =
    next.length === groups.length && next.every((g, i) => g.keys.length === groups[i]!.keys.length)
  return same ? (groups as DockGroup[]) : next
}

/** Which way a stack at (x, y) grows and labels: up from the lower half,
 *  labels on the side with room. */
export function orientation(x: number, y: number): { up: boolean; labelsLeft: boolean } {
  return { up: y > 0.5, labelsLeft: x > 0.5 }
}
