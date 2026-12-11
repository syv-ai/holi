import { Provider, createStore } from 'jotai'
import { expect, test } from 'vitest'
import {
  EDITOR_FONT_STACKS,
  VAULT_SETTING_DEFAULTS,
  type ResolvedVaultSettings,
} from '@holi/shared'
import { render } from '@/test/render'
import { EDITOR_FONT_VAR, useEditorFont } from '../editor-font'
import { vaultSettingsAtom } from '../settings'

const settings = (editorFont: ResolvedVaultSettings['editorFont']): ResolvedVaultSettings => ({
  ...VAULT_SETTING_DEFAULTS,
  editorFont,
  warnings: [],
})

function Probe(): null {
  useEditorFont()
  return null
}

function mount(font: ResolvedVaultSettings['editorFont'] | null) {
  const store = createStore()
  if (font !== null) store.set(vaultSettingsAtom, { remote: 'o/r', settings: settings(font) })
  return render(
    <Provider store={store}>
      <Probe />
    </Provider>,
  )
}

const stamped = () => document.documentElement.style.getPropertyValue(EDITOR_FONT_VAR)

test('a vault asking for serif gets the serif stack', () => {
  mount('serif')
  expect(stamped()).toBe(EDITOR_FONT_STACKS.serif)
})

test('a vault asking for sans gets the sans stack', () => {
  mount('sans')
  expect(stamped()).toBe(EDITOR_FONT_STACKS.sans)
})

test('no vault open stamps the default, not nothing', () => {
  mount(null)
  expect(stamped()).toBe(EDITOR_FONT_STACKS[VAULT_SETTING_DEFAULTS.editorFont])
})

test('a vault switch re-stamps it', () => {
  const store = createStore()
  store.set(vaultSettingsAtom, { remote: 'o/prose', settings: settings('serif') })
  const view = render(
    <Provider store={store}>
      <Probe />
    </Provider>,
  )
  expect(stamped()).toBe(EDITOR_FONT_STACKS.serif)

  store.set(vaultSettingsAtom, { remote: 'o/code', settings: settings('mono') })
  view.rerender(
    <Provider store={store}>
      <Probe />
    </Provider>,
  )
  expect(stamped()).toBe(EDITOR_FONT_STACKS.mono)
})
