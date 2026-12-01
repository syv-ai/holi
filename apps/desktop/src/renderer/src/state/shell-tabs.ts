/**
 * The shell's tab strip and its split views as state (`shell-workspace.ts`
 * holds the rules), one workspace per vault, by remote: switching vaults
 * shows that vault's tabs, and coming back finds them as they were. Every
 * change passes through `updateWorkspaceAtom`, which also keeps the tabs on
 * this machine, so a restart opens on the tabs it can still show
 * (`stored-tabs.ts`, docs/features/tabs-panes.md).
 *
 * `openTabAtom` is the seam for everything that is not the shell: a plugin
 * asks for a tab by its descriptor (an agent session "to the side"), and the
 * shell's own effects (an app folding the sidebar) follow from the tab that
 * comes forward.
 */
import { atom } from 'jotai'

import {
  emptyWorkspace,
  openInSplit,
  openTab,
  retargetKey,
  retargetTabs,
  trackRecent,
  type ShellWorkspace,
} from './shell-workspace'
import { decodeWorkspace, encodeWorkspace, workspaceFromSpaces } from './stored-tabs'
import { openingBeside } from './alt-open'
import { retargetKeptAtom } from './dock-kept'
import { folderSurfacesAtom } from './plugins'
import { tabKey, type TabDescriptor } from './tab-descriptor'
import { activeRemoteAtom } from './vaults'

type WorkspaceUpdate = ShellWorkspace | ((ws: ShellWorkspace) => ShellWorkspace)

const storageKey = (remote: string): string => `holi.tabs.${remote}`

/** Where an older Holi kept a vault's tabs, split into spaces; read once, to
 *  bring them over, and then removed. */
const spacesKey = (remote: string): string => `holi.spaces.${remote}`

function writeWorkspace(remote: string, ws: ShellWorkspace): void {
  try {
    localStorage.setItem(storageKey(remote), JSON.stringify(encodeWorkspace(ws)))
  } catch {
    // Storage off (a private window): the tabs last the session only.
  }
}

/** A vault's tabs as this machine stored them, else an empty strip. What an
 *  older Holi stored as spaces is brought over the first time, into one
 *  strip, and stored the new way. */
function readWorkspace(remote: string): ShellWorkspace {
  try {
    const raw = localStorage.getItem(storageKey(remote))
    if (raw !== null) return decodeWorkspace(JSON.parse(raw)) ?? emptyWorkspace()
    const old = localStorage.getItem(spacesKey(remote))
    if (old === null) return emptyWorkspace()
    localStorage.removeItem(spacesKey(remote))
    const ws = workspaceFromSpaces(JSON.parse(old))
    if (ws === null) return emptyWorkspace()
    writeWorkspace(remote, ws)
    return ws
  } catch {
    // Storage off, or text that is not JSON: the vault starts on an empty strip.
    return emptyWorkspace()
  }
}

/** Remote → its workspace, for each vault changed since launch. */
const changedAtom = atom<Record<string, ShellWorkspace>>({})

/** Remote → what that vault started from, read from storage on first ask.
 *  One map per store, filled as vaults are asked for, so a vault's tabs are
 *  the same object on every read until a change takes their place. */
const restoredAtom = atom(() => new Map<string, ShellWorkspace>())

/** The workspace of the vault at `remote`, open or not: what a plugin
 *  watching its own vault's tabs reads, so a vault switch does not look like
 *  its tabs closing. */
export const workspaceOfAtom = atom((get) => {
  const changed = get(changedAtom)
  const restored = get(restoredAtom)
  return (remote: string): ShellWorkspace => {
    const known = changed[remote] ?? restored.get(remote)
    if (known !== undefined) return known
    const read = readWorkspace(remote)
    restored.set(remote, read)
    return read
  }
})

/** Change the workspace of the vault at `remote`, with a value or an update.
 *  The one writer: it keeps the workspace's recency, and stores the vault's
 *  tabs on this machine. */
export const updateWorkspaceAtom = atom(
  null,
  (get, set, remote: string, update: WorkspaceUpdate): void => {
    const current = get(workspaceOfAtom)(remote)
    const next = trackRecent(typeof update === 'function' ? update(current) : update)
    if (next === current) return
    set(changedAtom, (all) => ({ ...all, [remote]: next }))
    writeWorkspace(remote, next)
  },
)

/** The open vault's workspace. Written with a value or an update. */
export const shellWorkspaceAtom = atom(
  (get): ShellWorkspace => get(workspaceOfAtom)(get(activeRemoteAtom) ?? ''),
  (get, set, update: WorkspaceUpdate): void =>
    set(updateWorkspaceAtom, get(activeRemoteAtom) ?? '', update),
)

/** Files moved: their tabs follow, and so does what the dock keeps of them.
 *  The one place a move reaches what names a file by its key. */
export const retargetTabsAtom = atom(
  null,
  (get, set, moves: readonly { from: string; to: string }[]): void => {
    const folders = get(folderSurfacesAtom)
    set(shellWorkspaceAtom, (ws) => retargetTabs(ws, moves, folders))
    set(retargetKeptAtom, retargetKey(moves, folders))
  },
)

/** Open a tab, or select it where it is (its split, focused on it);
 *  `beside` makes a split of the active tab and it, or adds it to the
 *  active split. */
export const openTabAtom = atom(
  null,
  (_get, set, tab: TabDescriptor, options?: { beside?: boolean }) => {
    const key = tabKey(tab)
    // Read once, outside the update: reading spends the ⌥.
    const beside = options?.beside === true || openingBeside()
    set(shellWorkspaceAtom, (ws) => (beside ? openInSplit(ws, key) : openTab(ws, key)))
  },
)
