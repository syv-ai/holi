import { describe, expect, test } from 'vitest'

import {
  activeSplit,
  allTabs,
  closeAllTabs,
  closeEntry,
  closeOtherTabs,
  closeTab,
  closeTabsToRight,
  closeTabsWhere,
  combineOnStrip,
  dropOnStrip,
  dropTab,
  emptyWorkspace,
  entriesByRecency,
  entryIds,
  focusedTab,
  focusedView,
  presentedEntry,
  focusMember,
  insertIntoActive,
  isSplit,
  isSticky,
  MAX_SPLIT,
  moveEntry,
  moveOut,
  normalizeDestinations,
  openInSplit,
  pairDocumentSession,
  openNewTab,
  openTab,
  reopenClosed,
  replaceWithNew,
  retargetTabs,
  selectEntry,
  separate,
  setShares,
  setSticky,
  splitActive,
  stepMember,
  trackRecent,
  type ShellSplit,
  type ShellWorkspace,
} from '../shell-workspace'
import { AGENTS_HOME_KEY, parseTabKey, sessionKey, tabKey } from '../tab-descriptor'
import { applyEntryClose, closesSplit, confirmEntryClose } from '../shell-close'

const A = 'Notes/A.md'
const B = 'Notes/B.md'
const C = 'Notes/C.md'
const D = 'Notes/D.md'
const E = 'Notes/E.md'
const S = sessionKey({ owner: 'chat', id: 's1' })

function withTabs(...keys: string[]): ShellWorkspace {
  return keys.reduce((ws, key) => openTab(ws, key), emptyWorkspace())
}

function split(ws: ShellWorkspace): ShellSplit {
  const s = activeSplit(ws)
  expect(s).not.toBeNull()
  return s!
}

const isNew = (key: string) => parseTabKey(key)?.kind === 'new'

function strip(ws: ShellWorkspace): (string | string[])[] {
  return ws.entries.map((e) => (isSplit(e) ? e.views : e))
}

function pair(): ShellWorkspace {
  return openInSplit(selectEntry(withTabs(A, B, C), A), B)
}

describe('the strip', () => {
  test('a tab opens after the active one and comes forward', () => {
    let ws = withTabs(A, B)
    ws = selectEntry(ws, A)
    ws = openTab(ws, C)
    expect(strip(ws)).toEqual([A, C, B])
    expect(focusedTab(ws)).toBe(C)
  })

  test('an open tab is selected where it is, not opened twice', () => {
    const ws = withTabs(A, B)
    const next = openTab(ws, A)
    expect(next.active).toBe(A)
    expect(allTabs(next)).toEqual([A, B])
    expect(openTab(next, A)).toBe(next)
  })

  test('a New tab gives its place to what is opened from it', () => {
    let ws = openNewTab(withTabs(A))
    ws = openTab(ws, B)
    expect(strip(ws)).toEqual([A, B])
  })

  test("a session takes the Agents home's place when asked to", () => {
    let ws = withTabs(A, AGENTS_HOME_KEY)
    ws = openTab(ws, S, (key) => key === AGENTS_HOME_KEY)
    expect(strip(ws)).toEqual([A, S])
  })

  test("⌘T's New tab goes at the strip's end", () => {
    let ws = selectEntry(withTabs(A, B), A)
    ws = openNewTab(ws)
    expect(ws.entries).toHaveLength(3)
    expect(isNew(entryIds(ws)[2]!)).toBe(true)
    expect(ws.active).toBe(entryIds(ws)[2])
  })

  test('an entry drags to another place in the strip', () => {
    const ws = withTabs(A, B, C)
    expect(strip(moveEntry(ws, C, 0))).toEqual([C, A, B])
    expect(strip(moveEntry(ws, A, 3))).toEqual([B, C, A])
    expect(moveEntry(ws, A, 1)).toBe(ws)
  })

  test('combines a dragged tab with an explicit inactive target', () => {
    const ws = selectEntry(withTabs(A, B, C), C)
    const combined = combineOnStrip(ws, A, B)
    expect(strip(combined)).toEqual([[B, A], C])
    expect(combined.active).toBe('holi:split:1')
    expect(focusedTab(combined)).toBe(A)
    expect(allTabs(combined)).toEqual([B, A, C])
    expect(combined.entries[0]).toMatchObject({ shares: [0.5, 0.5] })
  })

  test('combines in either strip order without duplicating views', () => {
    const ws = withTabs(A, B, C)
    expect(strip(combineOnStrip(ws, C, A))).toEqual([[A, C], B])
    expect(strip(combineOnStrip(ws, A, C))).toEqual([B, [C, A]])
  })

  test('a sidebar view can combine without opening a separate tab first', () => {
    const ws = withTabs(A, B)
    const combined = combineOnStrip(ws, D, A)
    expect(strip(combined)).toEqual([[A, D], B])
    expect(allTabs(combined)).toEqual([A, D, B])
    expect(focusedTab(combined)).toBe(D)
  })

  test('dragging one split member combines only that member', () => {
    const ws = pair()
    const combined = combineOnStrip(ws, A, C)
    expect(strip(combined)).toEqual([B, [C, A]])
    expect(allTabs(combined)).toEqual([B, C, A])
  })

  test('combines eligible split groups while preserving target identity and members', () => {
    const ws = openInSplit(openInSplit(withTabs(A, B, C, D), A), B)
    const targetId = (ws.entries[1] as ShellSplit).id
    const incoming = openInSplit(selectEntry(ws, C), D)
    const incomingId = (incoming.entries[0] as ShellSplit).id
    const combined = combineOnStrip(incoming, incomingId, targetId)
    expect(strip(combined)).toEqual([[A, B, C, D]])
    expect((combined.entries[0] as ShellSplit).id).toBe(targetId)
    expect(allTabs(combined)).toEqual([A, B, C, D])
    expect(focusedTab(combined)).toBe(C)
    expect((combined.entries[0] as ShellSplit).shares).toEqual([0.25, 0.25, 0.25, 0.25])
  })

  test('a three-view group combined with one tab shares width evenly and focuses the dragged group', () => {
    const three = openInSplit(openInSplit(selectEntry(withTabs(A, B, C, D), A), B), C)
    const sourceId = (three.entries[0] as ShellSplit).id
    const combined = combineOnStrip(three, sourceId, D)
    expect(focusedTab(combined)).toBe(A)
    expect((combined.entries[0] as ShellSplit).shares).toEqual([0.25, 0.25, 0.25, 0.25])
  })

  test('rejects self, unknown, and over-capacity combinations without changes', () => {
    const ws = withTabs(A, B, C, D, E)
    const full = openInSplit(openInSplit(openInSplit(withTabs(A, B, C, D, E), A), B), C)
    expect(combineOnStrip(ws, A, A)).toBe(ws)
    expect(combineOnStrip(ws, 'holi:unknown:entry', A)).toBe(ws)
    expect(combineOnStrip(full, E, (full.entries[0] as ShellSplit).id)).toBe(full)
    const combined = combineOnStrip(ws, A, B)
    expect(allTabs(combined)).toHaveLength(5)
    expect(new Set(allTabs(combined)).size).toBe(5)
  })
})

