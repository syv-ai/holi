import { atom, createStore, Provider } from 'jotai'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import { render, screen } from '@/test/render'
import { SidebarProvider } from '@/components/ui/sidebar'
import { coreContributionAtom } from '@/state/plugins'
import { APPS_KEY, tabKey } from '@/state/tab-descriptor'
import { activeRemoteAtom } from '@/state/vaults'
import { AppsSidebarBody, AppsSidebarHeader } from '../apps-sidebar'
import { newAppRequestAtom } from '../new-app-request'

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

test('the + in the header asks for a new app at the vault root', async () => {
  const store = createStore()
  store.set(activeRemoteAtom, 'syv-ai/site')
  store.set(coreContributionAtom, {
    claims: [],
    rail: [],
    surfaces: [
      {
        kind: 'app',
        label: 'App',
        icon: () => null,
        render: () => null,
        newPrompt: { maxLength: 100, make: vi.fn() },
      },
    ],
  } as never)
  render(
    <Provider store={store}>
      <AppsSidebarHeader />
    </Provider>,
  )
  await userEvent.click(screen.getByRole('button', { name: 'New app' }))
  expect(store.get(newAppRequestAtom)).toEqual({ remote: 'syv-ai/site', parent: '' })
})
