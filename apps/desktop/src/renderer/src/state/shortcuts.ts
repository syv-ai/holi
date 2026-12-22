import { SPLIT_FOCUS_BINDINGS, type SplitFocusContext, type NativeSplitFocus } from '@holi/shared'
import { dialogOpen } from '@/lib/dialog-open'
import { keyTargetOf, ownsShortcutKey, resolveShortcut } from '@/lib/shortcuts'
import { isMac } from '@/lib/platform'
import { shellWorkspaceAtom } from './shell-tabs'
import { focusMember, isSplit, presentedEntry } from './shell-workspace'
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
    if (SPLIT_FOCUS_BINDINGS.some((binding) => binding.id === shortcut.id))
      return {
        ...shortcut,
        keys: SPLIT_FOCUS_BINDINGS.filter(
          (binding) => binding.id === shortcut.id && binding.vim === vim,
        ).map((binding) => binding.spec),
      }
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

type KeyPhase = 'capture' | 'bubble'

export const dispatchShortcutKeyAtom = atom(
  null,
  (get, _set, event: KeyboardEvent, phase: KeyPhase): boolean => {
    const match = resolveShortcut(
      event,
      {
        mac: isMac(),
        target: keyTargetOf(event.composedPath()[0] ?? event.target),
        dialogOpen: dialogOpen(),
        live: get(liveShortcutIdsAtom),
        capture: phase === 'capture',
      },
      get(shortcutTableAtom),
    )
    if (match === null) return false
    event.preventDefault()
    const slots = get(handlersAtom).get(match.shortcut.id)
    slots?.[slots.length - 1]?.current(match.index, event)
    return true
  },
)

export const claimShortcutKeyAtom = atom(null, (get, set, event: KeyboardEvent): boolean => {
  const owned = ownsShortcutKey(
    event,
    { mac: isMac(), live: get(liveShortcutIdsAtom) },
    get(shortcutTableAtom),
  )
  if (owned) set(dispatchShortcutKeyAtom, event, 'bubble')
  return owned
})

export const hostHintKeyAtom = atom<((event: KeyboardEvent) => boolean) | null>(null)

export const shortcutsDialogOpenAtom = atom(false)

export const splitFocusAdmissionAtom = atom((get) => {
  const entry = presentedEntry(get(shellWorkspaceAtom))
  if (!isSplit(entry)) return null
  const live = get(liveShortcutIdsAtom)
  const table = get(shortcutTableAtom)
  const keys = SPLIT_FOCUS_BINDINGS.filter(
    (binding) =>
      live.has(binding.id) &&
      table.some((shortcut) => shortcut.id === binding.id && shortcut.keys.includes(binding.spec)),
  ).map((binding) => binding.spec)
  return keys.length === 0 ? null : { members: entry.views, keys }
})

export const reportedSplitFocusAtom = atom<SplitFocusContext | null>(null)

export const dispatchNativeSplitFocusAtom = atom(
  null,
  (get, set, payload: NativeSplitFocus): boolean => {
    const reported = get(reportedSplitFocusAtom)
    const admission = get(splitFocusAdmissionAtom)
    if (
      !reported ||
      !admission ||
      reported.revision !== payload.revision ||
      !admission.members.includes(payload.source) ||
      dialogOpen()
    )
      return false
    const pane = [...document.querySelectorAll<HTMLElement>('[data-pane]')].find(
      (element) =>
        element.dataset.pane === payload.source &&
        element.closest('[inert], [hidden], [aria-hidden="true"], [data-retained-parking]') ===
          null,
    )
    if (!pane) return false
    const event = new KeyboardEvent('keydown', payload.input)
    const match = resolveShortcut(
      event,
      {
        mac: isMac(),
        target: 'page',
        dialogOpen: false,
        live: get(liveShortcutIdsAtom),
        capture: true,
      },
      get(shortcutTableAtom),
    )
    if (!match || !SPLIT_FOCUS_BINDINGS.some((binding) => binding.id === match.shortcut.id))
      return false
    const entry = presentedEntry(get(shellWorkspaceAtom))
    if (!isSplit(entry)) return false
    const slots = get(handlersAtom).get(match.shortcut.id)
    const slot = slots?.[slots.length - 1]
    if (!slot) return false
    set(shellWorkspaceAtom, (workspace) => focusMember(workspace, entry.id, payload.source))
    slot.current(match.index, event)
    return true
  },
)
