import { describe, expect, test } from 'vitest'

import {
  activeSplit,
  allTabs,
  emptyWorkspace,
  entryViews,
  focusedTab,
  openInSplit,
  openNewTab,
  openTab,
  setShares,
  trackRecent,
  type ShellWorkspace,
} from '../shell-workspace'
import { APPS_KEY, BOARD_KEY, GRAPH_KEY, SETTINGS_KEY, sessionKey, tabKey } from '../tab-descriptor'
import {
  activeSpace,
  addSpace,
  decodeSpaces,
  defaultSpaces,
  encodeSpaces,
  moveTabToSpace,
  removeSpace,
  renameSpace,
  selectSpace,
  stepSpace,
  updateActive,
  updateEvery,
  vaultTabs,
  type VaultSpaces,
} from '../spaces'

const A = 'Notes/A.md'
const B = 'Notes/B.md'
const C = 'Notes/C.md'
const D = 'Notes/D.md'
const APP = 'Apps/Budget.app'
const MAIL = tabKey({ kind: 'app', id: 'mail' })
const SESSION = sessionKey({ owner: 'agent', id: 's1' })
const TERMINAL = tabKey({ kind: 'surface', surface: 'terminal', id: 't1' })
const NEW = tabKey({ kind: 'new', n: 1 })

function tabs(...keys: string[]): ShellWorkspace {
  return keys.reduce((ws, key) => openTab(ws, key), emptyWorkspace())
}

/** `keys` as one split, the last of them focused. */
function splitOf(first: string, ...rest: string[]): ShellWorkspace {
  return rest.reduce((ws, key) => openInSplit(ws, key), tabs(first))
}

/** Spaces `a`, `b`, `c`… holding the workspaces given, `active` in front. */
function spacesOf(active: string, ...workspaces: ShellWorkspace[]): VaultSpaces {
  return {
    active,
    spaces: workspaces.map((ws, i) => {
      const id = String.fromCharCode(97 + i)
      return { id, name: id.toUpperCase(), ws }
    }),
  }
}

/** Each space's strip as views: a tab's key, a split's keys. */
function strips(vs: VaultSpaces): Record<string, (string | string[])[]> {
  return Object.fromEntries(
    vs.spaces.map((s) => [
      s.id,
      s.ws.entries.map((e) => (typeof e === 'string' ? e : entryViews(e))),
    ]),
  )
}

function wsOf(vs: VaultSpaces, id: string): ShellWorkspace {
  return vs.spaces.find((s) => s.id === id)!.ws
}

describe('defaultSpaces and activeSpace', () => {
  test('a vault starts with one empty space named Main, in front', () => {
    const vs = defaultSpaces('one')
    expect(vs).toEqual({
      active: 'one',
      spaces: [{ id: 'one', name: 'Main', ws: emptyWorkspace() }],
    })
    expect(activeSpace(vs)).toBe(vs.spaces[0])
  })

  test('the active space is the one `active` names', () => {
    const vs = spacesOf('b', tabs(A), tabs(B))
    expect(activeSpace(vs).id).toBe('b')
  })
})

