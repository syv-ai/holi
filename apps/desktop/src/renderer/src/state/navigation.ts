import { atom } from 'jotai'

export const navigationEpochAtom = atom(0)

export const advanceNavigationEpochAtom = atom(null, (_get, set) => {
  set(navigationEpochAtom, (epoch) => epoch + 1)
})
