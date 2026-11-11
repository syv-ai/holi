/**
 * The sidebar's mode follows whether a running plugin draws an Agents side:
 * without one there is no Agents section, and the mode is the vault's whatever a
 * plugin asks for.
 */
import { atom, createStore } from 'jotai'
import { beforeEach, expect, test } from 'vitest'
import type { RendererPlugin } from '@/plugin-api/types'
import { appModeAtom, hasAgentsSideAtom } from '@/state/app-mode'
import { installedPluginsAtom } from '@/state/plugins'
import { activeRemoteAtom } from '@/state/vaults'

const main = () => null
const status = atom({ needsYou: 0, working: 0 })

const withSide: RendererPlugin = {
  info: { id: 'with-side', label: 'With side', default: true },
  agentsMode: { sidebar: () => null, main, status },
}
const withoutSide: RendererPlugin = {
  info: { id: 'without-side', label: 'Without side', default: true },
  agentsMode: { main, status },
}

function storeWith(plugin: RendererPlugin) {
  const store = createStore()
  store.set(activeRemoteAtom, 'o/vault')
  store.set(installedPluginsAtom, [plugin])
  return store
}

beforeEach(() => localStorage.clear())

test('with an Agents side, the mode is the one picked', () => {
  const store = storeWith(withSide)
  expect(store.get(hasAgentsSideAtom)).toBe(true)
  store.set(appModeAtom, 'agents')
  expect(store.get(appModeAtom)).toBe('agents')
})

test('without one, the mode stays on the vault whatever a plugin asks', () => {
  const store = storeWith(withoutSide)
  expect(store.get(hasAgentsSideAtom)).toBe(false)
  store.set(appModeAtom, 'agents')
  expect(store.get(appModeAtom)).toBe('documents')
})
