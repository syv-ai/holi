import { parentOf } from './tree-paths'

export function canMoveInto(sources: string[], dest: string): boolean {
  return sources.every((s) => parentOf(s) !== dest && dest !== s && !dest.startsWith(`${s}/`))
}

export function nameStemEnd(name: string): number {
  const marker = name.indexOf('.local.')
  if (marker !== -1) return marker
  const dot = name.lastIndexOf('.')
  return dot > 0 ? dot : name.length
}
