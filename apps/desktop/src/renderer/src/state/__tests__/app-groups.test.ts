import { expect, test } from 'vitest'

import {
  AGENTS_APP,
  closeInApp,
  dockApps,
  FILES_APP,
  groupApps,
  listOf,
  moveApp,
} from '../app-groups'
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

test('a New tab is an item of Files', () => {
  const ws = workspace(open(A), openNewTab)
  expect(groupApps(ws).map((group) => [group.id, group.members.length])).toEqual([[FILES_APP, 2]])
})

test.each([
  [null, 'documents'],
  [A, 'documents'],
  [tabKey({ kind: 'new', n: 1 }), 'documents'],
  [S, 'agents'],
  [AGENTS_HOME_KEY, 'agents'],
  [BOARD_KEY, null],
  [PAGE_1, null],
  [MAIL, null],
  [CRM, null],
])('the app of %s keeps the list %s in the sidebar', (key, list) => {
  expect(listOf(key)).toBe(list)
})

test('the dock holds the apps that are always there, then the other open ones', () => {
  const ws = workspace(open(PAGE_1), open(A), open(MAIL), open(B))
  const { apps } = dockApps(ws, [FILES_APP, BOARD_KEY], [])
  expect(apps.map((app) => [app.id, app.group?.members ?? null])).toEqual([
    [FILES_APP, [A, B]],
    [BOARD_KEY, null],
    [BROWSER, [PAGE_1]],
    [MAIL, [MAIL]],
  ])
})

test('a kept view of its own is an app in the dock; a kept document is a shortcut', () => {
  const { apps, shortcuts } = dockApps(workspace(open(CRM)), [FILES_APP], [CRM, A])
  expect(apps.map((app) => app.id)).toEqual([FILES_APP, CRM])
  expect(shortcuts).toEqual([A])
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

test('closing the item in front hands over inside its app while it holds another', () => {
  // B opened from the board stands after it: the entries are A, board, B.
  const ws = workspace(open(A), open(BOARD_KEY), open(B), select(A))
  expect(closeInApp(ws, A).active).toBe(B)
  const last = workspace(() => ws, select(B))
  expect(closeInApp(last, B).active).toBe(A)
})

test("an app's last item, and an item behind, close as any entry does", () => {
  const ws = workspace(open(A), open(BOARD_KEY))
  expect(closeInApp(ws, BOARD_KEY).active).toBe(A)
  expect(closeInApp(ws, A).active).toBe(BOARD_KEY)
})

test('an app moves along the strip with every item it holds, in their order', () => {
  const ws = workspace(open(A), open(BOARD_KEY), open(B), open(MAIL))
  const order = (w: ShellWorkspace) => groupApps(w).map((group) => [group.id, group.members])
  expect(order(moveApp(ws, B, null))).toEqual([
    [BOARD_KEY, [BOARD_KEY]],
    [MAIL, [MAIL]],
    [FILES_APP, [A, B]],
  ])
  expect(order(moveApp(ws, A, MAIL))).toEqual([
    [BOARD_KEY, [BOARD_KEY]],
    [FILES_APP, [A, B]],
    [MAIL, [MAIL]],
  ])
})

test('an app dropped where it stands is the same workspace', () => {
  const ws = workspace(open(A), open(B), open(BOARD_KEY))
  expect(moveApp(ws, B, A)).toBe(ws)
  expect(moveApp(ws, A, BOARD_KEY)).toBe(ws)
  expect(moveApp(ws, BOARD_KEY, null)).toBe(ws)
  expect(moveApp(ws, C, null)).toBe(ws)
})
