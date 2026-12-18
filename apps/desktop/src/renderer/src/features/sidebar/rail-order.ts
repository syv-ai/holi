const RAIL_DEFAULT_ORDER: readonly string[] = [
  'front-page',
  'board',
  'apps',
  'mail',
  'calendar',
  'meetings',
]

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

export function moveRailKey(order: readonly string[], key: string, over: string): string[] {
  const from = order.indexOf(key)
  const to = order.indexOf(over)
  if (from === -1 || to === -1 || from === to) return [...order]
  const next = order.filter((k) => k !== key)
  next.splice(to, 0, key)
  return next
}

export function stepRailKey(order: readonly string[], key: string, step: -1 | 1): string[] {
  const from = order.indexOf(key)
  const over = order[from + step]
  return from === -1 || over === undefined ? [...order] : moveRailKey(order, key, over)
}

export function saveRail(order: readonly string[], saved: readonly string[]): string[] {
  return [...order, ...saved.filter((key) => !order.includes(key))]
}
