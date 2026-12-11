import { atom } from 'jotai'
import { trpc } from '@/lib/trpc'
import { activeRemoteAtom, loadSnapshotAtom } from './vaults'

export const ensureTodaysDailyAtom = atom(null, async (get, set): Promise<string | null> => {
  const remote = get(activeRemoteAtom)
  if (!remote) return null
  const { path, created } = await trpc.notes.getOrCreateDaily.mutate({ remote })
  if (created) await set(loadSnapshotAtom)
  return path
})
