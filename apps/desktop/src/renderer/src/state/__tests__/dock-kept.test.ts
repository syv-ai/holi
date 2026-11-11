/**
 * What a person keeps in the dock's launcher: the rule for what can be kept,
 * and the per-vault list over it.
 */
import { createStore } from 'jotai'
import { beforeEach, describe, expect, it } from 'vitest'
import { dockKeptAtom, keepable } from '@/state/dock-kept'
import { retargetTabsAtom } from '@/state/shell-tabs'
import { tabKey, type TabDescriptor } from '@/state/tab-descriptor'
import { activeRemoteAtom } from '@/state/vaults'

beforeEach(() => localStorage.clear())

const PLAN = 'Notes/Plan.md'
const BUDGET = 'Apps/Budget.app'

function storeFor(remote: string | null) {
  const store = createStore()
  store.set(activeRemoteAtom, remote)
  return store
}

describe('keepable', () => {
  it.each<[TabDescriptor, boolean]>([
    [{ kind: 'doc', path: PLAN }, true],
    [{ kind: 'doc', path: 'holi:odd.md' }, true],
    [{ kind: 'vault-app', path: BUDGET }, true],
    [{ kind: 'graph' }, true],
    [{ kind: 'settings' }, true],
    [{ kind: 'board' }, false],
    [{ kind: 'apps' }, false],
    [{ kind: 'app', id: 'mail' }, false],
    [{ kind: 'new', n: 1 }, false],
    [{ kind: 'agents-home' }, false],
    [{ kind: 'session', owner: 'agent', id: 'abc' }, false],
    [{ kind: 'surface', surface: 'terminal', id: '1' }, false],
  ])('%o: %s', (tab, expected) => {
    expect(keepable(tabKey(tab))).toBe(expected)
  })

  it.each(['', 'holi:nothing', 'holi:split:1'])('refuses %o, which names no tab', (key) => {
    expect(keepable(key)).toBe(false)
  })
})

describe('dockKeptAtom', () => {
  it('is empty with no vault, and a toggle keeps nothing', () => {
    const store = storeFor(null)
    store.set(dockKeptAtom, PLAN)
    expect(store.get(dockKeptAtom)).toEqual([])
    expect(localStorage.length).toBe(0)
  })

  it('toggles a key in and out of the open vault', () => {
    const store = storeFor('o/a')
    store.set(dockKeptAtom, PLAN)
    store.set(dockKeptAtom, BUDGET)
    expect(store.get(dockKeptAtom)).toEqual([PLAN, BUDGET])

    store.set(dockKeptAtom, PLAN)
    expect(store.get(dockKeptAtom)).toEqual([BUDGET])
  })

  it('removes a kept key from the middle, leaving the order of the rest', () => {
    const store = storeFor('o/a')
    for (const key of [PLAN, BUDGET, 'holi:graph']) store.set(dockKeptAtom, key)
    store.set(dockKeptAtom, BUDGET)
    expect(store.get(dockKeptAtom)).toEqual([PLAN, 'holi:graph'])
  })

  it('keeps one list per vault', () => {
    const store = storeFor('o/a')
    store.set(dockKeptAtom, PLAN)
    store.set(activeRemoteAtom, 'o/b')
    expect(store.get(dockKeptAtom)).toEqual([])

    store.set(dockKeptAtom, BUDGET)
    expect(store.get(dockKeptAtom)).toEqual([BUDGET])
    store.set(activeRemoteAtom, 'o/a')
    expect(store.get(dockKeptAtom)).toEqual([PLAN])
  })

  it('survives a fresh store, read back from localStorage', () => {
    const first = storeFor('o/a')
    first.set(dockKeptAtom, PLAN)
    first.set(dockKeptAtom, 'holi:graph')

    expect(localStorage.getItem('holi.dock.kept.o/a')).toBe(JSON.stringify([PLAN, 'holi:graph']))
    expect(storeFor('o/a').get(dockKeptAtom)).toEqual([PLAN, 'holi:graph'])
    expect(storeFor('o/b').get(dockKeptAtom)).toEqual([])
  })

  it('does not keep a key that cannot be kept', () => {
    const store = storeFor('o/a')
    store.set(dockKeptAtom, 'holi:board')
    expect(store.get(dockKeptAtom)).toEqual([])
    expect(localStorage.length).toBe(0)
  })

  it.each<[string, string, string[]]>([
    ['text that is not JSON', '{nope', []],
    ['an object', JSON.stringify({ [PLAN]: true }), []],
    ['a string', JSON.stringify(PLAN), []],
    [
      'entries that are not keepable keys',
      JSON.stringify([PLAN, 7, null, 'holi:board', 'holi:session:agent:abc', BUDGET]),
      [PLAN, BUDGET],
    ],
  ])('reads a stored value that is %s as what of it is valid', (_what, stored, expected) => {
    localStorage.setItem('holi.dock.kept.o/a', stored)
    expect(storeFor('o/a').get(dockKeptAtom)).toEqual(expected)
  })
})

describe('a kept file that moves', () => {
  it('stays in the dock under its new path, where it was in the order', () => {
    const store = storeFor('o/a')
    for (const key of [PLAN, BUDGET, 'holi:graph']) store.set(dockKeptAtom, key)
    store.set(retargetTabsAtom, [{ from: PLAN, to: 'Notes/Roadmap.md' }])
    expect(store.get(dockKeptAtom)).toEqual(['Notes/Roadmap.md', BUDGET, 'holi:graph'])
    expect(storeFor('o/a').get(dockKeptAtom)).toEqual(['Notes/Roadmap.md', BUDGET, 'holi:graph'])
  })

  it('is kept once when it lands on a path that is kept already', () => {
    const store = storeFor('o/a')
    for (const key of [PLAN, 'Notes/Roadmap.md']) store.set(dockKeptAtom, key)
    store.set(retargetTabsAtom, [{ from: PLAN, to: 'Notes/Roadmap.md' }])
    expect(store.get(dockKeptAtom)).toEqual(['Notes/Roadmap.md'])
  })

  it('writes nothing when no kept file moved', () => {
    const store = storeFor('o/a')
    store.set(dockKeptAtom, PLAN)
    const stored = localStorage.getItem('holi.dock.kept.o/a')
    localStorage.removeItem('holi.dock.kept.o/a')
    store.set(retargetTabsAtom, [{ from: 'Notes/Other.md', to: 'Notes/Else.md' }])
    expect(localStorage.getItem('holi.dock.kept.o/a')).toBeNull()
    expect(stored).toBe(JSON.stringify([PLAN]))
  })
})
