import { Provider, createStore } from 'jotai'
import { afterEach, expect, test, vi } from 'vitest'

import { act, render, screen } from '@/test/render'
import { shellWorkspaceAtom } from '@/state/shell-tabs'
import { openTab, selectEntry } from '@/state/shell-workspace'
import { activeRemoteAtom } from '@/state/vaults'

import { TabStrip } from '../tab-strip'

function setup(paths: string[]) {
  const store = createStore()
  store.set(activeRemoteAtom, 'o/strip')
  for (const path of paths) store.set(shellWorkspaceAtom, (ws) => openTab(ws, path))
  render(
    <Provider store={store}>
      <TabStrip onNewTab={() => {}} />
    </Provider>,
  )
  return store
}

afterEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
})

test('the tab in front is brought into sight when it changes', () => {
  const scrolled: (string | null)[] = []
  vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) {
    scrolled.push(this.getAttribute('data-entry-id'))
  })
  const store = setup(['a.md', 'b.md', 'c.md'])
  expect(scrolled.at(-1)).toBe('c.md')

  act(() => store.set(shellWorkspaceAtom, (ws) => selectEntry(ws, 'a.md')))
  expect(scrolled.at(-1)).toBe('a.md')
})

test('tabs share the strip: each can give up width, down to a floor', () => {
  setup(['a.md', 'b.md'])
  const entry = screen.getByRole('tab', { name: 'a' }).closest('[data-entry-id]')
  expect(entry).toHaveClass('shrink', 'min-w-28', 'max-w-56')
})
