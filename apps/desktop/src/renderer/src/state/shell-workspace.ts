import { isDestinationKey, parseTabKey, tabForPath, tabKey } from './tab-descriptor'

export interface FolderSurface {
  surface: string
  entry: string
  match(path: string): boolean
}

export interface FolderSurface {
  surface: string
  entry: string
  match(path: string): boolean
}

export const MAX_SPLIT = 4

export interface ShellSplit {
  id: string
  views: string[]
  shares: number[]
  focused: string
}

export type ShellEntry = string | ShellSplit

type ClosedEntry = string | { views: string[]; shares: number[] }

export interface ShellWorkspace {
  entries: ShellEntry[]
  active: string | null
  destination: string | null
  closed: ClosedEntry[]
  seq: number
  sticky: string[]
  recent: string[]
}

export function emptyWorkspace(): ShellWorkspace {
  return {
    entries: [],
    active: null,
    destination: null,
    closed: [],
    seq: 0,
    recent: [],
    sticky: [],
  }
}

export function isSplit(entry: ShellEntry | null | undefined): entry is ShellSplit {
  return typeof entry === 'object' && entry !== null
}

export function entryId(entry: ShellEntry): string {
  return isSplit(entry) ? entry.id : entry
}

export function entryViews(entry: ShellEntry): string[] {
  return isSplit(entry) ? entry.views : [entry]
}

/** @public */
export function activeEntry(ws: ShellWorkspace): ShellEntry | null {
  if (ws.active === null) return null
  return ws.entries.find((e) => entryId(e) === ws.active) ?? null
}

export function activeSplit(ws: ShellWorkspace): ShellSplit | null {
  const entry = activeEntry(ws)
  return isSplit(entry) ? entry : null
}

/** @public */
export function focusedTab(ws: ShellWorkspace): string | null {
  const entry = activeEntry(ws)
  if (entry === null) return null
  return isSplit(entry) ? entry.focused : entry
}

export function presentedEntry(ws: ShellWorkspace): ShellEntry | null {
  return ws.destination ?? activeEntry(ws)
}

export function focusedView(ws: ShellWorkspace): string | null {
  return ws.destination ?? focusedTab(ws)
}

export function normalizeDestinations(
  ws: ShellWorkspace,
  resolve: (key: string) => string = (key) => key,
): ShellWorkspace {
  const shown = focusedView(ws)
  const destination = shown === null ? null : resolve(shown)
  const aliases = new Map<string, string>()
  const entries = ws.entries.flatMap((entry): ShellEntry[] => {
    const views = entryViews(entry).filter((key) => !isDestinationKey(resolve(key)))
    if (views.length === 0) return []
    if (views.length === entryViews(entry).length) {
      aliases.set(entryId(entry), entryId(entry))
      return [entry]
    }
    if (!isSplit(entry)) return []
    const next =
      views.length === 1
        ? views[0]!
        : {
            ...entry,
            views,
            shares: normalise(views.map((key) => entry.shares[entry.views.indexOf(key)]!)),
            focused: views.includes(entry.focused) ? entry.focused : views[0]!,
          }
    aliases.set(entry.id, entryId(next))
    return [next]
  })
  const nextDestination = destination !== null && isDestinationKey(destination) ? destination : null
  const recent = [
    ...new Set(
      ws.recent.flatMap((key) => {
        const mapped = aliases.get(key)
        if (mapped !== undefined) return [mapped]
        const resolved = resolve(key)
        return isDestinationKey(resolved) ? [resolved] : []
      }),
    ),
  ]
  const activeCandidate = ws.active === null ? null : aliases.get(ws.active)
  const active =
    (activeCandidate !== undefined && entries.some((entry) => entryId(entry) === activeCandidate)
      ? activeCandidate
      : null) ??
    recent.find((key) => entries.some((entry) => entryId(entry) === key)) ??
    (entries[0] === undefined ? null : entryId(entries[0]))
  if (
    entries.length === ws.entries.length &&
    entries.every((entry, i) => entry === ws.entries[i]) &&
    active === ws.active &&
    recent.length === ws.recent.length &&
    recent.every((key, i) => key === ws.recent[i]) &&
    nextDestination === ws.destination
  )
    return ws
  return {
    ...ws,
    entries,
    active,
    destination: nextDestination,
    recent,
    sticky: ws.sticky.filter((key) => !isDestinationKey(resolve(key))),
  }
}

export function entryOf(ws: ShellWorkspace, key: string): ShellEntry | null {
  return ws.entries.find((e) => entryViews(e).includes(key)) ?? null
}

