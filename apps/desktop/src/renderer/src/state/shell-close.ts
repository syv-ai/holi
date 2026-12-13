import type { createStore } from 'jotai'
import { saveBeforeClosing, type BufferScope } from '@/lib/buffer-registry'
import { tabPath } from './tab-descriptor'
import { activeRemoteAtom } from './vaults'
import { shellWorkspaceAtom } from './shell-tabs'
import {
  allTabs,
  closeAllTabs,
  closeEntry,
  closeTab,
  closeOtherTabs,
  closeTabsToRight,
  entryId,
  isSplit,
  type ShellWorkspace,
} from './shell-workspace'

export type EntryCloseRequest =
  | { kind: 'entry'; id: string; explicit?: boolean }
  | { kind: 'member'; id: string; explicit?: boolean }
  | { kind: 'others'; id: string }
  | { kind: 'right'; id: string }
  | { kind: 'all' }

export interface EntryCloseIntent {
  remote: string | null
  workspace: ShellWorkspace
  request: EntryCloseRequest
}

export async function saveEntryClose(
  store: ReturnType<typeof createStore>,
  intent: EntryCloseIntent,
): Promise<void> {
  const current = () =>
    store.get(activeRemoteAtom) === intent.remote &&
    store.get(shellWorkspaceAtom) === intent.workspace
  if (!current() || applyEntryClose(intent.workspace, intent.request) === intent.workspace) return
  const proposed = applyEntryClose(intent.workspace, intent.request)
  const retained = new Set(allTabs(proposed))
  const removed = allTabs(intent.workspace).filter((key) => !retained.has(key))
  const paths = new Set([
    ...removed,
    ...removed.map((key) => tabPath(key)).filter((path): path is string => path !== null),
  ])
  const scope: BufferScope = { remote: intent.remote, paths }
  await saveBeforeClosing(
    () => {
      if (!current()) return
      store.set(shellWorkspaceAtom, (ws) => confirmEntryClose(ws, intent.workspace, intent.request))
    },
    true,
    scope,
  )
}

/** @public */
export function applyEntryClose(ws: ShellWorkspace, request: EntryCloseRequest): ShellWorkspace {
  switch (request.kind) {
    case 'entry':
      return closeEntry(ws, request.id, request.explicit)
    case 'member':
      return closeTab(ws, request.id, request.explicit)
    case 'others':
      return closeOtherTabs(ws, request.id)
    case 'right':
      return closeTabsToRight(ws, request.id)
    case 'all':
      return closeAllTabs(ws)
  }
}

export function closesSplit(ws: ShellWorkspace, request: EntryCloseRequest): boolean {
  const remaining = new Set(applyEntryClose(ws, request).entries.map(entryId))
  return (
    request.kind !== 'member' &&
    ws.entries.some((entry) => isSplit(entry) && !remaining.has(entryId(entry)))
  )
}

/** @public */
export function confirmEntryClose(
  current: ShellWorkspace,
  captured: ShellWorkspace,
  request: EntryCloseRequest,
): ShellWorkspace {
  return current === captured ? applyEntryClose(current, request) : current
}
