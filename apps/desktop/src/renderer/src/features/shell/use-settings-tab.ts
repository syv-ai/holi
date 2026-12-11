import {
  entriesByRecency,
  entryId,
  entryOf,
  focusMember,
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
  function openSettings() {
    update((w) => openTab(w, SETTINGS_KEY))
    showSidebar()
  }

  function leaveSettings() {
    update((w) => {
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
