/**
 * The dock (docs/features/dock.md): the launcher's places and what a person
 * keeps there, the vault's spaces with their agents inside, and a tab's way
 * into both from its menu in the strip.
 */
import { Provider, atom, createStore } from 'jotai'
import { MailIcon } from 'lucide-react'
import { expect, test, vi } from 'vitest'
import userEvent from '@testing-library/user-event'
import { emptyVaultSnapshot } from '@holi/shared'

import { act, fireEvent, render, screen, within } from '@/test/render'
import { TabStrip } from '@/features/shell/tab-strip'
import { TAB_MIME, tabDragAtom } from '@/features/shell/use-tab-drag'
import { dockKeptAtom } from '@/state/dock-kept'
import { installedPluginsAtom } from '@/state/plugins'
import type { RendererPlugin } from '@/state/plugin-types'
import { shellWorkspaceAtom, vaultSpacesAtom } from '@/state/shell-tabs'
import { allTabs, openTab } from '@/state/shell-workspace'
import { activeSpace, addSpace, selectSpace } from '@/state/spaces'
import { BOARD_KEY } from '@/state/tab-descriptor'
import { activeRemoteAtom, snapshotAtom } from '@/state/vaults'
import { Dock } from '../dock'

vi.mock('@/lib/trpc', () => ({
  trpc: { sync: { info: { query: async () => null } } },
}))

/** A plugin with an app for the launcher and agents for the spaces. */
const plugin: RendererPlugin = {
  info: { id: 'x', label: 'X', default: true, builtIn: true },
  sidebarApps: [{ id: 'mail', label: 'Mail', icon: MailIcon, order: 1, render: () => null }],
  agentsMode: {
    main: () => null,
    status: atom({ needsYou: 0, working: 0 }),
    spaceAgents: ({ space }) => <span>agents of {space}</span>,
  },
}

function setup(open: string[] = []) {
  const store = createStore()
  store.set(activeRemoteAtom, 'o/dock')
  store.set(installedPluginsAtom, [plugin])
  store.set(snapshotAtom, {
    ...emptyVaultSnapshot(),
    docs: [{ path: 'notes/Plan.md', kind: 'note', updatedAt: '2026-11-10T10:00:00Z' }],
  })
  for (const key of open) store.set(shellWorkspaceAtom, (ws) => openTab(ws, key))
  const onOpen = vi.fn()
  const onOpenApp = vi.fn()
  render(
    <Provider store={store}>
      <TabStrip onNewTab={() => {}} />
      <Dock
        activeId={open.at(-1) ?? null}
        activeApp={null}
        compact={false}
        onOpen={onOpen}
        onOpenApp={onOpenApp}
      />
    </Provider>,
  )
  return { store, onOpen, onOpenApp }
}

const launcher = () => screen.getByRole('navigation', { name: 'Launcher' })
const spaces = () => screen.getByRole('navigation', { name: 'Spaces' })
const spaceNames = (store: ReturnType<typeof createStore>) =>
  store.get(vaultSpacesAtom).spaces.map((space) => space.name)

test('the launcher opens Board and a plugin’s app', async () => {
  const user = userEvent.setup()
  const { onOpen, onOpenApp } = setup()
  await user.click(within(launcher()).getByRole('button', { name: 'Board' }))
  expect(onOpen).toHaveBeenCalledWith(BOARD_KEY)
  await user.click(within(launcher()).getByRole('button', { name: 'Mail' }))
  expect(onOpenApp).toHaveBeenCalledWith('mail')
})

test('the view in front is marked, and one open behind it has a dot', () => {
  setup([BOARD_KEY, 'notes/Plan.md'])
  const board = within(launcher()).getByRole('button', { name: 'Board' })
  expect(board).not.toHaveAttribute('aria-current')
  expect(board.parentElement!.querySelector('[data-open-here]')).not.toBeNull()
})

test('a tab is kept in the dock from its menu, and removed from the item’s own', async () => {
  const user = userEvent.setup()
  const { store, onOpen } = setup(['notes/Plan.md'])
  await user.pointer({ keys: '[MouseRight]', target: screen.getByRole('tab', { name: 'Plan' }) })
  await user.click(screen.getByRole('menuitem', { name: 'Keep in dock' }))
  expect(store.get(dockKeptAtom)).toEqual(['notes/Plan.md'])

  const kept = within(launcher()).getByRole('button', { name: 'Plan' })
  await user.click(kept)
  expect(onOpen).toHaveBeenCalledWith('notes/Plan.md')
  await user.pointer({ keys: '[MouseRight]', target: kept })
  await user.click(screen.getByRole('menuitem', { name: 'Remove from dock' }))
  expect(store.get(dockKeptAtom)).toEqual([])
})

test('a kept file that is gone is not drawn', () => {
  localStorage.setItem('holi.dock.kept.o/dock', JSON.stringify(['Gone.md']))
  setup()
  expect(within(launcher()).queryByRole('button', { name: 'Gone' })).toBeNull()
})

