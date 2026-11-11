/**
 * A vault's spaces as state (`spaces.ts` holds their rules, `shell-workspace.ts`
 * those of one strip), each vault's own, by remote: switching vaults shows
 * that vault's spaces, and coming back finds them as they were. Every change
 * passes through `updateSpacesAtom`, which also keeps them on this machine: a
 * space is a place to come back to, so a restart opens on the spaces and the
 * tabs it can still show (docs/features/tabs-panes.md).
 *
 * `shellWorkspaceAtom` is the strip in front, the active space's workspace:
 * what the tab strip, the split view and the keys read and write.
 *
 * `openTabAtom` is the seam for everything that is not the shell: a plugin
 * asks for a tab by its descriptor (an agent session "to the side"), and the
 * shell's own effects (an app folding the sidebar) follow from the tab that
 * comes forward.
 */
import { atom } from 'jotai'
import { selectAtom } from 'jotai/utils'

import { saveBeforeClosing } from '@/lib/buffer-registry'

import {
  openInSplit,
  openTab,
  retargetKey,
  retargetTabs,
  trackRecent,
  type ShellWorkspace,
} from './shell-workspace'
import {
  activeSpace,
  decodeSpaces,
  defaultSpaces,
  encodeSpaces,
  moveTabToSpace,
  updateActive,
  updateEvery,
  type VaultSpaces,
} from './spaces'
import { openingBeside } from './alt-open'
import { retargetKeptAtom } from './dock-kept'
import { folderSurfacesAtom } from './plugins'
import { tabKey, type TabDescriptor } from './tab-descriptor'
import { activeRemoteAtom } from './vaults'

type WorkspaceChange = (ws: ShellWorkspace) => ShellWorkspace
type SpacesChange = (vs: VaultSpaces) => VaultSpaces

function storageKey(remote: string): string {
  return `holi.spaces.${remote}`
}

/** A vault's spaces as this machine stored them, else its one default space. */
function readSpaces(remote: string): VaultSpaces {
  let stored: VaultSpaces | null = null
  try {
    const raw = localStorage.getItem(storageKey(remote))
    const parsed: unknown = raw === null ? null : JSON.parse(raw)
    stored = decodeSpaces(parsed)
  } catch {
    // Storage off, or text that is not JSON: the vault starts on its default space.
  }
  return stored ?? defaultSpaces(crypto.randomUUID())
}

function writeSpaces(remote: string, vs: VaultSpaces): void {
  try {
    localStorage.setItem(storageKey(remote), JSON.stringify(encodeSpaces(vs)))
  } catch {
    // Storage off (a private window): the spaces and their tabs last the session only.
  }
}

/** Remote → its spaces, for each vault changed since launch. */
const changedSpacesAtom = atom<Record<string, VaultSpaces>>({})

/** Remote → what that vault started from, read from storage on first ask.
 *  One map per store, filled as vaults are asked for: a default space gets
 *  its id here, so it has to be the same one on every read until a change
 *  takes its place. */
const restoredSpacesAtom = atom(() => new Map<string, VaultSpaces>())

/** The spaces of the vault at `remote`, open or not: what a plugin watching
 *  its own vault's tabs reads, so a vault switch does not look like its tabs
 *  closing. The same object until that vault's spaces are changed. */
export const spacesOfAtom = atom((get) => {
  const changed = get(changedSpacesAtom)
  const restored = get(restoredSpacesAtom)
  return (remote: string): VaultSpaces => {
    const known = changed[remote] ?? restored.get(remote)
    if (known !== undefined) return known
    const read = readSpaces(remote)
    restored.set(remote, read)
    return read
  }
})

/** Change the spaces of the vault at `remote`. The one writer: it keeps each
 *  workspace's recency, and stores the vault's spaces on this machine. */
export const updateSpacesAtom = atom(
  null,
  (get, set, remote: string, change: SpacesChange): void => {
    const current = get(spacesOfAtom)(remote)
    const next = updateEvery(change(current), trackRecent)
    if (next === current) return
    set(changedSpacesAtom, (all) => ({ ...all, [remote]: next }))
    writeSpaces(remote, next)
  },
)

/** The open vault's spaces. Written with a change to them. */
export const vaultSpacesAtom = atom(
  (get): VaultSpaces => get(spacesOfAtom)(get(activeRemoteAtom) ?? ''),
  (get, set, change: SpacesChange): void =>
    set(updateSpacesAtom, get(activeRemoteAtom) ?? '', change),
)

/** The workspace in front: the open vault's active space's. Written with a
 *  value or an update, which goes to that space (`updateActive`). */
export const shellWorkspaceAtom = atom(
  (get): ShellWorkspace => activeSpace(get(vaultSpacesAtom)).ws,
  (_get, set, update: ShellWorkspace | WorkspaceChange): void =>
    set(vaultSpacesAtom, (vs) =>
      updateActive(vs, typeof update === 'function' ? update : () => update),
    ),
)

/** One change to the workspace of every space of the open vault: a rename or
 *  a delete reaches a document's tab in whichever spaces have it open. */
export const everyWorkspaceAtom = atom(null, (_get, set, change: WorkspaceChange): void =>
  set(vaultSpacesAtom, (vs) => updateEvery(vs, change)),
)

/** Files moved: their tabs follow in every space, and so does what the dock
 *  keeps of them. The one place a move reaches what names a file by its key. */
export const retargetTabsAtom = atom(
  null,
  (get, set, moves: readonly { from: string; to: string }[]): void => {
    const folders = get(folderSurfacesAtom)
    set(everyWorkspaceAtom, (ws) => retargetTabs(ws, moves, folders))
    set(retargetKeptAtom, retargetKey(moves, folders))
  },
)

/** Move a tab of the space in front to another space. Its view leaves this
 *  strip, so its editor is saved first, as on a close; a save that fails
 *  leaves the tab where it is. The move is from the space that was in front
 *  when it was asked for: another one coming forward during the save calls
 *  it off, as that space may hold the same key. */
export const moveTabToSpaceAtom = atom(null, (get, set, key: string, to: string): void => {
  const from = get(vaultSpacesAtom).active
  void saveBeforeClosing(() =>
    set(vaultSpacesAtom, (vs) => (vs.active === from ? moveTabToSpace(vs, key, to) : vs)),
  )
})

/** The open vault's spaces by id and name, and which is in front: what draws
 *  them without their tabs. The same object while none of that changed. */
export const spaceListAtom = selectAtom(
  vaultSpacesAtom,
  (vs): { active: string; spaces: { id: string; name: string }[] } => ({
    active: vs.active,
    spaces: vs.spaces.map(({ id, name }) => ({ id, name })),
  }),
  (a, b) =>
    a.active === b.active &&
    a.spaces.length === b.spaces.length &&
    a.spaces.every((s, i) => s.id === b.spaces[i]!.id && s.name === b.spaces[i]!.name),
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
