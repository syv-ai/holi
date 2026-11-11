/**
 * A vault's spaces as state: the strip in front is the active space's, each
 * space keeps its own, and what a restart can bring back is on this machine.
 */
import { createStore } from 'jotai'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { registerBuffer } from '@/lib/buffer-registry'

import {
  everyWorkspaceAtom,
  moveTabToSpaceAtom,
  openTabAtom,
  shellWorkspaceAtom,
  spaceListAtom,
  spacesOfAtom,
  updateSpacesAtom,
  vaultSpacesAtom,
} from '@/state/shell-tabs'
import { allTabs, closeTab, focusedTab, openTab } from '@/state/shell-workspace'
import { addSpace, renameSpace, selectSpace } from '@/state/spaces'
import { tabKey, type TabDescriptor } from '@/state/tab-descriptor'
import { activeRemoteAtom } from '@/state/vaults'

beforeEach(() => localStorage.clear())

const A = 'Notes/A.md'
const B = 'Notes/B.md'
const SESSION: TabDescriptor = { kind: 'session', owner: 'agent', id: 's1' }
const STORED = 'holi.spaces.o/a'

type Store = ReturnType<typeof createStore>

function storeFor(remote: string): Store {
  const store = createStore()
  store.set(activeRemoteAtom, remote)
  return store
}

/** A second space, Work, after the first and in front. */
function addWork(store: Store): { main: string; work: string } {
  const main = store.get(vaultSpacesAtom).active
  store.set(vaultSpacesAtom, (vs) => addSpace(vs, 'work', 'Work'))
  return { main, work: 'work' }
}

/** Each space's tabs, by the space's name. */
function tabsBySpace(store: Store): Record<string, string[]> {
  return Object.fromEntries(store.get(vaultSpacesAtom).spaces.map((s) => [s.name, allTabs(s.ws)]))
}

describe('a vault’s spaces', () => {
  it('start as one space, Main, the same one until something is written', () => {
    const store = storeFor('o/a')

    const first = store.get(spacesOfAtom)('o/a')

    expect(first.spaces.map((s) => s.name)).toEqual(['Main'])
    expect(first.active).toBe(first.spaces[0]!.id)
    expect(store.get(spacesOfAtom)('o/a')).toBe(first)
    expect(store.get(vaultSpacesAtom)).toBe(first)
    expect(localStorage.getItem(STORED)).toBeNull()
  })

  it('are each vault’s own', () => {
    const store = storeFor('o/a')
    store.set(openTabAtom, { kind: 'doc', path: A })

    expect(allTabs(store.get(spacesOfAtom)('o/b').spaces[0]!.ws)).toEqual([])
    expect(store.get(spacesOfAtom)('o/b').active).not.toBe(store.get(vaultSpacesAtom).active)
  })

  it('change only the active space when the workspace in front is written', () => {
    const store = storeFor('o/a')
    store.set(openTabAtom, { kind: 'doc', path: A })
    addWork(store)

    store.set(shellWorkspaceAtom, (ws) => openTab(ws, B))

    expect(tabsBySpace(store)).toEqual({ Main: [A], Work: [B] })
    expect(allTabs(store.get(shellWorkspaceAtom))).toEqual([B])
  })

  it('take a workspace written as a value, too', () => {
    const store = storeFor('o/a')

    store.set(shellWorkspaceAtom, openTab(store.get(shellWorkspaceAtom), A))

    expect(allTabs(store.get(shellWorkspaceAtom))).toEqual([A])
  })

  it('keep each space’s tabs across a select', () => {
    const store = storeFor('o/a')
    store.set(openTabAtom, { kind: 'doc', path: A })
    const { main, work } = addWork(store)
    store.set(openTabAtom, { kind: 'doc', path: B })

    store.set(vaultSpacesAtom, (vs) => selectSpace(vs, main))
    expect(allTabs(store.get(shellWorkspaceAtom))).toEqual([A])

    store.set(vaultSpacesAtom, (vs) => selectSpace(vs, work))
    expect(allTabs(store.get(shellWorkspaceAtom))).toEqual([B])
  })

  it('record the entry in front as the most recent, in whichever space changed', () => {
    const store = storeFor('o/a')
    store.set(openTabAtom, { kind: 'doc', path: A })
    store.set(openTabAtom, { kind: 'doc', path: B })
    addWork(store)

    store.set(everyWorkspaceAtom, (ws) => closeTab(ws, B))

    expect(store.get(vaultSpacesAtom).spaces[0]!.ws.recent).toEqual([A])
  })

  it('go to the space that holds a session when it is opened from another', () => {
    const store = storeFor('o/a')
    store.set(openTabAtom, SESSION)
    const { main } = addWork(store)

    store.set(openTabAtom, SESSION)

    expect(store.get(vaultSpacesAtom).active).toBe(main)
    expect(focusedTab(store.get(shellWorkspaceAtom))).toBe(tabKey(SESSION))
    expect(tabsBySpace(store)).toEqual({ Main: [tabKey(SESSION)], Work: [] })
  })

  it('reach a tab in a space that is not in front through everyWorkspaceAtom', () => {
    const store = storeFor('o/a')
    store.set(openTabAtom, { kind: 'doc', path: A })
    addWork(store)
    store.set(openTabAtom, { kind: 'doc', path: A })
    store.set(openTabAtom, { kind: 'doc', path: B })

    store.set(everyWorkspaceAtom, (ws) => closeTab(ws, A))

    expect(tabsBySpace(store)).toEqual({ Main: [], Work: [B] })
  })
})

