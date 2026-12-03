/**
 * The fresh shell's tabs and split views (docs/features/tabs-panes.md), as
 * pure functions over a `ShellWorkspace`, after Arc's: **one strip** of
 * entries, one of them active. An entry is either a single view (a tab key,
 * `state/tab-descriptor.ts`) or a **split**: one strip entry holding two to
 * four views side by side, one of them focused. Selecting a split shows its
 * members side by side; selecting any other entry shows that view alone, the
 * split staying in the strip as its own entry.
 *
 * **A view is open once**, as an entry or as one member of one split: every
 * opener selects it where it is, and putting a view into a split takes it
 * out of its old place. Two editors on one document would race two
 * autosaves.
 *
 * Every function returns the same workspace when it changes nothing, so a
 * caller (a drop target asking whether to take a drop) can tell a no-op.
 */
import { parseTabKey, tabForPath, tabKey } from './tab-descriptor'

/**
 * A directory that is one document, as the tabs need it: the surface its
 * tabs are, by path, and the entry file whose move or delete says where the
 * directory went (`PathClaim.folder`).
 */
export interface FolderSurface {
  surface: string
  entry: string
  match(path: string): boolean
}

/**
 * A directory that is one document, as the tabs need it: the surface its
 * tabs are, by path, and the entry file whose move or delete says where the
 * directory went (`PathClaim.folder`).
 */
export interface FolderSurface {
  surface: string
  entry: string
  match(path: string): boolean
}

/** Up to four views in a split: a session beside a document beside the
 *  board beside an app, each still wide enough to use on a laptop. */
export const MAX_SPLIT = 4

/** A split view: one strip entry, its members side by side. */
export interface ShellSplit {
  /** `holi:split:<n>`: a `holi:` key no tab kind parses, so it never meets
   *  a tab key (`tabKey` only writes kinds it knows). */
  id: string
  /** Its members' tab keys, left to right; two to four. */
  views: string[]
  /** Each member's share of the width, 0 to 1, summing to 1. */
  shares: number[]
  /** The focused member's key: where "open" lands, what ⌘W closes. */
  focused: string
}

/** A strip entry: one view by its tab key, or a split. */
export type ShellEntry = string | ShellSplit

/** What Reopen closed tab brings back: a tab, or a split as a split. */
type ClosedEntry = string | { views: string[]; shares: number[] }

export interface ShellWorkspace {
  /** The strip, in order. */
  entries: ShellEntry[]
  /** The active entry's id (`entryId`), or null with nothing open. */
  active: string | null
  /** Closed entries, last closed last, for Reopen closed tab. */
  closed: ClosedEntry[]
  /** The last number handed out, to New tabs and to splits. */
  seq: number
  /** Sticky view keys: entries holding any of them lead the strip. */
  sticky: string[]
  /** Entry ids, the active one first and then each by when it was last
   *  active; only open entries. Kept by `trackRecent`, never by hand. */
  recent: string[]
}

export function emptyWorkspace(): ShellWorkspace {
  return { entries: [], active: null, closed: [], seq: 0, recent: [], sticky: [] }
}

// ------------------------------------------------------------------ reading

export function isSplit(entry: ShellEntry | null | undefined): entry is ShellSplit {
  return typeof entry === 'object' && entry !== null
}

/** An entry's id: a single view's key, a split's own id. */
export function entryId(entry: ShellEntry): string {
  return isSplit(entry) ? entry.id : entry
}

/** The views an entry holds. */
export function entryViews(entry: ShellEntry): string[] {
  return isSplit(entry) ? entry.views : [entry]
}

export function activeEntry(ws: ShellWorkspace): ShellEntry | null {
  if (ws.active === null) return null
  return ws.entries.find((e) => entryId(e) === ws.active) ?? null
}

/** The active entry when it is a split, else null. */
export function activeSplit(ws: ShellWorkspace): ShellSplit | null {
  const entry = activeEntry(ws)
  return isSplit(entry) ? entry : null
}

/** The view in front: the active single entry, or the active split's
 *  focused member. What the sidebar marks and the keys act on. */
export function focusedTab(ws: ShellWorkspace): string | null {
  const entry = activeEntry(ws)
  if (entry === null) return null
  return isSplit(entry) ? entry.focused : entry
}

/** The entry holding `key`, as itself or as a member, or null. */
export function entryOf(ws: ShellWorkspace, key: string): ShellEntry | null {
  return ws.entries.find((e) => entryViews(e).includes(key)) ?? null
}

/** Whether a dragged identity is still represented: either a view key or
 *  the id of the strip entry that owns it. */
export function tabIsOpen(ws: ShellWorkspace, key: string): boolean {
  return entryIds(ws).includes(key) || entryOf(ws, key) !== null
}

/** Every open view, entry by entry. */
export function allTabs(ws: ShellWorkspace): string[] {
  return ws.entries.flatMap(entryViews)
}

/** The strip's entry ids, in order. */
export function entryIds(ws: ShellWorkspace): string[] {
  return ws.entries.map(entryId)
}

