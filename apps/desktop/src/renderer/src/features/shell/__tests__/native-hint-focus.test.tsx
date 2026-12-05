import { afterEach, expect, test, vi } from 'vitest'
import { Provider, createStore, useAtomValue } from 'jotai'
import { act, render, screen, waitFor } from '@/test/render'
import { installHintLayout } from '@/test/host-hint-layout'
import { activeRemoteAtom } from '@/state/vaults'
import { vimCodeEditingAtom } from '@/state/preferences'
import { shellWorkspaceAtom } from '@/state/shell-tabs'
import { emptyWorkspace, focusedTab } from '@/state/shell-workspace'
import {
  registerAsyncHostHintAdapter,
  requestHostHints,
  type AsyncHostHintAdapter,
} from '@/lib/host-hints'
import { HostHintLayer } from '../host-hint-layer'
import { useShortcutDispatcher } from '@/hooks/use-shortcuts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function Split() {
  useShortcutDispatcher()
  const focused = focusedTab(useAtomValue(shellWorkspaceAtom))
  return (
    <>
      <section data-pane="note" data-pane-focused={focused === 'note' || undefined} />
      <section data-pane="browser" data-pane-focused={focused === 'browser' || undefined}>
        <div data-testid="native-owner" />
      </section>
      <HostHintLayer scopeKey={'vault:' + focused} />
    </>
  )
}

test('native hints focus a split member before capturing its new scope without stealing keyboard focus', async () => {
  installHintLayout()
  const store = createStore()
  store.set(activeRemoteAtom, 'owner/vault')
  store.set(vimCodeEditingAtom, true)
  store.set(shellWorkspaceAtom, {
    ...emptyWorkspace(),
    active: 'split',
    entries: [{ id: 'split', views: ['note', 'browser'], focused: 'note', shares: [0.5, 0.5] }],
  })
  render(
    <Provider store={store}>
      <Split />
    </Provider>,
  )
  let labels: readonly { id: string; key: string }[] = []
  let activated = false
  const adapter: AsyncHostHintAdapter = {
    discover: async () => [{ id: 'continue', label: 'Continue', x: 20, y: 30 }],
    present: async (_request, _revision, next) => {
      labels = next
      return true
    },
    activate: async (_request, id) => {
      activated = id === 'continue'
      return true
    },
    clear: () => {
      labels = []
    },
    subscribe: () => () => {},
  }
  const unregister = registerAsyncHostHintAdapter(screen.getByTestId('native-owner'), adapter)
  try {
    const priorFocus = document.activeElement
    act(() => requestHostHints(screen.getByTestId('native-owner')))
    await waitFor(() => expect(labels.some(({ id }) => id === 'continue')).toBe(true))
    expect(focusedTab(store.get(shellWorkspaceAtom))).toBe('browser')
    expect(document.activeElement).toBe(priorFocus)
    for (const key of labels.find(({ id }) => id === 'continue')!.key) {
      act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key })))
    }
    await waitFor(() => expect(activated).toBe(true))
  } finally {
    unregister()
  }
})