describe('updateActive', () => {
  test('changes the active space only', () => {
    const vs = spacesOf('b', tabs(A), tabs(B))
    const next = updateActive(vs, (ws) => openTab(ws, C))
    expect(strips(next)).toEqual({ a: [A], b: [B, C] })
    expect(next.active).toBe('b')
    expect(next.spaces[0]).toBe(vs.spaces[0])
  })

  test('a change that changes nothing is the same spaces', () => {
    const vs = spacesOf('a', tabs(A), tabs(B))
    expect(updateActive(vs, (ws) => ws)).toBe(vs)
  })

  test.each([
    ['a session', SESSION],
    ['a surface tab', TERMINAL],
  ])('%s open in another space is selected there instead of opening twice', (_what, key) => {
    const vs = spacesOf('a', tabs(A), tabs(key, B))
    const next = updateActive(vs, (ws) => openTab(openTab(ws, C), key))
    expect(next.active).toBe('b')
    expect(focusedTab(wsOf(next, 'b'))).toBe(key)
    // The change is given up whole: C did not open either.
    expect(strips(next)).toEqual({ a: [A], b: [key, B] })
  })

  test('a session that is a member of another space’s split is focused in it', () => {
    const vs = spacesOf('a', tabs(A), openTab(splitOf(SESSION, B), C))
    const next = updateActive(vs, (ws) => openTab(ws, SESSION))
    expect(next.active).toBe('b')
    expect(activeSplit(wsOf(next, 'b'))?.focused).toBe(SESSION)
    expect(strips(next)).toEqual({ a: [A], b: [[SESSION, B], C] })
  })

  test('a session no other space holds opens in the active one', () => {
    const vs = spacesOf('a', tabs(A), tabs(B))
    const next = updateActive(vs, (ws) => openTab(ws, SESSION))
    expect(strips(next)).toEqual({ a: [A, SESSION], b: [B] })
    expect(next.active).toBe('a')
  })

  test('a session already in the active space is not sent elsewhere', () => {
    const vs = spacesOf('a', tabs(SESSION, A), tabs(B))
    const next = updateActive(vs, (ws) => openTab(ws, SESSION))
    expect(next.active).toBe('a')
    expect(focusedTab(wsOf(next, 'a'))).toBe(SESSION)
  })

  test.each([
    ['a document', A],
    ['a vault app', APP],
    ['the board', BOARD_KEY],
  ])('%s is per space: it opens here though another space has it', (_what, key) => {
    const vs = spacesOf('a', tabs(B), tabs(key))
    const next = updateActive(vs, (ws) => openTab(ws, key))
    expect(strips(next)).toEqual({ a: [B, key], b: [key] })
    expect(next.active).toBe('a')
  })
})

describe('updateEvery', () => {
  test('applies the change to every space', () => {
    const vs = spacesOf('a', tabs(A), tabs(B))
    const next = updateEvery(vs, (ws) => openTab(ws, C))
    expect(strips(next)).toEqual({ a: [A, C], b: [B, C] })
    expect(next.active).toBe('a')
  })

  test('keeps the spaces it did not change, and is the same spaces for a no-op', () => {
    const vs = spacesOf('a', tabs(A), tabs(B))
    const next = updateEvery(vs, (ws) => (allTabs(ws).includes(A) ? openTab(ws, C) : ws))
    expect(next.spaces[1]).toBe(vs.spaces[1])
    expect(updateEvery(vs, (ws) => ws)).toBe(vs)
  })
})

describe('addSpace', () => {
  test('goes in after the active space, empty, and comes forward', () => {
    const vs = spacesOf('a', tabs(A), tabs(B))
    const next = addSpace(vs, 'n', 'Launch')
    expect(next.spaces.map((s) => s.id)).toEqual(['a', 'n', 'b'])
    expect(next.active).toBe('n')
    expect(activeSpace(next)).toEqual({ id: 'n', name: 'Launch', ws: emptyWorkspace() })
  })
})

describe('renameSpace', () => {
  test('names the space, trimmed', () => {
    const vs = spacesOf('a', tabs(A), tabs(B))
    const next = renameSpace(vs, 'b', '  Launch ')
    expect(next.spaces.map((s) => s.name)).toEqual(['A', 'Launch'])
    expect(next.spaces[0]).toBe(vs.spaces[0])
  })

  test.each([
    ['an empty name', 'b', ''],
    ['a blank name', 'b', '   '],
    ['the name it has', 'b', ' B '],
    ['an unknown space', 'x', 'Launch'],
  ])('%s changes nothing', (_what, id, name) => {
    const vs = spacesOf('a', tabs(A), tabs(B))
    expect(renameSpace(vs, id, name)).toBe(vs)
  })
})

