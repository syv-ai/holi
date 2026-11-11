import { expect, test } from 'vitest'

import { FILES_APP, AGENTS_APP, groupApps } from '../app-groups'
import {
  emptyWorkspace,
  openInSplit,
  openNewTab,
  openTab,
  selectEntry,
  trackRecent,
  type ShellWorkspace,
} from '../shell-workspace'
import { AGENTS_HOME_KEY, BOARD_KEY, sessionKey, tabKey } from '../tab-descriptor'

const A = 'Notes/A.md'
const B = 'Notes/B.md'
const C = 'Notes/C.md'
const S = sessionKey({ owner: 'chat', id: 's1' })
const PAGE_1 = tabKey({ kind: 'surface', surface: 'browser', id: 'p1' })
const PAGE_2 = tabKey({ kind: 'surface', surface: 'browser', id: 'p2' })
const BROWSER = tabKey({ kind: 'surface', surface: 'browser' })
const MAIL = tabKey({ kind: 'app', id: 'mail' })
const CRM = 'Apps/crm.app'

/** The workspace after each change, with recency kept as the atom keeps it. */
function workspace(...changes: ((ws: ShellWorkspace) => ShellWorkspace)[]): ShellWorkspace {
  return changes.reduce((ws, change) => trackRecent(change(ws)), emptyWorkspace())
}

const open = (key: string) => (ws: ShellWorkspace) => openTab(ws, key)
const select = (id: string) => (ws: ShellWorkspace) => selectEntry(ws, id)

test.each([
  [A, FILES_APP],
  [S, AGENTS_APP],
  [AGENTS_HOME_KEY, AGENTS_APP],
  [PAGE_1, BROWSER],
  [BROWSER, BROWSER],
  [BOARD_KEY, BOARD_KEY],
  [MAIL, MAIL],
  [CRM, CRM],
])('%s belongs to the app %s', (key, app) => {
  expect(groupApps(workspace(open(key))).map((group) => group.id)).toEqual([app])
})

test('every New tab is one app', () => {
  const ws = workspace(open(A), openNewTab, select(A), openNewTab)
  const groups = groupApps(ws)
  expect(groups.map((group) => group.members.length)).toEqual([1, 2])
})

test('documents are one app, standing where its first item does', () => {
  const ws = workspace(open(A), open(BOARD_KEY), open(B), open(PAGE_1), open(PAGE_2))
  expect(groupApps(ws).map((group) => [group.id, group.members])).toEqual([
    [FILES_APP, [A, B]],
    [BOARD_KEY, [BOARD_KEY]],
    [BROWSER, [PAGE_1, PAGE_2]],
  ])
})

test('an app shows the item in front, else the one last in front', () => {
  const ws = workspace(open(A), open(B), open(C), select(A), open(BOARD_KEY))
  const files = groupApps(ws).find((group) => group.id === FILES_APP)
  expect(files?.current).toBe(A)
  const later = workspace(() => ws, select(B))
  expect(groupApps(later).find((group) => group.id === FILES_APP)?.current).toBe(B)
})

test('a split is an app of its own, and its members leave their apps', () => {
  const ws = workspace(open(A), open(B), open(C), select(A), (w) => openInSplit(w, B))
  const groups = groupApps(ws)
  const split = ws.entries.find((entry) => typeof entry !== 'string')
  expect(typeof split).toBe('object')
  expect(groups.map((group) => group.members)).toEqual([[ws.active], [C]])
  expect(groups[0]?.id).toBe(ws.active)
})
