import { Provider, createStore, useAtomValue, type PrimitiveAtom } from 'jotai'
import { beforeEach, expect, test } from 'vitest'
import { render } from '@/test/render'
import type { PanelLayoutBinding } from '../preferences'

function Probe({
  useLayout,
  bind,
}: {
  useLayout: (groupId: string) => PanelLayoutBinding
  bind: (binding: PanelLayoutBinding) => void
}): null {
  const binding = useLayout('mail')
  bind(binding)
  return null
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
  const rendered: PanelLayoutBinding[] = []
  render(
    <Provider store={createStore()}>
      <Probe useLayout={useGlobalPanelLayout} bind={(binding) => rendered.push(binding)} />
    </Provider>,
  )
  expect(rendered[0]?.defaultLayout).toEqual({ list: 30, reader: 70 })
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
