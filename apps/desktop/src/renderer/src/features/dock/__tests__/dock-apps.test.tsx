import { Provider, createStore } from 'jotai'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'

import { act, fireEvent, render, screen, within } from '@/test/render'
import { changedDocsAtom } from '@/state/doc-changes'
import { shellWorkspaceAtom } from '@/state/shell-tabs'
import { entryIds, openInSplit, openTab, selectEntry } from '@/state/shell-workspace'
import { FILES_APP } from '@/state/app-groups'
import { BOARD_KEY, GRAPH_KEY, tabKey } from '@/state/tab-descriptor'
import { activeRemoteAtom } from '@/state/vaults'
import { TAB_MIME, tabDragAtom } from '@/features/shell/use-tab-drag'

import { DockApps } from '../dock-apps'

const onOpen = vi.fn()

function setup(keys: string[], panel: { open: boolean; toggle: () => void } | null = null) {
  const store = createStore()
  store.set(activeRemoteAtom, 'o/strip')
  for (const key of keys) store.set(shellWorkspaceAtom, (ws) => openTab(ws, key))
  render(
    <Provider store={store}>
      <DockApps onOpen={onOpen} onNewTab={() => {}} panel={panel} />
    </Provider>,
  )
  return store
}

/** A page of a surface: an app that holds several and is not always in the dock. */
const page = (id: string) => tabKey({ kind: 'surface', surface: 'pages', id })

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
  onOpen.mockReset()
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

test('an app with nothing open is in the dock all the same, and a press opens it', async () => {
  setup([BOARD_KEY])
  await userEvent.click(screen.getByRole('button', { name: 'Files' }))
  expect(onOpen).toHaveBeenCalledWith(FILES_APP)
})

test('the app in front folds and shows its sidebar', async () => {
  const toggle = vi.fn()
  setup(['a.md'], { open: true, toggle })
  const files = screen.getByRole('button', { name: 'Files' })
  expect(files).toHaveAttribute('aria-pressed', 'true')
  await userEvent.click(files)
  expect(toggle).toHaveBeenCalledOnce()
  expect(onOpen).not.toHaveBeenCalled()
})

test('Files stands before its items whatever they are called', () => {
  setup(['Files.md'], { open: true, toggle: () => {} })
  expect(screen.getByRole('button', { name: 'Files' })).toHaveAttribute('aria-pressed', 'true')
})

test('an app open only inside a split has its dot, and is filled while focused there', () => {
  const store = setup(['a.md'])
  act(() => store.set(shellWorkspaceAtom, (ws) => openInSplit(ws, BOARD_KEY)))
  const board = screen.getByRole('button', { name: 'Board' })
  expect(board).toHaveAttribute('aria-current', 'page')
  act(() => store.set(shellWorkspaceAtom, (ws) => selectEntry(ws, 'a.md')))
  expect(board).not.toHaveAttribute('aria-current')
  expect(board.parentElement!.querySelector('[data-open-here]')).not.toBeNull()
})

test('a New tab is an item of Files', () => {
  setup(['a.md', tabKey({ kind: 'new', n: 1 })])
  expect(
    within(screen.getByRole('tablist', { name: 'Files' }))
      .getAllByRole('tab')
      .map((tab) => tab.getAttribute('aria-label')),
  ).toEqual(['a', 'New tab'])
})

test('a kept view of its own is an app in the dock, open or not', async () => {
  localStorage.setItem('holi.dock.kept.o/strip', JSON.stringify([GRAPH_KEY]))
  const store = setup(['a.md'])
  await userEvent.click(screen.getByRole('button', { name: 'Graph' }))
  expect(onOpen).toHaveBeenCalledWith(GRAPH_KEY)

  act(() => store.set(shellWorkspaceAtom, (ws) => selectEntry(openTab(ws, GRAPH_KEY), 'a.md')))
  expect(screen.getAllByRole('button', { name: 'Graph' })).toHaveLength(1)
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
  const strip = screen.getByRole('group', { name: 'Apps' })
  const dataTransfer = { types: [TAB_MIME], dropEffect: 'none' }

  // jsdom lays nothing out, so every drop lands at the apps' end: where
  // b already is, and where a is not.
  act(() => store.set(tabDragAtom, 'b.md'))
  expect(fireEvent.dragOver(strip, { dataTransfer })).toBe(true)
  act(() => store.set(tabDragAtom, 'a.md'))
  expect(fireEvent.dragOver(strip, { dataTransfer })).toBe(false)
})

test('an app dragged along the dock takes every item of the app with it', () => {
  // A page opened from the graph stands after it: the entries are 1, graph, 2.
  const store = setup([page('1'), GRAPH_KEY])
  act(() => store.set(shellWorkspaceAtom, (ws) => openTab(ws, page('2'))))
  act(() => store.set(shellWorkspaceAtom, (ws) => selectEntry(ws, GRAPH_KEY)))
  const strip = screen.getByRole('group', { name: 'Apps' })
  const chip = screen.getByRole('button', { name: 'pages, 2 open' }).parentElement!.parentElement!
  const dataTransfer = transfer(page('2'))

  fireEvent.dragStart(chip, { dataTransfer })
  act(() => store.set(tabDragAtom, page('2')))
  // The item it shows is last already; the app is not.
  expect(fireEvent.dragOver(strip, { dataTransfer })).toBe(false)
  fireEvent.drop(strip, { dataTransfer })
  expect(entryIds(store.get(shellWorkspaceAtom))).toEqual([GRAPH_KEY, page('1'), page('2')])
})

test('an app that is always in the dock keeps its place there', () => {
  const store = setup(['a.md', GRAPH_KEY])
  const strip = screen.getByRole('group', { name: 'Apps' })
  const dataTransfer = transfer('a.md')
  fireEvent.dragStart(screen.getByRole('button', { name: 'Files' }).parentElement!.parentElement!, {
    dataTransfer,
  })
  act(() => store.set(tabDragAtom, 'a.md'))
  // Files after the graph in the workspace is Files first in the dock still.
  expect(fireEvent.dragOver(strip, { dataTransfer })).toBe(true)
})

test("a chip's drag that never reported its end leaves the next item's drag its own", () => {
  const store = setup(['a.md', 'b.md', BOARD_KEY])
  // A chip dropped on the content joins a split and is gone before its
  // dragend, so the dock never hears that drag end.
  fireEvent.dragStart(
    screen.getByRole('button', { name: 'Files, 2 open' }).parentElement!.parentElement!,
    { dataTransfer: transfer('b.md') },
  )
  act(() => store.set(shellWorkspaceAtom, (ws) => selectEntry(ws, 'b.md')))

  const strip = screen.getByRole('group', { name: 'Apps' })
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
