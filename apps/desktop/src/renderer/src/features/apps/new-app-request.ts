import { atom } from 'jotai'

import { surfacesAtom } from '@/state/plugins'
import { activeRemoteAtom } from '@/state/vaults'

export interface NewAppRequest {
  remote: string
  parent: string
}

export const newAppRequestAtom = atom<NewAppRequest | null>(null)

const draftsAtom = atom<Readonly<Record<string, string>>>({})

export const newAppDraftAtom = atom(
  (get) => get(draftsAtom),
  (get, set, draft: { remote: string; text: string }) => {
    const next = { ...get(draftsAtom) }
    if (draft.text === '') delete next[draft.remote]
    else next[draft.remote] = draft.text
    set(draftsAtom, next)
  },
)

export interface NewAppSurvivor {
  id: string
  message: string
  sessionId?: string
}

const survivorsAtom = atom<Readonly<Record<string, readonly NewAppSurvivor[]>>>({})

export const newAppSurvivorsAtom = atom(
  (get) => get(survivorsAtom),
  (
    get,
    set,
    { remote, survivor, id }: { remote: string; survivor: NewAppSurvivor | null; id?: string },
  ) => {
    const next = { ...get(survivorsAtom) }
    const current = next[remote] ?? []
    const updated =
      survivor === null ? current.filter((entry) => entry.id !== id) : [...current, survivor]
    if (updated.length === 0) delete next[remote]
    else next[remote] = updated
    set(survivorsAtom, next)
  },
)

export const newAppOfferedAtom = atom(
  (get): boolean =>
    get(activeRemoteAtom) !== null && get(surfacesAtom).get('app')?.newPrompt !== undefined,
)

export const askNewAppAtom = atom(null, (get, set, parent: string) => {
  const remote = get(activeRemoteAtom)
  if (remote === null || !get(newAppOfferedAtom)) return
  if (get(newAppRequestAtom)?.remote === remote) return
  set(newAppRequestAtom, { remote, parent })
})
