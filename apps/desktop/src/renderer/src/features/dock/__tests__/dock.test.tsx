/**
 * The dock (docs/features/dock.md): its apps and what a person keeps there,
 * Search, the agents' chat heads, and an item's way into the dock from its
 * menu.
 */
import { Provider, atom, createStore } from 'jotai'
import { MailIcon } from 'lucide-react'
import { expect, test, vi } from 'vitest'
import userEvent from '@testing-library/user-event'
import { emptyVaultSnapshot } from '@holi/shared'

import { render, screen, within } from '@/test/render'
import { dockKeptAtom } from '@/state/dock-kept'
import { installedPluginsAtom } from '@/state/plugins'
import type { RendererPlugin } from '@/state/plugin-types'
import { shellWorkspaceAtom } from '@/state/shell-tabs'
import { openTab } from '@/state/shell-workspace'
import { BOARD_KEY, tabKey } from '@/state/tab-descriptor'
import { activeRemoteAtom, snapshotAtom } from '@/state/vaults'
import { Dock } from '../dock'

vi.mock('@/lib/trpc', () => ({
  trpc: { sync: { info: { query: async () => null } } },
}))

/** A plugin with an app for the dock and its agents' chat heads. */
const plugin: RendererPlugin = {
  info: { id: 'x', label: 'X', default: true, builtIn: true },
  sidebarApps: [{ id: 'mail', label: 'Mail', icon: MailIcon, order: 1, render: () => null }],
  agentsMode: {
    main: () => null,
    status: atom({ needsYou: 0, working: 0 }),
    dockAgents: () => <span>chat heads</span>,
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
  const onOpenSearch = vi.fn()
  render(
    <Provider store={store}>
      <Dock
        compact={false}
        onOpen={onOpen}
        onNewTab={() => {}}
        onOpenSearch={onOpenSearch}
        panel={null}
      />
    </Provider>,
  )
  return { store, onOpen, onOpenSearch }
}

const dock = () => screen.getByRole('contentinfo', { name: 'Dock' })

test('the dock opens Board, a plugin’s app and Search', async () => {
  const user = userEvent.setup()
  const { onOpen, onOpenSearch } = setup()
  await user.click(within(dock()).getByRole('button', { name: 'Board' }))
  expect(onOpen).toHaveBeenCalledWith(BOARD_KEY)
  await user.click(within(dock()).getByRole('button', { name: 'Mail' }))
  expect(onOpen).toHaveBeenCalledWith(tabKey({ kind: 'app', id: 'mail' }))
  await user.click(within(dock()).getByRole('button', { name: 'Search' }))
  expect(onOpenSearch).toHaveBeenCalledOnce()
})

test('an app open behind the one in front has a dot', () => {
  setup([BOARD_KEY, 'notes/Plan.md'])
  const board = within(dock()).getByRole('button', { name: 'Board' })
  expect(board).not.toHaveAttribute('aria-current')
  expect(board.parentElement!.querySelector('[data-open-here]')).not.toBeNull()
})

test('a tab is kept in the dock from its menu, and removed from the item’s own', async () => {
  const user = userEvent.setup()
  const { store, onOpen } = setup(['notes/Plan.md'])
  await user.pointer({ keys: '[MouseRight]', target: screen.getByRole('tab', { name: 'Plan' }) })
  await user.click(screen.getByRole('menuitem', { name: 'Keep in dock' }))
  expect(store.get(dockKeptAtom)).toEqual(['notes/Plan.md'])

  const kept = within(dock()).getByRole('button', { name: 'Plan' })
  await user.click(kept)
  expect(onOpen).toHaveBeenCalledWith('notes/Plan.md')
  await user.pointer({ keys: '[MouseRight]', target: kept })
  await user.click(screen.getByRole('menuitem', { name: 'Remove from dock' }))
  expect(store.get(dockKeptAtom)).toEqual([])
})

test('a kept file that is gone is not drawn', () => {
  localStorage.setItem('holi.dock.kept.o/dock', JSON.stringify(['Gone.md']))
  setup()
  expect(within(dock()).queryByRole('button', { name: 'Gone' })).toBeNull()
})

test('the Agents mode’s chat heads sit in the dock', () => {
  setup()
  expect(dock()).toHaveTextContent('chat heads')
})
