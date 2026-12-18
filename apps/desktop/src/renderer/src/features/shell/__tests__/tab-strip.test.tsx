import { saveEntryClose } from '@/state/shell-close'
import { atom, Provider, createStore } from 'jotai'
import { describe, expect, test, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@/test/render'
import { TabsEntry } from '@/components/ui/tabs'
import { TabStrip } from '../tab-strip'
import { shellWorkspaceAtom, updateWorkspaceAtom, workspaceOfAtom } from '@/state/shell-tabs'
import {
  closeTab,
  combineOnStrip,
  dropOnStrip,
  emptyWorkspace,
  openInSplit,
  openTab,
  selectEntry,
  setSticky,
} from '@/state/shell-workspace'
import { activeRemoteRevisionValueAtom, activeRemoteAtom } from '@/state/vaults'
import { installedPluginsAtom } from '@/state/plugins'
import type { ConversationStart } from '@/state/plugin-types'
import { tabDragAtom } from '../use-tab-drag'
import { isMac } from '@/lib/platform'
import { sessionKey, tabKey } from '@/state/tab-descriptor'
import { surfacesAtom } from '@/state/plugins'
import type { Surface } from '@/state/plugin-types'
import { AppWindowIcon } from 'lucide-react'

vi.mock('@/lib/trpc', () => {
  const procedure = {
    query: async () => null,
    mutate: async () => ({ ok: true }),
    subscribe: () => ({ unsubscribe() {} }),
  }
  const router = () => new Proxy({}, { get: () => procedure })
  return { trpc: new Proxy({}, { get: () => router() }) }
})

test('surface tabs use their instance labels and update the accessible tab name', () => {
  const first = atom([{ id: 'one', label: 'First page' }])
  const second = atom([{ id: 'one', label: 'Second page' }])
  const surface = (kind: string, tabs: typeof first): Surface => ({
    kind,
    label: 'Surface',
    icon: AppWindowIcon,
    render: () => null,
    tabs,
  })
  const keyOne = tabKey({ kind: 'surface', surface: 'one', id: 'one' })
  const keyTwo = tabKey({ kind: 'surface', surface: 'two', id: 'one' })
  const { store } = setup(openTab(openTab(emptyWorkspace(), keyOne), keyTwo))
  act(() =>
    store.set(installedPluginsAtom, [
      {
        info: { id: 'test', label: 'Test', default: true },
        surfaces: [surface('one', first), surface('two', second)],
      },
    ] as never),
  )
  expect(screen.getByRole('tab', { name: 'First page' })).toBeVisible()
  expect(screen.getByRole('tab', { name: 'Second page' })).toBeVisible()
  act(() => store.set(first, [{ id: 'one', label: 'Updated page' }]))
  expect(screen.getByRole('tab', { name: 'Updated page' })).toBeVisible()
})

test('a session tab keeps its input indicator when visited and clears it on resolution', () => {
  const key = sessionKey({ owner: 'agent', id: 'session:pending' })
  const { store } = setup(openTab(openTab(emptyWorkspace(), key), 'A.md'))
  const status = atom<'working' | 'needs-you' | 'idle'>('working')
  act(() =>
    store.set(installedPluginsAtom, [
      {
        info: { id: 'agent', label: 'Agent', default: true },
        agentsMode: {
          tabLook: atom((get) => {
            const state = get(status)
            return () => ({ title: 'Native session', state })
          }),
        },
      },
    ] as never),
  )
  expect(screen.queryByLabelText('Needs input')).not.toBeInTheDocument()
  act(() => store.set(status, 'needs-you'))
  expect(screen.getByLabelText('Needs input')).toBeVisible()
  fireEvent.click(screen.getByRole('tab', { name: /Native session/ }))
  expect(screen.getByLabelText('Needs input')).toBeVisible()
  fireEvent.click(screen.getByRole('tab', { name: 'A' }))
  expect(screen.getByLabelText('Needs input')).toBeVisible()
  act(() => store.set(status, 'working'))
  expect(screen.queryByLabelText('Needs input')).not.toBeInTheDocument()
  act(() => store.set(status, 'idle'))
  expect(screen.queryByLabelText('Needs input')).not.toBeInTheDocument()
})

const MIME = 'application/x-holi-tab'
function setup(workspace = openTab(openTab(emptyWorkspace(), 'A.md'), 'B.md')) {
  const store = createStore()
  store.set(activeRemoteAtom, 'owner/vault')
  store.set(shellWorkspaceAtom, workspace)
  render(
    <Provider store={store}>
      <TabStrip
        onNewTab={() => {}}
        onCloseRequest={(request) => {
          void saveEntryClose(store, {
            remote: store.get(activeRemoteAtom),
            workspace: store.get(shellWorkspaceAtom),
            request,
          })
        }}
      />
    </Provider>,
  )
  const list = document.querySelector<HTMLElement>('[role="tablist"]')!
  const tabs = Array.from(list.querySelectorAll<HTMLElement>('[data-entry-id]'))
  for (const [index, tab] of tabs.entries()) {
    vi.spyOn(tab, 'getBoundingClientRect').mockReturnValue({
      left: index * 100,
      right: (index + 1) * 100,
      width: 100,
      top: 0,
      bottom: 36,
      height: 36,
      x: index * 100,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect)
  }
  const data = new Map<string, string>([[MIME, 'A.md']])
  const transfer = {
    types: [MIME],
    getData: (type: string) => data.get(type) ?? '',
    setData: (type: string, value: string) => data.set(type, value),
    dropEffect: 'none',
    effectAllowed: 'all',
  } as unknown as DataTransfer
  act(() => {
    store.set(tabDragAtom, {
      key: 'A.md',
      vault: 'owner/vault',
      vaultRevision: store.get(activeRemoteRevisionValueAtom),
      wasOpen: true,
    })
  })
  return { store, list, tabs, transfer, initial: store.get(shellWorkspaceAtom) }
}
function pointerClick(
  target: HTMLElement,
  modifiers: { metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean } = {},
  afterPress?: () => void,
) {
  fireEvent.pointerDown(target, { button: 0, ...modifiers })
  const mouseDown = new MouseEvent('mousedown', {
    bubbles: true,
    cancelable: true,
    button: 0,
    ...modifiers,
  })
  act(() => {
    target.dispatchEvent(mouseDown)
    target.focus()
  })
  afterPress?.()
  fireEvent.pointerUp(target, { button: 0, ...modifiers })
  fireEvent.mouseUp(target, { button: 0, ...modifiers })
  fireEvent.click(target, { ...modifiers })
  return mouseDown
}

function dragEvent(type: 'dragover' | 'drop', transfer: DataTransfer, x: number) {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperties(event, { clientX: { value: x }, dataTransfer: { value: transfer } })
  return event
}

test.each([
  ['source closure', 'middle combine', 150],
  ['source closure', 'leading edge', 5],
  ['source closure', 'trailing edge', 195],
  ['source closure', 'unused space', 900],
  ['vault switch', 'middle combine', 150],
  ['vault switch', 'leading edge', 5],
  ['vault switch', 'trailing edge', 195],
  ['vault switch', 'unused space', 900],
] as const)('same-tick %s rejects a %s drop and clears drag ownership', (change, position, x) => {
  const workspace =
    position === 'leading edge' ? openTab(openTab(emptyWorkspace(), 'B.md'), 'A.md') : undefined
  const { store, list, transfer } = setup(workspace)
  fireEvent(list, dragEvent('dragover', transfer, x))
  const original = store.get(shellWorkspaceAtom)
  const otherRemote = 'other/vault'
  const otherBefore = original
  let closedWorkspace = original
  act(() => {
    store.set(updateWorkspaceAtom, otherRemote, otherBefore)
    if (change === 'source closure') {
      store.set(shellWorkspaceAtom, (workspace) => closeTab(workspace, 'A.md'))
      closedWorkspace = store.get(shellWorkspaceAtom)
    } else {
      store.set(activeRemoteAtom, otherRemote)
    }
    fireEvent(list, dragEvent('drop', transfer, x))
  })
  expect(store.get(tabDragAtom)).toBeNull()
  if (change === 'source closure') {
    expect(store.get(shellWorkspaceAtom)).toBe(closedWorkspace)
    expect(store.get(shellWorkspaceAtom).entries).toEqual(['B.md'])
    expect(store.get(shellWorkspaceAtom).entries).not.toContain('A.md')
    expect(store.get(workspaceOfAtom)(otherRemote)).toBe(otherBefore)
  } else {
    expect(store.get(shellWorkspaceAtom)).toBe(otherBefore)
    expect(store.get(workspaceOfAtom)('owner/vault')).toBe(original)
    act(() => store.set(activeRemoteAtom, 'owner/vault'))
    expect(store.get(shellWorkspaceAtom)).toBe(original)
    expect(store.get(shellWorkspaceAtom).entries).toEqual(original.entries)
  }
})

test('an immediately cancelled gesture rejects the stale drop and clears drag ownership', () => {
  const { store, list, transfer } = setup()
  fireEvent(list, dragEvent('dragover', transfer, 150))
  const before = store.get(shellWorkspaceAtom)
  act(() => {
    store.set(tabDragAtom, null)
    fireEvent(list, dragEvent('drop', transfer, 150))
  })
  expect(store.get(shellWorkspaceAtom)).toBe(before)
  expect(store.get(tabDragAtom)).toBeNull()
})

test('a MIME identity mismatch rejects the drop and clears drag ownership', () => {
  const { store, list, transfer } = setup()
  fireEvent(list, dragEvent('dragover', transfer, 195))
  const before = store.get(shellWorkspaceAtom)
  act(() => {
    transfer.setData(MIME, 'C.md')
    fireEvent(list, dragEvent('drop', transfer, 195))
  })
  expect(store.get(shellWorkspaceAtom)).toBe(before)
  expect(store.get(tabDragAtom)).toBeNull()
})

test.each([
  ['own tab', openTab(openTab(emptyWorkspace(), 'A.md'), 'B.md')],
  [
    'full split',
    openInSplit(
      openInSplit(
        openInSplit(
          selectEntry(
            openTab(
              openTab(openTab(openTab(openTab(emptyWorkspace(), 'A.md'), 'B.md'), 'C.md'), 'D.md'),
              'E.md',
            ),
            'B.md',
          ),
          'C.md',
        ),
        'D.md',
      ),
      'E.md',
    ),
  ],
])('an ineligible center combine over an %s falls back to reorder', (_name, workspace) => {
  const { store, list, transfer, initial } = setup(workspace)
  const x = _name === 'own tab' ? 50 : 150
  fireEvent(list, dragEvent('dragover', transfer, x))
  expect(document.querySelector('[data-combine-preview="true"]')).toBeNull()
  fireEvent(list, dragEvent('drop', transfer, x))
  if (_name === 'own tab') expect(store.get(shellWorkspaceAtom)).toBe(initial)
  else expect(store.get(shellWorkspaceAtom).entries).toEqual([initial.entries[1], 'A.md'])
})

test('tab number hints follow the held platform modifier and disappear on release', () => {
  setup()
  const modifier = isMac() ? 'Meta' : 'Control'
  const modifierKey = isMac() ? 'metaKey' : 'ctrlKey'
  fireEvent.keyDown(window, { key: modifier, [modifierKey]: true })
  expect(screen.getAllByText(/^[12]$/)).toHaveLength(2)
  fireEvent.keyUp(window, { key: modifier, [modifierKey]: false })
  expect(screen.queryByText(/^[12]$/)).toBeNull()
})

test('the strip drop target fills unused space without including its controls', () => {
  const { list } = setup()
  expect(list.classList.contains('flex-1')).toBe(true)
  expect(list.contains(screen.getByRole('button', { name: 'New tab' }))).toBe(false)
  expect(list.contains(screen.getByRole('button', { name: 'Tab options' }))).toBe(false)
  expect(list.querySelector('[data-tab-switcher-toggle]')).toBeNull()
})

test.each([205, 450, 900])('unused strip space at x=%s reorders to the end', (x) => {
  const { store, list, tabs, transfer } = setup()
  fireEvent(list, dragEvent('dragover', transfer, 150))
  expect(tabs[1]!.dataset.combinePreview).toBe('true')
  const over = dragEvent('dragover', transfer, x)
  fireEvent(list, over)
  expect(over.defaultPrevented).toBe(true)
  expect(transfer.dropEffect).toBe('move')
  expect(tabs[1]!.dataset.combinePreview).toBeUndefined()
  expect(tabs[1]!.dataset.dropAfter).toBe('true')
  const drop = dragEvent('drop', transfer, x)
  fireEvent(list, drop)
  expect(drop.defaultPrevented).toBe(true)
  expect(store.get(shellWorkspaceAtom).entries).toEqual(['B.md', 'A.md'])
  expect(store.get(tabDragAtom)).toBeNull()
  expect(document.querySelector('[data-drop-before="true"], [data-drop-after="true"]')).toBeNull()
})

test.each(['whole split', 'split member'])('unused space moves a %s to the end', (source) => {
  const workspace = combineOnStrip(
    openTab(openTab(openTab(emptyWorkspace(), 'A.md'), 'B.md'), 'C.md'),
    'B.md',
    'A.md',
  )
  const { store, list, transfer } = setup(workspace)
  const split = workspace.entries[0]
  if (split === undefined || typeof split === 'string') throw new Error('expected split')
  const key = source === 'whole split' ? split.id : 'A.md'
  transfer.setData(MIME, key)
  act(() =>
    store.set(tabDragAtom, {
      key,
      vault: 'owner/vault',
      vaultRevision: store.get(activeRemoteRevisionValueAtom),
      wasOpen: true,
    }),
  )
  fireEvent(list, dragEvent('dragover', transfer, 900))
  fireEvent(list, dragEvent('drop', transfer, 900))
  expect(store.get(shellWorkspaceAtom).entries).toEqual(
    source === 'whole split' ? ['C.md', split] : ['B.md', 'C.md', 'A.md'],
  )
  expect(store.get(tabDragAtom)).toBeNull()
})

test('an end drop of the last entry remains a no-op', () => {
  const { store, list, transfer } = setup()
  const before = store.get(shellWorkspaceAtom)
  transfer.setData(MIME, 'B.md')
  act(() =>
    store.set(tabDragAtom, {
      key: 'B.md',
      vault: 'owner/vault',
      vaultRevision: store.get(activeRemoteRevisionValueAtom),
      wasOpen: true,
    }),
  )
  const over = dragEvent('dragover', transfer, 900)
  fireEvent(list, over)
  expect(over.defaultPrevented).toBe(false)
  fireEvent(list, dragEvent('drop', transfer, 900))
  expect(store.get(shellWorkspaceAtom)).toBe(before)
  expect(store.get(tabDragAtom)).toBeNull()
})

test('unused strip space does not accept a non-Holi drag', () => {
  const { store, list, transfer } = setup()
  const before = store.get(shellWorkspaceAtom)
  Object.defineProperty(transfer, 'types', { value: ['text/plain'] })
  const over = dragEvent('dragover', transfer, 900)
  fireEvent(list, over)
  expect(over.defaultPrevented).toBe(false)
  fireEvent(list, dragEvent('drop', transfer, 900))
  expect(store.get(shellWorkspaceAtom)).toBe(before)
})

test.each(['New tab', 'Tab options'])('%s stays outside the strip drop target', (name) => {
  const { store, transfer } = setup()
  const before = store.get(shellWorkspaceAtom)
  const control = screen.getByRole('button', { name })
  const over = dragEvent('dragover', transfer, 900)
  fireEvent(control, over)
  expect(over.defaultPrevented).toBe(false)
  fireEvent(control, dragEvent('drop', transfer, 900))
  expect(store.get(shellWorkspaceAtom)).toBe(before)
})

test('the overflow count stays outside the strip drop target', () => {
  let resized = () => {}
  const observer = vi.spyOn(globalThis, 'ResizeObserver').mockImplementation(function (callback) {
    const instance = { observe() {}, unobserve() {}, disconnect() {} }
    resized = () => callback([], instance)
    return instance
  })
  try {
    const { store, list, transfer } = setup()
    Object.defineProperties(list, { scrollWidth: { value: 400 }, clientWidth: { value: 200 } })
    act(resized)
    const count = screen.getByRole('button', { name: '2 tabs' })
    expect(list.contains(count)).toBe(false)
    const before = store.get(shellWorkspaceAtom)
    const over = dragEvent('dragover', transfer, 900)
    fireEvent(count, over)
    expect(over.defaultPrevented).toBe(false)
    fireEvent(count, dragEvent('drop', transfer, 900))
    expect(store.get(shellWorkspaceAtom)).toBe(before)
  } finally {
    observer.mockRestore()
  }
})

test('entry slots anchor close controls and shrink while triggers fill their slot', () => {
  setup()
  const entry = document.querySelector<HTMLElement>('[data-entry-id]')!
  const trigger = entry.querySelector<HTMLElement>('[role="tab"]')!
  expect(entry.className).toContain('relative')
  expect(entry.className).toContain('w-auto')
  expect(entry.className).toContain('min-w-28')
  expect(entry.className).toContain('max-w-60')
  expect(entry.className).not.toMatch(/(?:^| )flex-(?:1|\[)/)
  expect(trigger.className).toContain('w-full')
  expect(trigger.className).toContain('flex-1')
})

test.each([
  ['tab', 'w-auto', 'min-w-28'],
  ['tab-group', 'w-60', 'min-w-44'],
  ['tab-wide', 'w-80', 'min-w-60'],
] as const)(
  '%s entries have an intrinsic width and a smaller shrink floor',
  (size, width, minWidth) => {
    const { container } = render(<TabsEntry size={size} />)
    const entry = container.firstElementChild as HTMLElement
    expect(entry.className).toContain(width)
    expect(entry.className).toContain(minWidth)
    expect(entry.className).not.toMatch(/(?:^| )flex-(?:1|\[)/)
  },
)

test.each([
  ['Home', 'B.md', 'A.md'],
  ['End', 'A.md', 'B.md'],
  ['ArrowLeft', 'B.md', 'A.md'],
  ['ArrowRight', 'A.md', 'B.md'],
])(
  '%s preserves keyboard selection without enabling a later pointer press',
  async (key, from, to) => {
    const { store } = setup(selectEntry(openTab(openTab(emptyWorkspace(), 'A.md'), 'B.md'), from))
    const start = screen.getByRole('tab', { name: from.slice(0, -3) })
    act(() => start.focus())
    fireEvent.keyDown(start, { key })
    await waitFor(() => expect(store.get(shellWorkspaceAtom).active).toBe(to))
    const next = screen.getByRole('tab', { name: from.slice(0, -3) })
    fireEvent.pointerDown(next, { button: 0 })
    fireEvent.mouseDown(next, { button: 0 })
    act(() => next.focus())
    expect(store.get(shellWorkspaceAtom).active).toBe(to)
    fireEvent.mouseUp(next, { button: 0 })
    fireEvent.keyUp(window, { key })
  },
)

test('background pointer selection waits for a confirmed click without cancelling native drag', () => {
  const workspace = selectEntry(
    openTab(openTab(emptyWorkspace(), 'Delta.md'), 'Alpha.md'),
    'Delta.md',
  )
  const { store } = setup(workspace)
  const trigger = screen.getByRole('tab', { name: 'Alpha' }) as HTMLElement

  const mouseDown = pointerClick(trigger)

  expect(mouseDown.defaultPrevented).toBe(false)
  expect(store.get(shellWorkspaceAtom).active).toBe('Alpha.md')
})

test.each([
  ['Command', { metaKey: true }],
  ['Alt', { altKey: true }],
] as const)(
  '%s-click opens a background tab beside the original active view',
  (_name, modifiers) => {
    const workspace = selectEntry(
      openTab(openTab(emptyWorkspace(), 'Delta.md'), 'Alpha.md'),
      'Delta.md',
    )
    const { store } = setup(workspace)
    const trigger = screen.getByRole('tab', { name: 'Alpha' }) as HTMLElement

    const mouseDown = pointerClick(trigger, modifiers, () => {
      expect(store.get(shellWorkspaceAtom).active).toBe('Delta.md')
    })
    const result = store.get(shellWorkspaceAtom)
    const active = result.entries.find(
      (entry) => typeof entry !== 'string' && entry.id === result.active,
    )

    expect(mouseDown.defaultPrevented).toBe(false)
    expect(active).toMatchObject({ views: ['Delta.md', 'Alpha.md'], focused: 'Alpha.md' })
    expect(
      result.entries.flatMap((entry) => (typeof entry === 'string' ? [entry] : entry.views)),
    ).toHaveLength(2)
  },
)

test('modifier-clicking a split member opens only that view beside the original active view', () => {
  let workspace = openTab(openTab(openTab(emptyWorkspace(), 'Alpha.md'), 'Beta.md'), 'Delta.md')
  workspace = combineOnStrip(workspace, 'Alpha.md', 'Beta.md')
  workspace = selectEntry(workspace, 'Delta.md')
  const { store } = setup(workspace)
  const member = document.querySelector<HTMLElement>('[data-member="Beta.md"]')!
  pointerClick(member, { metaKey: true })

  const result = store.get(shellWorkspaceAtom)
  expect(result.entries).toMatchObject([
    'Alpha.md',
    { views: ['Delta.md', 'Beta.md'], focused: 'Beta.md' },
  ])
  expect(
    result.entries.flatMap((entry) => (typeof entry === 'string' ? [entry] : entry.views)),
  ).toEqual(['Alpha.md', 'Delta.md', 'Beta.md'])
})

test.each([
  ['Command', { metaKey: true }],
  ['Alt', { altKey: true }],
] as const)(
  '%s-clicking split padding combines the whole group with the active entry',
  (_name, modifiers) => {
    let workspace = openTab(openTab(openTab(emptyWorkspace(), 'Alpha.md'), 'Beta.md'), 'Delta.md')
    workspace = combineOnStrip(workspace, 'Alpha.md', 'Beta.md')
    workspace = selectEntry(workspace, 'Delta.md')
    const { store } = setup(workspace)
    const group = screen.getByRole('tab', { name: 'Split view: Beta, Alpha' }) as HTMLElement

    pointerClick(group, modifiers)
    const result = store.get(shellWorkspaceAtom)
    const split = result.entries.find(
      (entry) => typeof entry !== 'string' && entry.id === result.active,
    )

    expect(split).toMatchObject({ views: ['Delta.md', 'Beta.md', 'Alpha.md'] })
    expect(
      result.entries.flatMap((entry) => (typeof entry === 'string' ? [entry] : entry.views)),
    ).toEqual(['Delta.md', 'Beta.md', 'Alpha.md'])
  },
)

test('ordinary target hover renders the prospective target-first split without mutating workspace', () => {
  const { store, list, tabs, transfer } = setup()
  const before = store.get(shellWorkspaceAtom)
  fireEvent(list, dragEvent('dragover', transfer, 150))
  expect(screen.getByRole('tab', { name: 'Split view: B, A' })).toBeTruthy()
  expect(store.get(shellWorkspaceAtom)).toBe(before)
  expect(tabs[1]!.dataset.combinePreview).toBe('true')
})

test('combine preview keeps the hovered title connected so leaving clears it', () => {
  const { list, tabs, transfer } = setup()
  const title = screen.getByText('B')
  expect(title.parentElement?.classList.contains('flex')).toBe(true)
  fireEvent(list, dragEvent('dragover', transfer, 150))
  expect(title.isConnected).toBe(true)
  expect(title.closest('.opacity-0')).not.toBeNull()
  expect(tabs[1]!.dataset.combinePreview).toBe('true')

  const leave = new Event('dragleave', { bubbles: true })
  Object.defineProperty(leave, 'relatedTarget', { value: document.body })
  fireEvent(title, leave)
  expect(tabs[1]!.dataset.combinePreview).toBeUndefined()
})

test('split preview retains its hovered member and hides original labels until leaving', () => {
  const workspace = combineOnStrip(
    openTab(openTab(openTab(emptyWorkspace(), 'A.md'), 'B.md'), 'C.md'),
    'C.md',
    'B.md',
  )
  const { store, list, tabs, transfer } = setup(workspace)
  const before = store.get(shellWorkspaceAtom)
  const title = screen.getByText('B')
  fireEvent(list, dragEvent('dragover', transfer, 150))
  expect(title.isConnected).toBe(true)
  expect(title.closest('.opacity-0')).not.toBeNull()
  expect(title.closest('.invisible')).toBeNull()
  expect(tabs[1]!.dataset.combinePreview).toBe('true')
  expect(store.get(shellWorkspaceAtom)).toBe(before)

  const leave = new Event('dragleave', { bubbles: true })
  Object.defineProperty(leave, 'relatedTarget', { value: document.body })
  fireEvent(title, leave)
  expect(tabs[1]!.dataset.combinePreview).toBeUndefined()
  expect(title.closest('.opacity-0')).toBeNull()
})

test('combine targeting stays stable when the preview changes the measured footprint', () => {
  const { store, list, tabs, transfer } = setup()
  transfer.setData(MIME, 'B.md')
  act(() =>
    store.set(tabDragAtom, {
      key: 'B.md',
      vault: 'owner/vault',
      vaultRevision: store.get(activeRemoteRevisionValueAtom),
      wasOpen: true,
    }),
  )
  const before = store.get(shellWorkspaceAtom)
  fireEvent(list, dragEvent('dragover', transfer, 25))
  expect(screen.getByRole('tab', { name: 'Split view: A, B' })).toBeInTheDocument()
  vi.mocked(tabs[0]!.getBoundingClientRect).mockReturnValue({
    left: 0,
    right: 240,
    width: 240,
    top: 0,
    bottom: 36,
    height: 36,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  } as DOMRect)
  fireEvent(list, dragEvent('dragover', transfer, 25))
  expect(screen.getByRole('tab', { name: 'Split view: A, B' })).toBeInTheDocument()
  expect(store.get(shellWorkspaceAtom)).toBe(before)
  fireEvent(list, dragEvent('drop', transfer, 25))
  expect(store.get(shellWorkspaceAtom).entries).toMatchObject([{ views: ['A.md', 'B.md'] }])
})

test('reorder commits the last displayed layout rather than recomputing at drop', () => {
  const workspace = openTab(openTab(openTab(emptyWorkspace(), 'A.md'), 'B.md'), 'C.md')
  const { store, list, tabs, transfer, initial } = setup(workspace)
  const title = screen.getByText('A')
  fireEvent(list, dragEvent('dragover', transfer, 295))
  expect(store.get(shellWorkspaceAtom)).toBe(initial)
  expect(tabs[0]!.isConnected).toBe(true)
  expect(screen.getByText('A')).toBe(title)
  fireEvent(list, dragEvent('drop', transfer, 5))
  expect(store.get(shellWorkspaceAtom).entries).toEqual(['B.md', 'C.md', 'A.md'])
})

test('interior and edge previews switch without detaching the dragged title', () => {
  const workspace = openTab(openTab(openTab(emptyWorkspace(), 'A.md'), 'B.md'), 'C.md')
  const { store, list, transfer, initial } = setup(workspace)
  transfer.setData(MIME, 'B.md')
  act(() =>
    store.set(tabDragAtom, {
      key: 'B.md',
      vault: 'owner/vault',
      vaultRevision: store.get(activeRemoteRevisionValueAtom),
      wasOpen: true,
    }),
  )
  const title = screen.getByText('B')
  fireEvent(list, dragEvent('dragover', transfer, 25))
  expect(screen.getByRole('tab', { name: 'Split view: A, B' })).toBeInTheDocument()
  expect(title.isConnected).toBe(true)
  fireEvent(list, dragEvent('dragover', transfer, 295))
  expect(screen.queryByRole('tab', { name: 'Split view: A, B' })).toBeNull()
  expect(screen.getByText('B')).toBe(title)
  expect(store.get(shellWorkspaceAtom)).toBe(initial)
  fireEvent(list, dragEvent('drop', transfer, 295))
  expect(store.get(shellWorkspaceAtom).entries).toEqual(['A.md', 'C.md', 'B.md'])
})

test('moving a member out previews its remaining sibling without unmounting the source', () => {
  const workspace = combineOnStrip(
    openTab(openTab(openTab(emptyWorkspace(), 'A.md'), 'B.md'), 'C.md'),
    'B.md',
    'A.md',
  )
  const { store, list, transfer, initial } = setup(workspace)
  const member = document.querySelector('[data-member="A.md"]')!
  fireEvent(list, dragEvent('dragover', transfer, 900))
  expect(screen.getByRole('tab', { name: 'B' })).toBeInTheDocument()
  expect(member.isConnected).toBe(true)
  expect(store.get(shellWorkspaceAtom)).toBe(initial)
  fireEvent(list, dragEvent('drop', transfer, 900))
  expect(store.get(shellWorkspaceAtom).entries).toEqual(['B.md', 'C.md', 'A.md'])
})

test('leaving a sidebar insertion preview removes its label without opening the view', () => {
  const { store, list, transfer } = setup()
  const before = store.get(shellWorkspaceAtom)
  transfer.setData(MIME, 'C.md')
  act(() =>
    store.set(tabDragAtom, {
      key: 'C.md',
      vault: 'owner/vault',
      vaultRevision: store.get(activeRemoteRevisionValueAtom),
      wasOpen: false,
    }),
  )
  fireEvent(list, dragEvent('dragover', transfer, 900))
  expect(screen.getByText('C')).toBeInTheDocument()
  expect(store.get(shellWorkspaceAtom)).toBe(before)
  fireEvent.dragLeave(list, { relatedTarget: document.body })
  expect(screen.queryByText('C')).toBeNull()
  fireEvent(list, dragEvent('drop', transfer, 900))
  expect(store.get(shellWorkspaceAtom)).toBe(before)
})

test('a closed original source cannot be reopened by an edge drop', () => {
  const { store, list, tabs, transfer } = setup()
  fireEvent(list, dragEvent('dragover', transfer, 150))
  expect(tabs[1]!.dataset.combinePreview).toBe('true')
  act(() => store.set(shellWorkspaceAtom, (workspace) => closeTab(workspace, 'A.md')))
  const afterClose = store.get(shellWorkspaceAtom)
  expect(afterClose.entries).toEqual(['B.md'])
  fireEvent(list, dragEvent('drop', transfer, 5))
  expect(store.get(shellWorkspaceAtom)).toBe(afterClose)
  expect(store.get(shellWorkspaceAtom).entries).toEqual(['B.md'])
  expect(document.querySelector('[data-combine-preview="true"]')).toBeNull()
  expect(document.querySelector('[data-drop-before="true"], [data-drop-after="true"]')).toBeNull()
})

test('closing an originally open drag source cancels global drag state without dragend', () => {
  const { store } = setup()
  act(() => store.set(shellWorkspaceAtom, (workspace) => closeTab(workspace, 'A.md')))
  expect(store.get(tabDragAtom)).toBeNull()

  act(() => store.set(shellWorkspaceAtom, (workspace) => openTab(workspace, 'A.md')))
  expect(store.get(tabDragAtom)).toBeNull()
})

test('changing vault ownership cancels the drag before returning to its source vault', () => {
  const { store, list, transfer } = setup()
  fireEvent(list, dragEvent('dragover', transfer, 150))
  expect(document.querySelector('[data-combine-preview="true"]')).not.toBeNull()

  act(() => store.set(activeRemoteAtom, 'other/vault'))
  expect(store.get(tabDragAtom)).toBeNull()
  act(() => store.set(activeRemoteAtom, 'owner/vault'))
  expect(document.querySelector('[data-combine-preview="true"]')).toBeNull()
  fireEvent(list, dragEvent('dragover', transfer, 150))
  expect(document.querySelector('[data-combine-preview="true"]')).toBeNull()
})

test('an unopened sidebar view previews and combines in the same vault', () => {
  const { store, list, transfer } = setup()
  const unopened = 'C.md'
  transfer.setData(MIME, unopened)
  act(() => {
    store.set(tabDragAtom, {
      key: unopened,
      vault: 'owner/vault',
      vaultRevision: store.get(activeRemoteRevisionValueAtom),
      wasOpen: false,
    })
  })
  fireEvent(list, dragEvent('dragover', transfer, 150))
  expect(document.querySelector('[data-combine-preview="true"]')).not.toBeNull()
  expect(screen.getByRole('tab', { name: 'Split view: B, C' })).toBeTruthy()
  fireEvent(list, dragEvent('drop', transfer, 150))
  expect(store.get(shellWorkspaceAtom).entries).toMatchObject(['A.md', { views: ['B.md', 'C.md'] }])
  expect(store.get(tabDragAtom)).toBeNull()
})

test('a whole split entry can be dragged from the strip and combined as a group', () => {
  const workspace = combineOnStrip(
    openTab(openTab(openTab(emptyWorkspace(), 'A.md'), 'B.md'), 'C.md'),
    'B.md',
    'A.md',
  )
  const { store, list, transfer } = setup(workspace)
  const split = workspace.entries[0]
  if (split === undefined || typeof split === 'string') throw new Error('expected split')
  transfer.setData(MIME, split.id)
  act(() => {
    store.set(tabDragAtom, {
      key: split.id,
      vault: 'owner/vault',
      vaultRevision: store.get(activeRemoteRevisionValueAtom),
      wasOpen: true,
    })
  })
  fireEvent(list, dragEvent('dragover', transfer, 150))
  expect(document.querySelector('[data-combine-preview="true"]')).not.toBeNull()
  fireEvent(list, dragEvent('drop', transfer, 150))
  expect(store.get(shellWorkspaceAtom).entries).toHaveLength(1)
  expect(store.get(shellWorkspaceAtom).entries[0]).toMatchObject({
    views: ['C.md', 'A.md', 'B.md'],
  })
  expect(store.get(tabDragAtom)).toBeNull()
})

test('dropping a valid ordinary target combines once and clears drag state', () => {
  const { store, list, transfer } = setup()
  fireEvent(list, dragEvent('dragover', transfer, 150))
  fireEvent(list, dragEvent('drop', transfer, 150))
  expect(store.get(shellWorkspaceAtom).entries).toHaveLength(1)
  expect(store.get(shellWorkspaceAtom).entries[0]).toMatchObject({ views: ['B.md', 'A.md'] })
  expect(store.get(tabDragAtom)).toBeNull()
})

test.each(['end', 'vault change'])(
  'a drag %s clears the reorder marker without mutation',
  (reason) => {
    const { store, list, tabs, transfer } = setup()
    const before = store.get(shellWorkspaceAtom)
    fireEvent(list, dragEvent('dragover', transfer, 195))
    expect(tabs[1]!.dataset.dropAfter).toBe('true')
    act(() => {
      if (reason === 'end') store.set(tabDragAtom, null)
      else store.set(tabDragAtom, { ...store.get(tabDragAtom)!, vault: 'other/vault' })
    })
    expect(document.querySelector('[data-drop-before="true"], [data-drop-after="true"]')).toBeNull()
    expect(store.get(shellWorkspaceAtom)).toBe(before)
  },
)

test('a cross-vault drag is rejected without mutation', () => {
  const { store, list, transfer } = setup()
  act(() => store.set(tabDragAtom, { ...store.get(tabDragAtom)!, vault: 'other/vault' }))
  fireEvent(list, dragEvent('dragover', transfer, 150))
  expect(store.get(shellWorkspaceAtom).entries).toEqual(['A.md', 'B.md'])
  expect(document.querySelector('[data-combine-preview="true"]')).toBeNull()
})

test('leaving the strip cancels its preview and a later drop cannot combine', () => {
  const { store, list, tabs, transfer } = setup()
  fireEvent(list, dragEvent('dragover', transfer, 150))
  const leave = new Event('dragleave', { bubbles: true })
  Object.defineProperty(leave, 'relatedTarget', { value: document.body })
  fireEvent(tabs[1]!, leave)
  expect(tabs[1]!.dataset.combinePreview).toBeUndefined()
  fireEvent(list, dragEvent('drop', transfer, 150))
  expect(store.get(shellWorkspaceAtom).entries).toEqual(['A.md', 'B.md'])
})

test('a sticky tab leads the strip without a close button and its explicit menu close still saves and closes', async () => {
  const { store } = setup()
  fireEvent.contextMenu(screen.getByRole('tab', { name: 'A' }))
  fireEvent.click(screen.getByRole('menuitem', { name: 'Make sticky' }))
  expect(store.get(shellWorkspaceAtom).sticky).toEqual(['A.md'])
  expect(screen.queryByRole('button', { name: 'Close A' })).toBeNull()
  expect(screen.getAllByRole('tab')[0]).toHaveAccessibleName('A')
  fireEvent.contextMenu(screen.getByRole('tab', { name: 'A' }))
  expect(screen.getByRole('menuitem', { name: 'Make non-sticky' })).toBeInTheDocument()
  fireEvent.click(screen.getByRole('menuitem', { name: /^Close$/ }))
  await waitFor(() => expect(store.get(shellWorkspaceAtom).entries).toEqual(['B.md']))
})

test('the split member menu marks only that member while a group menu marks all members', () => {
  const { store } = setup(openInSplit(openTab(emptyWorkspace(), 'A.md'), 'B.md'))
  fireEvent.contextMenu(screen.getByRole('tab').querySelector('[data-member="A.md"]')!)
  fireEvent.click(screen.getByRole('menuitem', { name: 'Make sticky' }))
  expect(store.get(shellWorkspaceAtom).sticky).toEqual(['A.md'])
  fireEvent.contextMenu(screen.getByRole('tab'))
  fireEvent.click(screen.getByRole('menuitem', { name: 'Make non-sticky' }))
  expect(store.get(shellWorkspaceAtom).sticky).toEqual([])
  fireEvent.contextMenu(screen.getByRole('tab'))
  fireEvent.click(screen.getByRole('menuitem', { name: 'Make sticky' }))
  expect(store.get(shellWorkspaceAtom).sticky).toEqual(['A.md', 'B.md'])
})

test('a menu opened in one vault cannot mark the matching tab in the next vault', () => {
  const { store } = setup()
  fireEvent.contextMenu(screen.getByRole('tab', { name: 'A' }))
  act(() => {
    store.set(updateWorkspaceAtom, 'other/vault', openTab(emptyWorkspace(), 'A.md'))
    store.set(activeRemoteAtom, 'other/vault')
  })
  const item = screen.queryByRole('menuitem', { name: 'Make sticky' })
  if (item !== null) fireEvent.click(item)
  expect(store.get(shellWorkspaceAtom).sticky).toEqual([])
})

test('a split-member context session uses only the member that opened its menu', async () => {
  const { store } = setup(openInSplit(openTab(emptyWorkspace(), 'A.md'), 'B.md'))
  const started: ConversationStart[] = []
  store.set(installedPluginsAtom, [
    {
      info: { id: 'agent', label: 'Agent', default: true },
      agentsSlot: {
        start: atom(null, async (_get, _set, args: ConversationStart) => {
          started.push(args)
          return { ok: true as const }
        }),
      },
    },
  ] as never)
  fireEvent.contextMenu(screen.getByRole('tab').querySelector('[data-member="B.md"]')!)

  const action = screen.getByRole('menuitem', { name: 'Start session with this context' })
  fireEvent.click(action)
  await waitFor(() => expect(started).toHaveLength(1))
  expect(started[0]).toMatchObject({
    text: '',
    context: [{ kind: 'files', files: [{ path: 'B.md', folder: false }] }],
  })
})

test('a stale tab menu cannot start a context session in a different vault', async () => {
  const { store } = setup()
  const started: ConversationStart[] = []
  store.set(installedPluginsAtom, [
    {
      info: { id: 'agent', label: 'Agent', default: true },
      agentsSlot: {
        start: atom(null, async (_get, _set, args: ConversationStart) => {
          started.push(args)
          return { ok: true as const }
        }),
      },
    },
  ] as never)
  fireEvent.contextMenu(screen.getByRole('tab', { name: 'A' }))
  const action = screen.getByRole('menuitem', { name: 'Start session with this context' })
  act(() => {
    store.set(updateWorkspaceAtom, 'other/vault', openTab(emptyWorkspace(), 'A.md'))
    store.set(activeRemoteAtom, 'other/vault')
  })
  fireEvent.click(action)
  await Promise.resolve()
  expect(started).toEqual([])
})

test('switching away and back cannot commit the old strip preview', () => {
  const { store, list, transfer } = setup()
  const before = store.get(shellWorkspaceAtom)
  fireEvent(list, dragEvent('dragover', transfer, 150))
  act(() => {
    store.set(activeRemoteAtom, 'other/vault')
    store.set(activeRemoteAtom, 'owner/vault')
  })
  fireEvent(list, dragEvent('drop', transfer, 150))
  expect(store.get(shellWorkspaceAtom)).toBe(before)
})

test.each(['leave', 'end'])(
  'overflow clamping cannot retarget a stationary combine; %s restores the viewport',
  (reason) => {
    const workspace = ['A.md', 'B.md', 'C.md', 'D.md'].reduce(
      (ws, key) => openTab(ws, key),
      emptyWorkspace(),
    )
    const { store, list, tabs, transfer, initial } = setup(workspace)
    act(() =>
      store.set(tabDragAtom, {
        key: 'D.md',
        vault: 'owner/vault',
        vaultRevision: store.get(activeRemoteRevisionValueAtom),
        wasOpen: true,
      }),
    )
    transfer.setData(MIME, 'D.md')
    const extent = () =>
      [...list.querySelectorAll('[role="tab"]')].some((node) =>
        /[BC].*D/.test(node.getAttribute('aria-label') ?? ''),
      )
        ? 340
        : 400
    let scroll = 200
    Object.defineProperties(list, {
      clientWidth: { configurable: true, get: () => 200 },
      scrollWidth: { configurable: true, get: extent },
      scrollLeft: {
        configurable: true,
        get: () => Math.min(scroll, extent() - 200),
        set: (value) => {
          scroll = Math.max(0, Math.min(value, extent() - 200))
        },
      },
    })
    tabs.forEach((tab, index) =>
      vi.mocked(tab.getBoundingClientRect).mockReturnValue({
        left: index * 100 - 200,
        right: index * 100 - 100,
        width: 100,
        top: 0,
        bottom: 36,
        height: 36,
        x: index * 100 - 200,
        y: 0,
        toJSON: () => ({}),
      } as DOMRect),
    )
    fireEvent(list, dragEvent('dragover', transfer, 25))
    expect(list.scrollLeft).toBe(140)
    fireEvent(list, dragEvent('dragover', transfer, 25))
    expect(screen.getByRole('tab', { name: /C.*D/ })).toBeInTheDocument()
    expect(store.get(shellWorkspaceAtom)).toBe(initial)
    if (reason === 'leave') fireEvent.dragLeave(list, { relatedTarget: document.body })
    else act(() => store.set(tabDragAtom, null))
    expect(list.scrollLeft).toBe(200)
    expect(store.get(shellWorkspaceAtom)).toBe(initial)
    if (reason === 'leave') {
      fireEvent(list, dragEvent('dragover', transfer, 25))
      list.scrollLeft = 80
      fireEvent(list, dragEvent('dragover', transfer, 25))
      expect(screen.getByRole('tab', { name: /B.*D/ })).toBeInTheDocument()
      fireEvent.dragLeave(list, { relatedTarget: document.body })
      expect(list.scrollLeft).toBe(140)
      expect(store.get(shellWorkspaceAtom)).toBe(initial)
    }
  },
)

test.each([false, true])(
  'sticky target preview preserves the source and commits its members (group=%s)',
  (group) => {
    let workspace = openTab(openTab(emptyWorkspace(), 'A.md'), 'B.md')
    if (group) workspace = openTab(combineOnStrip(workspace, 'B.md', 'A.md'), 'C.md')
    workspace = setSticky(workspace, 'A.md', true)
    const { store, list, transfer, initial } = setup(workspace)
    const key = group ? 'C.md' : 'B.md'
    const source = screen.getByRole('tab', { name: group ? 'C' : 'B' })
    transfer.setData(MIME, key)
    act(() =>
      store.set(tabDragAtom, {
        key,
        vault: 'owner/vault',
        vaultRevision: store.get(activeRemoteRevisionValueAtom),
        wasOpen: true,
      }),
    )
    fireEvent(list, dragEvent('dragover', transfer, 50))
    expect(screen.getByRole('tab', { name: group ? /A.*B.*C/ : /A.*B/ })).toBeInTheDocument()
    expect(source.isConnected).toBe(true)
    expect(store.get(shellWorkspaceAtom)).toBe(initial)
    fireEvent(list, dragEvent('drop', transfer, 50))
    expect(store.get(shellWorkspaceAtom).entries).toMatchObject([
      { views: group ? ['A.md', 'B.md', 'C.md'] : ['A.md', 'B.md'] },
    ])
    expect(store.get(shellWorkspaceAtom).sticky).toEqual(['A.md'])
  },
)

describe('numbered tab shortcut hints', () => {
  test('shows natural labels for up to eight entries and counts a split once', () => {
    const workspace = combineOnStrip(
      openTab(openTab(openTab(emptyWorkspace(), 'A.md'), 'B.md'), 'C.md'),
      'B.md',
      'A.md',
    )
    setup(workspace)
    fireEvent.keyDown(window, { key: 'Control', ctrlKey: true })
    expect(
      [...document.querySelectorAll('[data-entry-id] kbd')].map((kbd) => kbd.textContent),
    ).toEqual(['1', '2'])
    fireEvent.keyUp(window, { key: 'Control', ctrlKey: false })
    expect(document.querySelectorAll('[data-entry-id] kbd')).toHaveLength(0)
  })

  test('shows first eight and last labels, tracks workspace changes, and clears on blur', () => {
    const workspace = Array.from({ length: 10 }, (_, index) => `${index}.md`).reduce(
      (current, key) => openTab(current, key),
      emptyWorkspace(),
    )
    const { store } = setup(workspace)
    fireEvent.keyDown(window, { key: 'Control', ctrlKey: true })
    expect(
      [...document.querySelectorAll('[data-entry-id] kbd')].map((kbd) => kbd.textContent),
    ).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9'])
    act(() => store.set(shellWorkspaceAtom, (current) => dropOnStrip(current, '9.md', 0)))
    expect(
      screen.getByRole('tab', { name: '9' }).closest('[data-entry-id]')?.querySelector('kbd')
        ?.textContent,
    ).toBe('1')
    fireEvent(window, new Event('blur'))
    expect(document.querySelectorAll('[data-entry-id] kbd')).toHaveLength(0)
  })

  test('clears labels when the document becomes hidden', () => {
    setup()
    fireEvent.keyDown(window, { key: 'Control', ctrlKey: true })
    expect(document.querySelectorAll('[data-entry-id] kbd')).toHaveLength(2)
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    try {
      fireEvent(document, new Event('visibilitychange'))
      expect(document.querySelectorAll('[data-entry-id] kbd')).toHaveLength(0)
    } finally {
      visibility.mockRestore()
    }
  })
})