/** The strip's entry ids, most recently active first (the tab switcher's
 *  order); any never active yet follow in strip order. */
export function entriesByRecency(ws: ShellWorkspace): string[] {
  const ids = entryIds(ws)
  return [
    ...ws.recent.filter((id) => ids.includes(id)),
    ...ids.filter((id) => !ws.recent.includes(id)),
  ]
}

/**
 * `ws` with `recent` brought up to date: the active entry to the front, and
 * entries no longer open dropped. The one place recency is kept: every write
 * of the workspace passes through it (`shellWorkspaceAtom`), so whatever
 * changed the active entry is recorded. The same workspace when nothing
 * changed.
 */
export function trackRecent(ws: ShellWorkspace): ShellWorkspace {
  const open = new Set(entryIds(ws))
  const recent = [
    ...(ws.active === null || !open.has(ws.active) ? [] : [ws.active]),
    ...ws.recent.filter((id) => id !== ws.active && open.has(id)),
  ]
  const same = recent.length === ws.recent.length && recent.every((id, i) => id === ws.recent[i])
  return same ? ws : { ...ws, recent }
}

function isNewKey(key: string | null): boolean {
  return key !== null && parseTabKey(key)?.kind === 'new'
}

// ------------------------------------------------------------------ helpers

function indexOfEntry(ws: ShellWorkspace, id: string): number {
  return ws.entries.findIndex((e) => entryId(e) === id)
}

function evenShares(n: number): number[] {
  return Array.from({ length: n }, () => 1 / n)
}

function normalise(shares: number[]): number[] {
  const sum = shares.reduce((a, b) => a + b, 0)
  return sum > 0 ? shares.map((s) => s / sum) : evenShares(shares.length)
}

function nextSplitId(ws: ShellWorkspace): { id: string; seq: number } {
  const seq = ws.seq + 1
  return { id: `holi:split:${seq}`, seq }
}

function replaceEntryAt(ws: ShellWorkspace, at: number, entry: ShellEntry): ShellEntry[] {
  return ws.entries.map((e, i) => (i === at ? entry : e))
}

/** A split without `key`: its share goes to the neighbour before it (else
 *  after), its focus to the member after it (else before). A split left
 *  with one view is that view's tab. */
function splitWithout(split: ShellSplit, key: string): ShellEntry {
  const at = split.views.indexOf(key)
  if (at === -1) return split
  const views = split.views.filter((v) => v !== key)
  if (views.length === 1) return views[0]!
  const shares = split.shares.filter((_, i) => i !== at)
  const heir = at > 0 ? at - 1 : 0
  shares[heir] = (shares[heir] ?? 0) + (split.shares[at] ?? 0)
  const focused = split.focused === key ? views[Math.min(at, views.length - 1)]! : split.focused
  return { ...split, views, shares: normalise(shares), focused }
}

/**
 * The workspace with `key` taken out of wherever it is (its own entry, or a
 * split's member), with nothing pushed to Reopen. A split left with one view
 * becomes that view's tab, in place; the active entry follows.
 */
function detach(ws: ShellWorkspace, key: string): ShellWorkspace {
  const at = ws.entries.findIndex((e) => entryViews(e).includes(key))
  if (at === -1) return ws
  const entry = ws.entries[at]!
  if (!isSplit(entry)) {
    const entries = ws.entries.filter((_, i) => i !== at)
    const heir = entries[Math.min(at, entries.length - 1)]
    const active = ws.active === key ? (heir === undefined ? null : entryId(heir)) : ws.active
    return { ...ws, entries, active }
  }
  const left = splitWithout(entry, key)
  const entries = replaceEntryAt(ws, at, left)
  const active = ws.active === entry.id ? entryId(left) : ws.active
  return { ...ws, entries, active }
}

/** Insert `entry` at strip `index` (clamped), making it active unless
 *  `select` is false. */
function insertEntry(
  ws: ShellWorkspace,
  entry: ShellEntry,
  index: number,
  select = true,
): ShellWorkspace {
  const at = Math.max(0, Math.min(index, ws.entries.length))
  const entries = [...ws.entries.slice(0, at), entry, ...ws.entries.slice(at)]
  const inserted = { ...ws, entries, active: select ? entryId(entry) : ws.active }
  return orderSticky(inserted)
}

/** Where a new entry goes: after the active one, else at the end. */
function afterActive(ws: ShellWorkspace): number {
  const at = ws.active === null ? -1 : indexOfEntry(ws, ws.active)
  return at === -1 ? ws.entries.length : at + 1
}

/**
 * The split `splitId` with its member `member` replaced by `key`, focused
 * and active. The view replaced keeps a tab of its own right after the
 * split, so nothing is lost, unless `drop` says it is a blank to give up (a
 * New tab). `key` must not be open anywhere (detach it first).
 */
