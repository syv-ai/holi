/**
 * A vault's tabs as state: each vault keeps its own, and what a restart can
 * bring back is on this machine, brought over once from where an older Holi
 * kept it as spaces.
 */
import { createStore } from 'jotai'
import { beforeEach, describe, expect, it } from 'vitest'

import {
  openTabAtom,
  shellWorkspaceAtom,
  updateWorkspaceAtom,
  workspaceOfAtom,
} from '@/state/shell-tabs'
import { allTabs, closeTab, focusedTab, openTab } from '@/state/shell-workspace'
import { type TabDescriptor } from '@/state/tab-descriptor'
import { activeRemoteAtom } from '@/state/vaults'

beforeEach(() => localStorage.clear())

const A = 'Notes/A.md'
const B = 'Notes/B.md'
const C = 'Notes/C.md'
const SESSION: TabDescriptor = { kind: 'session', owner: 'agent', id: 's1' }
const STORED = 'holi.tabs.o/a'
const SPACES = 'holi.spaces.o/a'

type Store = ReturnType<typeof createStore>

function storeFor(remote: string): Store {
  const store = createStore()
  store.set(activeRemoteAtom, remote)
  return store
}

const tabs = (store: Store): string[] => allTabs(store.get(shellWorkspaceAtom))

describe('a vault’s tabs', () => {
  it('start empty, the same workspace until something is written', () => {
    const store = storeFor('o/a')

    const first = store.get(workspaceOfAtom)('o/a')

    expect(allTabs(first)).toEqual([])
    expect(store.get(workspaceOfAtom)('o/a')).toBe(first)
    expect(store.get(shellWorkspaceAtom)).toBe(first)
    expect(localStorage.getItem(STORED)).toBeNull()
  })

  it('are each vault’s own', () => {
    const store = storeFor('o/a')
    store.set(openTabAtom, { kind: 'doc', path: A })

    expect(allTabs(store.get(workspaceOfAtom)('o/b'))).toEqual([])
    expect(tabs(store)).toEqual([A])
  })

  it('take a workspace written as a value, too', () => {
    const store = storeFor('o/a')

    store.set(shellWorkspaceAtom, openTab(store.get(shellWorkspaceAtom), A))

    expect(tabs(store)).toEqual([A])
  })

  it('record the entry in front as the most recent', () => {
    const store = storeFor('o/a')
    store.set(openTabAtom, { kind: 'doc', path: A })
    store.set(openTabAtom, { kind: 'doc', path: B })

    store.set(shellWorkspaceAtom, (ws) => closeTab(ws, B))

    expect(store.get(shellWorkspaceAtom).recent).toEqual([A])
  })
})

describe('a vault’s tabs across a restart', () => {
  it('come back in a fresh store with their document tabs and the one in front', () => {
    const first = storeFor('o/a')
    first.set(openTabAtom, { kind: 'doc', path: A })
    first.set(openTabAtom, { kind: 'doc', path: B })
    first.set(openTabAtom, SESSION)

    const second = storeFor('o/a')

    expect(tabs(second)).toEqual([A, B])
    expect(focusedTab(second.get(shellWorkspaceAtom))).toBe(B)
    expect(tabs(storeFor('o/b'))).toEqual([])
  })

  it.each<[string, string]>([
    ['text that is not JSON', '{nope'],
    ['not a vault’s tabs', JSON.stringify({ active: A, entries: 'A' })],
  ])('start on an empty strip when what is stored is %s', (_what, stored) => {
    localStorage.setItem(STORED, stored)

    expect(tabs(storeFor('o/a'))).toEqual([])
  })

  it('store nothing for a change that changes nothing', () => {
    const store = storeFor('o/a')
    const before = store.get(shellWorkspaceAtom)

    store.set(updateWorkspaceAtom, 'o/a', (ws) => ws)

    expect(store.get(shellWorkspaceAtom)).toBe(before)
    expect(localStorage.getItem(STORED)).toBeNull()
  })
})

describe('a vault’s tabs kept as spaces by an older Holi', () => {
  const spaces = {
    active: 'work',
    spaces: [
      { id: 'main', name: 'Main', active: A, entries: [A, B] },
      { id: 'work', name: 'Work', active: C, entries: [C, B] },
    ],
  }

  it('come back as one strip, stored the new way, and the spaces are forgotten', () => {
    localStorage.setItem(SPACES, JSON.stringify(spaces))

    const store = storeFor('o/a')

    expect(tabs(store)).toEqual([C, B, A])
    expect(focusedTab(store.get(shellWorkspaceAtom))).toBe(C)
    expect(localStorage.getItem(SPACES)).toBeNull()
    expect(tabs(storeFor('o/a'))).toEqual([C, B, A])
  })

  it('are not read when the vault’s tabs are stored the new way', () => {
    localStorage.setItem(SPACES, JSON.stringify(spaces))
    localStorage.setItem(STORED, JSON.stringify({ active: A, entries: [A] }))

    expect(tabs(storeFor('o/a'))).toEqual([A])
  })

  it('that do not read leave an empty strip, and are forgotten', () => {
    localStorage.setItem(SPACES, '{nope')

    expect(tabs(storeFor('o/a'))).toEqual([])
    expect(localStorage.getItem(SPACES)).toBeNull()
  })
})
