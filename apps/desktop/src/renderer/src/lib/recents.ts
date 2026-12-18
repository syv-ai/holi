import { RECENTS_CAP, type RecentEntry } from '@holi/shared'

export type { RecentEntry } from '@holi/shared'

function sameEntry(a: RecentEntry, b: RecentEntry): boolean {
  return a.kind === b.kind && a.key === b.key && a.id === b.id
}

export function touch(
  list: readonly RecentEntry[],
  entry: RecentEntry,
  cap = RECENTS_CAP,
): RecentEntry[] {
  return [entry, ...list.filter((e) => !sameEntry(e, entry))].slice(0, cap)
}

export function prune(
  list: readonly RecentEntry[],
  isLive: (entry: RecentEntry) => boolean,
): RecentEntry[] {
  return list.filter(isLive)
}
