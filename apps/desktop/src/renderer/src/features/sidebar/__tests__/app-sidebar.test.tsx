import { Provider, atom, createStore } from 'jotai'
import userEvent from '@testing-library/user-event'
import { installedPluginsAtom } from '@/state/plugins'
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
function renderSidebar(collapsed = false) {
  const onOpenSearch = vi.fn()
  const store = createStore()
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
          activeId={null}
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
