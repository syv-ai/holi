import { atom } from 'jotai'
import type { ReactNode } from 'react'

type DialogSize = 'sm' | 'md' | 'lg' | 'xl'

export type ActiveDialog = {
  id: 'plugin'
  size: DialogSize
  render: (close: () => void) => ReactNode
}

export type PluginDialog = ActiveDialog

const activeDialogAtom = atom<ActiveDialog | null>(null)

export const shownDialogAtom = atom((get) => get(activeDialogAtom))

export const closeDialogAtom = atom(null, (_get, set) => {
  set(activeDialogAtom, null)
})

export const closePluginDialogAtom = atom(
  null,
  (get, set, render: (close: () => void) => ReactNode) => {
    if (get(activeDialogAtom)?.id === 'plugin' && get(activeDialogAtom)?.render === render) {
      set(activeDialogAtom, null)
    }
  },
)

export const openDialogAtom = atom(null, (_get, set, dialog: ActiveDialog) => {
  set(activeDialogAtom, dialog)
})
