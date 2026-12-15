import { atom, Provider, createStore } from 'jotai'
import { AppWindowIcon } from 'lucide-react'
import { afterEach, expect, test, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@/test/render'
import { SidebarProvider } from '@/components/ui/sidebar'
import { useShortcutHandlers } from '@/hooks/use-shortcuts'
import { installedPluginsAtom } from '@/state/plugins'
import { SidebarApps } from '../sidebar-apps'

afterEach(() => {
  delete document.documentElement.dataset.platform
})

test.each([true, false])(
  'sidebar hints follow live shortcuts and the held platform modifier (Mac: %s)',
  async (mac) => {
    document.documentElement.dataset.platform = mac ? 'mac' : 'windows'
    const store = createStore()
    const onOpenApp = vi.fn()
    store.set(installedPluginsAtom, [
      {
        info: { id: 'navigation-test', label: 'Navigation', default: true },
        sidebarApps: [
          {
            id: 'mail',
            label: 'Mail',
            shortcut: '⇧⌘M',
            icon: AppWindowIcon,
            order: 10,
            render: () => null,
            unreadAtom: atom<number | null>(4),
          },
          { id: 'calendar', label: 'Calendar', icon: AppWindowIcon, order: 20, render: () => null },
        ],
      },
    ])
    function Destinations({ live }: { live: boolean }) {
      useShortcutHandlers({ 'plugin.sidebar.mail': live ? () => undefined : undefined })
      return (
        <SidebarApps
          activeId={null}
          activeApp={null}
          onOpen={() => undefined}
          onOpenApp={onOpenApp}
        />
      )
    }
    const view = (live: boolean, inactive = false) => (
      <div inert={inactive}>
        <Provider store={store}>
          <SidebarProvider>
            <Destinations live={live} />
          </SidebarProvider>
        </Provider>
      </div>
    )
    const { rerender } = render(view(true))
    const hint = mac ? '⇧M' : 'Shift M'
    expect(screen.queryByText(hint)).not.toBeInTheDocument()
    fireEvent.keyDown(window, {
      key: mac ? 'Control' : 'Meta',
      [mac ? 'ctrlKey' : 'metaKey']: true,
    })
    expect(screen.queryByText(hint)).not.toBeInTheDocument()
    const held = { key: mac ? 'Meta' : 'Control', [mac ? 'metaKey' : 'ctrlKey']: true }
    fireEvent.keyDown(window, held)
    expect(screen.getByText(hint)).toBeVisible()
    expect(screen.queryByText(mac ? '⇧C' : 'Shift C')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Mail, 4 unread threads' })).toBeVisible()
    expect(screen.getByText('4', { selector: '[data-slot=sidebar-menu-badge]' })).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Mail, 4 unread threads' }))
    expect(onOpenApp).toHaveBeenCalledWith('mail')
    fireEvent.keyUp(window, { key: held.key })
    expect(screen.queryByText(hint)).not.toBeInTheDocument()
    fireEvent.keyDown(window, held)
    fireEvent.blur(window)
    expect(screen.queryByText(hint)).not.toBeInTheDocument()
    fireEvent.keyDown(window, held)
    rerender(view(true, true))
    await waitFor(() => expect(screen.queryByText(hint)).not.toBeInTheDocument())
    rerender(view(true))
    await waitFor(() => expect(screen.getByText(hint)).toBeVisible())
    rerender(view(false))
    expect(screen.queryByText(hint)).not.toBeInTheDocument()
  },
)