function replaceIn(
  ws: ShellWorkspace,
  splitId: string,
  member: string,
  key: string,
  drop: (key: string) => boolean = isNewKey,
): ShellWorkspace {
  const at = indexOfEntry(ws, splitId)
  const split = ws.entries[at]
  if (!isSplit(split) || !split.views.includes(member)) return ws
  const views = split.views.map((v) => (v === member ? key : v))
  const next: ShellSplit = { ...split, views, focused: key }
  const out: ShellWorkspace = {
    ...ws,
    entries: replaceEntryAt(ws, at, next),
    active: split.id,
  }
  return drop(member) && !ws.sticky.includes(member)
    ? orderSticky(out)
    : insertEntry(out, member, at + 1, false)
}

/**
 * `key` (not open anywhere) beside the active entry: with a single tab, the
 * two make a split in the tab's place; on a split with room it joins on
 * `side` of `beside` (of the whole split without it); on a full split it
 * takes the place of `beside` (else the focused member), which gets a tab of
 * its own. Focused either way. With nothing open it is a tab.
 */
function addToActive(
  ws: ShellWorkspace,
  key: string,
  side: 'left' | 'right',
  beside?: string,
): ShellWorkspace {
  const entry = activeEntry(ws)
  if (entry === null) return insertEntry(ws, key, ws.entries.length)
  if (isSplit(entry) && entry.views.length >= MAX_SPLIT) {
    return replaceIn(ws, entry.id, beside ?? entry.focused, key)
  }
  const views = entryViews(entry)
  const anchor = beside === undefined ? -1 : views.indexOf(beside)
  const index =
    anchor === -1 ? (side === 'left' ? 0 : views.length) : anchor + (side === 'left' ? 0 : 1)
  return insertMember(ws, key, index)
}

/**
 * `key` (not open anywhere) into the active entry at member `index` (0 to
 * its count), focused: a single tab and it make a split in the tab's place,
 * a split with room takes it there. The newcomer takes an even share of the
 * width, `1 / (count + 1)`, and the others keep their proportions, which is
 * the gap the drag preview opens (`split-view.tsx`). The caller checks for
 * room.
 */
function insertMember(ws: ShellWorkspace, key: string, index: number): ShellWorkspace {
  const entry = activeEntry(ws)
  if (entry === null) return insertEntry(ws, key, ws.entries.length)
  const at = indexOfEntry(ws, entryId(entry))
  const before = entryViews(entry)
  const where = Math.max(0, Math.min(index, before.length))
  const views = [...before]
  views.splice(where, 0, key)
  const n = views.length
  const shares = (isSplit(entry) ? entry.shares : [1]).map((s) => (s * (n - 1)) / n)
  shares.splice(where, 0, 1 / n)
  if (!isSplit(entry)) {
    const { id, seq } = nextSplitId(ws)
    const split: ShellSplit = {
      id,
      views,
      shares: normalise(shares),
      focused: key,
    }
    return orderSticky({ ...ws, seq, entries: replaceEntryAt(ws, at, split), active: id })
  }
  const split: ShellSplit = {
    ...entry,
    views,
    shares: normalise(shares),
    focused: key,
  }
  return orderSticky({ ...ws, entries: replaceEntryAt(ws, at, split), active: entry.id })
}

/** Whether `key` names a view (a tab key), not a split's id or junk: what a
 *  drop takes, whether it is open already or comes from the sidebar. */
export function isViewKey(key: string): boolean {
  return parseTabKey(key) !== null
}

// ------------------------------------------------------------------ opening

/**
 * Open a view, or select it where it is (its tab, or its split with it
 * focused). Not open yet:
 *
 * - from a blank (`replaces`, a New tab by default) it takes that blank's
 *   place, as in a browser, the blank a tab or a split's focused member;
 * - else it is a new tab after the active entry. A split is never changed
 *   by a plain open: a click in the sidebar while one is up must not swap
 *   out half of it. Joining one is its own gesture (`openInSplit`, a drop).
 */
/** Pair an open document with a session in a dedicated left/right split.
 *  The document's strip position anchors the pair; removing either key from
 *  its former entry preserves that entry's remaining views and metadata. */
export function pairDocumentSession(
  ws: ShellWorkspace,
  documentKey: string,
  sessionKey: string,
): ShellWorkspace {
  const sourceAt = ws.entries.findIndex((entry) => entryViews(entry).includes(documentKey))
  if (sourceAt === -1) return ws

  const sessionAt = ws.entries.findIndex((entry) => entryViews(entry).includes(sessionKey))
  const insertionAt = sourceAt - (sessionAt !== -1 && sessionAt < sourceAt ? 1 : 0)
  const detachedDocument = detach(ws, documentKey)
  const detachedSession = detach(detachedDocument, sessionKey)
  const next = nextSplitId(detachedSession)
  const split: ShellSplit = {
    id: next.id,
    views: [documentKey, sessionKey],
    shares: evenShares(2),
    focused: sessionKey,
  }
  return insertEntry({ ...detachedSession, seq: next.seq }, split, insertionAt)
}

