import { expect, it } from 'vitest'
import {
  createVaultSelectionRegistry,
  type VaultSelectionStore,
} from '../app/vault-selection-registry'

function stored(value?: string) {
  let raw = value
  const store: VaultSelectionStore = {
    get: () => raw,
    set: (_key, next) => {
      raw = next
    },
  }
  return { store, raw: () => raw }
}

it.each([
  '{',
  'null',
  JSON.stringify({ version: 1, selections: {}, selected: null }),
  JSON.stringify({
    version: 1,
    selections: [{ remote: 'o/r', branch: 'main' }],
    selected: 'other/repo',
  }),
  JSON.stringify({
    version: 1,
    selections: [
      { remote: 'o/r', branch: 'main' },
      { remote: 'O/R', branch: 'next' },
    ],
    selected: null,
  }),
  JSON.stringify({ version: 1, selections: [{ remote: '../r', branch: 'main' }], selected: null }),
  JSON.stringify({ version: 1, selections: [{ remote: 'o/r', branch: 'a.lock' }], selected: null }),
])('does not replace corrupt persisted state: %s', (raw) => {
  const fixture = stored(raw)
  const registry = createVaultSelectionRegistry(fixture.store)
  expect(() => registry.list()).toThrow('Vault selections could not be read or saved')
  expect(() => registry.remember({ remote: 'owner/repo', branch: 'main' })).toThrow()
  expect(fixture.raw()).toBe(raw)
})

it('preserves interleaved writes across handles and returns detached values', () => {
  const fixture = stored()
  const a = createVaultSelectionRegistry(fixture.store)
  const b = createVaultSelectionRegistry(fixture.store)
  a.remember({ remote: 'owner/one', branch: 'main' })
  b.remember({ remote: 'owner/two', branch: 'topic/two' })
  a.select('owner/one')
  b.remember({ remote: 'OWNER/ONE', branch: 'next' })
  expect(a.list()).toEqual([
    { remote: 'owner/two', branch: 'topic/two' },
    { remote: 'OWNER/ONE', branch: 'next' },
  ])
  const selected = a.selected()!
  selected.branch = 'external-edit'
  b.list()[0].branch = 'external-edit'
  expect(b.selected()).toEqual({ remote: 'OWNER/ONE', branch: 'next' })
  b.forget('owner/two')
  expect(a.list()).toEqual([{ remote: 'OWNER/ONE', branch: 'next' }])
})
