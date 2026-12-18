import { atom } from 'jotai'
import { raise, requestAtom } from './request'

export const revealInFilesRequestAtom = requestAtom<{
  path: string
  directory?: boolean
  remote?: string | null
  navigation?: string
}>()

export const revealInFilesAtom = atom(
  null,
  (
    get,
    set,
    request:
      string | { path: string; directory?: boolean; remote?: string | null; navigation?: string },
  ) => {
    raise(
      get,
      set,
      revealInFilesRequestAtom,
      typeof request === 'string' ? { path: request } : request,
    )
  },
)