export function openTab(
  ws: ShellWorkspace,
  key: string,
  replaces: (active: string) => boolean = isNewKey,
): ShellWorkspace {
  const holder = entryOf(ws, key)
  if (holder !== null) {
    return isSplit(holder) ? focusMember(ws, holder.id, key) : selectEntry(ws, key)
  }
  const split = activeSplit(ws)
  if (split !== null && !ws.sticky.includes(split.focused) && replaces(split.focused)) {
    return replaceIn(ws, split.id, split.focused, key, replaces)
  }
  const active = activeEntry(ws)
  if (typeof active === 'string' && !ws.sticky.includes(active) && replaces(active)) {
    const at = indexOfEntry(ws, active)
    return { ...ws, entries: replaceEntryAt(ws, at, key), active: key }
  }
  return insertEntry(ws, key, afterActive(ws))
}

/** A New tab of its own at the strip's end, selected (⌘T, +). */
export function openNewTab(ws: ShellWorkspace): ShellWorkspace {
  const seq = ws.seq + 1
  const key = tabKey({ kind: 'new', n: seq })
  return insertEntry({ ...ws, seq }, key, ws.entries.length)
}

/** Select an entry by its id. A member's key selects its split, focused
 *  on it. */
export function selectEntry(ws: ShellWorkspace, id: string): ShellWorkspace {
  if (indexOfEntry(ws, id) === -1) {
    const holder = entryOf(ws, id)
    return isSplit(holder) ? focusMember(ws, holder.id, id) : ws
  }
  return ws.active === id ? ws : { ...ws, active: id }
}

/** Select a split with `key` its focused member, as a click in it does. */
export function focusMember(ws: ShellWorkspace, splitId: string, key: string): ShellWorkspace {
  const at = indexOfEntry(ws, splitId)
  const split = ws.entries[at]
  if (!isSplit(split) || !split.views.includes(key)) return ws
  if (ws.active === splitId && split.focused === key) return ws
  return {
    ...ws,
    entries: replaceEntryAt(ws, at, { ...split, focused: key }),
    active: splitId,
  }
}

/** The active split's member `step` places from the focused one, wrapping.
 *  Nothing without an active split. */
export function stepMember(ws: ShellWorkspace, step: number): ShellWorkspace {
  const split = activeSplit(ws)
  if (split === null) return ws
  const n = split.views.length
  const at = split.views.indexOf(split.focused)
  return focusMember(ws, split.id, split.views[(((at + step) % n) + n) % n]!)
}

// ------------------------------------------------------------------ closing

/**
 * Close a view wherever it is. Its own tab goes, the active one handing over
 * to the entry after it, else before; a split's member goes from its split,
 * and a split left with one view turns back into that view's tab.
 */
export function closeTab(ws: ShellWorkspace, key: string, explicit = false): ShellWorkspace {
  if (entryOf(ws, key) === null || (ws.sticky.includes(key) && !explicit)) return ws
  return orderSticky({
    ...detach(ws, key),
    sticky: ws.sticky.filter((item) => item !== key),
    closed: [...ws.closed, key],
  })
}

/** Whether an entry (or individual member) is sticky. A split is sticky
 *  when any of its views is sticky. */
export function isSticky(ws: ShellWorkspace, key: string): boolean {
  const entry = ws.entries.find((e) => entryId(e) === key)
  return entry === undefined
    ? ws.sticky.includes(key) && entryOf(ws, key) !== null
    : entryViews(entry).some((view) => ws.sticky.includes(view))
}

/** Set one view, or every member when `key` is a split's id. Newly sticky
 *  entries join the end of the sticky group; unstuck entries lead normals. */
export function setSticky(ws: ShellWorkspace, key: string, sticky: boolean): ShellWorkspace {
  const entry = ws.entries.find((e) => entryId(e) === key) ?? entryOf(ws, key)
  if (entry === null) return ws
  const members = entryId(entry) === key ? entryViews(entry) : [key]
  if (members.every((member) => ws.sticky.includes(member) === sticky)) return ws
  const remaining = ws.sticky.filter((member) => !members.includes(member))
  const next = { ...ws, sticky: sticky ? [...remaining, ...members] : remaining }
  // Reposition only when the entry changes groups; editing a member of an
  // already sticky split must not disturb its drag order.
  if (isSticky(ws, entryId(entry)) !== isSticky(next, entryId(entry))) {
    next.entries = ws.entries.filter((e) => e !== entry)
    const boundary = next.entries.filter((e) => isSticky(next, entryId(e))).length
    next.entries.splice(boundary, 0, entry)
  }
  return orderSticky(next)
}

/** Stable partition, never a ranking by metadata order: drag order wins
 *  within each group. Call after a completed layout change, not detach,
 *  whose removed view may be on its way into another entry. */
function orderSticky(ws: ShellWorkspace): ShellWorkspace {
  const open = new Set(allTabs(ws))
  const sticky = ws.sticky.filter((key) => open.has(key))
  const marked = (entry: ShellEntry) => entryViews(entry).some((key) => sticky.includes(key))
  const entries = [...ws.entries.filter(marked), ...ws.entries.filter((e) => !marked(e))]
  const sameOrder = entries.every((entry, index) => entry === ws.entries[index])
  return sameOrder && sticky.length === ws.sticky.length
    ? ws
    : { ...ws, sticky, entries: sameOrder ? ws.entries : entries }
}

