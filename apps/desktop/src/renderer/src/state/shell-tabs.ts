/**
 * The shell's tab strip and its split views as state (`shell-workspace.ts`
 * holds the rules), one workspace per vault: switching vaults shows that
 * vault's tabs, and coming back finds them as they were. Layouts and sticky
 * view keys also survive restarts in this machine's localStorage; editor
 * buffers and closed-tab history never go there.
 *
 * `openTabAtom` is the seam for everything that is not the shell: a plugin
 * asks for a tab by its descriptor (an agent session "to the side"), and the
 * shell's own effects (an app folding the sidebar) follow from the tab that
 * comes forward.
 */
import { atom } from 'jotai'
import { atomWithLazy } from 'jotai/utils'

import {
  emptyWorkspace,
  openInSplit,
  openTab,
  pairDocumentSession,
  tabIsOpen,
  trackRecent,
  focusedTab,
  type ShellWorkspace,
} from './shell-workspace'
import { openingBeside } from './alt-open'
import { tabKey, type TabDescriptor } from './tab-descriptor'
import { activeRemoteAtom } from './vaults'
import { advanceNavigationEpochAtom, navigationEpochAtom } from './navigation'

import { readWorkspaces, writeWorkspace } from './workspace-storage'

// Lazy per store, not per module: restoration precedes even the first write,
// without an onMount effect that could overwrite a user's early open request.
const workspacesAtom = atomWithLazy<Record<string, ShellWorkspace>>(readWorkspaces)
const EMPTY = emptyWorkspace()

type WorkspaceUpdate = ShellWorkspace | ((ws: ShellWorkspace) => ShellWorkspace)

/** The workspace of the vault at `remote`, open or not: what a plugin
 *  watching its own vault's tabs reads, so a vault switch does not look like
 *  its tabs closing. */
export const workspaceOfAtom = atom(
  (get) =>
    (remote: string): ShellWorkspace =>
      get(workspacesAtom)[remote] ?? EMPTY,
)

/** Write the workspace of the vault at `remote`, with a value or an update. */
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
    // Synchronous and explicitly remote-addressed: no delayed save can land in
    // the vault selected after this update (including an A→B→A switch).
    writeWorkspace(remote, next)
  },
)

/** The open vault's workspace. Written with a value or an update. */
export const shellWorkspaceAtom = atom(
  (get): ShellWorkspace => get(workspacesAtom)[get(activeRemoteAtom) ?? ''] ?? EMPTY,
  (get, set, update: WorkspaceUpdate) =>
    set(updateWorkspaceAtom, get(activeRemoteAtom) ?? '', update),
)

/** A document navigation snapshot that can safely receive a later session. */
export interface DocumentSessionTarget {
  remote: string
  path: string
  navigationEpoch: number
}

/** Capture the active vault and navigation epoch for an open document path. */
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

/** Pair a session only while the captured vault, document and navigation are current. */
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

/** Open a tab, or select it where it is (its split, focused on it);
 *  `beside` makes a split of the active tab and it, or adds it to the
 *  active split. */
export const openTabAtom = atom(
  null,
  (get, set, tab: TabDescriptor, options?: { beside?: boolean }) => {
    const key = tabKey(tab)
    if (focusedTab(get(shellWorkspaceAtom)) === key) set(advanceNavigationEpochAtom)
    // Read once, outside the update: reading spends the ⌥.
    const beside = options?.beside === true || openingBeside()
    set(shellWorkspaceAtom, (ws) => (beside ? openInSplit(ws, key) : openTab(ws, key)))
  },
)
