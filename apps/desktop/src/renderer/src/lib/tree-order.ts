export function orderChildren(
  children: readonly string[],
  order: readonly string[] | undefined,
  fallback: (a: string, b: string) => number,
): string[] {
  if (order === undefined || order.length === 0) return [...children].sort(fallback)
  const at = new Map(order.map((id, i) => [id, i]))
  return [...children].sort((a, b) => {
    const ia = at.get(a)
    const ib = at.get(b)
    if (ia !== undefined && ib !== undefined) return ia - ib
    if (ia !== undefined) return -1
    if (ib !== undefined) return 1
    return fallback(a, b)
  })
}
