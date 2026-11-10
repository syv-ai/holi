/**
 * A vault's spaces, as pure functions over a `VaultSpaces`: the vault's tabs
 * split into named spaces, one per piece of work, each with a strip of its
 * own (a `ShellWorkspace`, `shell-workspace.ts`), one of them in front. After
 * a desktop's workspaces: switching space swaps the whole strip, and nothing
 * in the space left behind closes.
 *
 * **A vault always has a space, and `active` names one of them.**
 *
 * **A session or a surface tab is open in one space at most.** A plugin tracks
 * such a tab by its id (a terminal, a browser page), so two of it would be two
 * views onto one running thing. `updateActive` holds the rule, so no opener
 * has to: asked to open one that another space holds, it goes to that space.
 * Documents, vault apps, the board and the other views are per space.
 *
 * Every function returns the same spaces when it changes nothing, as the
 * workspace's rules do, so a caller can tell a no-op.
 */
import {
  allTabs,
  closeTabsWhere,
  dropOnStrip,
  emptyWorkspace,
  entryOf,
  focusMember,
  focusedTab,
  insertIntoActive,
  isSplit,
  MAX_SPLIT,
  openTab,
  selectEntry,
  setShares,
  trackRecent,
  type ShellWorkspace,
} from './shell-workspace'
import { parseTabKey } from './tab-descriptor'

export interface Space {
  /** What the agent's sessions point at to say which space they sit in, so
   *  it never changes; the name is free to. */
  id: string
  name: string
  ws: ShellWorkspace
}

export interface VaultSpaces {
  /** The spaces, in the order the dock shows them; never empty. */
  spaces: Space[]
  /** The id of the space in front. */
  active: string
}

/** What a vault has before anyone made a space: one, named Main. */
export function defaultSpaces(id: string): VaultSpaces {
  return { spaces: [{ id, name: 'Main', ws: emptyWorkspace() }], active: id }
}

export function activeSpace(vs: VaultSpaces): Space {
  return vs.spaces.find((s) => s.id === vs.active)!
}

// ------------------------------------------------------------------ helpers

/** `vs` with each space's workspace as `change` gives it. */
function mapWorkspaces(vs: VaultSpaces, change: (space: Space) => ShellWorkspace): VaultSpaces {
  const spaces = vs.spaces.map((space) => {
    const ws = change(space)
    return ws === space.ws ? space : { ...space, ws }
  })
  return spaces.every((s, i) => s === vs.spaces[i]) ? vs : { ...vs, spaces }
}

function isNewKey(key: string): boolean {
  return parseTabKey(key)?.kind === 'new'
}

/**
 * Whether a tab still means something after a restart, which is what is
 * stored. A session's or a terminal's process is gone by then (its orb in the
 * dock is what reopens it), and a blank is not worth keeping. Decided per
 * kind, so a new kind of tab has to say which it is.
 */
function isStored(key: string): boolean {
  const tab = parseTabKey(key)
  if (tab === null) return false
  switch (tab.kind) {
    case 'doc':
    case 'vault-app':
    case 'board':
    case 'apps':
    case 'graph':
    case 'app':
    case 'settings':
      return true
    case 'new':
    case 'agents-home':
    case 'session':
    case 'surface':
      return false
  }
}

// ------------------------------------------------------------------ tabs

/**
 * The active space's workspace, changed. One exception keeps a session or a
 * surface tab from being open twice in a vault: when the change brings one
 * into this space while another space holds it, the change is given up and
 * that space comes forward instead, with the tab in front.
 */
export function updateActive(
  vs: VaultSpaces,
  change: (ws: ShellWorkspace) => ShellWorkspace,
): VaultSpaces {
  const here = activeSpace(vs)
  const next = change(here.ws)
  for (const key of allTabs(next)) {
    const kind = parseTabKey(key)?.kind
    if (kind !== 'session' && kind !== 'surface') continue
    if (entryOf(here.ws, key) !== null) continue
    const holder = vs.spaces.find((s) => s !== here && entryOf(s.ws, key) !== null)
    if (holder === undefined) continue
    const opened = mapWorkspaces(vs, (s) => (s === holder ? openTab(s.ws, key) : s.ws))
    return { ...opened, active: holder.id }
  }
  return mapWorkspaces(vs, (s) => (s === here ? next : s.ws))
}

