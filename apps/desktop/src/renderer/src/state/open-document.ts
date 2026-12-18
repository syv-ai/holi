import { atom } from 'jotai'
import { raise, requestAtom } from './request'
import { advanceNavigationEpochAtom, navigationEpochAtom } from './navigation'

export const openDocumentRequestAtom = requestAtom<{ path: string; navigation?: number }>()

export const pendingHeadingAtom = atom<{ path: string; heading: string } | null>(null)

export const openDocumentAtom = atom(null, (get, set, path: string, heading?: string) => {
  set(advanceNavigationEpochAtom)
  set(pendingHeadingAtom, heading === undefined || heading === '' ? null : { path, heading })
  raise(get, set, openDocumentRequestAtom, { path, navigation: get(navigationEpochAtom) })
})