function closedOf(entry: ShellEntry): ClosedEntry {
  return isSplit(entry) ? { views: [...entry.views], shares: [...entry.shares] } : entry
}

/** Close a whole entry: a tab, or a split with every member (reopened as
 *  the split it was). */
export function closeEntry(ws: ShellWorkspace, id: string, explicit = false): ShellWorkspace {
  const at = indexOfEntry(ws, id)
  if (at === -1) return closeTab(ws, id, explicit)
  const entry = ws.entries[at]!
  if (!explicit && entryViews(entry).some((key) => ws.sticky.includes(key))) return ws
  const entries = ws.entries.filter((_, i) => i !== at)
  const heir = entries[Math.min(at, entries.length - 1)]
  const active = ws.active === id ? (heir === undefined ? null : entryId(heir)) : ws.active
  return {
    ...ws,
    entries,
    active,
    sticky: ws.sticky.filter((key) => !entryViews(entry).includes(key)),
    closed: [...ws.closed, closedOf(ws.entries[at]!)],
  }
}

function closeWhere(
  ws: ShellWorkspace,
  keep: (index: number) => boolean,
  active: string | null,
): ShellWorkspace {
  const gone = ws.entries.filter(
    (entry, i) => !keep(i) && !entryViews(entry).some((key) => ws.sticky.includes(key)),
  )
  if (gone.length === 0) {
    const selected = active ?? ws.active
    return selected === ws.active ? ws : { ...ws, active: selected }
  }
  const entries = ws.entries.filter(
    (entry, i) => keep(i) || entryViews(entry).some((key) => ws.sticky.includes(key)),
  )
  const ids = entries.map(entryId)
  return {
    ...ws,
    entries,
    active:
      active !== null && ids.includes(active)
        ? active
        : ws.active !== null && ids.includes(ws.active)
          ? ws.active
          : (ids[0] ?? null),
    closed: [...ws.closed, ...gone.map(closedOf)],
  }
}

/** Close every entry but `id`, which comes forward. */
export function closeOtherTabs(ws: ShellWorkspace, id: string): ShellWorkspace {
  const at = indexOfEntry(ws, id)
  if (at === -1) return ws
  return closeWhere(ws, (i) => i === at, id)
}

/** Close the entries after `id`; `id` comes forward when the active one
 *  went with them. */
export function closeTabsToRight(ws: ShellWorkspace, id: string): ShellWorkspace {
  const at = indexOfEntry(ws, id)
  if (at === -1) return ws
  const kept = ws.active !== null && indexOfEntry(ws, ws.active) <= at
  return closeWhere(ws, (i) => i <= at, kept ? ws.active : id)
}

/** Close every entry. */
export function closeAllTabs(ws: ShellWorkspace): ShellWorkspace {
  return closeWhere(ws, () => false, null)
}

/**
 * The last closed entry, open again after the active one: a tab as a tab, a
 * split as a split of those of its views not open elsewhere by now (a tab
 * when only one is left). Closed New tabs are not worth it.
 */
export function reopenClosed(ws: ShellWorkspace): ShellWorkspace {
  const closed = [...ws.closed]
  for (;;) {
    const entry = closed.pop()
    if (entry === undefined) {
      return ws.closed.length === 0 ? ws : { ...ws, closed }
    }
    const base = { ...ws, closed }
    if (typeof entry === 'string') {
      if (isNewKey(entry) || entryOf(ws, entry) !== null) continue
      return insertEntry(base, entry, afterActive(base))
    }
    const keep = entry.views
      .map((v, i) => ({ v, share: entry.shares[i] ?? 0 }))
      .filter(({ v }) => !isNewKey(v) && entryOf(ws, v) === null)
    if (keep.length === 0) continue
    if (keep.length === 1) {
      return insertEntry(base, keep[0]!.v, afterActive(base))
    }
    const { id, seq } = nextSplitId(base)
    const split: ShellSplit = {
      id,
      views: keep.map(({ v }) => v),
      shares: normalise(keep.map(({ share }) => share)),
      focused: keep[0]!.v,
    }
    return insertEntry({ ...base, seq }, split, afterActive(base))
  }
}

// ------------------------------------------------------------------ splits

/**
 * Split view (⌘\): the active tab and a New tab on its right, focused, one
 * split in the tab's place. On a split with room, a New tab joins it at the
 * end. At `MAX_SPLIT`, or with nothing open, nothing happens.
 */
export function splitActive(ws: ShellWorkspace): ShellWorkspace {
  const entry = activeEntry(ws)
  if (entry === null) return ws
  if (isSplit(entry) && entry.views.length >= MAX_SPLIT) return ws
  const seq = ws.seq + 1
  return addToActive({ ...ws, seq }, tabKey({ kind: 'new', n: seq }), 'right')
}