describe('removeSpace', () => {
  test('its tabs go to the end of the space before it, which keeps its tab in front', () => {
    const vs = spacesOf('a', tabs(A, B), openTab(tabs(C), SESSION), tabs(D))
    const next = removeSpace(vs, 'b')
    expect(strips(next)).toEqual({ a: [A, B, C, SESSION], c: [D] })
    expect(focusedTab(wsOf(next, 'a'))).toBe(B)
    expect(next.active).toBe('a')
  })

  test('the first space’s tabs go to the one after it', () => {
    const vs = spacesOf('b', tabs(A), tabs(B), tabs(C))
    const next = removeSpace(vs, 'a')
    expect(strips(next)).toEqual({ b: [B, A], c: [C] })
    expect(next.active).toBe('b')
  })

  test('the active space gone, its neighbour is in front', () => {
    const vs = spacesOf('a', tabs(A), tabs(B))
    expect(removeSpace(vs, 'a').active).toBe('b')
    expect(removeSpace(selectSpace(vs, 'b'), 'b').active).toBe('a')
  })

  test('another space gone, the active one stays in front', () => {
    const vs = spacesOf('c', tabs(A), tabs(B), tabs(C))
    expect(removeSpace(vs, 'b').active).toBe('c')
  })

  test('New tabs stay behind, and a split’s members move as single tabs', () => {
    const vs = spacesOf('a', tabs(A), openNewTab(splitOf(B, C)))
    const next = removeSpace(vs, 'b')
    expect(strips(next)).toEqual({ a: [A, B, C] })
  })

  test('a tab the neighbour has open already is not opened twice', () => {
    const vs = spacesOf('a', tabs(A, B), tabs(B, C))
    const next = removeSpace(vs, 'b')
    expect(strips(next)).toEqual({ a: [A, B, C] })
    expect(focusedTab(wsOf(next, 'a'))).toBe(B)
  })

  test('a neighbour with nothing open shows the tab that was in front', () => {
    const vs = spacesOf('a', emptyWorkspace(), openTab(tabs(A, B, C), B))
    const next = removeSpace(vs, 'b')
    expect(strips(next)).toEqual({ a: [A, B, C] })
    expect(focusedTab(wsOf(next, 'a'))).toBe(B)
  })

  test('the moved tabs are not offered to Reopen closed tab', () => {
    const vs = spacesOf('a', tabs(A), tabs(B))
    expect(wsOf(removeSpace(vs, 'b'), 'a').closed).toEqual([])
  })

  test.each([
    ['the last space', defaultSpaces('a'), 'a'],
    ['an unknown space', spacesOf('a', tabs(A), tabs(B)), 'x'],
  ])('%s cannot be removed', (_what, vs, id) => {
    expect(removeSpace(vs, id)).toBe(vs)
  })
})

describe('selectSpace and stepSpace', () => {
  test('selectSpace brings a space forward', () => {
    const vs = spacesOf('a', tabs(A), tabs(B))
    const next = selectSpace(vs, 'b')
    expect(next.active).toBe('b')
    expect(next.spaces).toBe(vs.spaces)
  })

  test.each([
    ['the active space', 'a'],
    ['an unknown space', 'x'],
  ])('selecting %s changes nothing', (_what, id) => {
    const vs = spacesOf('a', tabs(A), tabs(B))
    expect(selectSpace(vs, id)).toBe(vs)
  })

  test.each([
    ['a', 1, 'b'],
    ['c', 1, 'a'],
    ['a', -1, 'c'],
    ['b', -1, 'a'],
    ['a', 5, 'c'],
  ])('from %s, a step of %i lands on %s, wrapping', (from, step, to) => {
    const vs = spacesOf(from, tabs(A), tabs(B), tabs(C))
    expect(stepSpace(vs, step).active).toBe(to)
  })

  test('a step that lands where it started changes nothing', () => {
    const one = defaultSpaces('a')
    expect(stepSpace(one, 1)).toBe(one)
    const vs = spacesOf('a', tabs(A), tabs(B))
    expect(stepSpace(vs, 2)).toBe(vs)
  })
})