describe('making a split', () => {
  test('⌘\\ on a tab makes a split of it and a New tab, focused on the right', () => {
    const ws = splitActive(withTabs(A, B))
    expect(ws.entries).toHaveLength(2)
    const s = split(ws)
    expect(s.views[0]).toBe(B)
    expect(isNew(s.views[1]!)).toBe(true)
    expect(s.focused).toBe(s.views[1])
    expect(s.shares).toEqual([0.5, 0.5])
  })

  test('open in split view pairs the active tab with that tab, whose own entry goes', () => {
    let ws = selectEntry(withTabs(A, B, C), A)
    ws = openInSplit(ws, C)
    expect(strip(ws)).toEqual([[A, C], B])
    expect(focusedTab(ws)).toBe(C)
  })

  test('open in split view on a split with room adds a member', () => {
    const ws = openInSplit(pair(), C)
    expect(strip(ws)).toEqual([[A, B, C]])
  })

  test('opening documents repeatedly beside graph preserves it in a full split', () => {
    const board = tabKey({ kind: 'graph' })
    const first = openInSplit(selectEntry(withTabs(board, A, B, C), board), A)
    let ws = openInSplit(openInSplit(first, B), C)
    expect(split(ws).views).toContain(board)

    for (const task of [D, E, 'Notes/F.md']) {
      ws = focusMember(ws, split(ws).id, board)
      ws = openInSplit(ws, task, board)
      expect(split(ws).views).toContain(board)
      expect(split(ws).views).toContain(task)
      expect(split(ws).views).toHaveLength(MAX_SPLIT)
    }
  })

  test('a split holds at most MAX_SPLIT views; ⌘\\ then does nothing', () => {
    const ws = openInSplit(openInSplit(pair(), C), D)
    expect(split(ws).views).toHaveLength(MAX_SPLIT)
    expect(splitActive(ws)).toBe(ws)
  })

  test("a tab dropped on the content's edge splits with it there", () => {
    const ws = withTabs(A, B)
    expect(strip(dropTab(ws, A, B, 'right'))).toEqual([[B, A]])
    expect(strip(dropTab(ws, A, B, 'left'))).toEqual([[A, B]])
    expect(dropTab(ws, A, B, 'center')).toBe(ws)
    expect(dropTab(ws, B, B, 'center')).toBe(ws)
  })

  test('the tab in front dropped on its own edge splits with its neighbour', () => {
    const ws = selectEntry(withTabs(A, B, C), B)
    expect(strip(dropTab(ws, B, B, 'right'))).toEqual([[A, B], C])
    expect(strip(dropTab(ws, B, B, 'left'))).toEqual([[B, A], C])
    expect(focusedTab(dropTab(ws, B, B, 'right'))).toBe(B)
    const alone = dropTab(withTabs(A), A, A, 'right')
    expect(isSplit(alone.entries[0]!)).toBe(true)
    expect(focusedTab(alone)).toBe(A)
  })

  test('a tab dropped on a member replaces it, the replaced one keeping a tab', () => {
    const ws = dropTab(pair(), C, A, 'center')
    expect(strip(ws)).toEqual([[C, B], A])
    expect(focusedTab(ws)).toBe(C)
  })

  test('at four members an edge drop replaces instead of splitting', () => {
    let ws = selectEntry(withTabs(A, B, C, D, E), A)
    ws = openInSplit(openInSplit(openInSplit(ws, B), C), D)
    ws = dropTab(ws, E, B, 'right')
    expect(strip(ws)).toEqual([[A, E, C, D], B])
  })

  test('within a split a drop reorders or swaps', () => {
    const ws = pair()
    expect(strip(dropTab(ws, B, A, 'left'))).toEqual([[B, A], C])
    expect(strip(dropTab(ws, A, B, 'center'))).toEqual([[B, A], C])
    expect(dropTab(ws, A, B, 'left')).toBe(ws)
  })
})

