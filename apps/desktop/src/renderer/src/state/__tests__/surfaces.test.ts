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
import { shellWorkspaceAtom, updateSpacesAtom, vaultSpacesAtom } from '@/state/shell-tabs'
import { allTabs, openTab } from '@/state/shell-workspace'
import { addSpace } from '@/state/spaces'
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

describe('a surface’s tabs across the spaces of a vault', () => {
  /** Vault `o/a` with a terminal `t1` and the app `retro.app` open in its
   *  first space, and a second, empty space in front. */
  function storeWithSecondSpaceInFront() {
    const store = storeWith([])
    store.set(activeRemoteAtom, 'o/a')
    store.set(openSurfaceAtom, 'terminal', 't1')
    store.set(openSurfaceAtom, 'app', 'retro.app')
    store.set(vaultSpacesAtom, (vs) => addSpace(vs, 'second', 'Second'))
    return store
  }

  const tabsBySpace = (store: ReturnType<typeof createStore>) =>
    store.get(vaultSpacesAtom).spaces.map((s) => allTabs(s.ws))

  test('a tab in a space that is not in front still counts as open', () => {
    const store = storeWithSecondSpaceInFront()

    expect(store.get(surfaceTabIdsAtom('terminal'))).toEqual(['t1'])
    expect(store.get(surfaceTabIdsAtom('terminal', 'o/a'))).toEqual(['t1'])
    expect(store.get(surfaceTabIdsAtom('terminal', 'o/b'))).toEqual([])
  })

  test('a vault app open in two spaces is one of the app surface’s tabs', () => {
    const store = storeWithSecondSpaceInFront()
    store.set(openSurfaceAtom, 'app', 'retro.app')

    expect(store.get(surfaceTabIdsAtom('app'))).toEqual(['retro.app'])
  })

  test('closing the tabs of things that are gone closes them in every space', () => {
    const store = storeWithSecondSpaceInFront()

    store.set(closeSurfaceTabsAtom, 'terminal', [])

    expect(tabsBySpace(store)).toEqual([['retro.app'], []])
    expect(store.get(surfaceTabIdsAtom('terminal'))).toEqual([])
  })

  test('closing them for a vault that is not open leaves the open one alone', () => {
    const store = storeWithSecondSpaceInFront()
    store.set(updateSpacesAtom, 'o/b', (vs) => addSpace(vs, 'other', 'Other'))
    store.set(activeRemoteAtom, 'o/b')

    store.set(closeSurfaceTabsAtom, 'terminal', [], 'o/a')

    expect(store.get(surfaceTabIdsAtom('terminal', 'o/a'))).toEqual([])
    expect(store.get(vaultSpacesAtom).spaces.map((s) => s.name)).toEqual(['Main', 'Other'])
  })

  test('closing one tab closes it in every space that has it', () => {
    const store = storeWithSecondSpaceInFront()
    store.set(openSurfaceAtom, 'app', 'retro.app')

    store.set(closeSurfaceTabAtom, 'app', 'retro.app')

    expect(tabsBySpace(store)).toEqual([['holi:surface:terminal:t1'], []])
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
