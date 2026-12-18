import { emptyVaultSnapshot } from '@holi/shared'
import { createStore } from 'jotai'
import { describe, expect, test } from 'vitest'
import type { PathClaim } from '@/state/plugin-types'
import { coreContributionAtom, installedPluginsAtom } from '@/state/plugins'
import {
  activeSurfaceIdAtom,
  closeSessionTabAtom,
  openSurfaceAtom,
  closeSurfaceTabsAtom,
  closeSurfaceTabAtom,
  shellTabForPathAtom,
  surfaceTabIdsAtom,
} from '@/state/surfaces'
import { shellWorkspaceAtom } from '@/state/shell-tabs'
import {
  activeSplit,
  allTabs,
  focusedTab,
  focusedView,
  openInSplit,
  openTab,
  emptyWorkspace,
} from '@/state/shell-workspace'
import { sessionKey, tabKey } from '@/state/tab-descriptor'
import { activeRemoteAtom, snapshotAtom } from '@/state/vaults'

const glyph = () => null

const CLAIMS: PathClaim[] = [
  {
    match: (path) => path.endsWith('.deck'),
    folder: { surface: 'plugin-document', entry: 'slides.md' },
    decorate: { icon: glyph, name: (path) => path, suffix: () => '.deck' },
  },
  {
    match: (path) => path.endsWith('.app'),
    folder: { surface: 'app', entry: 'index.html' },
  },
]

function storeWith(files: string[]) {
  const store = createStore()
  store.set(coreContributionAtom, { surfaces: [], rail: [], claims: CLAIMS })
  store.set(snapshotAtom, {
    ...emptyVaultSnapshot(),
    files: files.map((path) => ({ path })) as never,
  })
  return store
}

describe('surface tabs in the shell workspace', () => {
  test('tracks all split members, focuses the active member, and closes programmatically', () => {
    const store = storeWith([])
    const first = tabKey({ kind: 'surface', surface: 'plugin-document', id: 'one.deck' })
    const second = tabKey({ kind: 'surface', surface: 'plugin-document', id: 'two.deck' })
    store.set(shellWorkspaceAtom, openInSplit(openTab(emptyWorkspace(), first), second))

    expect(store.get(surfaceTabIdsAtom('plugin-document'))).toEqual(['one.deck', 'two.deck'])
    expect(store.get(activeSurfaceIdAtom('plugin-document'))).toBe('two.deck')
    store.set(closeSurfaceTabsAtom, 'plugin-document', ['one.deck'])
    expect(store.get(surfaceTabIdsAtom('plugin-document'))).toEqual(['one.deck'])
  })
})

test('vault-app descriptors keep the app surface lifecycle and close behavior', () => {
  const store = storeWith([])
  const first = 'one.app'
  const second = 'two.app'
  store.set(shellWorkspaceAtom, openInSplit(openTab(emptyWorkspace(), first), second))
  expect(store.get(surfaceTabIdsAtom('app'))).toEqual([first, second])
  expect(store.get(activeSurfaceIdAtom('app'))).toBe(second)
  store.set(closeSurfaceTabAtom, 'app', second)
  expect(store.get(surfaceTabIdsAtom('app'))).toEqual([first])
  store.set(closeSurfaceTabsAtom, 'app', [])
  expect(store.get(surfaceTabIdsAtom('app'))).toEqual([])
})

describe('activeSurfaceIdAtom', () => {
  test('reads the focused session selection for its owning surface', () => {
    const store = storeWith([])
    const key = sessionKey({ owner: 'agent', id: 'session:codex-session' })
    store.set(shellWorkspaceAtom, (ws) => openTab(ws, key))

    expect(store.get(activeSurfaceIdAtom('agent'))).toBe('session:codex-session')
    expect(store.get(activeSurfaceIdAtom('browser'))).toBeNull()
  })
})