/**
 * Open in split view (a tab's menu, `openTabAtom`'s `beside`): `key` beside
 * the active entry, taken out of wherever it was (its own tab goes). On the
 * active tab itself it is ⌘\ (that tab and a New tab); a view not open yet
 * joins the same way.
 */
export function openInSplit(ws: ShellWorkspace, key: string, preserve?: string): ShellWorkspace {
  const entry = activeEntry(ws)
  if (entry === null) return insertEntry(ws, key, ws.entries.length)
  if (entryViews(entry).includes(key)) {
    return isSplit(entry) ? focusMember(ws, entry.id, key) : splitActive(ws)
  }
  // A board opens tasks beside itself. If the split is full, replace another
  // member rather than the board that initiated the open.
  if (
    preserve !== undefined &&
    isSplit(entry) &&
    entry.views.includes(preserve) &&
    entry.views.length >= MAX_SPLIT
  ) {
    const replace = entry.views.find((view) => view !== preserve)
    if (replace !== undefined) return replaceIn(detach(ws, key), entry.id, replace, key)
  }
  // `key` is not in the active entry, so taking it out leaves that alone.
  return addToActive(detach(ws, key), key, 'right')
}

/** Separate a split: every member back to a tab of its own, in place, the
 *  focused one active. */
export function separate(ws: ShellWorkspace, splitId: string): ShellWorkspace {
  const at = indexOfEntry(ws, splitId)
  const split = ws.entries[at]
  if (!isSplit(split)) return ws
  const entries = [...ws.entries.slice(0, at), ...split.views, ...ws.entries.slice(at + 1)]
  const active = ws.active === splitId ? split.focused : ws.active
  return orderSticky({ ...ws, entries, active })
}

/**
 * Move out of split: a member becomes a tab of its own, right after the
 * split or at strip `index` (its header dragged to the strip), and comes
 * forward. A 2-split it leaves turns back into a tab.
 */
export function moveOut(ws: ShellWorkspace, key: string, index?: number): ShellWorkspace {
  const holder = entryOf(ws, key)
  if (!isSplit(holder)) return ws
  const at = indexOfEntry(ws, holder.id)
  return insertEntry(detach(ws, key), key, index ?? at + 1)
}

/** Replace with…: the member's place goes to a New tab, focused; the view
 *  it held keeps a tab of its own. */
export function replaceWithNew(ws: ShellWorkspace, member: string): ShellWorkspace {
  const holder = entryOf(ws, member)
  if (!isSplit(holder) || isNewKey(member)) return ws
  const seq = ws.seq + 1
  const blank = tabKey({ kind: 'new', n: seq })
  return replaceIn({ ...ws, seq }, holder.id, member, blank)
}

/** Move an entry to strip position `index` (0 to the count: before the
 *  entry there now).
 * @public exported for its test
 */
export function moveEntry(ws: ShellWorkspace, id: string, index: number): ShellWorkspace {
  const from = indexOfEntry(ws, id)
  if (from === -1) return ws
  const to = Math.max(0, Math.min(from < index ? index - 1 : index, ws.entries.length - 1))
  if (to === from) return ws
  const entries = ws.entries.filter((_, i) => i !== from)
  entries.splice(to, 0, ws.entries[from]!)
  const ordered = orderSticky({ ...ws, entries })
  return ordered.entries.every((entry, i) => entry === ws.entries[i]) ? ws : ordered
}

/**
 * A drop on the strip at `index`: an entry dragged along the strip moves
 * there; a split member's header dragged to the strip leaves its split for a
 * tab of its own there; a view not open yet (dragged from the sidebar) opens
 * as a tab there, selected.
 */
export function dropOnStrip(ws: ShellWorkspace, dragged: string, index: number): ShellWorkspace {
  if (indexOfEntry(ws, dragged) !== -1) return moveEntry(ws, dragged, index)
  if (entryOf(ws, dragged) === null) {
    return isViewKey(dragged) ? insertEntry(ws, dragged, index) : ws
  }
  return moveOut(ws, dragged, index)
}

/** Combine the dragged view (or whole split entry) with an explicit strip
 *  target. Unlike dropTab, this does not depend on which entry is active. */
