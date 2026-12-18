import { createStore } from 'jotai'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import {
  openTabAtom,
  openTabDescriptorsAtom,
  shellWorkspaceAtom,
  subscribeToWorkspaces,
  updateWorkspaceAtom,
  workspaceOfAtom,
} from '../shell-tabs'
import {
  allTabs,
  closeTab,
  emptyWorkspace,
  openInSplit,
  openNewTab,
  openTab,
  setShares,
  setSticky,
  type ShellWorkspace,
} from '../shell-workspace'
import { tabKey, type TabDescriptor } from '../tab-descriptor'
import { navigationEpochAtom } from '../navigation'
import { activeRemoteAtom } from '../vaults'
import { installedPluginsAtom } from '@/state/plugins'

beforeEach(() => localStorage.clear())
afterEach(() => vi.restoreAllMocks())

const remote = 'demo/first'
const storageKey = `holi.workspace.${remote}`

function launch(selected = remote) {
  const store = createStore()
  store.set(activeRemoteAtom, selected)
  return store
}

test('live per-vault inventory subscribers observe committed tab removal', () => {
  const store = launch()
  const descriptor: TabDescriptor = { kind: 'session', owner: 'agent', id: 'running' }
  store.set(openTabAtom, descriptor)
  const inventory = openTabDescriptorsAtom(remote)
  const changes: Array<readonly TabDescriptor[]> = []
  const off = store.sub(inventory, () => changes.push(store.get(inventory)))
  try {
    store.set(shellWorkspaceAtom, (ws) => closeTab(ws, tabKey(descriptor)))
    expect(changes).toEqual([[]])
    expect(store.get(inventory)).toEqual([])
  } finally {
    off()
  }
})

test('a fresh store restores every tab kind, sticky split metadata and exact strip order before its first write', () => {
  const descriptors: TabDescriptor[] = [
    { kind: 'doc', path: 'holi:notes.md' },
    { kind: 'vault-app', path: 'Apps/Budget.app' },
    { kind: 'catch-up' },
    { kind: 'graph' },
    { kind: 'doc', path: 'Launcher.md' },
    { kind: 'new', n: 40 },
    { kind: 'agents-home' },
    { kind: 'session', owner: 'claude', id: 'session:one' },
    { kind: 'surface', surface: 'mail', id: 'thread' },
    { kind: 'surface', surface: 'terminal', id: 'run:one' },
    { kind: 'settings' },
  ]
  const keys = descriptors.map(tabKey)
  let ws = descriptors.reduce((ws, tab) => openTab(ws, tabKey(tab), () => false), emptyWorkspace())
  ws = openInSplit({ ...ws, seq: 40 }, 'Beside.md')
  const splitId = ws.active!
  ws = setShares(ws, splitId, [0.3, 0.7])
  ws = setSticky(ws, 'Beside.md', true)
  ws = setSticky(ws, keys[2]!, true)
  ws = closeTab(openTab(ws, 'Closed.md'), 'Closed.md')
  const first = launch()
  first.set(shellWorkspaceAtom, ws)
  const saved = first.get(shellWorkspaceAtom)
  expect(saved.closed.length).toBeGreaterThan(0)

  const restarted = launch()
  expect(restarted.get(shellWorkspaceAtom)).toEqual({ ...saved, closed: [] })
  expect(allTabs(restarted.get(shellWorkspaceAtom))).toEqual(allTabs(saved))

  const early = launch()
  early.set(openTabAtom, { kind: 'doc', path: 'Early.md' })
  expect(saved.active).toBe(splitId)
  expect(allTabs(early.get(shellWorkspaceAtom))).toEqual([
    keys[10],
    'Beside.md',
    keys[2],
    'Early.md',
    keys[0],
    keys[1],
    ...keys.slice(3, 10),
  ])
  early.set(shellWorkspaceAtom, openNewTab)
  expect(allTabs(early.get(shellWorkspaceAtom))).toContain('holi:new:42')
})

test('destination migration restores surviving split recency per vault', () => {
  const splitId = 'holi:split:9'
  localStorage.setItem(
    storageKey,
    JSON.stringify({
      entries: [
        { id: splitId, views: ['A.md', 'holi:app:mail'], shares: [1, 1], focused: 'holi:app:mail' },
        'B.md',
      ],
      active: splitId,
      destination: null,
      recent: [splitId, 'B.md'],
      seq: 9,
    }),
  )
  const store = launch()
  expect(store.get(shellWorkspaceAtom)).toMatchObject({
    entries: ['A.md', 'B.md'],
    active: 'A.md',
    destination: 'holi:app:mail',
    recent: ['holi:app:mail', 'A.md', 'B.md'],
  })
  expect(launch('demo/second').get(shellWorkspaceAtom)).toEqual(emptyWorkspace())
})