/** One change on every space's workspace: a rename or a delete reaches a
 *  document's tab in whichever spaces have it open. */
export function updateEvery(
  vs: VaultSpaces,
  change: (ws: ShellWorkspace) => ShellWorkspace,
): VaultSpaces {
  return mapWorkspaces(vs, (s) => change(s.ws))
}

/**
 * A tab, or a split's member, out of the active space and into the space
 * `to`, in front there. It leaves without being offered to Reopen closed tab,
 * which would open it a second time. The active space stays in front: sending
 * a tab away is not following it. A New tab is not worth moving.
 */
export function moveTabToSpace(vs: VaultSpaces, key: string, to: string): VaultSpaces {
  const from = activeSpace(vs)
  const target = vs.spaces.find((s) => s.id === to)
  if (target === undefined || target === from) return vs
  if (isNewKey(key) || entryOf(from.ws, key) === null) return vs
  return mapWorkspaces(vs, (s) => {
    if (s === from) return closeTabsWhere(s.ws, (open) => open === key)
    return s === target ? openTab(s.ws, key) : s.ws
  })
}

/** Every view open in the vault, space by space, each once. */
export function vaultTabs(vs: VaultSpaces): string[] {
  return [...new Set(vs.spaces.flatMap((s) => allTabs(s.ws)))]
}

// ------------------------------------------------------------------ spaces

/** A new, empty space after the active one, in front. */
export function addSpace(vs: VaultSpaces, id: string, name: string): VaultSpaces {
  const at = vs.spaces.findIndex((s) => s.id === vs.active) + 1
  const space: Space = { id, name, ws: emptyWorkspace() }
  return { spaces: [...vs.spaces.slice(0, at), space, ...vs.spaces.slice(at)], active: id }
}

/** A space's name, trimmed. An empty one is not a name. */
export function renameSpace(vs: VaultSpaces, id: string, name: string): VaultSpaces {
  const next = name.trim()
  const space = vs.spaces.find((s) => s.id === id)
  if (next === '' || space === undefined || space.name === next) return vs
  return { ...vs, spaces: vs.spaces.map((s) => (s === space ? { ...s, name: next } : s)) }
}

/**
 * Remove a space, but not the last one. Its tabs are not closed with it: they
 * go to the end of the space before it (else the one after it), a split's
 * members as tabs of their own, New tabs left behind, and a tab that space
 * has open already is not opened twice. That space keeps the tab it had in
 * front; with nothing open it shows the tab that was in front here. It comes
 * forward when the removed space was the active one.
 */
export function removeSpace(vs: VaultSpaces, id: string): VaultSpaces {
  const at = vs.spaces.findIndex((s) => s.id === id)
  if (at === -1 || vs.spaces.length === 1) return vs
  const gone = vs.spaces[at]!
  const heir = vs.spaces[at > 0 ? at - 1 : 1]!
  const moved = allTabs(gone.ws).filter((key) => !isNewKey(key) && entryOf(heir.ws, key) === null)
  const joined = moved.reduce((ws, key) => dropOnStrip(ws, key, ws.entries.length), heir.ws)
  const front = heir.ws.active ?? focusedTab(gone.ws)
  const ws = front === null ? joined : selectEntry(joined, front)
  const { spaces } = mapWorkspaces(vs, (s) => (s === heir ? ws : s.ws))
  return {
    spaces: spaces.filter((s) => s !== gone),
    active: vs.active === id ? heir.id : vs.active,
  }
}

/** Bring a space forward. */
export function selectSpace(vs: VaultSpaces, id: string): VaultSpaces {
  if (vs.active === id || !vs.spaces.some((s) => s.id === id)) return vs
  return { ...vs, active: id }
}

