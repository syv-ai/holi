import { useAtom, useAtomValue } from 'jotai'
import { atomWithStorage } from 'jotai/utils'
import { useCallback, useEffect } from 'react'

type PanelLayout = Record<string, number>

/** @public */
export const globalPanelLayoutsAtom = atomWithStorage<Record<string, PanelLayout>>(
  'holi:panelLayouts:global',
  {},
  undefined,
  { getOnInit: true },
)

export const vimCodeEditingAtom = atomWithStorage<boolean>(
  'holi:vimCodeEditing',
  false,
  {
    getItem(key) {
      try {
        const value: unknown = JSON.parse(localStorage.getItem(key) ?? 'null')
        return typeof value === 'boolean' ? value : false
      } catch {
        return false
      }
    },
    setItem(key, value) {
      localStorage.setItem(key, JSON.stringify(value))
    },
    removeItem(key) {
      localStorage.removeItem(key)
    },
  },
  { getOnInit: true },
)

export function useVimKeyRepeat(): void {
  const vim = useAtomValue(vimCodeEditingAtom)
  useEffect(() => {
    window.holi?.setVimKeyRepeat(vim)
  }, [vim])
}

export interface PanelLayoutBinding {
  defaultLayout: PanelLayout | undefined
  onLayoutChanged: (layout: PanelLayout, meta: { isUserInteraction: boolean }) => void
}

export function useGlobalPanelLayout(groupId: string): PanelLayoutBinding {
  const [map, setMap] = useAtom(globalPanelLayoutsAtom)
  const onLayoutChanged = useCallback(
    (layout: PanelLayout, meta: { isUserInteraction: boolean }) => {
      if (!meta.isUserInteraction) return
      setMap((prev) => ({ ...prev, [groupId]: layout }))
    },
    [groupId, setMap],
  )
  return { defaultLayout: map[groupId], onLayoutChanged }
}
