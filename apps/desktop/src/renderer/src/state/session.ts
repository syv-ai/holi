import { atom } from 'jotai'
import type { PublicViewer } from '../../../main/router'
import { trpc } from '@/lib/trpc'

export const sessionAtom = atom<PublicViewer | null | undefined>(undefined)

export const loadSessionAtom = atom(null, async (_get, set) => {
  const { viewer } = await trpc.auth.status.query()
  set(sessionAtom, viewer)
})

export const signOutAtom = atom(null, async (_get, set, opts?: { deleteClones?: boolean }) => {
  if (opts?.deleteClones) await trpc.vaults.deleteClones.mutate()
  await trpc.auth.signOut.mutate()
  set(sessionAtom, null)
})
