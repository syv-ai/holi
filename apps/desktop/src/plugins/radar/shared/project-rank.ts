/**
 * The projects, most pressing first (docs/features/radar.md, Projects in
 * order): one score per project from what is in it. Every open item counts by
 * how pressing its tier is; each person held up on me counts more, each
 * person I need to chase a little; what waits on others barely counts. The
 * weights are a rule a person can read, and each row says what made it.
 * Pure: the ranked view comes in.
 */
import type { Item, RadarView } from './rank'

/** Items no project claims. */
export const NO_PROJECT = 'Not in a project'

/** What an item of each tier adds: pinned, due or urgent, someone held up,
 *  my work stopped, in flight, the rest. */
const TIER_WEIGHT: readonly number[] = [10, 8, 5, 4, 2, 1]
/** A follow-up to chase, and something I only wait on. */
const FOLLOW_UP_WEIGHT = 3
const WAITING_WEIGHT = 0.5
/** Each person held up on me, and each person to chase, once per project. */
const PERSON_WAITING_WEIGHT = 4
const PERSON_TO_CHASE_WEIGHT = 2

export interface ProjectRow {
  name: string
  /** Its items, most pressing first. */
  items: Item[]
  score: number
  /** Due within a day, overdue, urgent or pinned. */
  urgent: number
  /** Mine to act on: everything but what waits on others. */
  open: number
  /** What only waits on others. */
  waiting: number
  /** People held up until I act. */
  waitingOnYou: string[]
  /** People whose part I have waited on long enough to chase. */
  toChase: string[]
}

const distinct = (names: readonly (string | undefined)[]): string[] => [
  ...new Set(names.filter((n): n is string => n !== undefined)),
]

export function projectRows(view: RadarView): ProjectRow[] {
  const bands: [Item[], 'act' | 'chase' | 'wait'][] = [
    [view.now, 'act'],
    [view.next, 'act'],
    [view.agentAsks, 'act'],
    [view.followUps, 'chase'],
    [view.waiting, 'wait'],
    [view.later, 'act'],
  ]
  const rows = new Map<string, { items: Item[]; score: number; chase: Item[]; wait: number }>()
  for (const [items, kind] of bands) {
    for (const item of items) {
      const name = item.project ?? NO_PROJECT
      const row = rows.get(name) ?? { items: [], score: 0, chase: [], wait: 0 }
      row.items.push(item)
      if (kind === 'act') row.score += TIER_WEIGHT[item.tier] ?? 1
      if (kind === 'chase') {
        row.score += FOLLOW_UP_WEIGHT
        row.chase.push(item)
      }
      if (kind === 'wait') {
        row.score += WAITING_WEIGHT
        row.wait++
      }
      rows.set(name, row)
    }
  }
  return [...rows.entries()]
    .map(([name, r]): ProjectRow => {
      const waitingOnYou = distinct(
        r.items.filter((i) => i.stance === 'blocking').map((i) => i.who),
      )
      const toChase = distinct(r.chase.map((i) => i.who))
      return {
        name,
        items: r.items,
        score:
          r.score +
          waitingOnYou.length * PERSON_WAITING_WEIGHT +
          toChase.length * PERSON_TO_CHASE_WEIGHT,
        urgent: r.items.filter((i) => i.tier <= 1).length,
        open: r.items.length - r.wait,
        waiting: r.wait,
        waitingOnYou,
        toChase,
      }
    })
    .sort((a, b) => b.score - a.score || b.urgent - a.urgent || a.name.localeCompare(b.name))
}

/** The rows, then a row for each named project with nothing open, so a new
 *  project is a column at once. */
export function withNamed(rows: readonly ProjectRow[], names: readonly string[]): ProjectRow[] {
  const have = new Set(rows.map((r) => r.name.toLowerCase()))
  const empty = names
    .filter((n) => {
      const key = n.toLowerCase()
      if (have.has(key)) return false
      have.add(key)
      return true
    })
    .map((name): ProjectRow => ({
      name,
      items: [],
      score: 0,
      urgent: 0,
      open: 0,
      waiting: 0,
      waitingOnYou: [],
      toChase: [],
    }))
  return [...rows, ...empty]
}

/** What makes a project pressing beyond its count, in words: "2 urgent ·
 *  Anna waits on you · chase Bo"; empty when nothing does. */
export function pressure(row: ProjectRow): string {
  const people = (names: readonly string[]) =>
    names.length <= 2 ? names.join(' and ') : `${names.length} people`
  return [
    row.urgent === 0 ? '' : `${row.urgent} urgent`,
    row.waitingOnYou.length === 0
      ? ''
      : `${people(row.waitingOnYou)} wait${row.waitingOnYou.length === 1 ? 's' : ''} on you`,
    row.toChase.length === 0 ? '' : `chase ${people(row.toChase)}`,
    row.waiting === 0 ? '' : `${row.waiting} waiting on others`,
  ]
    .filter((p) => p !== '')
    .join(' · ')
}

/**
 * The board's column order as the person has been seeing it: ranked once,
 * then held, so closing work does not move the columns under their hand. A
 * project new since then goes at the end; one that empties and comes back
 * keeps its place. `after` (set by Tidy up now) is the curator's last answer
 * at the press: when a newer one lands the columns are ranked again, once.
 */
export interface HeldOrder {
  names: string[]
  after?: string
}

export function nextOrder(
  held: HeldOrder | null,
  fresh: readonly string[],
  curatedAt: string,
): HeldOrder {
  if (held === null || (held.after !== undefined && held.after !== curatedAt)) {
    return { names: [...fresh] }
  }
  const known = new Set(held.names)
  return {
    names: [...held.names, ...fresh.filter((n) => !known.has(n))],
    ...(held.after === undefined ? {} : { after: held.after }),
  }
}

/** The rows in the held order. */
export function inOrder(rows: readonly ProjectRow[], names: readonly string[]): ProjectRow[] {
  const at = new Map(names.map((n, i) => [n, i]))
  const place = (r: ProjectRow) => at.get(r.name) ?? names.length
  return [...rows].sort((a, b) => place(a) - place(b))
}