/** The space `step` places from the active one, wrapping. */
export function stepSpace(vs: VaultSpaces, step: number): VaultSpaces {
  const n = vs.spaces.length
  const at = vs.spaces.findIndex((s) => s.id === vs.active)
  return selectSpace(vs, vs.spaces[(((at + step) % n) + n) % n]!.id)
}

// ------------------------------------------------------------------ storage

/**
 * A vault's spaces as they are kept on this machine across restarts: each
 * space's id, name, its strip without the tabs a restart ends (`isStored`),
 * and the key of the view in front. Those tabs leave as closing them would:
 * a split left with one view is that view's tab, and the tab in front hands
 * over to its neighbour. A split's id is not stored; `decodeSpaces` numbers
 * them again.
 */
export function encodeSpaces(vs: VaultSpaces): unknown {
  return {
    active: vs.active,
    spaces: vs.spaces.map(({ id, name, ws }) => {
      const kept = closeTabsWhere(ws, (key) => !isStored(key))
      return {
        id,
        name,
        active: focusedTab(kept),
        entries: kept.entries.map((e) =>
          isSplit(e) ? { views: e.views, shares: e.shares, focused: e.focused } : e,
        ),
      }
    }),
  }
}

function isRecord(raw: unknown): raw is Record<string, unknown> {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw)
}

/** Whether `raw` is a key that is stored and that `ws` does not hold yet: a
 *  view is open once in a workspace, also in one read from storage. */
function isFresh(ws: ShellWorkspace, raw: unknown): raw is string {
  return typeof raw === 'string' && isStored(raw) && entryOf(ws, raw) === null
}

/** `ws` with one stored entry at the end of its strip and in front, opened
 *  through the workspace's own rules so a split gets its id from them; null
 *  when the entry is malformed. */
function withStoredEntry(ws: ShellWorkspace, raw: unknown): ShellWorkspace | null {
  if (!isRecord(raw)) return isFresh(ws, raw) ? openTab(ws, raw) : null
  const { views, shares, focused } = raw
  if (!Array.isArray(views) || views.length < 2 || views.length > MAX_SPLIT) return null
  if (!views.every((v): v is string => isFresh(ws, v))) return null
  if (new Set(views).size !== views.length) return null
  if (!Array.isArray(shares) || shares.length !== views.length) return null
  if (!shares.every((n): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0)) {
    return null
  }
  if (typeof focused !== 'string' || !views.includes(focused)) return null
  // Each opens in front of the one before, so the first is a tab at the
  // strip's end and the rest join it as its split.
  const split = views.reduce(
    (next, key, i) => (i === 0 ? openTab(next, key) : insertIntoActive(next, key, i)),
    ws,
  )
  const id = split.active!
  return focusMember(setShares(split, id, shares), id, focused)
}

function decodeSpace(raw: unknown): Space | null {
  if (!isRecord(raw)) return null
  const { id, name, active, entries } = raw
  if (typeof id !== 'string' || typeof name !== 'string' || !Array.isArray(entries)) return null
  let ws: ShellWorkspace | null = emptyWorkspace()
  for (const entry of entries) {
    ws = withStoredEntry(ws, entry)
    if (ws === null) return null
  }
  if (active === null) return { id, name, ws: { ...ws, active: null } }
  if (typeof active !== 'string' || entryOf(ws, active) === null) return null
  return { id, name, ws: trackRecent(selectEntry(ws, active)) }
}

/**
 * A vault's spaces back from what `encodeSpaces` stored, checked as outside
 * input: null for anything that is not that shape, holds a tab that is not
 * stored or holds one twice, or has no spaces, so the caller starts the vault
 * on its default space. An `active` that names no space is the first one.
 */
export function decodeSpaces(raw: unknown): VaultSpaces | null {
  if (!isRecord(raw) || !Array.isArray(raw.spaces) || raw.spaces.length === 0) return null
  const spaces: Space[] = []
  for (const stored of raw.spaces) {
    const space = decodeSpace(stored)
    if (space === null || spaces.some((s) => s.id === space.id)) return null
    spaces.push(space)
  }
  const active = spaces.find((s) => s.id === raw.active) ?? spaces[0]!
  return { spaces, active: active.id }
}