test('explicit remote updates and A→B→A switches keep each vault isolated across restart', () => {
  const store = launch()
  store.set(openTabAtom, { kind: 'doc', path: 'First.md' })
  store.set(activeRemoteAtom, 'demo/second')
  store.set(openTabAtom, { kind: 'doc', path: 'Second.md' })
  store.set(updateWorkspaceAtom, remote, (ws) => openTab(ws, 'Later.md'))
  expect(allTabs(store.get(shellWorkspaceAtom))).toEqual(['Second.md'])
  store.set(activeRemoteAtom, remote)
  store.set(openTabAtom, { kind: 'graph' })
  store.set(activeRemoteAtom, 'demo/second')
  store.set(activeRemoteAtom, remote)
  expect(allTabs(store.get(shellWorkspaceAtom))).toEqual(['First.md', 'Later.md', 'holi:graph'])

  const restarted = launch('demo/second')
  expect(allTabs(restarted.get(shellWorkspaceAtom))).toEqual(['Second.md'])
  expect(allTabs(restarted.get(workspaceOfAtom)(remote))).toEqual([
    'First.md',
    'Later.md',
    'holi:graph',
  ])
  restarted.set(activeRemoteAtom, '')
  restarted.set(openTabAtom, { kind: 'settings' })
  expect(localStorage.getItem('holi.workspace.')).toBeNull()
})

test.each(['{', 'null', '{"entries":{}}'])(
  'unreadable stored workspace starts safely: %s',
  (raw) => {
    localStorage.setItem(storageKey, raw)
    const store = launch()
    expect(store.get(shellWorkspaceAtom)).toEqual(emptyWorkspace())
    store.set(openTabAtom, { kind: 'graph' })
    expect(launch().get(shellWorkspaceAtom).entries).toEqual(['holi:graph'])
  },
)

test('malformed layouts preserve useful views without aliases, invalid focus, shares or reused sequence ids', () => {
  localStorage.setItem(
    storageKey,
    JSON.stringify({
      entries: [
        'Plan.md',
        'holi:doc:Plan.md',
        'holi:split:2',
        null,
        {
          id: 'holi:split:12',
          views: ['Plan.md', 'holi:new:20', 'Other.md', 'Other.md'],
          shares: [0, -1, 2, 3],
          focused: 'missing',
        },
        { id: 'holi:split:12', views: ['Third.md', 'Fourth.md'], shares: [0.2, 0.8] },
        { id: 'Plan.md', views: ['Fifth.md', 'Sixth.md'] },
        'holi:new:99999999999999999999999',
        'holi:unknown',
      ],
      active: 'missing',
      seq: -5,
      recent: ['missing', 'Plan.md', 'Plan.md'],
      sticky: ['missing', 'Other.md', 'Other.md'],
      closed: ['Secret.md'],
    }),
  )
  const store = launch()
  const ws = store.get(shellWorkspaceAtom)
  expect(ws).toEqual({
    entries: [
      'Plan.md',
      {
        id: 'holi:split:12',
        views: ['holi:new:20', 'Other.md'],
        shares: [0.5, 0.5],
        focused: 'holi:new:20',
      },
      'Third.md',
      'Fourth.md',
      'Fifth.md',
      'Sixth.md',
    ],
    active: 'Plan.md',
    destination: null,
    seq: 20,
    recent: ['Plan.md'],
    sticky: ['Other.md'],
    closed: [],
  } satisfies ShellWorkspace)
  store.set(shellWorkspaceAtom, openNewTab)
  expect(allTabs(store.get(shellWorkspaceAtom))).toContain('holi:new:21')
  expect(launch().get(shellWorkspaceAtom)).toEqual(store.get(shellWorkspaceAtom))
})

test('storage refusal retains live updates and a later successful write saves the full workspace', () => {
  const store = launch()
  const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('quota', 'QuotaExceededError')
  })
  expect(() => store.set(openTabAtom, { kind: 'graph' })).not.toThrow()
  expect(store.get(shellWorkspaceAtom).entries).toEqual(['holi:graph'])
  write.mockRestore()
  store.set(openTabAtom, { kind: 'board' })
  expect(launch().get(shellWorkspaceAtom)).toMatchObject({
    entries: ['holi:graph'],
    destination: 'holi:board',
  })

  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
    throw new DOMException('denied', 'SecurityError')
  })
  const unavailable = launch()
  expect(unavailable.get(shellWorkspaceAtom)).toEqual(emptyWorkspace())
  expect(() => unavailable.set(openTabAtom, { kind: 'settings' })).not.toThrow()
  expect(unavailable.get(shellWorkspaceAtom).entries).toEqual(['holi:settings'])
})