describe('moveTabToSpace', () => {
  test('a tab leaves the active space for the other, in front there', () => {
    const vs = spacesOf('a', tabs(A, B), tabs(C, D))
    const next = moveTabToSpace(vs, B, 'b')
    expect(strips(next)).toEqual({ a: [A], b: [C, D, B] })
    expect(focusedTab(wsOf(next, 'b'))).toBe(B)
    expect(next.active).toBe('a')
    // Moved, not closed: Reopen closed tab must not bring back a second one.
    expect(wsOf(next, 'a').closed).toEqual([])
  })

  test('a split’s member leaves its split, which turns back into a tab', () => {
    const vs = spacesOf('a', splitOf(A, SESSION), tabs(C))
    const next = moveTabToSpace(vs, SESSION, 'b')
    expect(strips(next)).toEqual({ a: [A], b: [C, SESSION] })
    expect(vaultTabs(next).filter((key) => key === SESSION)).toHaveLength(1)
  })

  test('a document the other space has open already is selected there', () => {
    const vs = spacesOf('a', tabs(A, B), tabs(B, C))
    const next = moveTabToSpace(vs, B, 'b')
    expect(strips(next)).toEqual({ a: [A], b: [B, C] })
    expect(focusedTab(wsOf(next, 'b'))).toBe(B)
  })

  test.each([
    ['to the active space', A, 'a'],
    ['to an unknown space', A, 'x'],
    ['of a tab the active space does not hold', C, 'b'],
    ['of a New tab', NEW, 'b'],
  ])('a move %s changes nothing', (_what, key, to) => {
    const vs = spacesOf('a', openTab(tabs(A), NEW), tabs(C))
    expect(moveTabToSpace(vs, key, to)).toBe(vs)
  })
})

describe('vaultTabs', () => {
  test('every space’s views, each once', () => {
    const vs = spacesOf('a', openTab(splitOf(A, B), SESSION), tabs(B, C))
    expect(vaultTabs(vs)).toEqual([A, B, SESSION, C])
  })
})

