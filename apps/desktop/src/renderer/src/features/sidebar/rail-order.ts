/**
 * The navigation rail's arrangement: which destination goes where, by key
 * (`front-page`, `board`, `apps`, an app's id).
 */

/** Where each destination goes until a person moves it: the front page, then
 *  Board, Apps, Mail, Calendar and Meetings. Keys it does not name follow. */
const RAIL_DEFAULT_ORDER: readonly string[] = [
  'front-page',
  'board',
  'apps',
  'mail',
  'calendar',
  'meetings',
]

/**
 * The keys this vault has, in the order a person saved: the saved keys first,
 * as saved, then the rest in their default order. A saved key this vault does
 * not have (a plugin off here) is skipped, and `saveRail` keeps it.
 */
export function arrangeRail(keys: readonly string[], saved: readonly string[]): string[] {
  const present = new Set(keys)
  const placed = saved.filter((key, i) => present.has(key) && saved.indexOf(key) === i)
  const seen = new Set(placed)
  const rank = (key: string) => {
    const i = RAIL_DEFAULT_ORDER.indexOf(key)
    return i === -1 ? RAIL_DEFAULT_ORDER.length : i
  }
  const rest = keys.filter((key) => !seen.has(key)).sort((a, b) => rank(a) - rank(b))
  return [...placed, ...rest]
}

/** `order` with `key` moved to where `over` is: after it when moving down,
 *  before it when moving up. Unchanged when either is missing. */
export function moveRailKey(order: readonly string[], key: string, over: string): string[] {
  const from = order.indexOf(key)
  const to = order.indexOf(over)
  if (from === -1 || to === -1 || from === to) return [...order]
  const next = order.filter((k) => k !== key)
  next.splice(to, 0, key)
  return next
}

/** `order` with `key` one place earlier (`step` -1) or later (1). */
export function stepRailKey(order: readonly string[], key: string, step: -1 | 1): string[] {
  const from = order.indexOf(key)
  const over = order[from + step]
  return from === -1 || over === undefined ? [...order] : moveRailKey(order, key, over)
}

/** What to save for `order`: it, then the saved keys it lacks (a plugin off
 *  in this vault), so another vault keeps its place for them. */
export function saveRail(order: readonly string[], saved: readonly string[]): string[] {
  return [...order, ...saved.filter((key) => !order.includes(key))]
}
