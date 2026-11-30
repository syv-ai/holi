/**
 * Panel layouts, and the two rules that decide where one is filed and whether it
 * is written at all.
 *
 * Dragging itself is not testable here: `react-resizable-panels` works from
 * measured geometry and jsdom measures nothing. What *is* testable is which
 * store a layout lands in, and the `isUserInteraction` guard.
 */
import { Provider, createStore, useAtomValue, type PrimitiveAtom } from 'jotai'
import { beforeEach, expect, test } from 'vitest'
import { render, screen } from '@/test/render'
import type { PanelLayoutBinding } from '../preferences'

/** Hands the binding back so a test can call `onLayoutChanged` the way the panel
 *  group would, without a panel group. */
function Probe({
  useLayout,
  bind,
  showLayout = false,
}: {
  useLayout: (groupId: string) => PanelLayoutBinding
  bind: (binding: PanelLayoutBinding) => void
  showLayout?: boolean
}): React.JSX.Element | null {
  const binding = useLayout('mail')
  bind(binding)
  return showLayout ? (
    <output aria-label="Mail layout">{JSON.stringify(binding.defaultLayout)}</output>
  ) : null
}

function VimProbe({
  preference,
  bind,
}: {
  preference: PrimitiveAtom<boolean>
  bind: (value: boolean) => void
}): null {
  bind(useAtomValue(preference))
  return null
}

const DRAG = { isUserInteraction: true }
const REFLOW = { isUserInteraction: false }

beforeEach(() => localStorage.clear())

test('the account-wide layout is rendered from storage on its first mount', async () => {
  localStorage.setItem(
    'holi:panelLayouts:global',
    JSON.stringify({ mail: { list: 30, reader: 70 } }),
  )
  const { useGlobalPanelLayout } = await import('../preferences')
  render(
    <Provider store={createStore()}>
      <Probe useLayout={useGlobalPanelLayout} bind={() => undefined} showLayout />
    </Provider>,
  )
  expect(screen.getByLabelText('Mail layout')).toHaveTextContent('{"list":30,"reader":70}')
})

test.each(['"true"', '[]', '{'])(
  'Vim preference validates malformed local storage on mount: %s',
  async (raw) => {
    localStorage.setItem('holi:vimCodeEditing', raw)
    const { vimCodeEditingAtom } = await import('../preferences')
    const store = createStore()
    let restored = true
    render(
      <Provider store={store}>
        <VimProbe preference={vimCodeEditingAtom} bind={(value) => (restored = value)} />
      </Provider>,
    )
    expect(restored).toBe(false)
  },
)

test('Vim editing is off by default, machine-wide, and rejects malformed stored values', async () => {
  const { vimCodeEditingAtom } = await import('../preferences')
  expect(createStore().get(vimCodeEditingAtom)).toBe(false)

  localStorage.setItem('holi:vimCodeEditing', JSON.stringify('true'))
  expect(createStore().get(vimCodeEditingAtom)).toBe(false)

  const firstLaunch = createStore()
  render(
    <Provider store={firstLaunch}>
      <VimProbe preference={vimCodeEditingAtom} bind={() => undefined} />
    </Provider>,
  )
  firstLaunch.set(vimCodeEditingAtom, true)
  expect(localStorage.getItem('holi:vimCodeEditing')).toBe('true')

  const restarted = createStore()
  let restored = false
  render(
    <Provider store={restarted}>
      <VimProbe preference={vimCodeEditingAtom} bind={(value) => (restored = value)} />
    </Provider>,
  )
  expect(restored).toBe(true)
})

test('a drag on an account-wide split is stored without a vault in the key', async () => {
  const { globalPanelLayoutsAtom, useGlobalPanelLayout } = await import('../preferences')
  const store = createStore()
  let binding!: PanelLayoutBinding
  render(
    <Provider store={store}>
      <Probe useLayout={useGlobalPanelLayout} bind={(b) => (binding = b)} />
    </Provider>,
  )

  binding.onLayoutChanged({ list: 30, reader: 70 }, DRAG)

  // Mail and the agenda are account-wide singletons. Filing the split
  // under a remote would remember a different width per vault for identical
  // content, and nothing at all with no vault open.
  expect(store.get(globalPanelLayoutsAtom)).toEqual({ mail: { list: 30, reader: 70 } })
})

test('an account-wide split ignores a programmatic reflow', async () => {
  const { globalPanelLayoutsAtom, useGlobalPanelLayout } = await import('../preferences')
  const store = createStore()
  let binding!: PanelLayoutBinding
  render(
    <Provider store={store}>
      <Probe useLayout={useGlobalPanelLayout} bind={(b) => (binding = b)} />
    </Provider>,
  )

  binding.onLayoutChanged({ list: 30, reader: 70 }, DRAG)
  binding.onLayoutChanged({ list: 50, reader: 50 }, REFLOW)

  // A programmatic reflow must not overwrite the user's saved layout.
  expect(store.get(globalPanelLayoutsAtom).mail).toEqual({ list: 30, reader: 70 })
})

test('the account-wide layout is restored whether or not a vault is open', async () => {
  const { globalPanelLayoutsAtom, useGlobalPanelLayout } = await import('../preferences')
  const store = createStore()
  store.set(globalPanelLayoutsAtom, { mail: { list: 30, reader: 70 } })
  let binding!: PanelLayoutBinding
  render(
    <Provider store={store}>
      <Probe useLayout={useGlobalPanelLayout} bind={(b) => (binding = b)} />
    </Provider>,
  )

  expect(binding.defaultLayout).toEqual({ list: 30, reader: 70 })
})
