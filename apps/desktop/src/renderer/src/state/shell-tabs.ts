import { atom } from 'jotai'
import { atomWithLazy } from 'jotai/utils'

import {
  emptyWorkspace,
  openInSplit,
  openTab,
  pairDocumentSession,
  closeTab,
  entryOf,
  isSplit,
  tabIsOpen,
  trackRecent,
  focusedTab,
  type ShellWorkspace,
} from './shell-workspace'
import { openingBeside } from './alt-open'
import { parseTabKey, tabKey, type TabDescriptor } from './tab-descriptor'
import { activeRemoteAtom } from './vaults'
import { advanceNavigationEpochAtom, navigationEpochAtom } from './navigation'

import { readWorkspaces, writeWorkspace } from './workspace-storage'

const workspacesAtom = atomWithLazy<Record<string, ShellWorkspace>>(readWorkspaces)
const EMPTY = emptyWorkspace()

type WorkspaceUpdate = ShellWorkspace | ((ws: ShellWorkspace) => ShellWorkspace)

export const workspaceOfAtom = atom(
  (get) =>
    (remote: string): ShellWorkspace =>
      get(workspacesAtom)[remote] ?? EMPTY,
)

export const updateWorkspaceAtom = atom(
  null,
  (get, set, remote: string, update: WorkspaceUpdate): void => {
    const current = get(workspacesAtom)[remote] ?? EMPTY
    const next = trackRecent(typeof update === 'function' ? update(current) : update)
    if (next === current) return
    set(workspacesAtom, (all) => ({ ...all, [remote]: next }))
    if (
      remote === get(activeRemoteAtom) &&
      (current.active !== next.active || focusedTab(current) !== focusedTab(next))
    ) {
      set(advanceNavigationEpochAtom)
    }
    writeWorkspace(remote, next)
  },
)

export const shellWorkspaceAtom = atom(
  (get): ShellWorkspace => get(workspacesAtom)[get(activeRemoteAtom) ?? ''] ?? EMPTY,
  (get, set, update: WorkspaceUpdate) =>
    set(updateWorkspaceAtom, get(activeRemoteAtom) ?? '', update),
)

export interface DocumentSessionTarget {
  remote: string
  path: string
  navigationEpoch: number
}

export const captureDocumentSessionAtom = atom(
  (get) =>
    (path: string): DocumentSessionTarget | null => {
      const remote = get(activeRemoteAtom)
      if (
        remote === null ||
        !tabIsOpen(get(workspacesAtom)[remote] ?? EMPTY, tabKey({ kind: 'doc', path }))
      ) {
        return null
      }
      return { remote, path, navigationEpoch: get(navigationEpochAtom) }
    },
)

export const documentSessionViewAtom = atom(
  (get) =>
    (path: string): string | null => {
      const workspace = get(shellWorkspaceAtom)
      const documentKey = tabKey({ kind: 'doc', path })
      const entry = entryOf(workspace, documentKey)
      if (!isSplit(entry)) return null
      const documentAt = entry.views.indexOf(documentKey)
      const sessionKey = entry.views[documentAt + 1]
      const session = sessionKey === undefined ? null : parseTabKey(sessionKey)
      return session?.kind === 'session' && session.owner === 'agent' ? sessionKey : null
    },
  (get, set, path: string) => {
    const workspace = get(shellWorkspaceAtom)
    const documentKey = tabKey({ kind: 'doc', path })
    const entry = entryOf(workspace, documentKey)
    if (!isSplit(entry)) return
    const documentAt = entry.views.indexOf(documentKey)
    const sessionKey = entry.views[documentAt + 1]
    const session = sessionKey === undefined ? null : parseTabKey(sessionKey)
    if (session?.kind !== 'session' || session.owner !== 'agent') return
    set(shellWorkspaceAtom, (current) => closeTab(current, sessionKey, true))
  },
)

export const openDocumentSessionAtom = atom(
  null,
  (
    get,
    set,
    target: DocumentSessionTarget,
    session: Extract<TabDescriptor, { kind: 'session' }>,
  ): boolean => {
    if (
      get(activeRemoteAtom) !== target.remote ||
      get(navigationEpochAtom) !== target.navigationEpoch
    )
      return false
    const documentKey = tabKey({ kind: 'doc', path: target.path })
    const workspace = get(workspacesAtom)[target.remote] ?? EMPTY
    if (!tabIsOpen(workspace, documentKey)) return false
    const sessionTabKey = tabKey(session)
    set(updateWorkspaceAtom, target.remote, (current) =>
      pairDocumentSession(current, documentKey, sessionTabKey),
    )
    return true
  },
)

export const openTabAtom = atom(
  null,
  (get, set, tab: TabDescriptor, options?: { beside?: boolean }) => {
    const key = tabKey(tab)
    if (focusedTab(get(shellWorkspaceAtom)) === key) set(advanceNavigationEpochAtom)
    const beside = options?.beside === true || openingBeside()
    set(shellWorkspaceAtom, (ws) => (beside ? openInSplit(ws, key) : openTab(ws, key)))
  },
)