describe('a vault’s spaces across a restart', () => {
  it('come back in a fresh store with their names, their document tabs and the one in front', () => {
    const first = storeFor('o/a')
    first.set(openTabAtom, { kind: 'doc', path: A })
    const { main, work } = addWork(first)
    first.set(openTabAtom, { kind: 'doc', path: B })
    first.set(openTabAtom, SESSION)

    const second = storeFor('o/a')

    expect(tabsBySpace(second)).toEqual({ Main: [A], Work: [B] })
    expect(second.get(vaultSpacesAtom).spaces.map((s) => s.id)).toEqual([main, work])
    expect(second.get(vaultSpacesAtom).active).toBe(work)
    expect(focusedTab(second.get(shellWorkspaceAtom))).toBe(B)
    expect(tabsBySpace(storeFor('o/b'))).toEqual({ Main: [] })
  })

  it.each<[string, string]>([
    ['text that is not JSON', '{nope'],
    ['not a vault’s spaces', JSON.stringify({ active: 'a', spaces: [] })],
  ])('start on one default space when what is stored is %s', (_what, stored) => {
    localStorage.setItem(STORED, stored)

    expect(tabsBySpace(storeFor('o/a'))).toEqual({ Main: [] })
  })

  it('store nothing for a change that changes nothing', () => {
    const store = storeFor('o/a')
    const before = store.get(vaultSpacesAtom)

    store.set(updateSpacesAtom, 'o/a', (vs) => selectSpace(vs, vs.active))

    expect(store.get(vaultSpacesAtom)).toBe(before)
    expect(localStorage.getItem(STORED)).toBeNull()
  })
})

describe('spaceListAtom', () => {
  it('lists the open vault’s spaces and the one in front', () => {
    const store = storeFor('o/a')
    const { main, work } = addWork(store)

    expect(store.get(spaceListAtom)).toEqual({
      active: work,
      spaces: [
        { id: main, name: 'Main' },
        { id: work, name: 'Work' },
      ],
    })
  })

  it('is the same list while only tabs change, and a new one for a name or the space in front', () => {
    const store = storeFor('o/a')
    const { main, work } = addWork(store)
    const list = store.get(spaceListAtom)

    store.set(openTabAtom, { kind: 'doc', path: A })
    expect(store.get(spaceListAtom)).toBe(list)

    store.set(vaultSpacesAtom, (vs) => renameSpace(vs, work, 'Client'))
    const renamed = store.get(spaceListAtom)
    expect(renamed.spaces[1]).toEqual({ id: work, name: 'Client' })

    store.set(vaultSpacesAtom, (vs) => selectSpace(vs, main))
    expect(store.get(spaceListAtom)).toEqual({ ...renamed, active: main })
  })
})

describe('moving a tab to another space', () => {
  /** A open in Main, a second space Work behind it, and an editor whose
   *  save the test settles. */
  function withUnsavedEditor() {
    const store = storeFor('o/a')
    store.set(shellWorkspaceAtom, (ws) => openTab(ws, A))
    const { main, work } = addWork(store)
    store.set(vaultSpacesAtom, (vs) => selectSpace(vs, main))
    let saved!: () => void
    let failed!: (error: Error) => void
    const save = new Promise<void>((resolve, reject) => {
      saved = resolve
      failed = reject
    })
    const unregister = registerBuffer(() => save)
    return { store, main, work, saved, failed, unregister }
  }

  it('waits for the open editors to be saved', async () => {
    const { store, work, saved, unregister } = withUnsavedEditor()
    store.set(moveTabToSpaceAtom, A, work)
    expect(tabsBySpace(store)).toEqual({ Main: [A], Work: [] })
    saved()
    await vi.waitFor(() => expect(tabsBySpace(store)).toEqual({ Main: [], Work: [A] }))
    unregister()
  })

  it('leaves the tab where it is when the save fails', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { store, work, failed, unregister } = withUnsavedEditor()
    store.set(moveTabToSpaceAtom, A, work)
    failed(new Error('disk full'))
    await vi.waitFor(() => expect(logged).toHaveBeenCalled())
    expect(tabsBySpace(store)).toEqual({ Main: [A], Work: [] })
    unregister()
    logged.mockRestore()
  })

  it('moves nothing when another space came forward during the save', async () => {
    const { store, work, saved, unregister } = withUnsavedEditor()
    // A is open in Work too: the space that comes forward holds the same key.
    store.set(vaultSpacesAtom, (vs) => selectSpace(vs, work))
    store.set(shellWorkspaceAtom, (ws) => openTab(ws, A))
    store.set(vaultSpacesAtom, (vs) => addSpace(vs, 'review', 'Review'))
    store.set(vaultSpacesAtom, (vs) => selectSpace(vs, store.get(vaultSpacesAtom).spaces[0]!.id))
    store.set(moveTabToSpaceAtom, A, 'review')
    store.set(vaultSpacesAtom, (vs) => selectSpace(vs, work))
    saved()
    await new Promise((resolve) => setTimeout(resolve, 0))
    await Promise.resolve()
    expect(tabsBySpace(store)).toEqual({ Main: [A], Work: [A], Review: [] })
    unregister()
  })
})
