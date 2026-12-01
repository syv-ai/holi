/**
 * A vault's tabs as they are kept on this machine across restarts, as pure
 * functions over a `ShellWorkspace` (`shell-workspace.ts`): what is written,
 * and reading it back as outside input (docs/features/tabs-panes.md).
 *
 * Also the one way in from what an older Holi kept, a vault's tabs split into
 * named spaces (`workspaceFromSpaces`).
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

/**
 * Whether a tab still means something after a restart, which is what is
 * stored. A session's or a terminal's process is gone by then (its chat head
 * in the dock is what reopens it), and a blank is not worth keeping. Decided
 * per kind, so a new kind of tab has to say which it is.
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

/**
 * A vault's tabs as they are kept: the strip without the tabs a restart ends
 * (`isStored`), and the key of the view in front. Those tabs leave as closing
 * them would: a split left with one view is that view's tab, and the tab in
 * front hands over to its neighbour. A split's id is not stored;
 * `decodeWorkspace` numbers them again.
 */
export function encodeWorkspace(ws: ShellWorkspace): unknown {
  const kept = closeTabsWhere(ws, (key) => !isStored(key))
  return {
    active: focusedTab(kept),
    entries: kept.entries.map((e) =>
      isSplit(e) ? { views: e.views, shares: e.shares, focused: e.focused } : e,
    ),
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

/**
 * A vault's tabs back from what `encodeWorkspace` stored, checked as outside
 * input: null for anything that is not that shape, holds a tab that is not
 * stored or holds one twice, so the caller starts the vault on an empty strip.
 */
export function decodeWorkspace(raw: unknown): ShellWorkspace | null {
  if (!isRecord(raw)) return null
  const { active, entries } = raw
  if (!Array.isArray(entries)) return null
  let ws: ShellWorkspace | null = emptyWorkspace()
  for (const entry of entries) {
    ws = withStoredEntry(ws, entry)
    if (ws === null) return null
  }
  if (active === null) return { ...ws, active: null }
  if (typeof active !== 'string' || entryOf(ws, active) === null) return null
  return trackRecent(selectEntry(ws, active))
}

/**
 * One strip from what an older Holi kept of a vault: its tabs in named
 * spaces (`{ active, spaces: [{ id, name, active, entries }] }`), each space
 * stored as `encodeWorkspace` stores a strip. The space that was in front
 * gives the strip as it was; every other space's tabs follow at its end, a
 * split's members as tabs of their own and a tab already open not opened
 * twice, and the view in front stays in front. A space that does not read
 * is left out; null when none does, or `raw` is not that shape.
 */
export function workspaceFromSpaces(raw: unknown): ShellWorkspace | null {
  if (!isRecord(raw) || !Array.isArray(raw.spaces)) return null
  const spaces = raw.spaces.filter(isRecord)
  const first = spaces.find((s) => s.id === raw.active)
  const ordered = first === undefined ? spaces : [first, ...spaces.filter((s) => s !== first)]
  const strips = ordered.map(decodeWorkspace).filter((ws): ws is ShellWorkspace => ws !== null)
  const [front, ...rest] = strips
  if (front === undefined) return null
  const joined = rest
    .flatMap(allTabs)
    .reduce(
      (ws, key) => (entryOf(ws, key) === null ? dropOnStrip(ws, key, ws.entries.length) : ws),
      front,
    )
  const inFront = front.active ?? rest.map(focusedTab).find((key) => key !== null) ?? null
  return trackRecent(inFront === null ? joined : selectEntry(joined, inFront))
}
