import { beforeEach, expect, it, vi } from 'vitest'
import {
  createVaultSelectionRegistry,
  type VaultSelectionStore,
} from '../app/vault-selection-registry'
import { vaultSelectionSettings } from '../app/vault-selection-settings.ios'

const native = vi.hoisted(() => ({
  cache: new Map<string, string>(),
  failFlush: false,
  failRead: false,
}))
vi.mock('@nativescript/core/application-settings', () => ({
  getString: (key: string) => {
    if (native.failRead) throw Error('native secret')
    return native.cache.get(key)
  },
  setString: (key: string, value: string) => native.cache.set(key, value),
  remove: (key: string) => native.cache.delete(key),
  flush: () => !native.failFlush,
}))

class MemoryStore implements VaultSelectionStore {
  data = new Map<string, string>()
  failRead = false
  failWrite = false
  get(key: string) {
    if (this.failRead) throw Error('sensitive backend details')
    return this.data.get(key)
  }
  set(key: string, value: string) {
    if (this.failWrite) throw Error('sensitive backend details')
    this.data.set(key, value)
  }
}

beforeEach(() => {
  native.cache.clear()
  native.failFlush = false
  native.failRead = false
})

it('reconstructs offline selections and preserves selected identity through replace, switch and forget', () => {
  const store = new MemoryStore(),
    a = createVaultSelectionRegistry(store)
  expect(a.list()).toEqual([])
  a.remember({ remote: 'Owner/One', branch: 'main' })
  a.remember({ remote: 'owner/Two', branch: 'dev' })
  a.select('OWNER/one')
  a.remember({ remote: 'owner/one', branch: 'release' })
  const reopened = createVaultSelectionRegistry(store)
  expect(reopened.list()).toHaveLength(2)
  expect(reopened.selected()).toEqual({ remote: 'owner/one', branch: 'release' })
  reopened.select('owner/two')
  reopened.forget('owner/two')
  expect(reopened.selected()).toBeNull()
})

it('rejects invalid input, corrupt versions, unknown selections and failed storage without accepting changes', () => {
  const store = new MemoryStore(),
    registry = createVaultSelectionRegistry(store)
  registry.remember({ remote: 'owner/repo', branch: 'main' })
  registry.select('owner/repo')
  const saved = [...store.data]
  expect(() => registry.remember({ remote: 'owner/repo', branch: '../bad' })).toThrow()
  expect(() => registry.select('other/repo')).toThrow()
  store.failWrite = true
  expect(() => registry.remember({ remote: 'owner/other', branch: 'main' })).toThrow(
    'Vault selections could not be read or saved',
  )
  store.failWrite = false
  expect(store.data).toEqual(new Map(saved))
  store.data.set(saved[0][0], '{"version":2}')
  expect(() => registry.list()).toThrow()
  expect(store.data.get(saved[0][0])).toBe('{"version":2}')
  store.failRead = true
  expect(() => registry.list()).toThrow('Vault selections could not be read or saved')
})

it('uses fresh synchronous settings reads and rolls back a failed flush', () => {
  const first = createVaultSelectionRegistry(vaultSelectionSettings),
    second = createVaultSelectionRegistry(vaultSelectionSettings)
  first.remember({ remote: 'owner/repo', branch: 'main' })
  expect(second.list()).toEqual([{ remote: 'owner/repo', branch: 'main' }])
  const before = new Map(native.cache)
  native.failFlush = true
  expect(() => second.remember({ remote: 'owner/repo', branch: 'next' })).toThrow(
    'Vault selections could not be read or saved',
  )
  expect(native.cache).toEqual(before)
  native.failFlush = false
  expect(createVaultSelectionRegistry(vaultSelectionSettings).list()).toEqual([
    { remote: 'owner/repo', branch: 'main' },
  ])
})
