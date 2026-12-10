import { parentOf } from './tree-paths'

export function canMoveInto(sources: string[], dest: string): boolean {
  return sources.every((s) => parentOf(s) !== dest && dest !== s && !dest.startsWith(`${s}/`))
}
