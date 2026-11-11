/**
 * The spine (docs/features/sidebar.md): its sections bring their panel out,
 * and the one already out folds it.
 */
import { Provider, atom, createStore } from 'jotai'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'

import { SidebarProvider } from '@/components/ui/sidebar'
import { render, screen } from '@/test/render'
import { appModeAtom } from '@/state/app-mode'
import { installedPluginsAtom } from '@/state/plugins'
import type { RendererPlugin } from '@/state/plugin-types'

import { SidebarSpine } from '../sidebar-spine'

vi.mock('@/lib/trpc', () => ({ trpc: {} }))

const agents: RendererPlugin = {
  info: { id: 'x', label: 'X', default: true, builtIn: true },
  agentsMode: {
    main: () => null,
    sidebar: () => null,
    status: atom({ needsYou: 0, working: 0 }),
  },
}

function setup(
  plugins: RendererPlugin[] = [],
  panel: 'section' | 'settings' | 'folded' = 'section',
) {
  const store = createStore()
  store.set(installedPluginsAtom, plugins)
  const onTogglePanel = vi.fn()
  const onShowSection = vi.fn()
  render(
    <Provider store={store}>
      <SidebarProvider>
        <SidebarSpine
          panel={panel}
          onTogglePanel={onTogglePanel}
          onShowSection={onShowSection}
          onOpenSearch={() => {}}
          onNewDocument={() => {}}
        />
      </SidebarProvider>
    </Provider>,
  )
  return { store, onTogglePanel, onShowSection }
}

test('the section whose panel is out folds it when pressed again', async () => {
  const { onTogglePanel, onShowSection } = setup()
  const vault = screen.getByRole('button', { name: 'Vault' })
  expect(vault).toHaveAttribute('aria-pressed', 'true')
  await userEvent.click(vault)
  expect(onTogglePanel).toHaveBeenCalledOnce()
  expect(onShowSection).not.toHaveBeenCalled()
})

test('another section takes the panel and brings it out', async () => {
  const { store, onTogglePanel, onShowSection } = setup([agents])
  await userEvent.click(screen.getByRole('button', { name: 'Agents' }))
  expect(store.get(appModeAtom)).toBe('agents')
  expect(onShowSection).toHaveBeenCalledOnce()
  expect(onTogglePanel).not.toHaveBeenCalled()
})

test("while Settings' nav holds the panel no section is marked, and one pressed brings its list", async () => {
  const { onTogglePanel, onShowSection } = setup([], 'settings')
  const vault = screen.getByRole('button', { name: 'Vault' })
  expect(vault).toHaveAttribute('aria-pressed', 'false')
  await userEvent.click(vault)
  expect(onShowSection).toHaveBeenCalledOnce()
  expect(onTogglePanel).not.toHaveBeenCalled()
})

test('with no agents plugin the spine has no Agents section', () => {
  setup()
  expect(screen.queryByRole('button', { name: 'Agents' })).toBeNull()
})
