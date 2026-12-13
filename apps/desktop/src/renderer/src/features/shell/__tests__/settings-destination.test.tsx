import { createStore, Provider } from 'jotai'
import { type ReactNode } from 'react'
import { expect, test } from 'vitest'
import { act, renderHook } from '@/test/render'
import { shellWorkspaceAtom } from '@/state/shell-tabs'
import { activeRemoteAtom } from '@/state/vaults'
import { openInSplit, openTab } from '@/state/shell-workspace'
import { useSettingsTab } from '../use-settings-tab'

test('Settings Back returns to the destination and leaves its suspended split intact', () => {
  const store = createStore()
  store.set(activeRemoteAtom, 'owner/vault')
  store.set(shellWorkspaceAtom, (ws) =>
    openTab(openInSplit(openTab(ws, 'one.md'), 'two.md'), 'holi:app:mail'),
  )
  const before = store.get(shellWorkspaceAtom)
  const wrapper = ({ children }: { children: ReactNode }) => (
    <Provider store={store}>{children}</Provider>
  )
  const { result } = renderHook(
    () =>
      useSettingsTab({
        update: (change) => store.set(shellWorkspaceAtom, change),
        showSidebar: () => undefined,
      }),
    { wrapper },
  )
  act(() => result.current.openSettings())
  expect(store.get(shellWorkspaceAtom).destination).toBeNull()
  expect(store.get(shellWorkspaceAtom).active).toBe('holi:settings')
  act(() => result.current.leaveSettings())
  expect(store.get(shellWorkspaceAtom).destination).toBe('holi:app:mail')
  expect(store.get(shellWorkspaceAtom).entries).toEqual([...before.entries, 'holi:settings'])
  act(() => store.set(shellWorkspaceAtom, (ws) => openTab(ws, 'one.md')))
  act(() => result.current.openSettings())
  act(() => result.current.leaveSettings())
  expect(store.get(shellWorkspaceAtom).destination).toBeNull()
  expect(store.get(shellWorkspaceAtom).active).toBe(before.active)
})
