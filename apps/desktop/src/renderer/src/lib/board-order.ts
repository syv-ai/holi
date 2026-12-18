import { rankBetween, type Task } from '@holi/shared'

export function sortCell(tasks: Task[]): Task[] {
  return [...tasks].sort((a, b) => {
    if (a.order !== b.order) {
      if (a.order === undefined) return 1
      if (b.order === undefined) return -1
      return a.order - b.order
    }
    return a.title.localeCompare(b.title)
  })
}

export type Rank = { path: string; order: number }

export function rankAt(cell: Task[], draggedPath: string, index: number): Rank[] | null {
  const sorted = sortCell(cell)
  const without = sorted.filter((t) => t.path !== draggedPath)
  const at = Math.max(0, Math.min(index, without.length))
  if (sorted.findIndex((t) => t.path === draggedPath) === at) return null
  const writes: Rank[] = []
  let previous: number | null = null
  for (const t of without.slice(0, at)) {
    if (t.order !== undefined) previous = t.order
    else {
      previous = rankBetween(previous, null)
      writes.push({ path: t.path, order: previous })
    }
  }
  writes.push({ path: draggedPath, order: rankBetween(previous, without[at]?.order ?? null) })
  return writes
}