export function tabIsOpen(ws: ShellWorkspace, key: string): boolean {
  return entryIds(ws).includes(key) || entryOf(ws, key) !== null
}

export function allTabs(ws: ShellWorkspace): string[] {
  return ws.entries.flatMap(entryViews)
}

export function entryIds(ws: ShellWorkspace): string[] {
  return ws.entries.map(entryId)
}

export function entriesByRecency(ws: ShellWorkspace): string[] {
  const ids = entryIds(ws)
  return [
    ...ws.recent.filter((id) => ids.includes(id)),
    ...ids.filter((id) => !ws.recent.includes(id)),
  ]
}

export function trackRecent(ws: ShellWorkspace): ShellWorkspace {
  const open = new Set(entryIds(ws))
  const retained = ws.recent.filter((id) => open.has(id) || isDestinationKey(id))
  const recent = [
    ...(ws.destination !== null
      ? [ws.destination]
      : ws.active === null || !open.has(ws.active)
        ? []
        : [ws.active]),
    ...retained.filter(
      (id) => id !== ws.destination && (ws.destination !== null || id !== ws.active),
    ),
  ]
  const same = recent.length === ws.recent.length && recent.every((id, i) => id === ws.recent[i])
  return same ? ws : { ...ws, recent }
}

function isNewKey(key: string | null): boolean {
  return key !== null && parseTabKey(key)?.kind === 'new'
}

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

function detach(ws: ShellWorkspace, key: string): ShellWorkspace {
  const at = ws.entries.findIndex((e) => entryViews(e).includes(key))
  if (at === -1) return ws
  const entry = ws.entries[at]!
  if (!isSplit(entry)) {
    return {
      ...ws,
      entries: ws.entries.filter((_, i) => i !== at),
      recent: ws.recent.filter((id) => id !== key),
    }
  }
  const left = splitWithout(entry, key)
  const entries = replaceEntryAt(ws, at, left)
  const nextId = entryId(left)
  const recent = ws.recent.map((id) => (id === entry.id ? nextId : id))
  return {
    ...ws,
    entries,
    active: ws.active === entry.id ? nextId : ws.active,
    recent: [...new Set(recent)],
  }
}

function insertEntry(
  ws: ShellWorkspace,
  entry: ShellEntry,
  index: number,
  select = true,
): ShellWorkspace {
  const at = Math.max(0, Math.min(index, ws.entries.length))
  const entries = [...ws.entries.slice(0, at), entry, ...ws.entries.slice(at)]
  const inserted = {
    ...ws,
    entries,
    active: select ? entryId(entry) : ws.active,
    destination: select ? null : ws.destination,
  }
  return orderSticky(inserted)
}

function afterActive(ws: ShellWorkspace): number {
  const at = ws.active === null ? -1 : indexOfEntry(ws, ws.active)
  return at === -1 ? ws.entries.length : at + 1
}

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

export function isViewKey(key: string): boolean {
  return parseTabKey(key) !== null && !isDestinationKey(key)
}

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
  if (isDestinationKey(key)) {
    if (ws.destination === key) return ws
    return {
      ...ws,
      destination: key,
      recent: [key, ...ws.recent.filter((item) => item !== key)],
    }
  }
  if (ws.destination !== null) return openTab({ ...ws, destination: null }, key, () => false)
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

export function openNewTab(ws: ShellWorkspace): ShellWorkspace {
  const seq = ws.seq + 1
  const key = tabKey({ kind: 'new', n: seq })
  return insertEntry({ ...ws, seq }, key, ws.entries.length)
}

export function selectEntry(ws: ShellWorkspace, id: string): ShellWorkspace {
  if (indexOfEntry(ws, id) === -1) {
    const holder = entryOf(ws, id)
    return isSplit(holder) ? focusMember(ws, holder.id, id) : ws
  }
  return ws.active === id && ws.destination === null ? ws : { ...ws, active: id, destination: null }
}

export function focusMember(ws: ShellWorkspace, splitId: string, key: string): ShellWorkspace {
  const at = indexOfEntry(ws, splitId)
  const split = ws.entries[at]
  if (!isSplit(split) || !split.views.includes(key)) return ws
  if (ws.active === splitId && split.focused === key && ws.destination === null) return ws
  return {
    ...ws,
    entries: replaceEntryAt(ws, at, { ...split, focused: key }),
    active: splitId,
    destination: null,
  }
}

