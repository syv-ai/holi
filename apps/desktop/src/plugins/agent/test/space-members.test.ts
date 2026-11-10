/** Which space each of the agent's session rows sits in, and where that is
 *  kept on this machine. */
import { createStore } from 'jotai'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import {
  adopt,
  assign,
  rowsIn,
  spaceMembersAtom,
  spaceOf,
  type SpaceMembers,
} from '../renderer/dock/space-members'

const STORED = 'holi.agent-dock.spaces'

describe('assign', () => {
  test('puts a row in a space, and moves one that sat elsewhere', () => {
    expect(assign({}, 'a', 's1')).toEqual({ a: 's1' })
    expect(assign({ a: 's1', b: 's1' }, 'a', 's2')).toEqual({ a: 's2', b: 's1' })
  })

  test('a row already in that space is the same object', () => {
    const members: SpaceMembers = { a: 's1' }
    expect(assign(members, 'a', 's1')).toBe(members)
  })
})

describe('adopt', () => {
  test('a row with no space yet joins the space in front', () => {
    expect(adopt({ a: 's1' }, ['a', 'b'], 's2')).toEqual({ a: 's1', b: 's2' })
  })

  test.each<[string, SpaceMembers, string[]]>([
    ['a row that is not listed keeps its space', { a: 's1', b: 's1' }, ['a']],
    ['a row whose space is not known here keeps it', { a: 'elsewhere' }, ['a']],
    ['no rows at all', { a: 's1' }, []],
  ])('%s: the same object', (_name, members, keys) => {
    expect(adopt(members, keys, 's2')).toBe(members)
  })

  test('past what is kept, the oldest rows go', () => {
    const many = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`k${i}`, 's1']))
    const next = adopt(many, ['new'], 's2')
    expect(Object.keys(next)).toHaveLength(300)
    expect(next.k0).toBeUndefined()
    expect(next.k1).toBe('s1')
    expect(next.new).toBe('s2')
  })
})

describe('spaceOf', () => {
  test.each<[string, string, string | undefined]>([
    ['where it was put', 'a', 's2'],
    ['the first space, when its own was closed', 'b', 's1'],
    ['none, before a space adopted it', 'c', undefined],
  ])('%s', (_name, key, expected) => {
    expect(spaceOf({ a: 's2', b: 'closed' }, key, ['s1', 's2'])).toBe(expected)
  })
})

describe('rowsIn', () => {
  test("a space's rows, in the order given; a row with no space is in none", () => {
    const rows = [{ key: 'a' }, { key: 'b' }, { key: 'c' }, { key: 'd' }, { key: 'new' }]
    const members: SpaceMembers = { a: 's1', b: 's2', c: 's1', d: 'closed' }
    const inSpace = (space: string) => rowsIn(rows, (r) => r.key, members, ['s1', 's2'], space)
    expect(inSpace('s1')).toEqual([{ key: 'a' }, { key: 'c' }, { key: 'd' }])
    expect(inSpace('s2')).toEqual([{ key: 'b' }])
    expect(inSpace('closed')).toEqual([])
  })
})

describe('spaceMembersAtom', () => {
  const storage = new Map<string, string>()

  beforeEach(() => {
    storage.clear()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  test('starts from what this machine stored', () => {
    storage.set(STORED, JSON.stringify({ a: 's1' }))
    expect(createStore().get(spaceMembersAtom)).toEqual({ a: 's1' })
  })

  test.each<[string, string, SpaceMembers]>([
    ['text that is not JSON', '{not json', {}],
    ['a list', '["a","s1"]', {}],
    ['a string', '"s1"', {}],
    ['null', 'null', {}],
    ['values that are not strings', '{"a":"s1","b":3,"c":null,"d":{"e":"s1"}}', { a: 's1' }],
  ])('ignores %s in storage', (_name, stored, expected) => {
    storage.set(STORED, stored)
    expect(createStore().get(spaceMembersAtom)).toEqual(expected)
  })

  test('a change is kept, here and in storage', () => {
    storage.set(STORED, JSON.stringify({ a: 's1' }))
    const store = createStore()
    store.set(spaceMembersAtom, (members) => assign(members, 'b', 's2'))
    expect(store.get(spaceMembersAtom)).toEqual({ a: 's1', b: 's2' })
    expect(JSON.parse(storage.get(STORED)!)).toEqual({ a: 's1', b: 's2' })
  })

  test('nothing changing writes nothing', () => {
    const store = createStore()
    store.set(spaceMembersAtom, (members) => adopt(members, [], 's1'))
    expect(storage.has(STORED)).toBe(false)
  })

  test('storage that fails costs only what is kept across a restart', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('storage is off')
      },
      setItem: () => {
        throw new Error('storage is off')
      },
    })
    const store = createStore()
    expect(store.get(spaceMembersAtom)).toEqual({})
    store.set(spaceMembersAtom, (members) => assign(members, 'a', 's1'))
    expect(store.get(spaceMembersAtom)).toEqual({ a: 's1' })
  })
})
