import { dialogOpen } from '@/lib/dialog-open'
import { splitFocusAdmissionAtom, reportedSplitFocusAtom } from './shortcuts'
import type { LineRange } from '@holi/shared'
import { atom, type createStore } from 'jotai'
import { trpc } from '@/lib/trpc'
import { surfacesAtom } from './plugins'
import { recentsAtom } from './recents'
import { shellWorkspaceAtom } from './shell-tabs'
import { presentedEntry, allTabs, entryViews, focusedView } from './shell-workspace'
import { parseTabKey } from './tab-descriptor'
import { activeRemoteAtom } from './vaults'

export const editorSelectionAtom = atom<{ path: string; lines: LineRange } | null>(null)

const SELECTION_QUIET_MS = 300

function docOf(key: string): string | null {
  const tab = parseTabKey(key)
  return tab?.kind === 'doc' ? tab.path : null
}

export function reportUiToMain(store: ReturnType<typeof createStore>): () => void {
  let focusedNote: string | null = null
  let focusedIn: string | null = null
  let queued = false
  let stopped = false

  const keepsNote = (key: string): boolean => {
    const tab = parseTabKey(key)
    if (tab?.kind === 'session' || tab?.kind === 'agents-home') return true
    return (
      tab?.kind === 'surface' && store.get(surfacesAtom).get(tab.surface)?.keepsFocusedNote === true
    )
  }

  const send = (): void => {
    queued = false
    if (stopped) return
    const remote = store.get(activeRemoteAtom)
    if (remote === null) return
    if (remote !== focusedIn) {
      focusedNote = null
      focusedIn = remote
    }
    const workspace = store.get(shellWorkspaceAtom)
    const openPaths = [...new Set(allTabs(workspace).flatMap((key) => docOf(key) ?? []))]
    const entry = presentedEntry(workspace)
    const beside = entry === null ? [] : entryViews(entry).flatMap((key) => docOf(key) ?? [])
    const focused = focusedView(workspace)
    const here = focused === null ? null : docOf(focused)
    if (here !== null) focusedNote = here
    else if (focused !== null && keepsNote(focused)) {
      if (focusedNote === null || (beside.length > 0 && !beside.includes(focusedNote))) {
        focusedNote = beside[0] ?? focusedNote
      }
    } else focusedNote = null
    if (focusedNote !== null && !openPaths.includes(focusedNote)) focusedNote = null
    const surfaces = store.get(surfacesAtom)
    const selection = store.get(editorSelectionAtom)
    const admission = store.get(splitFocusAdmissionAtom)
    const splitFocus =
      admission && !dialogOpen() ? { ...admission, revision: crypto.randomUUID() } : null
    store.set(reportedSplitFocusAtom, splitFocus)
    trpc.ui.report
      .mutate({
        remote,
        splitFocus,
        focusedPath: focusedNote,
        selection: selection !== null && selection.path === focusedNote ? selection.lines : null,
        openPaths,
        shownPaths: beside,
        recents: store
          .get(recentsAtom)
          .filter((e) => e.kind !== 'surface' || surfaces.get(e.key)?.unlisted !== true),
      })
      .catch((e: unknown) => console.warn('[ui] report failed:', e))
  }
  const schedule = (): void => {
    store.set(reportedSplitFocusAtom, null)
    if (queued) return
    queued = true
    queueMicrotask(send)
  }

  let selectionTimer: ReturnType<typeof setTimeout> | null = null
  const scheduleSelection = (): void => {
    if (selectionTimer !== null) clearTimeout(selectionTimer)
    selectionTimer = setTimeout(() => {
      selectionTimer = null
      schedule()
    }, SELECTION_QUIET_MS)
  }

  schedule()
  const offAdmission = store.sub(splitFocusAdmissionAtom, schedule)
  let modal = dialogOpen()
  const observer = new MutationObserver(() => {
    const next = dialogOpen()
    if (modal === next) return
    modal = next
    schedule()
  })
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['data-state', 'data-modal', 'role'],
  })
  const offWorkspace = store.sub(shellWorkspaceAtom, schedule)
  const offRecents = store.sub(recentsAtom, schedule)
  const offRemote = store.sub(activeRemoteAtom, () => {
    store.set(editorSelectionAtom, null)
    schedule()
  })
  const offSelection = store.sub(editorSelectionAtom, scheduleSelection)
  return () => {
    stopped = true
    offWorkspace()
    offAdmission()
    observer.disconnect()
    store.set(reportedSplitFocusAtom, null)
    offRecents()
    offRemote()
    offSelection()
    if (selectionTimer !== null) clearTimeout(selectionTimer)
  }
}