export function stepMember(ws: ShellWorkspace, step: number): ShellWorkspace {
  if (ws.destination !== null) return ws
  const split = activeSplit(ws)
  if (split === null) return ws
  const n = split.views.length
  const at = split.views.indexOf(split.focused)
  return focusMember(ws, split.id, split.views[(((at + step) % n) + n) % n]!)
}

export function closeTab(ws: ShellWorkspace, key: string, explicit = false): ShellWorkspace {
  const entry = entryOf(ws, key)
  if (entry === null || (ws.sticky.includes(key) && !explicit)) return ws
  const wasFocusedEntry = ws.active === entryId(entry)
  const wholeEntry = !isSplit(entry)
  const detached = detach(ws, key)
  const entries = detached.entries
  const recent = detached.recent.filter(
    (id) => isDestinationKey(id) || entries.some((item) => entryId(item) === id),
  )
  const handoff =
    wholeEntry && wasFocusedEntry && ws.destination === null ? (recent[0] ?? null) : null
  const destination = handoff !== null && isDestinationKey(handoff) ? handoff : ws.destination
  const active =
    wholeEntry && wasFocusedEntry
      ? (recent.find((id) => entries.some((item) => entryId(item) === id)) ??
        (entries[0] === undefined ? null : entryId(entries[0])))
      : detached.active
  return orderSticky({
    ...detached,
    active,
    destination,
    sticky: ws.sticky.filter((item) => item !== key),
    closed: [...ws.closed, key],
  })
}

export function isSticky(ws: ShellWorkspace, key: string): boolean {
  const entry = ws.entries.find((e) => entryId(e) === key)
  return entry === undefined
    ? ws.sticky.includes(key) && entryOf(ws, key) !== null
    : entryViews(entry).some((view) => ws.sticky.includes(view))
}

export function setSticky(ws: ShellWorkspace, key: string, sticky: boolean): ShellWorkspace {
  const entry = ws.entries.find((e) => entryId(e) === key) ?? entryOf(ws, key)
  if (entry === null) return ws
  const members = entryId(entry) === key ? entryViews(entry) : [key]
  if (members.every((member) => ws.sticky.includes(member) === sticky)) return ws
  const remaining = ws.sticky.filter((member) => !members.includes(member))
  const next = { ...ws, sticky: sticky ? [...remaining, ...members] : remaining }
  if (isSticky(ws, entryId(entry)) !== isSticky(next, entryId(entry))) {
    next.entries = ws.entries.filter((e) => e !== entry)
    const boundary = next.entries.filter((e) => isSticky(next, entryId(e))).length
    next.entries.splice(boundary, 0, entry)
  }
  return orderSticky(next)
}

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

