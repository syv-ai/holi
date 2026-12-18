import { atom, type Atom } from 'jotai'
import { folderDocumentAt } from '@/state/folder-documents'
import { openTabAtom, shellWorkspaceAtom, updateWorkspaceAtom, workspaceOfAtom } from './shell-tabs'
import { allTabs, closeTab as closeShellTab, closeTabsWhere, focusedView } from './shell-workspace'
import {
  parseTabKey,
  tabForPath as shellTabForPath,
  tabKey,
  type TabDescriptor,
} from './tab-descriptor'
import { folderClaimsAtom, sidebarAppsAtom } from './plugins'
import { activeRemoteAtom, snapshotAtom } from './vaults'

export const openSurfaceAtom = atom(null, (get, set, surface: string, id?: string): void => {
  const app = id === undefined && get(sidebarAppsAtom).some((app) => app.id === surface)
  set(openTabAtom, app ? { kind: 'app', id: surface } : shellSurfaceTab(surface, id))
})

function shellSurfaceTab(surface: string, id?: string): TabDescriptor {
  if (surface === 'app' && id !== undefined) return { kind: 'vault-app', path: id }
  return id === undefined ? { kind: 'surface', surface } : { kind: 'surface', surface, id }
}

function surfaceIdOf(key: string, surface: string): string | null {
  const tab = parseTabKey(key)
  if (tab?.kind === 'surface') return tab.surface === surface ? (tab.id ?? null) : null
  return surface === 'app' && tab?.kind === 'vault-app' ? tab.path : null
}

export const closeSurfaceTabAtom = atom(null, (_get, set, surface: string, id: string): void => {
  set(shellWorkspaceAtom, (ws) => closeShellTab(ws, tabKey(shellSurfaceTab(surface, id)), true))
})

export const closeSessionTabAtom = atom(null, (_get, set, owner: string, id: string): void => {
  set(shellWorkspaceAtom, (ws) => closeShellTab(ws, tabKey({ kind: 'session', owner, id }), true))
})

export const closeSurfaceTabsAtom = atom(
  null,
  (get, set, surface: string, keep: readonly string[], remote?: string): void => {
    const gone = (key: string) => {
      const id = surfaceIdOf(key, surface)
      return id !== null && !keep.includes(id)
    }
    set(updateWorkspaceAtom, remote ?? get(activeRemoteAtom) ?? '', (ws) =>
      allTabs(ws).some(gone) ? closeTabsWhere(ws, gone) : ws,
    )
  },
)

const tabIdAtoms = new Map<string, Atom<readonly string[]>>()

export function surfaceTabIdsAtom(surface: string, remote?: string): Atom<readonly string[]> {
  const cacheKey = remote === undefined ? surface : `${surface}\u0000${remote}`
  let made = tabIdAtoms.get(cacheKey)
  if (made === undefined) {
    let last: readonly string[] = []
    made = atom((get) => {
      const ws = remote === undefined ? get(shellWorkspaceAtom) : get(workspaceOfAtom)(remote)
      const next = allTabs(ws).flatMap((key) => {
        const id = surfaceIdOf(key, surface)
        return id === null ? [] : [id]
      })
      if (next.length !== last.length || next.some((id, i) => id !== last[i])) last = next
      return last
    })
    tabIdAtoms.set(cacheKey, made)
  }
  return made
}

const activeIdAtoms = new Map<string, Atom<string | null>>()

export function activeSurfaceIdAtom(surface: string): Atom<string | null> {
  let made = activeIdAtoms.get(surface)
  if (made === undefined) {
    made = atom((get) => {
      const key = focusedView(get(shellWorkspaceAtom))
      if (key === null) return null
      const id = surfaceIdOf(key, surface)
      if (id !== null) return id
      const tab = parseTabKey(key)
      return tab?.kind === 'session' && tab.owner === surface ? tab.id : null
    })
    activeIdAtoms.set(surface, made)
  }
  return made
}

export const shellTabForPathAtom = atom((get): ((path: string) => TabDescriptor) => {
  const claims = get(folderClaimsAtom)
  const snapshot = get(snapshotAtom)
  const paths = new Set([...snapshot.docs, ...snapshot.files].map((f) => f.path))
  return (path) => {
    const doc = folderDocumentAt(claims, path, (p) => paths.has(p))
    return doc !== null && doc.folder.surface !== 'app'
      ? { kind: 'surface', surface: doc.folder.surface, id: path }
      : shellTabForPath(path)
  }
})

export const openPathAtom = atom(
  null,
  (get, set, path: string, how: 'preview' | 'pinned' | 'pane' = 'pinned'): void => {
    set(openTabAtom, get(shellTabForPathAtom)(path), { beside: how === 'pane' })
  },
)