describe('inserting at a place (the drag preview)', () => {
  test("a tab dropped at a single view's edge splits with it there, half and half", () => {
    const ws = withTabs(A, B)
    expect(strip(insertIntoActive(ws, A, 1))).toEqual([[B, A]])
    expect(strip(insertIntoActive(ws, A, 0))).toEqual([[A, B]])
    expect(split(insertIntoActive(ws, A, 1)).shares).toEqual([0.5, 0.5])
    expect(focusedTab(insertIntoActive(ws, A, 0))).toBe(A)
  })

  test('the tab in front dropped on its own edge splits with its neighbour', () => {
    const ws = selectEntry(withTabs(A, B, C), B)
    expect(strip(insertIntoActive(ws, B, 1))).toEqual([[A, B], C])
    expect(strip(insertIntoActive(ws, B, 0))).toEqual([[B, A], C])
  })

  test('a view lands between two members with an even share, the others keeping their proportions', () => {
    let ws = pair()
    ws = setShares(ws, split(ws).id, [0.6, 0.4])
    ws = insertIntoActive(ws, C, 1)
    expect(strip(ws)).toEqual([[A, C, B]])
    const shares = split(ws).shares
    expect(shares[0]).toBeCloseTo(0.4)
    expect(shares[1]).toBeCloseTo(1 / 3)
    expect(shares[2]).toBeCloseTo(0.4 * (2 / 3))
    expect(focusedTab(ws)).toBe(C)
    expect(strip(insertIntoActive(pair(), C, 0))).toEqual([[C, A, B]])
    expect(strip(insertIntoActive(pair(), C, 2))).toEqual([[A, B, C]])
  })

  test('a view not open yet opens in that place; one open elsewhere moves there', () => {
    expect(strip(insertIntoActive(pair(), D, 1))).toEqual([[A, D, B], C])
    expect(strip(insertIntoActive(withTabs(A), S, 0))).toEqual([[S, A]])
    expect(strip(insertIntoActive(emptyWorkspace(), D, 0))).toEqual([D])
  })

  test('a member of the split moves to that place, its share with it', () => {
    let ws = openInSplit(pair(), C)
    ws = setShares(ws, split(ws).id, [0.5, 0.3, 0.2])
    ws = insertIntoActive(ws, A, 3)
    expect(strip(ws)).toEqual([[B, C, A]])
    expect(split(ws).shares).toEqual([0.3, 0.2, 0.5])
    expect(insertIntoActive(ws, A, 2)).toBe(ws)
    expect(insertIntoActive(ws, A, 3)).toBe(ws)
  })

  test("a full split takes no insertion, and a split's id is no view", () => {
    let ws = selectEntry(withTabs(A, B, C, D, E), A)
    ws = openInSplit(openInSplit(openInSplit(ws, B), C), D)
    expect(insertIntoActive(ws, E, 1)).toBe(ws)
    const two = pair()
    expect(insertIntoActive(two, split(two).id, 1)).toBe(two)
  })

  test('a view not open yet replaces a member, or opens on the strip', () => {
    expect(strip(dropTab(pair(), D, A, 'center'))).toEqual([[D, B], A, C])
    expect(strip(dropOnStrip(withTabs(A, B), D, 1))).toEqual([A, D, B])
    expect(withTabs(A, B).active).toBe(B)
    expect(dropOnStrip(withTabs(A, B), D, 1).active).toBe(D)
  })
})

