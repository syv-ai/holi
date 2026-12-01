import { describe, expect, test } from 'vitest'

import {
  activeSplit,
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
import { decodeWorkspace, encodeWorkspace, workspaceFromSpaces } from '../stored-tabs'
import { APPS_KEY, BOARD_KEY, GRAPH_KEY, SETTINGS_KEY, sessionKey, tabKey } from '../tab-descriptor'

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

/** The strip as views: a tab's key, a split's keys. */
function strip(ws: ShellWorkspace): (string | string[])[] {
  return ws.entries.map((e) => (typeof e === 'string' ? e : entryViews(e)))
}

/** What storage does to a value between two runs of the app. */
function stored(ws: ShellWorkspace): unknown {
  return JSON.parse(JSON.stringify(encodeWorkspace(ws)))
}

describe('encodeWorkspace and decodeWorkspace', () => {
  test('documents, the views and a split come back as they were', () => {
    const split = splitOf(A, B)
    const first = setShares(openTab(split, APP), activeSplit(split)!.id, [1, 3])
    const ws = trackRecent(openTab(first, B))
    expect(decodeWorkspace(stored(ws))).toEqual(ws)
    const views = trackRecent(tabs(BOARD_KEY, APPS_KEY, GRAPH_KEY, MAIL, SETTINGS_KEY, C))
    expect(decodeWorkspace(stored(views))).toEqual(views)
  })

  test('the stored shape', () => {
    expect(stored(openTab(splitOf(A, B), C))).toEqual({
      active: C,
      entries: [{ views: [A, B], shares: [0.5, 0.5], focused: B }, C],
    })
    expect(stored(emptyWorkspace())).toEqual({ active: null, entries: [] })
  })

  test('New tabs, sessions and surface tabs are not kept', () => {
    const back = decodeWorkspace(stored(openNewTab(tabs(A, SESSION, TERMINAL, B))))!
    expect(strip(back)).toEqual([A, B])
    // The tab in front was not kept, so its neighbour is.
    expect(focusedTab(back)).toBe(B)
  })

  test.each([
    ['one member that is kept is that tab', splitOf(A, SESSION), [A]],
    ['no member that is kept is dropped', openTab(splitOf(SESSION, TERMINAL), A), [A]],
    ['two members that are kept is a split of those', splitOf(A, SESSION, B), [[A, B]]],
  ])('a split with %s', (_what, ws, expected) => {
    expect(strip(decodeWorkspace(stored(ws))!)).toEqual(expected)
  })

  test('split ids and the count behind them are rebuilt', () => {
    // Two New tabs first, so the split's own number is 3 before the restart.
    const ws = openInSplit(openTab(openNewTab(openNewTab(emptyWorkspace())), A), B)
    expect(activeSplit(ws)!.id).toBe('holi:split:3')
    const back = decodeWorkspace(stored(ws))!
    expect(activeSplit(back)!.id).toBe('holi:split:1')
    expect(back.seq).toBe(1)
    expect(back.recent).toEqual(['holi:split:1'])
  })

  const split = { views: [A, B], shares: [0.5, 0.5], focused: A }
  const withEntries = (...entries: unknown[]) => ({ active: A, entries })

  // The malformed cases below are each one step from these, so it is that
  // step they are refused for.
  test.each<[string, unknown]>([
    ['a tab', withEntries(A)],
    ['a split', withEntries(split)],
    ['a tab and a split of two others', withEntries(A, { ...split, views: [B, C], focused: B })],
    ['nothing in front', { active: null, entries: [A] }],
  ])('%s is read', (_what, raw) => {
    expect(decodeWorkspace(raw)).not.toBeNull()
  })

  test('a split’s shares are read as proportions', () => {
    const back = decodeWorkspace(withEntries({ ...split, shares: [2, 6] }))!
    expect(activeSplit(back)).toMatchObject({ shares: [0.25, 0.75], focused: A })
  })

  test.each<[string, unknown]>([
    ['nothing stored', null],
    ['a string', 'tabs'],
    ['a list', [A]],
    ['entries that are not a list', { active: A, entries: A }],
    ['a tab in front that is a number', { active: 1, entries: [A] }],
    ['a tab in front that is not open', { active: B, entries: [A] }],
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
      withEntries(A, { views: [B, C, D, APP, MAIL], shares: [1, 1, 1, 1, 1], focused: B }),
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
    expect(decodeWorkspace(raw)).toBeNull()
  })
})

describe('workspaceFromSpaces', () => {
  /** What an older Holi stored: spaces `a`, `b`… holding the strips given. */
  function spaces(active: string, ...strips: ShellWorkspace[]): unknown {
    return {
      active,
      spaces: strips.map((ws, i) => {
        const id = String.fromCharCode(97 + i)
        return { id, name: id.toUpperCase(), ...(stored(ws) as object) }
      }),
    }
  }

  test('the space in front comes first, as it was, and the others follow it as tabs', () => {
    const ws = workspaceFromSpaces(spaces('b', tabs(A), openTab(splitOf(B, C), D)))!
    expect(strip(ws)).toEqual([[B, C], D, A])
    expect(focusedTab(ws)).toBe(D)
    expect(ws.closed).toEqual([])
  })

  test('a split in a space behind comes as its members, each once', () => {
    const ws = workspaceFromSpaces(spaces('a', tabs(A, B), splitOf(B, C)))!
    expect(strip(ws)).toEqual([A, B, C])
    expect(focusedTab(ws)).toBe(B)
  })

  test('with nothing in front there, the view in front of the next space is', () => {
    const ws = workspaceFromSpaces(spaces('a', emptyWorkspace(), openTab(tabs(A, B), A)))!
    expect(strip(ws)).toEqual([A, B])
    expect(focusedTab(ws)).toBe(A)
  })

  test('an `active` that names no space starts from the first', () => {
    const raw = { ...(spaces('b', tabs(A), tabs(B)) as object), active: 'gone' }
    expect(strip(workspaceFromSpaces(raw)!)).toEqual([A, B])
  })

  test('a space that does not read is left out', () => {
    const raw = spaces('a', tabs(A), tabs(B)) as { spaces: unknown[] }
    raw.spaces.push({ id: 'c', name: 'C', active: SESSION, entries: [SESSION] }, 'c')
    expect(strip(workspaceFromSpaces(raw)!)).toEqual([A, B])
  })

  test.each<[string, unknown]>([
    ['nothing stored', null],
    ['no spaces key', { active: 'a' }],
    ['no spaces', { active: 'a', spaces: [] }],
    ['no space that reads', { active: 'a', spaces: [{ id: 'a', entries: [SESSION] }] }],
  ])('%s is no strip', (_what, raw) => {
    expect(workspaceFromSpaces(raw)).toBeNull()
  })
})
