import { atom } from 'jotai'
import { movesThatShare } from '@holi/shared'

interface Move {
  from: string
  to: string
}

export const pendingShareAtom = atom<{
  remote: string
  destination: string | null
  paths: string[]
  folderPaths: string[]
  answer: (share: boolean) => void
} | null>(null)

export const confirmShareAtom = atom(
  null,
  (
    get,
    set,
    {
      remote,
      moves,
      folders = [],
    }: { remote: string; moves: readonly Move[]; folders?: readonly Move[] },
  ): Promise<boolean> => {
    const sharing = movesThatShare([...moves, ...folders])
    if (sharing.length === 0) return Promise.resolve(true)
    get(pendingShareAtom)?.answer(false)
    return new Promise((resolve) => {
      const pending = {
        remote,
        destination: sharing.length === 1 ? sharing[0]!.to : null,
        paths: sharing.map((move) => move.from),
        folderPaths: movesThatShare(folders).map((move) => move.from),
        answer: (share: boolean) => {
          if (get(pendingShareAtom) !== pending) return
          set(pendingShareAtom, null)
          resolve(share)
        },
      }
      set(pendingShareAtom, pending)
    })
  },
)
