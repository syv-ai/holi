/**
 * Opening a surface by name, and closing the tabs of surfaces that are gone
 * (docs/features/tabs-panes.md). The registry itself is `state/plugins.ts`.
 */
import { atom, type Atom } from 'jotai'
import { folderDocumentAt } from '@/state/folder-documents'
import {
  everyWorkspaceAtom,
  openTabAtom,
  shellWorkspaceAtom,
  spacesOfAtom,
  updateSpacesAtom,
  vaultSpacesAtom,
} from './shell-tabs'
import { allTabs, closeTab as closeShellTab, closeTabsWhere, focusedTab } from './shell-workspace'
import { updateEvery, vaultTabs } from './spaces'
import {
  parseTabKey,
  tabForPath as shellTabForPath,
  tabKey,
  type TabDescriptor,
} from './tab-descriptor'
import { folderClaimsAtom } from './plugins'
import { activeRemoteAtom, snapshotAtom } from './vaults'

/** Open a surface, or focus its tab: a vault app by its bundle, any other
 *  surface by name. */
export const openSurfaceAtom = atom(null, (_get, set, surface: string, id?: string): void => {
  set(openTabAtom, shellSurfaceTab(surface, id))
})

/** The shell tab a surface opens as. */
function shellSurfaceTab(surface: string, id?: string): TabDescriptor {
  if (surface === 'app' && id !== undefined) return { kind: 'vault-app', path: id }
  return id === undefined ? { kind: 'surface', surface } : { kind: 'surface', surface, id }
}

/** The id a shell tab has as one of `surface`'s tabs, or null when it is not
 *  one: a vault app's tab is the `app` surface's, by its bundle. */
function surfaceIdOf(key: string, surface: string): string | null {
  const tab = parseTabKey(key)
  if (tab?.kind === 'surface') return tab.surface === surface ? (tab.id ?? null) : null
  return surface === 'app' && tab?.kind === 'vault-app' ? tab.path : null
}

/** Close the tab onto `surface` with `id`, in every space that has it open:
 *  an app's "close tab" once its bundle is gone. */
export const closeSurfaceTabAtom = atom(null, (_get, set, surface: string, id: string): void => {
  set(everyWorkspaceAtom, (ws) => closeShellTab(ws, tabKey(shellSurfaceTab(surface, id))))
})

/** Close every tab of `surface` whose id is not in `keep`, in every space: a
 *  plugin's tabs onto things that are gone. `remote` is the vault whose tabs
 *  they are, the open one when not given: a plugin passes its own, so an
 *  answer that lands as the vault switches closes nothing of the next
 *  vault's. */
export const closeSurfaceTabsAtom = atom(
  null,
  (get, set, surface: string, keep: readonly string[], remote?: string): void => {
    const gone = (key: string) => {
      const id = surfaceIdOf(key, surface)
      return id !== null && !keep.includes(id)
    }
    set(updateSpacesAtom, remote ?? get(activeRemoteAtom) ?? '', (vs) =>
      updateEvery(vs, (ws) => (allTabs(ws).some(gone) ? closeTabsWhere(ws, gone) : ws)),
    )
  },
)

const tabIdAtoms = new Map<string, Atom<readonly string[]>>()

/** The ids of every open tab of `surface`, in whichever space of the vault,
 *  read-only: a plugin watches it to learn that one of its tabs closed, and
 *  a tab in a space that is not in front is still open. `remote` is the vault
 *  whose spaces it reads, the open one when not given; a plugin watching for
 *  closes passes its own, since the spaces change with the vault before the
 *  plugin's `vault()` is torn down. The same atom for the same surface and
 *  remote. */
export function surfaceTabIdsAtom(surface: string, remote?: string): Atom<readonly string[]> {
  const cacheKey = remote === undefined ? surface : `${surface}\u0000${remote}`
  let made = tabIdAtoms.get(cacheKey)
  if (made === undefined) {
    let last: readonly string[] = []
    made = atom((get) => {
      const vs = remote === undefined ? get(vaultSpacesAtom) : get(spacesOfAtom)(remote)
      const next = vaultTabs(vs).flatMap((key) => {
        const id = surfaceIdOf(key, surface)
        return id === null ? [] : [id]
      })
      // The same array while the ids are the same, so a watcher hears changes.
      if (next.length !== last.length || next.some((id, i) => id !== last[i])) last = next
      return last
    })
    tabIdAtoms.set(cacheKey, made)
  }
  return made
}

const activeIdAtoms = new Map<string, Atom<string | null>>()

/** The id of the focused tab (the active tab, or the active split's focused
 *  member) when it is one of `surface`'s, else null. The same atom for the
 *  same surface. */
export function activeSurfaceIdAtom(surface: string): Atom<string | null> {
  let made = activeIdAtoms.get(surface)
  if (made === undefined) {
    made = atom((get) => {
      const key = focusedTab(get(shellWorkspaceAtom))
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

/** The shell tab a vault path opens as: a plugin's folder document (a
 *  community plugin's deck) as its surface, a vault app as its app, anything
 *  else as the document. A vault app keeps its own tab kind, which draws its
 *  header around the surface. */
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

/**
 * Open a vault path as the tab it is (`shellTabForPathAtom`): `pane` opens it
 * in split view beside the focused tab; `preview` and `pinned` both open it as
 * its own tab, since the shell's tabs have no preview state.
 */
export const openPathAtom = atom(
  null,
  (get, set, path: string, how: 'preview' | 'pinned' | 'pane' = 'pinned'): void => {
    set(openTabAtom, get(shellTabForPathAtom)(path), { beside: how === 'pane' })
  },
)