export function combineOnStrip(
  ws: ShellWorkspace,
  dragged: string,
  targetId: string,
): ShellWorkspace {
  const targetIndex = indexOfEntry(ws, targetId)
  if (targetIndex === -1) return ws
  const sourceIndex = indexOfEntry(ws, dragged)
  const sourceEntry = sourceIndex !== -1 ? ws.entries[sourceIndex]! : entryOf(ws, dragged)
  const targetEntry = ws.entries[targetIndex]!
  if (
    (sourceEntry === null && !isViewKey(dragged)) ||
    (sourceEntry !== null && entryId(sourceEntry) === entryId(targetEntry))
  ) {
    return ws
  }

  const sourceViews =
    sourceEntry !== null && isSplit(sourceEntry) && sourceIndex !== -1
      ? sourceEntry.views
      : [dragged]
  const targetViews = entryViews(targetEntry)
  if (
    sourceViews.some((key) => targetViews.includes(key)) ||
    sourceViews.length + targetViews.length > MAX_SPLIT
  ) {
    return ws
  }

  // A split pill moves as a group; a member dragged from within a split
  // keeps the existing member-level semantics and leaves its siblings behind.
  let entries = ws.entries
  if (sourceIndex !== -1) {
    entries = entries.filter((_, index) => index !== sourceIndex)
  } else if (sourceEntry !== null) {
    const detached = detach(ws, dragged)
    entries = detached.entries
  }
  const adjustedTarget = entries.findIndex((entry) => entryId(entry) === entryId(targetEntry))
  if (adjustedTarget === -1) return ws

  const id = isSplit(targetEntry) ? targetEntry.id : nextSplitId(ws).id
  const seq = isSplit(targetEntry) ? ws.seq : nextSplitId(ws).seq
  const views = [...targetViews, ...sourceViews]
  const shares = evenShares(views.length)
  const focused = sourceViews[0]!
  const split: ShellSplit = { id, views, shares, focused }
  entries = entries.map((entry, index) => (index === adjustedTarget ? split : entry))
  return orderSticky({ ...ws, entries, active: id, seq })
}

/** Where a view dropped on the content goes: beside the view under it, or
 *  in its place. */
export type DropZone = 'left' | 'right' | 'center'

/**
 * A view dragged onto the content (docs/features/tabs-panes.md, Making a
 * split), over `target`, the active tab or one member of the active split:
 *
 * - on an edge it splits with it there, taken out of where it was; at
 *   `MAX_SPLIT` the edge replaces instead;
 * - in a member's middle it replaces that member, which gets a tab of its
 *   own (within one split, the two swap); a single tab's middle takes
 *   nothing;
 * - the tab in front dropped on its own edge splits there with its
 *   neighbour in the strip (the tab before it, else after it), or with a
 *   New tab when it is the only one: the gesture of dragging a tab beside
 *   what is open.
 *
 * A view not open yet (dragged from the sidebar) lands the same way. A drop
 * that would change nothing (a view onto itself, a split's id) is the same
 * workspace, which is how a drop target tells whether to take it.
 */
export function dropTab(
  ws: ShellWorkspace,
  key: string,
  target: string,
  zone: DropZone,
): ShellWorkspace {
  const entry = activeEntry(ws)
  if (entry === null) return ws
  if (key === target) {
    return !isSplit(entry) && zone !== 'center' ? splitOwn(ws, key, zone) : ws
  }
  if (!entryViews(entry).includes(target) || !isViewKey(key)) return ws
  if (!isSplit(entry)) {
    if (zone === 'center') return ws
    return addToActive(detach(ws, key), key, zone)
  }
  if (entry.views.includes(key)) {
    const views = [...entry.views]
    if (zone === 'center') {
      views[views.indexOf(key)] = target
      views[entry.views.indexOf(target)] = key
    } else {
      views.splice(views.indexOf(key), 1)
      views.splice(views.indexOf(target) + (zone === 'right' ? 1 : 0), 0, key)
    }
    if (views.every((v, i) => v === entry.views[i])) return ws
    const at = indexOfEntry(ws, entry.id)
    const split: ShellSplit = { ...entry, views, focused: key }
    return orderSticky({ ...ws, entries: replaceEntryAt(ws, at, split), active: entry.id })
  }
  const out = detach(ws, key)
  if (zone === 'center' || entry.views.length >= MAX_SPLIT) {
    return replaceIn(out, entry.id, target, key)
  }
  return addToActive(out, key, zone, target)
}

/** The active tab `key` dropped on its own `side`: beside its neighbour in
 *  the strip, else beside a New tab. */
function splitOwn(ws: ShellWorkspace, key: string, side: 'left' | 'right'): ShellWorkspace {
  const at = indexOfEntry(ws, key)
  const near = [ws.entries[at - 1], ws.entries[at + 1]].find((e) => e !== undefined && !isSplit(e))
  if (near !== undefined) {
    return addToActive(detach({ ...ws, active: entryId(near) }, key), key, side)
  }
  const seq = ws.seq + 1
  const fresh = tabKey({ kind: 'new', n: seq })
  const views = side === 'left' ? [key, fresh] : [fresh, key]
  const next = nextSplitId({ ...ws, seq })
  const split: ShellSplit = {
    id: next.id,
    views,
    shares: evenShares(2),
    focused: key,
  }
  return {
    ...ws,
    seq: next.seq,
    entries: replaceEntryAt(ws, at, split),
    active: next.id,
  }
}

