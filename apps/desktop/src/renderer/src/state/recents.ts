import { atom, type Getter } from 'jotai'
import { atomWithStorage } from 'jotai/utils'
import { prune, touch, type RecentEntry } from '@/lib/recents'
import { surfacesAtom } from './plugins'
import { activeRemoteAtom, snapshotAtom } from './vaults'

/** @public */
export const recentsByVaultAtom = atomWithStorage<Record<string, RecentEntry[]>>('holi:recents', {})

const NONE: RecentEntry[] = []

function isLive(get: Getter): (entry: RecentEntry) => boolean {
  const snapshot = get(snapshotAtom)
  const scanned = snapshot.docs.length + snapshot.files.length > 0
  const paths = new Set([...snapshot.docs, ...snapshot.files].map((d) => d.path))
  const surfaces = get(surfacesAtom)
  const instances = (surface: string): ReadonlySet<string> | null => {
    const of = surfaces.get(surface)?.instances
    return of === undefined ? null : new Set(get(of))
  }
  const tabs = (surface: string): ReadonlySet<string> | null => {
    const of = surfaces.get(surface)?.tabs
    return of === undefined ? null : new Set(get(of).map((t) => t.id))
  }
  return (entry) => {
    switch (entry.kind) {
      case 'path':
        return !scanned || paths.has(entry.key)
      case 'surface': {
        if (entry.id === undefined) return true
        const listed = tabs(entry.key)
        if (listed !== null) return listed.has(entry.id)
        return !scanned || (instances(entry.key)?.has(entry.id) ?? true)
      }
      default:
        return true
    }
  }
}

export const recentsAtom = atom<RecentEntry[]>((get) => {
  const remote = get(activeRemoteAtom)
  if (remote === null) return NONE
  return get(recentsByVaultAtom)[remote] ?? NONE
})

/** @public */
export const touchRecentAtom = atom(null, (get, set, entry: RecentEntry): void => {
  const remote = get(activeRemoteAtom)
  if (remote === null) return
  const live = isLive(get)
  set(recentsByVaultAtom, (all) => ({
    ...all,
    [remote]: touch(prune(all[remote] ?? NONE, live), entry),
  }))
})

export function byRecency(
  recents: readonly RecentEntry[],
  surface: string,
  ids: readonly string[],
) {
  const order = new Map<string, number>()
  recents.forEach((r, i) => {
    if (r.kind === 'surface' && r.key === surface && r.id !== undefined && !order.has(r.id)) {
      order.set(r.id, i)
    }
  })
  const rank = (id: string) => order.get(id) ?? Infinity
  return [...ids].sort((a, b) => rank(a) - rank(b))
}
