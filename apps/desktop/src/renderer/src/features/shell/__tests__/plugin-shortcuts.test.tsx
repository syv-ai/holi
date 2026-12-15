import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { atom, createStore, Provider } from 'jotai'
import { test, expect, vi } from 'vitest'
import { AppWindowIcon } from 'lucide-react'
import { useShortcutDispatcher } from '@/hooks/use-shortcuts'
import { useShellShortcuts, type ShellActions } from '@/features/shell/use-shell-shortcuts'
import { ShortcutsDialog } from '@/features/command-menu/shortcuts-dialog'
import {
  installedPluginsAtom,
  pluginSidebarShortcutsAtom,
  runningPluginsAtom,
} from '@/state/plugins'
import type { RendererPlugin, SidebarApp } from '@/state/plugin-types'

const visible = atom(true)
const declaredApps = atom<readonly SidebarApp[]>([
  {
    id: 'notes',
    label: 'Notes',
    icon: AppWindowIcon,
    order: 0,
    shortcut: '⌘D',
    visible,
    render: () => null,
  },
  {
    id: 'notes-two',
    label: 'Notes two',
    icon: AppWindowIcon,
    order: 1,
    shortcut: '⌘D',
    render: () => null,
  },
  {
    id: 'documents',
    label: 'Documents',
    icon: AppWindowIcon,
    order: 1,
    shortcut: '⇧⌘E',
    render: () => null,
  },
])

function Host({ actions }: { actions: ShellActions }) {
  useShortcutDispatcher()
  useShellShortcuts(actions)
  return (
    <>
      <button onClick={() => actions.openApp('notes')}>Open Notes destination</button>
      <ShortcutsDialog />
    </>
  )
}

test('plugin destinations bind only while declared, visible and enabled', async () => {
  document.documentElement.dataset.platform = 'mac'
  const store = createStore()
  const openApp = vi.fn()
  const showFiles = vi.fn()
  const actions: ShellActions = {
    tabIds: [],
    activeTabId: null,
    app: null,
    apps: [],
    open: vi.fn(),
    selectTab: vi.fn(),
    closeTab: vi.fn(),
    closeAllTabs: vi.fn(),
    reopenTab: vi.fn(),
    splitRight: vi.fn(),
    newDocument: vi.fn(),
    toggleFiles: vi.fn(),
    showFiles,
    openApp,
    setSearchOpen: vi.fn(),
  }
  store.set(installedPluginsAtom, [
    {
      info: { id: 'notes-plugin', label: 'Notes', default: true },
      sidebarApps: declaredApps,
    } as unknown as RendererPlugin,
  ])
  const { unmount } = render(
    <Provider store={store}>
      <Host actions={actions} />
    </Provider>,
  )

  await waitFor(() => expect(store.get(installedPluginsAtom)).toHaveLength(1))
  expect(store.get(runningPluginsAtom)).toHaveLength(1)
  expect(store.get(pluginSidebarShortcutsAtom).map((shortcut) => shortcut.id)).toContain(
    'plugin.sidebar.notes',
  )
  fireEvent.click(screen.getByText('Open Notes destination'))
  expect(openApp).toHaveBeenCalledWith('notes')
  openApp.mockClear()
  await waitFor(() => {
    fireEvent.keyDown(window, { key: 'd', code: 'KeyD', metaKey: true })
    expect(openApp).toHaveBeenCalledWith('notes')
  })

  fireEvent.keyDown(window, { key: 'e', code: 'KeyE', metaKey: true, shiftKey: true })
  expect(showFiles).toHaveBeenCalledTimes(1)
  expect(openApp).not.toHaveBeenLastCalledWith('documents')

  fireEvent.keyDown(window, { key: '/', metaKey: true })
  expect(await screen.findByText('Open Notes')).toBeTruthy()
  expect(screen.queryByText('Open Documents')).toBeNull()
  expect(screen.queryByText('Open Notes two')).toBeNull()
  fireEvent.keyDown(window, { key: 'Escape' })
  act(() => store.set(visible, false))
  fireEvent.keyDown(window, { key: 'd', code: 'KeyD', metaKey: true })
  expect(openApp).toHaveBeenCalledTimes(1)
  expect(screen.queryByText('Open Notes')).toBeNull()

  act(() => store.set(visible, true))
  act(() => store.set(declaredApps, []))
  fireEvent.keyDown(window, { key: 'd', code: 'KeyD', metaKey: true })
  expect(openApp).toHaveBeenCalledTimes(1)

  act(() => store.set(installedPluginsAtom, []))
  fireEvent.keyDown(window, { key: 'd', code: 'KeyD', metaKey: true })
  expect(openApp).toHaveBeenCalledTimes(1)
  unmount()
  delete document.documentElement.dataset.platform
})