test('each space is a pill with its tab count and its agents inside', () => {
  const { store } = setup(['notes/Plan.md'])
  const id = store.get(vaultSpacesAtom).active
  const pill = within(spaces()).getByRole('group', { name: 'Main' })
  expect(pill).toHaveAttribute('data-space', id)
  expect(within(pill).getByRole('button', { name: 'Main, 1 tab' })).toHaveAttribute(
    'aria-current',
    'page',
  )
  expect(pill).toHaveTextContent(`agents of ${id}`)
})

test('+ makes a space in front and asks its name in place', async () => {
  const user = userEvent.setup()
  const { store } = setup(['notes/Plan.md'])
  await user.click(screen.getByRole('button', { name: 'New space' }))
  const field = screen.getByRole('textbox', { name: 'Name of Space 2' })
  expect(field).toHaveFocus()
  await user.clear(field)
  await user.type(field, 'Research{Enter}')
  expect(spaceNames(store)).toEqual(['Main', 'Research'])
  expect(activeSpace(store.get(vaultSpacesAtom)).name).toBe('Research')
  // The new space has a strip of its own.
  expect(screen.queryByRole('tab', { name: 'Plan' })).toBeNull()

  await user.click(screen.getByRole('button', { name: 'Main, 1 tab' }))
  expect(screen.getByRole('tab', { name: 'Plan' })).toBeInTheDocument()
})

test('Escape in the name field keeps the name it was given', async () => {
  const user = userEvent.setup()
  const { store } = setup()
  await user.click(screen.getByRole('button', { name: 'New space' }))
  await user.type(screen.getByRole('textbox', { name: 'Name of Space 2' }), 'x{Escape}')
  expect(spaceNames(store)).toEqual(['Main', 'Space 2'])
})

test('Close space moves its tabs to its neighbour; the last space cannot be closed', async () => {
  const user = userEvent.setup()
  const { store } = setup(['notes/Plan.md'])
  await user.pointer({
    keys: '[MouseRight]',
    target: screen.getByRole('button', { name: /^Main/ }),
  })
  expect(screen.getByRole('menuitem', { name: 'Close space' })).toHaveAttribute('data-disabled')
  await user.keyboard('{Escape}')

  act(() => {
    store.set(vaultSpacesAtom, (vs) => addSpace(vs, 'r', 'Research'))
    store.set(shellWorkspaceAtom, (ws) => openTab(ws, 'Other.md'))
  })
  await user.pointer({
    keys: '[MouseRight]',
    target: await screen.findByRole('button', { name: /^Research/ }),
  })
  await user.click(screen.getByRole('menuitem', { name: 'Close space' }))
  expect(spaceNames(store)).toEqual(['Main'])
  expect(allTabs(store.get(shellWorkspaceAtom))).toEqual(['notes/Plan.md', 'Other.md'])
})

test('a tab moves to another space from its menu', async () => {
  const user = userEvent.setup()
  const { store } = setup(['notes/Plan.md'])
  const main = store.get(vaultSpacesAtom).active
  act(() => store.set(vaultSpacesAtom, (vs) => selectSpace(addSpace(vs, 'r', 'Research'), main)))
  await user.pointer({
    keys: '[MouseRight]',
    target: await screen.findByRole('tab', { name: 'Plan' }),
  })
  await user.click(screen.getByRole('menuitem', { name: 'Move to space' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Research' }))
  await vi.waitFor(() =>
    expect(store.get(vaultSpacesAtom).spaces.map((space) => allTabs(space.ws))).toEqual([
      [],
      ['notes/Plan.md'],
    ]),
  )
  // Sending a tab away is not following it.
  expect(store.get(vaultSpacesAtom).active).toBe(main)
})

test('a tab dragged from the strip onto a space’s pill moves there', async () => {
  const { store } = setup(['notes/Plan.md'])
  const main = store.get(vaultSpacesAtom).active
  act(() => store.set(vaultSpacesAtom, (vs) => selectSpace(addSpace(vs, 'r', 'Research'), main)))
  act(() => store.set(tabDragAtom, 'notes/Plan.md'))
  const pill = within(spaces()).getByRole('group', { name: 'Research' })
  const dataTransfer = {
    types: [TAB_MIME],
    getData: () => 'notes/Plan.md',
    dropEffect: 'none',
  }
  fireEvent.dragOver(pill, { dataTransfer })
  expect(pill).toHaveAttribute('data-drop')
  fireEvent.drop(pill, { dataTransfer })
  expect(pill).not.toHaveAttribute('data-drop')
  // As from the menu, the move waits for the open editors to be saved.
  await vi.waitFor(() =>
    expect(allTabs(store.get(vaultSpacesAtom).spaces[1]!.ws)).toEqual(['notes/Plan.md']),
  )
})
