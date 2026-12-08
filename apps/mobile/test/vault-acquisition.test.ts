import { expect, it } from 'vitest'
import { createVaultAcquisition } from '../app/vault-acquisition'
import {
  createVaultSelectionRegistry,
  type VaultSelectionStore,
} from '../app/vault-selection-registry'

class Store implements VaultSelectionStore {
  value: string | undefined
  get() {
    return this.value
  }
  set(_key: string, value: string) {
    this.value = value
  }
}

it('atomically remembers and activates a vault in one durable write', () => {
  const store = new Store()
  let writes = 0
  const registry = createVaultSelectionRegistry({
    get: (key) => store.get(key),
    set: (key, value) => {
      writes++
      store.set(key, value)
    },
  })
  registry.activate({ remote: 'owner/repo', branch: 'release' })
  expect(registry.list()).toEqual([{ remote: 'owner/repo', branch: 'release' }])
  expect(registry.selected()).toEqual({ remote: 'owner/repo', branch: 'release' })
  expect(writes).toBe(1)
})

it('reconstructs and switches offline without consulting credentials', async () => {
  const registry = createVaultSelectionRegistry(new Store())
  registry.activate({ remote: 'owner/one', branch: 'main' })
  const identities = new Map([
    ['/one', { remote: 'owner/one', branch: 'main', nativeId: 'one-id' }],
    ['/two', { remote: 'owner/two', branch: 'work', nativeId: 'two-id' }],
  ])
  const network: string[] = []
  const deps = {
    registry,
    rootFor: (remote: string) => (remote === 'owner/one' ? '/one' : '/two'),
    credential: () => {
      throw new Error('credential lookup attempted')
    },
    workingCopy: (selection: { remote: string; branch: string; root: string }) => ({
      reopen: async () => identities.get(selection.root)!,
      acquire: async () => {
        network.push('acquire')
        return identities.get(selection.root)!
      },
    }),
  }
  const first = createVaultAcquisition(deps)
  expect(await first.restore()).toEqual({ remote: 'owner/one', branch: 'main' })
  await first.open({ remote: 'owner/two', branch: 'work' })
  expect(registry.selected()).toEqual({ remote: 'owner/two', branch: 'work' })
  expect(network).toEqual([])
})

it('keeps a published clone and prior selection when activation fails, then opens it offline', async () => {
  const store = new Store()
  const base = createVaultSelectionRegistry(store)
  base.activate({ remote: 'owner/old', branch: 'main' })
  let published = false
  let failActivation = false
  const registry = {
    list: () => base.list(),
    selected: () => base.selected(),
    activate: (selection: { remote: string; branch: string }) => {
      if (failActivation) {
        failActivation = false
        throw new Error('preference write failed')
      }
      base.activate(selection)
    },
  }
  const copy = {
    acquire: async () => {
      published = true
      return { remote: 'owner/new', branch: 'work', nativeId: 'published' }
    },
    reopen: async () => ({ remote: 'owner/new', branch: 'work', nativeId: 'published' }),
  }
  let credentialReads = 0
  const deps = {
    registry,
    rootFor: () => '/native-owned',
    credential: () => {
      credentialReads++
      return 'secret'
    },
    workingCopy: () => copy,
  }
  const acquisition = createVaultAcquisition(deps)
  failActivation = true
  await expect(acquisition.acquire({ remote: 'owner/new', branch: 'work' })).rejects.toThrow(
    'Vault could not be opened',
  )
  expect(base.selected()).toEqual({ remote: 'owner/old', branch: 'main' })
  expect(published).toBe(true)
  await expect(acquisition.open({ remote: 'owner/new', branch: 'work' })).resolves.toEqual({
    remote: 'owner/new',
    branch: 'work',
  })
  expect(credentialReads).toBe(1)
})

it('refuses identity mismatches and recovers serialized operations after failure', async () => {
  const registry = createVaultSelectionRegistry(new Store())
  let calls = 0
  const acquisition = createVaultAcquisition({
    registry,
    rootFor: () => '/native-owned',
    credential: () => 'secret',
    workingCopy: (selection) => ({
      reopen: async () => {
        calls++
        if (selection.remote === 'owner/bad') throw new Error('/private/path token=secret')
        return { ...selection, nativeId: 'checkout' }
      },
      acquire: async () => ({ ...selection, nativeId: 'checkout' }),
    }),
  })
  await expect(acquisition.open({ remote: 'owner/bad', branch: 'main' })).rejects.toThrow(
    'Vault could not be opened',
  )
  await expect(acquisition.open({ remote: 'owner/good', branch: 'main' })).resolves.toEqual({
    remote: 'owner/good',
    branch: 'main',
  })
  expect(calls).toBe(2)
})

it('snapshots requests and serializes restore with selection changes', async () => {
  const registry = createVaultSelectionRegistry(new Store())
  registry.activate({ remote: 'Owner/Repo', branch: 'main' })
  const entered: string[] = []
  let paused = false
  let release: (() => void) | undefined
  let signalEntered: (() => void) | undefined
  const hasEntered = new Promise<void>((resolve) => (signalEntered = resolve))
  const acquisition = createVaultAcquisition({
    registry,
    rootFor: (remote) => `/${remote}`,
    credential: () => null,
    workingCopy: (selection) => ({
      reopen: async () => {
        entered.push(selection.remote)
        if (selection.remote === 'Owner/Repo' && !paused) {
          paused = true
          signalEntered?.()
          await new Promise<void>((resolve) => (release = resolve))
        }
        return { ...selection, nativeId: 'native' }
      },
      acquire: async () => ({ ...selection, nativeId: 'native' }),
    }),
  })
  const restoring = acquisition.restore()
  await hasEntered
  const request = { remote: 'owner/repo', branch: 'work' }
  const opening = acquisition.open(request)
  request.remote = 'mutated/remote'
  release?.()
  await restoring
  await expect(opening).resolves.toEqual({ remote: 'Owner/Repo', branch: 'work' })
  expect(entered).toEqual(['Owner/Repo', 'Owner/Repo'])
  expect(registry.selected()).toEqual({ remote: 'Owner/Repo', branch: 'work' })
})
