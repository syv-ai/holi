import { atom, createStore, Provider } from 'jotai'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { render, screen } from '@/test/render'
import { SidebarProvider } from '@/components/ui/sidebar'
import { coreContributionAtom } from '@/state/plugins'
import { APPS_KEY, tabKey } from '@/state/tab-descriptor'
import { AppsSidebarBody } from '../apps-sidebar'

/** The vault apps' sidebar: picking an app or All apps goes through the
 *  shell's navigation, which also closes the sidebar's sheet on a phone,
 *  rather than opening a tab behind it. */
test('picking an app or All apps navigates through the shell', async () => {
  const store = createStore()
  store.set(coreContributionAtom, {
    claims: [],
    rail: [],
    surfaces: [
      {
        kind: 'app',
        label: (id?: string) => (id ?? 'App').replace(/^.*\//, '').replace(/\.app$/, ''),
        icon: () => null,
        render: () => null,
        instances: atom(['tools/budget.app']),
      },
    ],
  } as never)
  const onOpen = vi.fn()
  render(
    <Provider store={store}>
      <SidebarProvider>
        <AppsSidebarBody activeId={null} onOpen={onOpen} />
      </SidebarProvider>
    </Provider>,
  )

  await userEvent.click(screen.getByRole('button', { name: 'budget' }))
  expect(onOpen).toHaveBeenLastCalledWith(tabKey({ kind: 'vault-app', path: 'tools/budget.app' }))
  await userEvent.click(screen.getByRole('button', { name: 'All apps' }))
  expect(onOpen).toHaveBeenLastCalledWith(APPS_KEY)
})
