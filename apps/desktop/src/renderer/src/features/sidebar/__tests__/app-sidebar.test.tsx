import { Provider, atom, createStore } from 'jotai'
import { installedPluginsAtom } from '@/state/plugins'
import { render, screen, within } from '@/test/render'
import { SidebarProvider } from '@/components/ui/sidebar'
import { expect, test, vi } from 'vitest'
import { AppSidebar } from '../app-sidebar'

vi.mock('../account-menu', () => ({ AccountMenu: () => null }))
vi.mock('../sidebar-apps', () => ({ SidebarAppItem: () => null, useSidebarApps: () => [] }))
vi.mock('../vault-switcher', () => ({ VaultSwitcher: () => null }))
vi.mock('../documents-nav', () => ({ DocumentsNav: () => <div>Vault navigation</div> }))
vi.mock('../files-section', () => ({ FilesSection: () => <div>Files</div> }))
function renderSidebar() {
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
  return render(
    <Provider store={store}>
      <SidebarProvider>
        <AppSidebar
          activeId={null}
          onOpen={() => undefined}
          onMoved={() => undefined}
          onNewDocument={() => undefined}
          onAddVault={() => undefined}
          onToggle={() => undefined}
          onOpenSearch={() => undefined}
          activeApp={null}
          onOpenApp={() => undefined}
        />
      </SidebarProvider>
    </Provider>,
  )
}

test('Sessions follows Files before plugin notices', () => {
  renderSidebar()
  const content = screen.getByRole('complementary')
  const labels = within(content).getAllByText(/Vault navigation|Files|Sessions|Community notice/)
  expect(labels.map((label) => label.textContent)).toEqual([
    'Vault navigation',
    'Files',
    'Sessions',
    'Community notice',
  ])
})
