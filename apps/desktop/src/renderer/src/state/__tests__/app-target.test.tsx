/**
 * Opening a dock app at one thing: the app's tab comes forward, the app
 * shows the thing once, and a later mount shows nothing it was not asked for.
 */
import { render } from '@/test/render'
import { Provider, createStore } from 'jotai'
import { expect, it, vi } from 'vitest'
import { openAppAtom, useAppTarget } from '@/state/app-target'
import { focusedTab } from '@/state/shell-workspace'
import { shellWorkspaceAtom } from '@/state/shell-tabs'
import { tabKey } from '@/state/tab-descriptor'
import { activeRemoteAtom } from '@/state/vaults'

function Mail({ show }: { show: (at: string) => void }) {
  useAppTarget('mail', show)
  return null
}

it('brings the app forward and shows the thing once', () => {
  const store = createStore()
  store.set(activeRemoteAtom, 'o/a')
  store.set(openAppAtom, 'mail', 'thread-1')
  expect(focusedTab(store.get(shellWorkspaceAtom))).toBe(tabKey({ kind: 'app', id: 'mail' }))
  const show = vi.fn()
  const first = render(
    <Provider store={store}>
      <Mail show={show} />
    </Provider>,
  )
  expect(show).toHaveBeenCalledExactlyOnceWith('thread-1')
  first.unmount()
  const again = vi.fn()
  render(
    <Provider store={store}>
      <Mail show={again} />
    </Provider>,
  )
  expect(again).not.toHaveBeenCalled()
})
