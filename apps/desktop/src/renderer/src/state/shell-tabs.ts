import { atom, type createStore } from 'jotai'
import { atomWithLazy } from 'jotai/utils'

import {
  allTabs,
  emptyWorkspace,
  openInSplit,
  openTab,
  pairDocumentSession,
  closeTab,
  entryOf,
  isSplit,
  tabIsOpen,
  trackRecent,
  focusedView,
  presentedEntry,
  entryId,
  normalizeDestinations,
  type ShellWorkspace,
} from './shell-workspace'
import { openingBeside } from './alt-open'
import { parseTabKey, tabKey, type TabDescriptor } from './tab-descriptor'
import { activeRemoteAtom } from './vaults'
import { advanceNavigationEpochAtom, navigationEpochAtom } from './navigation'

import { sidebarAppsAtom } from './plugins'

import { readWorkspaces, writeWorkspace } from './workspace-storage'

const storedWorkspacesAtom = atomWithLazy<Record<string, ShellWorkspace>>(readWorkspaces)
const workspacesAtom = atom(
  (get) => {
    const apps = get(sidebarAppsAtom)
    const stored = get(storedWorkspacesAtom)
    const normalized = Object.fromEntries(
      Object.entries(stored).map(([remote, ws]) => [
        remote,
        normalizeDestinations(ws, (key) => {
          const tab = parseTabKey(key)
          return tab?.kind === 'surface' &&
            tab.id === undefined &&
            apps.some((app) => app.id === tab.surface)
            ? tabKey({ kind: 'app', id: tab.surface })
            : key
        }),
      ]),
    )
    return Object.entries(normalized).every(([remote, ws]) => ws === stored[remote])
      ? stored
      : normalized
  },
  (_get, set, all: Record<string, ShellWorkspace>) => set(storedWorkspacesAtom, all),
)

export function subscribeToWorkspaces(store: ReturnType<typeof createStore>): () => void {
  const sync = (): void => {
    const stored = store.get(storedWorkspacesAtom)
    const normalized = store.get(workspacesAtom)
    if (normalized === stored) return
    store.set(storedWorkspacesAtom, normalized)
    for (const [remote, ws] of Object.entries(normalized)) {
      if (ws !== stored[remote]) writeWorkspace(remote, ws)
    }
  }
  const off = store.sub(workspacesAtom, sync)
  sync()
  return off
}

const EMPTY = emptyWorkspace()

function entryIdOrNull(ws: ShellWorkspace): string | null {
  const entry = presentedEntry(ws)
  return entry === null ? null : entryId(entry)
}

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
    set(workspacesAtom, { ...get(workspacesAtom), [remote]: next })
    if (
      remote === get(activeRemoteAtom) &&
      (entryIdOrNull(current) !== entryIdOrNull(next) || focusedView(current) !== focusedView(next))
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
      if (sessionKey === undefined) return null
      const session = parseTabKey(sessionKey)
      return session?.kind === 'session' && session.owner === 'agent' ? sessionKey : null
    },
  (get, set, path: string) => {
    const sessionKey = get(documentSessionViewAtom)(path)
    if (sessionKey === null) return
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

const descriptorCache = new Map<
  string,
  { keys: readonly string[]; descriptors: readonly TabDescriptor[] }
>()

export function openTabDescriptorsAtom(remote: string) {
  return atom((get): readonly TabDescriptor[] => {
    const keys = allTabs(get(workspaceOfAtom)(remote))
    const cached = descriptorCache.get(remote)
    if (
      cached &&
      keys.length === cached.keys.length &&
      keys.every((key, index) => key === cached.keys[index])
    )
      return cached.descriptors
    const descriptors = keys.flatMap((key) => {
      const descriptor = parseTabKey(key)
      return descriptor === null ? [] : [descriptor]
    })
    descriptorCache.set(remote, { keys, descriptors })
    return descriptors
  })
}

export const openTabAtom = atom(
  null,
  (get, set, tab: TabDescriptor, options?: { beside?: boolean }) => {
    const key = tabKey(tab)
    if (focusedView(get(shellWorkspaceAtom)) === key) set(advanceNavigationEpochAtom)
    const beside = options?.beside === true || openingBeside()
    set(shellWorkspaceAtom, (ws) => (beside ? openInSplit(ws, key) : openTab(ws, key)))
  },
)
