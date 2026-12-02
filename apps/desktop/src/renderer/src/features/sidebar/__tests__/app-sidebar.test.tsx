import { Provider, atom, createStore } from 'jotai'
import userEvent from '@testing-library/user-event'
import { installedPluginsAtom } from '@/state/plugins'
import { shellWorkspaceAtom } from '@/state/shell-tabs'
import { emptyWorkspace, openTab } from '@/state/shell-workspace'
import { sessionKey } from '@/state/tab-descriptor'
import { isMac } from '@/lib/platform'
import { shortcutCaps } from '@/lib/shortcuts'
import { render, within } from '@/test/render'
import { SidebarProvider } from '@/components/ui/sidebar'
import { expect, test, vi } from 'vitest'
import { AppSidebar } from '../app-sidebar'

vi.mock('../account-menu', () => ({ AccountMenu: () => null }))
vi.mock('../sidebar-apps', () => ({ SidebarApps: () => null }))
vi.mock('../vault-switcher', () => ({ VaultSwitcher: () => null }))
vi.mock('../files-section', () => ({
  FilesSection: ({ onOpenSearch }: { onOpenSearch: () => void }) => (
    <div>
      <span>Files</span>
      <button type="button" onClick={onOpenSearch}>
        Files search
      </button>
    </div>
  ),
}))
function renderSidebar(collapsed = false, activeId: string | null = null) {
  const onOpenSearch = vi.fn()
  const store = createStore()
  if (activeId !== null) {
    store.set(
      shellWorkspaceAtom,
      openTab(emptyWorkspace(), sessionKey({ owner: 'agent', id: activeId })),
    )
  }
  store.set(installedPluginsAtom, [
    {
      info: { id: 'agent', label: 'Agent', default: true, builtIn: true },
      agentsMode: {
        sidebar: () => <div>Sessions</div>,
        main: () => null,
        status: atom({ needsYou: 0, working: 0 }),
      },
      sidebarSection: () => <div>Community notice</div>,
    },
  ])
  const view = render(
    <Provider store={store}>
      <SidebarProvider>
        <AppSidebar
          activeId={activeId}
          collapsed={collapsed}
          onOpenSearch={onOpenSearch}
          onOpen={() => undefined}
          onMoved={() => undefined}
          onNewDocument={() => undefined}
          onAddVault={() => undefined}
          onToggle={() => undefined}
          activeApp={null}
          onOpenApp={() => undefined}
          onOpenFrontPage={() => undefined}
        />
      </SidebarProvider>
    </Provider>,
  )
  return { ...view, onOpenSearch }
}

test('Sessions follows Files before plugin notices and Files forwards Search', async () => {
  const { container, onOpenSearch } = renderSidebar()
  const labels = within(container).getAllByText(/^(Files|Sessions|Community notice)$/)
  expect(labels.map((label) => label.textContent)).toEqual([
    'Files',
    'Sessions',
    'Community notice',
  ])
  await userEvent.setup().click(within(container).getByRole('button', { name: 'Files search' }))
  expect(onOpenSearch).toHaveBeenCalledOnce()
})

test('Search stays reachable from the collapsed rail', async () => {
  const { container, onOpenSearch } = renderSidebar(true)
  await userEvent.setup().click(within(container).getByRole('button', { name: 'Search' }))
  expect(onOpenSearch).toHaveBeenCalledOnce()
})

test('New document tooltip omits its shortcut while an agent tab is active', async () => {
  const { container } = renderSidebar(true, 'session:abc')
  const user = userEvent.setup()
  await user.hover(within(container).getByRole('button', { name: 'New document' }))

  const tooltip = await within(document.body).findByRole('tooltip')
  expect(tooltip).toHaveTextContent('New document')
  for (const key of shortcutCaps('document.new', isMac())!) {
    expect(within(document.body).queryByText(key)).not.toBeInTheDocument()
  }
})

test('New document tooltip shows its shortcut outside an agent tab', async () => {
  const { container } = renderSidebar(true)
  const user = userEvent.setup()
  await user.hover(within(container).getByRole('button', { name: 'New document' }))

  await within(document.body).findByRole('tooltip')
  for (const key of shortcutCaps('document.new', isMac())!) {
    expect(within(document.body).getByText(key)).toBeVisible()
  }
})