test('legacy destinations leave surviving MRU tabs and mixed split proportions intact', () => {
  localStorage.setItem(
    storageKey,
    JSON.stringify({
      entries: [
        'Older.md',
        {
          id: 'holi:split:7',
          views: ['A.md', 'holi:app:mail', 'B.md'],
          shares: [0.2, 0.2, 0.6],
          focused: 'B.md',
        },
        'holi:board',
      ],
      active: 'holi:board',
      recent: ['holi:board', 'holi:split:7', 'Older.md'],
      sticky: ['holi:board', 'A.md'],
    }),
  )
  const ws = launch().get(shellWorkspaceAtom)
  expect(ws).toMatchObject({
    destination: 'holi:board',
    active: 'holi:split:7',
    sticky: ['A.md'],
    closed: [],
  })
  expect(ws.entries).toMatchObject([
    'Older.md',
    { id: 'holi:split:7', views: ['A.md', 'B.md'], focused: 'B.md' },
  ])
  const split = ws.entries[1] as { shares: number[] }
  expect(split.shares[0]).toBeCloseTo(0.25)
  expect(split.shares[1]).toBeCloseTo(0.75)
})

test('destination navigation persists per vault and hidden maintenance does not advance navigation', () => {
  const store = launch()
  store.set(openTabAtom, { kind: 'doc', path: 'A.md' })
  store.set(openTabAtom, { kind: 'session', owner: 'agent', id: 'one' })
  const active = store.get(shellWorkspaceAtom).active
  const before = store.get(navigationEpochAtom)
  store.set(openTabAtom, { kind: 'board' }, { beside: true })
  expect(store.get(navigationEpochAtom)).toBeGreaterThan(before)
  const visited = store.get(navigationEpochAtom)
  store.set(shellWorkspaceAtom, (ws) => closeTab(ws, active!, true))
  expect(store.get(navigationEpochAtom)).toBe(visited)
  expect(launch().get(shellWorkspaceAtom)).toMatchObject({
    destination: 'holi:board',
    entries: ['A.md'],
  })
  store.set(openTabAtom, { kind: 'doc', path: 'A.md' })
  expect(store.get(shellWorkspaceAtom).destination).toBeNull()
  expect(store.get(navigationEpochAtom)).toBeGreaterThan(visited)
})

test('recognized sidebar aliases stay migrated after removal and restart without navigation', () => {
  localStorage.setItem(
    storageKey,
    JSON.stringify({
      entries: ['Note.md', 'holi:surface:meetings'],
      active: 'holi:surface:meetings',
      recent: ['holi:surface:meetings', 'Note.md'],
    }),
  )
  const store = launch()
  const off = subscribeToWorkspaces(store)
  const glyph = () => null
  try {
    expect(allTabs(store.get(shellWorkspaceAtom))).toContain('holi:surface:meetings')
    expect(store.get(shellWorkspaceAtom).recent).toContain('holi:surface:meetings')
    store.set(installedPluginsAtom, [
      {
        info: { id: 'example', label: 'Example', default: true, description: '', whenOff: '' },
        sidebarApps: [{ id: 'meetings', label: 'Meetings', icon: glyph, order: 1, render: glyph }],
      },
    ])
    expect(store.get(shellWorkspaceAtom)).toMatchObject({
      entries: ['Note.md'],
      active: 'Note.md',
      destination: 'holi:app:meetings',
      recent: ['holi:app:meetings', 'Note.md'],
    })
    store.set(installedPluginsAtom, [])
    expect(store.get(shellWorkspaceAtom)).toMatchObject({
      entries: ['Note.md'],
      active: 'Note.md',
      destination: 'holi:app:meetings',
    })
    expect(launch().get(shellWorkspaceAtom)).toMatchObject({
      entries: ['Note.md'],
      active: 'Note.md',
      destination: 'holi:app:meetings',
    })
    store.set(openTabAtom, { kind: 'doc', path: 'Note.md' })
    expect(store.get(shellWorkspaceAtom)).toMatchObject({
      entries: ['Note.md'],
      active: 'Note.md',
      destination: null,
    })
  } finally {
    off()
  }
})

test('migration collapses a destination split without closing survivors or losing MRU selection', () => {
  localStorage.setItem(
    storageKey,
    JSON.stringify({
      entries: [
        'First.md',
        {
          id: 'holi:split:3',
          views: ['holi:apps', 'Last.md'],
          shares: [0.7, 0.3],
          focused: 'Last.md',
        },
        'holi:app:calendar',
      ],
      active: 'holi:app:calendar',
      recent: ['holi:app:calendar', 'holi:split:3', 'First.md'],
      sticky: ['holi:apps', 'Last.md'],
    }),
  )
  expect(launch().get(shellWorkspaceAtom)).toMatchObject({
    entries: ['First.md', 'Last.md'],
    active: 'Last.md',
    destination: 'holi:app:calendar',
    recent: ['holi:app:calendar', 'Last.md', 'First.md'],
    sticky: ['Last.md'],
    closed: [],
  })
})