describe('inside a split', () => {
  test('closing a member of a 2-split turns it back into a tab', () => {
    const ws = closeTab(pair(), B)
    expect(strip(ws)).toEqual([A, C])
    expect(ws.active).toBe(A)
    expect(ws.closed).toEqual([B])
  })

  test('separate puts every member back as a tab, the focused one in front', () => {
    const ws = pair()
    const out = separate(ws, split(ws).id)
    expect(strip(out)).toEqual([A, B, C])
    expect(out.active).toBe(B)
  })

  test('move out of split makes a member its own tab, after the split', () => {
    let ws = openInSplit(pair(), C)
    ws = moveOut(ws, A)
    expect(strip(ws)).toEqual([[B, C], A])
    expect(ws.active).toBe(A)
  })

  test("a member's header dropped on the strip leaves the split there", () => {
    const ws = dropOnStrip(pair(), A, 0)
    expect(strip(ws)).toEqual([A, B, C])
  })

  test('replace with… puts a New tab in the member, keeping the old view', () => {
    const ws = replaceWithNew(pair(), A)
    const s = split(ws)
    expect(isNew(s.views[0]!)).toBe(true)
    expect(s.focused).toBe(s.views[0])
    expect(strip(ws).slice(1)).toEqual([A, C])
  })

  test('opening while a split is up is a new tab after it; the split stays whole', () => {
    const ws = openTab(pair(), D)
    expect(strip(ws)).toEqual([[A, B], D, C])
    expect(ws.active).toBe(D)
    expect(focusedTab(ws)).toBe(D)
  })

  test('⌘\\ on a split adds a third side, and the next open fills it', () => {
    const ws = openTab(splitActive(pair()), D)
    expect(strip(ws)).toEqual([[A, B, D], C])
    expect(focusedTab(ws)).toBe(D)
  })

  test('a New tab member is simply given up to what opens in it', () => {
    const ws = openTab(splitActive(withTabs(A)), B)
    expect(strip(ws)).toEqual([[A, B]])
  })

  test('opening an already-open member selects its split and focuses it', () => {
    let ws = selectEntry(pair(), C)
    ws = openTab(ws, A)
    expect(ws.active).toBe(split(ws).id)
    expect(focusedTab(ws)).toBe(A)
  })

  test('stepping members wraps; focusing one selects the split', () => {
    let ws = pair()
    expect(focusedTab(stepMember(ws, 1))).toBe(A)
    const id = split(ws).id
    ws = selectEntry(ws, C)
    ws = focusMember(ws, id, A)
    expect(ws.active).toBe(id)
    expect(focusedTab(ws)).toBe(A)
  })

  test('shares belong to the split and sum to one', () => {
    let ws = pair()
    ws = setShares(ws, split(ws).id, [3, 1])
    expect(split(ws).shares).toEqual([0.75, 0.25])
  })
})

describe('closing and reopening', () => {
  test('closing a tab behind a destination keeps the regular selection valid', () => {
    const mail = tabKey({ kind: 'app', id: 'mail' })
    let ws = withTabs(A, B)
    ws = selectEntry(ws, A)
    ws = openTab(ws, mail)
    ws = closeTab(ws, A)
    expect(ws.active).toBe(B)
    expect(focusedView(ws)).toBe(mail)
  })

  test('a background entry close does not replace the displayed destination', () => {
    const mail = tabKey({ kind: 'app', id: 'mail' })
    let ws = withTabs(A, B)
    ws = openTab(ws, mail)
    ws = closeEntry(ws, B)
    expect(ws.active).toBe(A)
    expect(focusedView(ws)).toBe(mail)
  })

  test('closing an unfocused split member preserves split focus', () => {
    const c = selectEntry(withTabs(A, B, C), C)
    const ws = openInSplit(openInSplit(c, A), B)
    const splitId = entryIds(ws)[0]!
    const focused = focusMember(ws, splitId, B)
    const closed = closeTab(focused, A)
    expect(focusedView(closed)).toBe(B)
  })

  test('moving a split member preserves recency when the split collapses', () => {
    let ws = openInSplit(selectEntry(withTabs(A, B, D, E), A), B)
    const source = ws.entries.find((entry) => isSplit(entry)) as ShellSplit
    ws = trackRecent(selectEntry(ws, source.id))
    ws = trackRecent(selectEntry(ws, D))
    const before = ws.recent.indexOf(source.id)
    const beforeD = ws.recent.indexOf(D)
    ws = moveOut(ws, A)
    expect(entryIds(ws)).toContain(B)
    expect(ws.recent.indexOf(D)).toBeLessThan(ws.recent.indexOf(B))
    expect(beforeD).toBeLessThan(before)
  })

  test('destination migration preserves alias recency without making it active', () => {
    const old = 'holi:split:9'
    const mail = tabKey({ kind: 'app', id: 'mail' })
    const source = {
      ...withTabs(A, B, C),
      entries: [{ id: old, views: [A, mail, B], shares: [1, 1, 1], focused: B } as ShellSplit, C],
      active: old,
      destination: null,
      recent: [old, C],
    }
    const migrated = normalizeDestinations(source)
    expect(migrated.active).toBe(source.entries[0] && (migrated.entries[0] as ShellSplit).id)
    expect(migrated.recent[0]).toBe(migrated.active)
    expect(focusedView(migrated)).toBe(B)
  })

  test('closing the active tab returns to the most recently active open entry', () => {
    let ws = withTabs(A, B, C)
    ws = selectEntry(ws, A)
    ws = trackRecent(ws)
    ws = selectEntry(ws, B)
    ws = trackRecent(ws)
    ws = closeTab(ws, B)
    expect(ws.active).toBe(A)
    ws = closeTab(ws, A)
    expect(ws.active).toBe(C)
  })

  test('close others and close to the right', () => {
    const ws = selectEntry(withTabs(A, B, C), C)
    expect(strip(closeOtherTabs(ws, B))).toEqual([B])
    const right = closeTabsToRight(ws, A)
    expect(strip(right)).toEqual([A])
    expect(right.active).toBe(A)
    expect(closeAllTabs(ws).entries).toEqual([])
  })

  test('a closed split reopens as the split it was', () => {
    let ws = pair()
    ws = setShares(ws, split(ws).id, [2, 1])
    ws = closeEntry(ws, split(ws).id)
    expect(strip(ws)).toEqual([C])
    ws = reopenClosed(ws)
    expect(strip(ws)).toEqual([C, [A, B]])
    expect(split(ws).shares.map((s) => Math.round(s * 100))).toEqual([67, 33])
  })

  test('reopen skips New tabs', () => {
    let ws = openNewTab(withTabs(A))
    ws = closeTab(ws, entryIds(ws)[1]!)
    ws = closeTab(ws, A)
    const back = reopenClosed(ws)
    expect(strip(back)).toEqual([A])
    expect(back.closed).toHaveLength(1)
  })
})

