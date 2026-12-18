import { atom, useAtomValue } from 'jotai'
import { useMemo } from 'react'

interface ViewSpot {
  anchor: number
  head: number
  scrollTop: number
}

const memoryAtom = atom(() => new Map<string, ViewSpot>())

const keyOf = (remote: string, path: string) => `${remote}\n${path}`

export interface ViewMemory {
  get(remote: string, path: string): ViewSpot | undefined
  note(remote: string, path: string, spot: Partial<ViewSpot>): void
}

export function useViewMemory(): ViewMemory {
  const memory = useAtomValue(memoryAtom)
  return useMemo(
    () => ({
      get: (remote, path) => memory.get(keyOf(remote, path)),
      note: (remote, path, spot) => {
        const key = keyOf(remote, path)
        const was = memory.get(key) ?? { anchor: 0, head: 0, scrollTop: 0 }
        memory.set(key, { ...was, ...spot })
      },
    }),
    [memory],
  )
}
