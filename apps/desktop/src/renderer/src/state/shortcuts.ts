import { atom } from 'jotai'
import { SHORTCUTS } from '@/lib/shortcuts'
import { pluginSidebarShortcutsAtom } from '@/state/plugins'
import { vimCodeEditingAtom } from '@/state/preferences'

export type ShortcutHandler = (index: number, key?: KeyboardEvent) => void

export type Slot = { current: ShortcutHandler }

export const handlersAtom = atom<ReadonlyMap<string, readonly Slot[]>>(new Map())

export const shortcutTableAtom = atom((get) => {
  const vim = get(vimCodeEditingAtom)
  const table = SHORTCUTS.map((shortcut) => {
    if (shortcut.id === 'split.next') return { ...shortcut, keys: [vim ? '⌥L' : '⌥→'] }
    if (shortcut.id === 'split.previous') return { ...shortcut, keys: [vim ? '⌥H' : '⌥←'] }
    return shortcut
  })
  return [...table, ...get(pluginSidebarShortcutsAtom)]
})

export const liveShortcutIdsAtom = atom<ReadonlySet<string>>(
  (get) => new Set(get(handlersAtom).keys()),
)

export const runShortcutAtom = atom(null, (get, _set, id: string): boolean => {
  const slots = get(handlersAtom).get(id)
  const slot = slots?.[slots.length - 1]
  if (slot === undefined) return false
  slot.current(0)
  return true
})

export const hostHintKeyAtom = atom<((event: KeyboardEvent) => boolean) | null>(null)

export const shortcutsDialogOpenAtom = atom(false)