describe('shellTabForPathAtom', () => {
  test("a plugin's folder document opens as the plugin's surface", () => {
    const tabFor = storeWith(['talk.deck/slides.md']).get(shellTabForPathAtom)
    expect(tabFor('talk.deck')).toEqual({
      kind: 'surface',
      surface: 'plugin-document',
      id: 'talk.deck',
    })
  })

  test('a folder without its entry file is no document yet', () => {
    const tabFor = storeWith(['talk.deck/notes.md']).get(shellTabForPathAtom)
    expect(tabFor('talk.deck')).toEqual({ kind: 'doc', path: 'talk.deck' })
  })

  test('a vault app keeps its own tab, and a note stays a note', () => {
    const tabFor = storeWith(['retro.app/index.html', 'a.md']).get(shellTabForPathAtom)
    expect(tabFor('retro.app')).toEqual({ kind: 'vault-app', path: 'retro.app' })
    expect(tabFor('a.md')).toEqual({ kind: 'doc', path: 'a.md' })
  })
})

test.each(['active', 'background'] as const)(
  'closing an %s session preserves unrelated tabs and exact identities',
  (placement) => {
    const store = storeWith([])
    const target = sessionKey({ owner: 'agent', id: 'session:one' })
    const otherOwner = sessionKey({ owner: 'holis', id: 'session:one' })
    const otherSession = sessionKey({ owner: 'agent', id: 'session:two' })
    let workspace = openTab(
      openTab(openTab(openTab(emptyWorkspace(), 'note.md'), target), otherOwner),
      otherSession,
    )
    if (placement === 'active') workspace = openTab(workspace, target)
    store.set(shellWorkspaceAtom, workspace)
    const before = focusedTab(workspace)

    store.set(closeSessionTabAtom, 'agent', 'session:one')

    const after = store.get(shellWorkspaceAtom)
    expect(allTabs(after)).toEqual(['note.md', otherOwner, otherSession])
    if (placement === 'background') expect(focusedTab(after)).toBe(before)
    else expect(focusedTab(after)).not.toBe(target)
  },
)

test('closing a session split member preserves the remaining split and focused member', () => {
  const store = storeWith([])
  const target = sessionKey({ owner: 'agent', id: 'session:one' })
  const other = sessionKey({ owner: 'agent', id: 'session:two' })
  store.set(
    shellWorkspaceAtom,
    openInSplit(openInSplit(openTab(emptyWorkspace(), 'note.md'), target), other),
  )

  store.set(closeSessionTabAtom, 'agent', 'session:one')

  const after = store.get(shellWorkspaceAtom)
  expect(allTabs(after)).toEqual(['note.md', other])
  expect(activeSplit(after)).not.toBeNull()
  expect(focusedTab(after)).toBe(other)
})

test('registered idless sidebar surfaces restore and open as destinations, while identified surfaces remain tabs', () => {
  localStorage.clear()
  localStorage.setItem(
    'holi.workspace.demo/alias',
    JSON.stringify({
      entries: ['Note.md', 'holi:surface:meetings'],
      active: 'holi:surface:meetings',
      recent: ['holi:surface:meetings', 'Note.md'],
    }),
  )
  const store = storeWith([])
  store.set(activeRemoteAtom, 'demo/alias')
  expect(focusedView(store.get(shellWorkspaceAtom))).toBe('holi:surface:meetings')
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
    closed: [],
  })
  store.set(openSurfaceAtom, 'meetings', 'recording')
  expect(focusedView(store.get(shellWorkspaceAtom))).toBe('holi:surface:meetings:recording')
  store.set(openSurfaceAtom, 'meetings')
  expect(focusedView(store.get(shellWorkspaceAtom))).toBe('holi:app:meetings')
  expect(allTabs(store.get(shellWorkspaceAtom))).toEqual([
    'Note.md',
    'holi:surface:meetings:recording',
  ])
  expect(store.get(activeSurfaceIdAtom('meetings'))).toBeNull()
  localStorage.clear()
})
