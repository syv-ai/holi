import { emptyVaultSnapshot } from '@holi/shared'
import { createStore } from 'jotai'
import { beforeEach, describe, expect, test } from 'vitest'
import type { PathClaim } from '@/state/plugin-types'
import { coreContributionAtom } from '@/state/plugins'
import {
  activeSurfaceIdAtom,
  closeSurfaceTabAtom,
  closeSurfaceTabsAtom,
  openSurfaceAtom,
  shellTabForPathAtom,
  surfaceTabIdsAtom,
} from '@/state/surfaces'
import { shellWorkspaceAtom, updateWorkspaceAtom } from '@/state/shell-tabs'
import { allTabs, openTab } from '@/state/shell-workspace'
import { sessionKey } from '@/state/tab-descriptor'
import { activeRemoteAtom, snapshotAtom } from '@/state/vaults'

beforeEach(() => localStorage.clear())

const glyph = () => null

/** A community plugin's folder documents (Prezzi's decks) and a vault app. */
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

describe('activeSurfaceIdAtom', () => {
  test('reads the focused session selection for its owning surface', () => {
    const store = storeWith([])
    const key = sessionKey({ owner: 'agent', id: 'session:codex-session' })
    store.set(shellWorkspaceAtom, (ws) => openTab(ws, key))

    expect(store.get(activeSurfaceIdAtom('agent'))).toBe('session:codex-session')
    expect(store.get(activeSurfaceIdAtom('browser'))).toBeNull()
  })
})

describe('a surface’s tabs in a vault', () => {
  /** Vault `o/a` with a terminal `t1` and the app `retro.app` open. */
  function storeWithTabs() {
    const store = storeWith([])
    store.set(activeRemoteAtom, 'o/a')
    store.set(openSurfaceAtom, 'terminal', 't1')
    store.set(openSurfaceAtom, 'app', 'retro.app')
    return store
  }

  const tabs = (store: ReturnType<typeof createStore>) => allTabs(store.get(shellWorkspaceAtom))

  test('are read by vault, the open one when none is named', () => {
    const store = storeWithTabs()

    expect(store.get(surfaceTabIdsAtom('terminal'))).toEqual(['t1'])
    expect(store.get(surfaceTabIdsAtom('terminal', 'o/a'))).toEqual(['t1'])
    expect(store.get(surfaceTabIdsAtom('terminal', 'o/b'))).toEqual([])
    expect(store.get(surfaceTabIdsAtom('app'))).toEqual(['retro.app'])
  })

  test('closing the tabs of things that are gone closes them', () => {
    const store = storeWithTabs()

    store.set(closeSurfaceTabsAtom, 'terminal', [])

    expect(tabs(store)).toEqual(['retro.app'])
    expect(store.get(surfaceTabIdsAtom('terminal'))).toEqual([])
  })

  test('closing them for a vault that is not open leaves the open one alone', () => {
    const store = storeWithTabs()
    store.set(updateWorkspaceAtom, 'o/b', (ws) => openTab(ws, 'holi:surface:terminal:t2'))
    store.set(activeRemoteAtom, 'o/b')

    store.set(closeSurfaceTabsAtom, 'terminal', [], 'o/a')

    expect(store.get(surfaceTabIdsAtom('terminal', 'o/a'))).toEqual([])
    expect(store.get(surfaceTabIdsAtom('terminal'))).toEqual(['t2'])
  })

  test('closing one tab closes it', () => {
    const store = storeWithTabs()

    store.set(closeSurfaceTabAtom, 'app', 'retro.app')

    expect(tabs(store)).toEqual(['holi:surface:terminal:t1'])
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
