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
  message: string
  sessionId?: string
}

const survivorsAtom = atom<Readonly<Record<string, NewAppSurvivor>>>({})

export const newAppSurvivorsAtom = atom(
  (get) => get(survivorsAtom),
  (get, set, { remote, survivor }: { remote: string; survivor: NewAppSurvivor | null }) => {
    const next = { ...get(survivorsAtom) }
    if (survivor === null) delete next[remote]
    else next[remote] = survivor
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