export function closeEntry(ws: ShellWorkspace, id: string, explicit = false): ShellWorkspace {
  const at = indexOfEntry(ws, id)
  if (at === -1) return closeTab(ws, id, explicit)
  const entry = ws.entries[at]!
  if (!explicit && entryViews(entry).some((key) => ws.sticky.includes(key))) return ws
  if (!isSplit(entry)) return closeTab(ws, id, explicit)
  const entries = ws.entries.filter((_, i) => i !== at)
  const heir = entries[Math.min(at, entries.length - 1)]
  const recent = ws.recent.filter(
    (key) => key !== id && (isDestinationKey(key) || entries.some((item) => entryId(item) === key)),
  )
  const active =
    ws.active === id || !entries.some((item) => entryId(item) === ws.active)
      ? (recent.find((key) => entries.some((item) => entryId(item) === key)) ??
        (heir === undefined ? null : entryId(heir)))
      : ws.active
  return {
    ...ws,
    entries,
    active,
    destination:
      ws.destination === null &&
      ws.active === id &&
      recent[0] !== undefined &&
      isDestinationKey(recent[0])
        ? recent[0]
        : ws.destination,
    recent,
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

export function closeOtherTabs(ws: ShellWorkspace, id: string): ShellWorkspace {
  const at = indexOfEntry(ws, id)
  if (at === -1) return ws
  return closeWhere(ws, (i) => i === at, id)
}

export function closeTabsToRight(ws: ShellWorkspace, id: string): ShellWorkspace {
  const at = indexOfEntry(ws, id)
  if (at === -1) return ws
  const kept = ws.active !== null && indexOfEntry(ws, ws.active) <= at
  return closeWhere(ws, (i) => i <= at, kept ? ws.active : id)
}

export function closeAllTabs(ws: ShellWorkspace): ShellWorkspace {
  return closeWhere(ws, () => false, null)
}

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

export function splitActive(ws: ShellWorkspace): ShellWorkspace {
  if (ws.destination !== null) return ws
  const entry = activeEntry(ws)
  if (entry === null) return ws
  if (isSplit(entry) && entry.views.length >= MAX_SPLIT) return ws
  const seq = ws.seq + 1
  return addToActive({ ...ws, seq }, tabKey({ kind: 'new', n: seq }), 'right')
}

export function openInSplit(ws: ShellWorkspace, key: string, preserve?: string): ShellWorkspace {
  if (isDestinationKey(key)) return openTab(ws, key)
  if (ws.destination !== null) return openTab(ws, key)
  const entry = activeEntry(ws)
  if (entry === null) return insertEntry(ws, key, ws.entries.length)
  if (entryViews(entry).includes(key)) {
    return isSplit(entry) ? focusMember(ws, entry.id, key) : splitActive(ws)
  }
  if (
    preserve !== undefined &&
    isSplit(entry) &&
    entry.views.includes(preserve) &&
    entry.views.length >= MAX_SPLIT
  ) {
    const replace = entry.views.find((view) => view !== preserve)
    if (replace !== undefined) return replaceIn(detach(ws, key), entry.id, replace, key)
  }
  return addToActive(detach(ws, key), key, 'right')
}

export function separate(ws: ShellWorkspace, splitId: string): ShellWorkspace {
  const at = indexOfEntry(ws, splitId)
  const split = ws.entries[at]
  if (!isSplit(split)) return ws
  const entries = [...ws.entries.slice(0, at), ...split.views, ...ws.entries.slice(at + 1)]
  const active = ws.active === splitId ? split.focused : ws.active
  return orderSticky({ ...ws, entries, active })
}

export function moveOut(ws: ShellWorkspace, key: string, index?: number): ShellWorkspace {
  const holder = entryOf(ws, key)
  if (!isSplit(holder)) return ws
  const at = indexOfEntry(ws, holder.id)
  return insertEntry(detach(ws, key), key, index ?? at + 1)
}

export function replaceWithNew(ws: ShellWorkspace, member: string): ShellWorkspace {
  const holder = entryOf(ws, member)
  if (!isSplit(holder) || isNewKey(member)) return ws
  const seq = ws.seq + 1
  const blank = tabKey({ kind: 'new', n: seq })
  return replaceIn({ ...ws, seq }, holder.id, member, blank)
}

/** @public */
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

export function dropOnStrip(ws: ShellWorkspace, dragged: string, index: number): ShellWorkspace {
  if (isDestinationKey(dragged)) return ws
  if (indexOfEntry(ws, dragged) !== -1) return moveEntry(ws, dragged, index)
  if (entryOf(ws, dragged) === null) {
    return isViewKey(dragged) ? insertEntry(ws, dragged, index) : ws
  }
  return moveOut(ws, dragged, index)
}

export function combineOnStrip(
  ws: ShellWorkspace,
  dragged: string,
  targetId: string,
): ShellWorkspace {
  if (isDestinationKey(dragged)) return ws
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

export type DropZone = 'left' | 'right' | 'center'

export function dropTab(
  ws: ShellWorkspace,
  key: string,
  target: string,
  zone: DropZone,
): ShellWorkspace {
  if (ws.destination !== null || isDestinationKey(key)) return ws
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

export function insertIntoActive(ws: ShellWorkspace, key: string, index: number): ShellWorkspace {
  if (ws.destination !== null || isDestinationKey(key)) return ws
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
  return insertMember(detach(ws, key), key, index)
}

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

export function retargetTabs(
  ws: ShellWorkspace,
  moves: readonly { from: string; to: string }[],
  folders: readonly FolderSurface[] = [],
): ShellWorkspace {
  const to = new Map(moves.map((m) => [tabKey(tabForPath(m.from)), tabKey(tabForPath(m.to))]))
  const paths = new Map(moves.map((m) => [m.from, m.to]))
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

export function closeTabsWhere(ws: ShellWorkspace, gone: (key: string) => boolean): ShellWorkspace {
  const removed = allTabs(ws).filter(gone)
  if (removed.length === 0) return ws
  const activeAt = ws.entries.findIndex((entry) => entryId(entry) === ws.active)
  const next = removed.reduce(detach, ws)
  const active = next.entries.some((entry) => entryId(entry) === next.active)
    ? next.active
    : next.entries[Math.min(activeAt, next.entries.length - 1)] === undefined
      ? null
      : entryId(next.entries[Math.min(activeAt, next.entries.length - 1)]!)
  return orderSticky({
    ...next,
    active,
    recent: next.recent.filter(
      (id) => isDestinationKey(id) || next.entries.some((entry) => entryId(entry) === id),
    ),
  })
}
