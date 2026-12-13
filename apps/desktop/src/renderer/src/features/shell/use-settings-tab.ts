import { useRef } from 'react'
import { useStore } from 'jotai'
import { shellWorkspaceAtom } from '@/state/shell-tabs'
import { activeRemoteAtom } from '@/state/vaults'
import {
  entriesByRecency,
  entryId,
  entryOf,
  focusMember,
  focusedView,
  isSplit,
  openNewTab,
  openTab,
  selectEntry,
  type ShellWorkspace,
} from '@/state/shell-workspace'
import { SETTINGS_KEY } from '@/state/tab-descriptor'

export function useSettingsTab({
  update,
  showSidebar,
}: {
  update: (change: (w: ShellWorkspace) => ShellWorkspace) => void
  showSidebar: () => void
}) {
  const store = useStore()
  const destinations = useRef(new Map<string | null, string>())

  function openSettings() {
    const workspace = store.get(shellWorkspaceAtom)
    const remote = store.get(activeRemoteAtom)
    if (workspace.destination !== null) destinations.current.set(remote, workspace.destination)
    else if (focusedView(workspace) !== SETTINGS_KEY) destinations.current.delete(remote)
    update((w) => openTab(w, SETTINGS_KEY))
    showSidebar()
  }

  function leaveSettings() {
    const remote = store.get(activeRemoteAtom)
    const destination = destinations.current.get(remote)
    destinations.current.delete(remote)
    update((w) => {
      if (destination !== undefined) return openTab(w, destination)
      const here = entryOf(w, SETTINGS_KEY)
      const hereId = here === null ? null : entryId(here)
      const back = entriesByRecency(w).find((id) => id !== hereId)
      if (back !== undefined) return selectEntry(w, back)
      const sibling = isSplit(here) ? here.views.find((v) => v !== SETTINGS_KEY) : undefined
      if (isSplit(here) && sibling !== undefined) return focusMember(w, here.id, sibling)
      return openNewTab(w)
    })
  }

  return { openSettings, leaveSettings }
}
