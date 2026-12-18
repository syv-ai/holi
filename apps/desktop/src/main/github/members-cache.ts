import type { Collaborator } from '@holi/shared'

/** @public */
export const MEMBERS_TTL_MS = 10 * 60 * 1000

export interface MembersCache {
  get(remote: string): Promise<Collaborator[]>
  forget(remote?: string): void
}

export function createMembersCache(
  fetch: (remote: string) => Promise<Collaborator[]>,
  now: () => number = Date.now,
): MembersCache {
  const lists = new Map<string, { at: number; list: Promise<Collaborator[]> }>()
  return {
    get: (remote) => {
      const cached = lists.get(remote)
      if (cached !== undefined && now() - cached.at < MEMBERS_TTL_MS) return cached.list
      const list = fetch(remote)
      const entry = { at: now(), list }
      lists.set(remote, entry)
      list.catch(() => {
        if (lists.get(remote) === entry) lists.delete(remote)
      })
      return list
    },
    forget: (remote) => {
      if (remote === undefined) lists.clear()
      else lists.delete(remote)
    },
  }
}