describe('recency', () => {
  test.each([closeTab, closeEntry])(
    'closing from a destination keeps a usable regular workspace',
    (close) => {
      const mail = tabKey({ kind: 'app', id: 'mail' })
      let ws = trackRecent(openTab(withTabs(A), mail))
      ws = trackRecent(openTab(ws, B))
      ws = trackRecent(close(ws, B))
      expect(focusedView(ws)).toBe(mail)
      expect(ws.active).toBe(A)
      ws = selectEntry(ws, A)
      expect(focusedView(ws)).toBe(A)
    },
  )

  test('closing a whole split returns to the preceding destination', () => {
    const mail = tabKey({ kind: 'app', id: 'mail' })
    let ws = trackRecent(openTab(pair(), mail))
    const id = ws.active!
    ws = trackRecent(selectEntry(ws, id))
    ws = closeEntry(ws, id)
    expect(focusedView(ws)).toBe(mail)
    expect(ws.active).toBe(C)
  })
  test('closing a tab opened from a destination restores that destination', () => {
    const mail = tabKey({ kind: 'app', id: 'mail' })
    let ws = openTab(withTabs(A), mail)
    ws = openTab(ws, B)
    ws = closeTab(ws, B)
    expect(focusedView(ws)).toBe(mail)
    expect(allTabs(ws)).toEqual([A])
  })

  test('the tab in front comes first, then the one before it; a closed one drops out', () => {
    const write = (ws: ShellWorkspace, change: (w: ShellWorkspace) => ShellWorkspace) =>
      trackRecent(change(ws))
    let ws = [A, B, C].reduce((w, key) => write(w, (x) => openTab(x, key)), emptyWorkspace())
    ws = write(ws, (w) => selectEntry(w, A))
    expect(entriesByRecency(ws)).toEqual([A, C, B])
    ws = write(ws, (w) => closeTab(w, C))
    expect(ws.recent).toEqual([A, B])
    expect(write(ws, (w) => selectEntry(w, A))).toBe(ws)
  })
})