/**
 * A view dropped between two members of the active entry, or on one of its
 * outer edges (the drag preview's gap, `split-view.tsx`): `index` is the
 * member it lands before, 0 to the count. It is taken out of wherever it
 * was, or opens there when it was not open (dragged from the sidebar), and
 * takes an even share, the others keeping their proportions; focused.
 *
 * - The tab in front dropped on its own edge splits there with its
 *   neighbour, as `dropTab` does.
 * - A member of the active split moves to that place, its share with it.
 * - A full split (`MAX_SPLIT`) takes no insertion: the caller replaces a
 *   member instead (`dropTab` in its middle).
 * - With nothing open it opens as a tab.
 *
 * A drop that would change nothing is the same workspace.
 */
export function insertIntoActive(ws: ShellWorkspace, key: string, index: number): ShellWorkspace {
  if (!isViewKey(key)) return ws
  const entry = activeEntry(ws)
  if (entry === null) return openTab(ws, key)
  if (!isSplit(entry)) {
    const side = index <= 0 ? 'left' : 'right'
    if (entry === key) return splitOwn(ws, key, side)
    return addToActive(detach(ws, key), key, side)
  }
  const from = entry.views.indexOf(key)
  if (from !== -1) {
    const to = Math.max(0, Math.min(from < index ? index - 1 : index, entry.views.length - 1))
    if (to === from) return ws
    const views = entry.views.filter((_, i) => i !== from)
    const shares = entry.shares.filter((_, i) => i !== from)
    views.splice(to, 0, key)
    shares.splice(to, 0, entry.shares[from]!)
    const at = indexOfEntry(ws, entry.id)
    const split: ShellSplit = { ...entry, views, shares, focused: key }
    return orderSticky({ ...ws, entries: replaceEntryAt(ws, at, split), active: entry.id })
  }
  if (entry.views.length >= MAX_SPLIT) return ws
  // `key` is not in the active split, so taking it out leaves that alone.
  return insertMember(detach(ws, key), key, index)
}

/** A split's shares, in member order, normalised to sum to 1. */
export function setShares(ws: ShellWorkspace, splitId: string, shares: number[]): ShellWorkspace {
  const at = indexOfEntry(ws, splitId)
  const split = ws.entries[at]
  if (!isSplit(split) || shares.length !== split.views.length) return ws
  const sum = shares.reduce((a, b) => a + b, 0)
  if (!(sum > 0)) return ws
  const next = shares.map((s) => s / sum)
  if (next.every((s, i) => Math.abs(s - split.shares[i]!) < 1e-4)) return ws
  return { ...ws, entries: replaceEntryAt(ws, at, { ...split, shares: next }) }
}

// ------------------------------------------------------------------ files

/** A moved document's tab follows it to its new path: as a tab, inside a
 *  split, in front, and in Reopen. So does a folder document's (a vault app,
 *  a plugin's deck): the moves name files, so it follows its entry file, and
 *  only to a directory its claim still matches. A file dragged out of an
 *  expanded folder document is not the document moving. */
export function retargetTabs(
  ws: ShellWorkspace,
  moves: readonly { from: string; to: string }[],
  folders: readonly FolderSurface[] = [],
): ShellWorkspace {
  const to = new Map(moves.map((m) => [tabKey(tabForPath(m.from)), tabKey(tabForPath(m.to))]))
  const paths = new Map(moves.map((m) => [m.from, m.to]))
  /** Where the folder document at `path`, opened in `surface`, went. */
  const folderTo = (surface: string, path: string): string | null => {
    const folder = folders.find((f) => f.surface === surface)
    if (folder === undefined) return null
    const dest = paths.get(`${path}/${folder.entry}`)
    if (dest === undefined || !dest.endsWith(`/${folder.entry}`)) return null
    const moved = dest.slice(0, -folder.entry.length - 1)
    return folder.match(moved) ? moved : null
  }
  const move = (key: string): string => {
    const moved = to.get(key)
    if (moved !== undefined) return moved
    const tab = parseTabKey(key)
    if (tab?.kind === 'vault-app') {
      const path = folderTo('app', tab.path)
      return path === null ? key : tabKey({ ...tab, path })
    }
    if (tab?.kind === 'surface' && tab.id !== undefined) {
      const id = folderTo(tab.surface, tab.id)
      return id === null ? key : tabKey({ ...tab, id })
    }
    return key
  }
  const has = (key: string) => move(key) !== key
  const inClosed = ws.closed.some((c) => (typeof c === 'string' ? has(c) : c.views.some(has)))
  if (!allTabs(ws).some(has) && !inClosed) return ws
  return {
    ...ws,
    entries: ws.entries.map((e) =>
      isSplit(e) ? { ...e, views: e.views.map(move), focused: move(e.focused) } : move(e),
    ),
    active: ws.active === null ? null : move(ws.active),
    sticky: ws.sticky.map(move),
    closed: ws.closed.map((c) =>
      typeof c === 'string' ? move(c) : { ...c, views: c.views.map(move) },
    ),
  }
}

/** Close the views `gone` says are gone (a deleted file, a removed
 *  session), wherever they are, without offering them to Reopen. */
export function closeTabsWhere(ws: ShellWorkspace, gone: (key: string) => boolean): ShellWorkspace {
  return orderSticky(allTabs(ws).filter(gone).reduce(detach, ws))
}