describe('encodeSpaces and decodeSpaces', () => {
  /** What storage does to a value between two runs of the app. */
  function stored(vs: VaultSpaces): unknown {
    return JSON.parse(JSON.stringify(encodeSpaces(vs)))
  }

  test('documents, the views and a split come back as they were', () => {
    const split = splitOf(A, B)
    const first = setShares(openTab(split, APP), activeSplit(split)!.id, [1, 3])
    const vs: VaultSpaces = {
      active: 'b',
      spaces: [
        { id: 'a', name: 'Main', ws: trackRecent(openTab(first, B)) },
        {
          id: 'b',
          name: 'Launch',
          ws: trackRecent(tabs(BOARD_KEY, APPS_KEY, GRAPH_KEY, MAIL, SETTINGS_KEY, C)),
        },
      ],
    }
    expect(decodeSpaces(stored(vs))).toEqual(vs)
  })

  test('the stored shape', () => {
    const vs = spacesOf('a', openTab(splitOf(A, B), C), emptyWorkspace())
    expect(stored(vs)).toEqual({
      active: 'a',
      spaces: [
        {
          id: 'a',
          name: 'A',
          active: C,
          entries: [{ views: [A, B], shares: [0.5, 0.5], focused: B }, C],
        },
        { id: 'b', name: 'B', active: null, entries: [] },
      ],
    })
  })

  test('New tabs, sessions and surface tabs are not kept', () => {
    const vs = spacesOf('a', openNewTab(tabs(A, SESSION, TERMINAL, B)))
    const back = decodeSpaces(stored(vs))!
    expect(strips(back)).toEqual({ a: [A, B] })
    // The tab in front was not kept, so its neighbour is.
    expect(focusedTab(wsOf(back, 'a'))).toBe(B)
  })

  test.each([
    ['one member that is kept is that tab', splitOf(A, SESSION), [A]],
    ['no member that is kept is dropped', openTab(splitOf(SESSION, TERMINAL), A), [A]],
    ['two members that are kept is a split of those', splitOf(A, SESSION, B), [[A, B]]],
  ])('a split with %s', (_what, ws, strip) => {
    const back = decodeSpaces(stored(spacesOf('a', ws)))!
    expect(strips(back)).toEqual({ a: strip })
  })

  test('split ids and the count behind them are rebuilt', () => {
    // Two New tabs first, so the split's own number is 3 before the restart.
    const ws = openInSplit(openTab(openNewTab(openNewTab(emptyWorkspace())), A), B)
    expect(activeSplit(ws)!.id).toBe('holi:split:3')
    const back = wsOf(decodeSpaces(stored(spacesOf('a', ws)))!, 'a')
    expect(activeSplit(back)!.id).toBe('holi:split:1')
    expect(back.seq).toBe(1)
    expect(back.recent).toEqual(['holi:split:1'])
  })

  test('a stored `active` that names no space falls back to the first', () => {
    const raw = { ...(stored(spacesOf('b', tabs(A), tabs(B))) as object), active: 'gone' }
    expect(decodeSpaces(raw)?.active).toBe('a')
  })

  const space = { id: 'a', name: 'Main', active: A, entries: [A] }
  const split = { views: [A, B], shares: [0.5, 0.5], focused: A }
  const withEntries = (...entries: unknown[]) => ({
    active: 'a',
    spaces: [{ ...space, entries }],
  })

  // The malformed cases below are each one step from these, so it is that
  // step they are refused for.
  test.each<[string, unknown]>([
    ['a space with a tab', { active: 'a', spaces: [space] }],
    ['a space with a split', withEntries(split)],
    ['a tab and a split of two others', withEntries(A, { ...split, views: [B, C], focused: B })],
    ['a space with nothing in front', { active: 'a', spaces: [{ ...space, active: null }] }],
  ])('%s is read', (_what, raw) => {
    expect(decodeSpaces(raw)).not.toBeNull()
  })

  test('a split’s shares are read as proportions', () => {
    const back = decodeSpaces(withEntries({ ...split, shares: [2, 6] }))!
    expect(activeSplit(wsOf(back, 'a'))).toMatchObject({ shares: [0.25, 0.75], focused: A })
  })

  test.each<[string, unknown]>([
    ['nothing stored', null],
    ['a string', 'spaces'],
    ['a list', [space]],
    ['no spaces key', { active: 'a' }],
    ['no spaces', { active: 'a', spaces: [] }],
    ['spaces that are not a list', { active: 'a', spaces: { a: space } }],
    ['a space that is not an object', { active: 'a', spaces: ['a'] }],
    ['a space without an id', { active: 'a', spaces: [{ ...space, id: undefined }] }],
    ['a space without a name', { active: 'a', spaces: [{ ...space, name: 7 }] }],
    ['two spaces with one id', { active: 'a', spaces: [space, space] }],
    ['entries that are not a list', { active: 'a', spaces: [{ ...space, entries: A }] }],
    ['a tab in front that is a number', { active: 'a', spaces: [{ ...space, active: 1 }] }],
    ['a tab in front that is not open', { active: 'a', spaces: [{ ...space, active: B }] }],
    ['an entry that is a number', withEntries(A, 7)],
    ['an entry that is null', withEntries(A, null)],
    ['an empty key', withEntries(A, '')],
    ['a session tab', withEntries(A, SESSION)],
    ['a surface tab', withEntries(A, TERMINAL)],
    ['a New tab', withEntries(A, NEW)],
    ['a key no tab kind parses', withEntries(A, 'holi:nonsense')],
    ['a tab stored twice', withEntries(A, A)],
    ['a split of one view', withEntries(A, { views: [B], shares: [1], focused: B })],
    [
      'a split of five views',
      withEntries(A, {
        views: [B, C, D, APP, MAIL],
        shares: [1, 1, 1, 1, 1],
        focused: B,
      }),
    ],
    ['a split whose views are not strings', withEntries(A, { ...split, views: [B, 2] })],
    ['a split holding a view twice', withEntries(A, { ...split, views: [B, B], focused: B })],
    ['a split holding a session', withEntries(A, { ...split, views: [B, SESSION], focused: B })],
    ['a split holding a tab that is open', withEntries(A, split)],
    ['a split with a share missing', withEntries(A, { views: [B, C], shares: [1], focused: B })],
    [
      'a split with a share of nothing',
      withEntries(A, { views: [B, C], shares: [1, 0], focused: B }),
    ],
    [
      'a split with a share that is not a number',
      withEntries(A, { views: [B, C], shares: [1, '1'], focused: B }),
    ],
    [
      'a split focused on a view it does not hold',
      withEntries(A, { views: [B, C], shares: [1, 1], focused: D }),
    ],
  ])('%s is malformed', (_what, raw) => {
    expect(decodeSpaces(raw)).toBeNull()
  })
})
