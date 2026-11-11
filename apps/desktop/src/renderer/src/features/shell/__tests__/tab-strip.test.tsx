import { Provider, createStore } from 'jotai'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'

import { act, fireEvent, render, screen, within } from '@/test/render'
import { changedDocsAtom } from '@/state/doc-changes'
import { shellWorkspaceAtom } from '@/state/shell-tabs'
import { entryIds, openTab, selectEntry } from '@/state/shell-workspace'
import { BOARD_KEY } from '@/state/tab-descriptor'
import { activeRemoteAtom } from '@/state/vaults'

import { TabStrip } from '../tab-strip'
import { TAB_MIME, tabDragAtom } from '../use-tab-drag'

function setup(keys: string[]) {
  const store = createStore()
  store.set(activeRemoteAtom, 'o/strip')
  for (const key of keys) store.set(shellWorkspaceAtom, (ws) => openTab(ws, key))
  render(
    <Provider store={store}>
      <TabStrip onNewTab={() => {}} />
    </Provider>,
  )
  return store
}

/** A drag's data, as the browser keeps it: what dragstart set, by type. */
function transfer(key: string) {
  const types: string[] = []
  return {
    types,
    dropEffect: 'none',
    effectAllowed: 'none',
    setData: (type: string) => void types.push(type),
    getData: (type: string) => (type === TAB_MIME ? key : ''),
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
})

test('the item in front is brought into sight when it changes', () => {
  const scrolled: (string | null)[] = []
  vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) {
    scrolled.push(this.getAttribute('data-entry-id'))
  })
  const store = setup(['a.md', 'b.md', 'c.md'])
  expect(scrolled.at(-1)).toBe('c.md')

  act(() => store.set(shellWorkspaceAtom, (ws) => selectEntry(ws, 'a.md')))
  expect(scrolled.at(-1)).toBe('a.md')
})

test('open documents are one app, with its files inside it to switch between', async () => {
  const store = setup(['a.md', 'b.md'])
  const files = screen.getByRole('tablist', { name: 'Files' })
  expect(
    within(files)
      .getAllByRole('tab')
      .map((tab) => tab.getAttribute('aria-label')),
  ).toEqual(['a', 'b'])

  await userEvent.click(within(files).getByRole('tab', { name: 'a' }))
  expect(store.get(shellWorkspaceAtom).active).toBe('a.md')
})

test('an app behind says how many it holds and comes forward as it was left', async () => {
  const store = setup(['a.md', 'b.md'])
  act(() => store.set(shellWorkspaceAtom, (ws) => selectEntry(ws, 'a.md')))
  act(() => store.set(shellWorkspaceAtom, (ws) => openTab(ws, BOARD_KEY)))
  expect(screen.queryByRole('tablist', { name: 'Files' })).toBeNull()

  await userEvent.click(screen.getByRole('button', { name: 'Files, 2 open' }))
  expect(store.get(shellWorkspaceAtom).active).toBe('a.md')
})

test("an app's menu closes every item in it", async () => {
  const store = setup(['a.md', 'b.md', BOARD_KEY])
  fireEvent.contextMenu(screen.getByRole('button', { name: 'Files, 2 open' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Close all in Files' }))
  await vi.waitFor(() => expect(entryIds(store.get(shellWorkspaceAtom))).toEqual([BOARD_KEY]))
})

test('a drop that would leave the apps as they are is refused', () => {
  const store = setup(['a.md', 'b.md'])
  const strip = screen.getByRole('group', { name: 'Open apps' })
  const dataTransfer = { types: [TAB_MIME], dropEffect: 'none' }

  // jsdom lays nothing out, so every drop lands at the strip's end: where
  // b already is, and where a is not.
  act(() => store.set(tabDragAtom, 'b.md'))
  expect(fireEvent.dragOver(strip, { dataTransfer })).toBe(true)
  act(() => store.set(tabDragAtom, 'a.md'))
  expect(fireEvent.dragOver(strip, { dataTransfer })).toBe(false)
})

test("an app's chip dragged along the strip takes every item of the app with it", () => {
  // B opened from the board stands after it: the entries are a, board, b.
  const store = setup(['a.md', BOARD_KEY])
  act(() => store.set(shellWorkspaceAtom, (ws) => openTab(ws, 'b.md')))
  act(() => store.set(shellWorkspaceAtom, (ws) => selectEntry(ws, BOARD_KEY)))
  const strip = screen.getByRole('group', { name: 'Open apps' })
  const chip = screen.getByRole('button', { name: 'Files, 2 open' }).parentElement!
  const dataTransfer = transfer('b.md')

  fireEvent.dragStart(chip, { dataTransfer })
  act(() => store.set(tabDragAtom, 'b.md'))
  // The item it shows is last already; the app is not.
  expect(fireEvent.dragOver(strip, { dataTransfer })).toBe(false)
  fireEvent.drop(strip, { dataTransfer })
  expect(entryIds(store.get(shellWorkspaceAtom))).toEqual([BOARD_KEY, 'a.md', 'b.md'])
})

test("a chip's drag that never reported its end leaves the next item's drag its own", () => {
  const store = setup(['a.md', 'b.md', BOARD_KEY])
  // A chip dropped on the content joins a split and is gone before its
  // dragend, so the strip never hears that drag end.
  fireEvent.dragStart(screen.getByRole('button', { name: 'Files, 2 open' }).parentElement!, {
    dataTransfer: transfer('b.md'),
  })
  act(() => store.set(shellWorkspaceAtom, (ws) => selectEntry(ws, 'b.md')))

  const strip = screen.getByRole('group', { name: 'Open apps' })
  const dataTransfer = transfer('a.md')
  fireEvent.dragStart(screen.getByRole('tab', { name: 'a' }).parentElement!, { dataTransfer })
  act(() => store.set(tabDragAtom, 'a.md'))
  fireEvent.dragOver(strip, { dataTransfer })
  fireEvent.drop(strip, { dataTransfer })
  expect(entryIds(store.get(shellWorkspaceAtom))).toEqual(['b.md', BOARD_KEY, 'a.md'])
})

test('an app behind shows the state of its items', () => {
  const store = setup(['a.md', 'b.md', BOARD_KEY])
  act(() => store.set(changedDocsAtom, new Set(['b.md'])))
  expect(
    screen.getByRole('button', { name: 'Files, changed since you last looked, 2 open' }),
  ).toBeTruthy()
})