describe('files', () => {
  test("a moved file's tab follows it, inside a split and in Reopen", () => {
    let ws = closeTab(pair(), C)
    ws = retargetTabs(ws, [
      { from: A, to: 'Notes/A2.md' },
      { from: C, to: 'Notes/C2.md' },
    ])
    expect(strip(ws)).toEqual([['Notes/A2.md', B]])
    expect(ws.closed).toEqual(['Notes/C2.md'])
    ws = focusMember(ws, split(ws).id, 'Notes/A2.md')
    ws = retargetTabs(ws, [{ from: 'Notes/A2.md', to: 'Notes/A3.md' }])
    expect(focusedTab(ws)).toBe('Notes/A3.md')
  })

  test("a single active tab's move keeps it active", () => {
    const ws = retargetTabs(withTabs(A), [{ from: A, to: B }])
    expect(ws.active).toBe(B)
  })

  describe('a folder document', () => {
    const DECKS = [
      { surface: 'plugin-document', entry: 'slides.md', match: (p: string) => p.endsWith('.deck') },
    ]
    const APPS = [{ surface: 'app', entry: 'index.html', match: (p: string) => p.endsWith('.app') }]
    const deck = (path: string) => tabKey({ kind: 'surface', surface: 'plugin-document', id: path })

    test('follows its entry file when the folder is renamed or moved', () => {
      const ws = retargetTabs(
        withTabs(deck('talk.deck'), A),
        [
          { from: 'talk.deck/slides.md', to: 'Old/keynote.deck/slides.md' },
          { from: 'talk.deck/img/a.png', to: 'Old/keynote.deck/img/a.png' },
        ],
        DECKS,
      )
      expect(strip(ws)).toEqual([deck('Old/keynote.deck'), A])
    })

    test('stays put when a file is dragged out of it, or its entry leaves the kind', () => {
      const ws = withTabs(deck('talk.deck'))
      expect(retargetTabs(ws, [{ from: 'talk.deck/img/a.png', to: 'a.png' }], DECKS)).toBe(ws)
      expect(retargetTabs(ws, [{ from: 'talk.deck/slides.md', to: 'slides.md' }], DECKS)).toBe(ws)
      expect(retargetTabs(ws, [{ from: 'talk.deck/slides.md', to: 'talk/slides.md' }], DECKS)).toBe(
        ws,
      )
    })

    test("a vault app's tab follows its bundle the same way", () => {
      const ws = retargetTabs(
        withTabs('retro.app'),
        [{ from: 'retro.app/index.html', to: 'Team/retro.app/index.html' }],
        APPS,
      )
      expect(strip(ws)).toEqual(['Team/retro.app'])
    })
  })

  test('deleted views close and the user stays on a surviving one', () => {
    const ws = closeTabsWhere(selectEntry(withTabs(A, B, C), A), (k) => k === B)
    expect(strip(ws)).toEqual([A, C])
    expect(ws.active).toBe(A)
  })

  test('a deleted active view hands over to its neighbour, and all gone empties', () => {
    let ws = closeTabsWhere(selectEntry(withTabs(A, B, C), B), (k) => k === B)
    expect(ws.active).toBe(C)
    ws = closeTabsWhere(ws, () => true)
    expect(ws.entries).toEqual([])
    expect(ws.active).toBeNull()
  })

  test('gone views close wherever they are, not offered to Reopen', () => {
    const ws = closeTabsWhere(pair(), (k) => k === B || k === C)
    expect(strip(ws)).toEqual([A])
    expect(ws.closed).toEqual([])
  })

  test('a no-op returns the same workspace', () => {
    const ws = withTabs(A)
    expect(retargetTabs(ws, [{ from: C, to: D }])).toBe(ws)
    expect(closeTabsWhere(ws, () => false)).toBe(ws)
  })
})

describe('whole-entry close confirmation', () => {
  test('confirms split entries for direct and bulk closes, but not ordinary tabs', () => {
    const ws = pair()
    const splitId = entryIds(ws)[0]!
    expect(closesSplit(ws, { kind: 'entry', id: splitId })).toBe(true)
    expect(closesSplit(ws, { kind: 'all' })).toBe(true)
    expect(closesSplit(ws, { kind: 'others', id: C })).toBe(true)
    const reordered = moveEntry(ws, C, 0)
    expect(closesSplit(reordered, { kind: 'right', id: C })).toBe(true)

    const unsplit = withTabs(A, B)
    expect(closesSplit(unsplit, { kind: 'entry', id: A })).toBe(false)
    expect(applyEntryClose(unsplit, { kind: 'entry', id: A }).entries).toHaveLength(1)
  })

  test('does not mutate until confirmation and refuses a stale workspace', () => {
    const ws = pair()
    const splitId = entryIds(ws)[0]!
    const request = { kind: 'entry' as const, id: splitId }
    expect(ws.entries).toHaveLength(2)
    expect(confirmEntryClose(ws, ws, request).entries).toHaveLength(1)

    const changed = openNewTab(ws)
    expect(confirmEntryClose(changed, ws, request)).toBe(changed)
  })

  test('bulk close selection includes splits it actually removes', () => {
    const ws = pair()
    const splitId = entryIds(ws)[0]!
    expect(closesSplit(ws, { kind: 'others', id: C })).toBe(true)
    expect(closesSplit(ws, { kind: 'right', id: splitId })).toBe(false)
  })
})

describe('sticky views', () => {
  test('toggles at the group boundary and preserves drag order inside both groups', () => {
    let ws = setSticky(setSticky(withTabs(A, B, C, D), C, true), A, true)
    expect(strip(ws)).toEqual([C, A, B, D])
    ws = moveEntry(ws, A, 0)
    expect(strip(ws)).toEqual([A, C, B, D])
    ws = dropOnStrip(ws, D, 0)
    expect(strip(ws)).toEqual([A, C, D, B])
    expect(moveEntry(ws, C, 4)).toBe(ws)
    ws = setSticky(ws, A, false)
    expect(strip(ws)).toEqual([C, A, D, B])
    ws = dropOnStrip(ws, E, 0)
    expect(strip(ws)).toEqual([C, E, A, D, B])
    expect(setSticky(ws, C, true)).toBe(ws)
  })

  test('ordinary and bulk closes preserve sticky entries, explicit closes remove them', () => {
    let ws = setSticky(pair(), A, true)
    const id = split(ws).id
    expect(closeTab(ws, A)).toBe(ws)
    expect(closeEntry(ws, id)).toBe(ws)
    expect(strip(closeOtherTabs(ws, C))).toEqual([[A, B], C])
    expect(strip(closeTabsToRight(ws, id))).toEqual([[A, B]])
    ws = closeAllTabs(ws)
    expect(strip(ws)).toEqual([[A, B]])
    expect(focusedTab(ws)).toBe(B)
    ws = closeTab(ws, B)
    expect(strip(ws)).toEqual([A])
    expect(closeAllTabs(ws)).toBe(ws)
    ws = closeTab(ws, A, true)
    expect(allTabs(ws)).toEqual([])
    expect(ws.active).toBeNull()
    ws = reopenClosed(ws)
    expect(strip(ws)).toEqual([A])
    expect(isSticky(ws, A)).toBe(false)

    ws = setSticky(pair(), split(pair()).id, true)
    ws = closeEntry(ws, split(ws).id, true)
    expect(strip(ws)).toEqual([C])
    ws = reopenClosed(ws)
    expect(strip(ws)).toEqual([C, [A, B]])
    expect(isSticky(ws, split(ws).id)).toBe(false)
  })

  test('split identities toggle all members, member identities toggle only themselves', () => {
    let ws = pair()
    const id = split(ws).id
    ws = setSticky(ws, id, true)
    expect(isSticky(ws, A)).toBe(true)
    expect(isSticky(ws, B)).toBe(true)
    ws = setSticky(ws, A, false)
    expect(isSticky(ws, A)).toBe(false)
    expect(isSticky(ws, B)).toBe(true)
    expect(isSticky(ws, id)).toBe(true)
    ws = separate(ws, id)
    expect(strip(ws)).toEqual([B, A, C])
    ws = setSticky(ws, B, false)
    expect(strip(ws)).toEqual([B, A, C])
  })

  test('sticky identity follows combine, content drops, move out and separation', () => {
    let ws = setSticky(setSticky(withTabs(A, B, C, D), A, true), B, true)
    ws = combineOnStrip(ws, A, D)
    expect(strip(ws)).toEqual([B, [D, A], C])
    expect(isSticky(ws, split(ws).id)).toBe(true)
    ws = separate(ws, split(ws).id)
    expect(strip(ws)).toEqual([B, A, D, C])
    ws = insertIntoActive(selectEntry(ws, C), A, 0)
    expect(strip(ws)).toEqual([B, [A, C], D])
    ws = dropTab(ws, D, A, 'center')
    expect(strip(ws)).toEqual([B, A, [D, C]])
    expect(isSticky(ws, A)).toBe(true)
    expect(isSticky(ws, split(ws).id)).toBe(false)
    ws = openInSplit(ws, A)
    expect(strip(ws)).toEqual([B, [D, C, A]])
    ws = moveOut(ws, A, 0)
    expect(strip(ws)).toEqual([A, B, [D, C]])
    ws = splitActive(ws)
    expect(isSticky(ws, split(ws).id)).toBe(true)
    ws = replaceWithNew(ws, A)
    expect(strip(ws).slice(0, 2)).toEqual([A, B])
    expect(isSticky(ws, A)).toBe(true)
    expect(isSticky(ws, B)).toBe(true)
    expect(isSticky(ws, split(ws).id)).toBe(false)
  })

  test('sticky launchers are not automatically replaced, alone or in a split', () => {
    let ws = openNewTab(withTabs(A))
    const blank = focusedTab(ws)!
    ws = setSticky(ws, blank, true)
    ws = openTab(ws, B)
    expect(strip(ws)).toEqual([blank, B, A])
    ws = openInSplit(selectEntry(ws, A), blank)
    ws = openTab(ws, C)
    expect(strip(ws)).toEqual([[A, blank], C, B])
    expect(isSticky(ws, blank)).toBe(true)

    ws = setSticky(withTabs(A, AGENTS_HOME_KEY), AGENTS_HOME_KEY, true)
    ws = openTab(ws, S, (key) => key === AGENTS_HOME_KEY)
    expect(strip(ws)).toEqual([AGENTS_HOME_KEY, S, A])
    ws = openInSplit(selectEntry(ws, A), AGENTS_HOME_KEY)
    ws = openTab(ws, D, (key) => key === AGENTS_HOME_KEY)
    expect(strip(ws)).toEqual([[A, AGENTS_HOME_KEY], D, S])
  })

  test('rename carries sticky identity and authoritative removal clears it with a valid survivor', () => {
    let ws = setSticky(setSticky(pair(), A, true), C, true)
    ws = retargetTabs(ws, [{ from: A, to: D }])
    expect(isSticky(ws, D)).toBe(true)
    expect(isSticky(ws, A)).toBe(false)
    ws = closeTabsWhere(ws, (key) => key === D)
    expect(strip(ws)).toEqual([C, B])
    expect(focusedTab(ws)).toBe(B)
    ws = openTab(ws, D)
    expect(isSticky(ws, D)).toBe(false)
    ws = closeTabsWhere(selectEntry(ws, C), (key) => key === C)
    expect(focusedTab(ws)).toBe(B)
    ws = openTab(ws, C)
    expect(isSticky(ws, C)).toBe(false)
    expect(closeTabsWhere(ws, () => true).active).toBeNull()
  })
})

describe('pairDocumentSession', () => {
  const session = sessionKey({ owner: 'claude', id: 'pairing' })

  test('places the session on the right of the source document', () => {
    const result = pairDocumentSession(withTabs(A, B), A, session)
    expect(result.entries).toHaveLength(2)
    expect(result.entries.find(isSplit)).toMatchObject({ views: [A, session] })
    expect(allTabs(result)).toHaveLength(3)
  })

  test('keeps former split siblings together in their own remaining entry', () => {
    const original = openInSplit(pair(), C)
    const sourceSplit = activeSplit(original)!
    const result = pairDocumentSession(original, B, session)
    expect(
      result.entries.some(
        (entry) => isSplit(entry) && entry.views.includes(A) && entry.views.includes(C),
      ),
    ).toBe(true)
    expect(result.entries.find((entry) => isSplit(entry) && entry.views.includes(B))).toMatchObject(
      { views: [B, session] },
    )
    expect(result.sticky).toEqual(original.sticky)
    expect(sourceSplit.views.every((key) => allTabs(result).includes(key))).toBe(true)
  })

  test('moves an already-open session into the new pair only once', () => {
    const result = pairDocumentSession(withTabs(A, B, session), A, session)
    expect(allTabs(result).filter((key) => key === session)).toHaveLength(1)
    expect(result.entries.find(isSplit)).toMatchObject({ views: [A, session] })
  })

  test('leaves the workspace unchanged when the source document is absent', () => {
    const original = withTabs(B)
    expect(pairDocumentSession(original, A, session)).toBe(original)
  })
})

test('sidebar destinations suspend a split without becoming tabs and selecting its member resumes it', () => {
  const original = setShares(pair(), pair().active!, [0.25, 0.75])
  for (const destination of ['holi:board', 'holi:apps', 'holi:app:mail']) {
    const visited = openInSplit(original, destination)
    expect(visited.entries).toEqual(original.entries)
    expect(visited.active).toBe(original.active)
    expect(visited.closed).toEqual(original.closed)
    expect(allTabs(visited)).toEqual(allTabs(original))
    expect(visited).toMatchObject({ destination })
    expect(focusedView(visited)).toBe(destination)
    expect(presentedEntry(visited)).toBe(destination)
    expect(focusedTab(visited)).toBe(focusedTab(original))
    expect(openTab(visited, focusedTab(original)!)).toMatchObject({
      entries: original.entries,
      active: original.active,
      destination: null,
      recent: [destination],
    })
    expect(selectEntry(visited, original.active!)).toMatchObject({
      entries: original.entries,
      active: original.active,
      destination: null,
      recent: [destination],
    })
  }
})

test('maintenance changes a suspended workspace without leaving its destination', () => {
  const ws = openTab(openInSplit(withTabs(A), S), 'holi:app:mail')
  const resized = setShares(ws, ws.active!, [0.2, 0.8])
  const moved = retargetTabs(resized, [{ from: A, to: B }])
  const closed = closeTab(moved, S, true)
  expect(focusedView(closed)).toBe('holi:app:mail')
  expect(allTabs(closed)).toEqual([B])
  expect(focusedView(openTab(closed, B))).toBe(B)
})

test('destination drops cannot join, replace, combine or reorder workspace tabs', () => {
  const ws = pair()
  const destination = 'holi:board'
  for (const result of [
    dropTab(ws, destination, A, 'center'),
    dropTab(ws, destination, A, 'left'),
    insertIntoActive(ws, destination, 0),
    dropOnStrip(ws, destination, 0),
    combineOnStrip(ws, destination, ws.active!),
  ]) {
    expect(result).toEqual(ws)
  }
})

test('opening a regular file from a destination does not fill a hidden split launcher', () => {
  const saved = splitActive(withTabs(A))
  const visited = openTab(saved, 'holi:board')
  const next = openInSplit(visited, B)
  expect(next.destination).toBeNull()
  expect(next.entries).toEqual([...saved.entries, B])
  expect(focusedView(next)).toBe(B)
})
