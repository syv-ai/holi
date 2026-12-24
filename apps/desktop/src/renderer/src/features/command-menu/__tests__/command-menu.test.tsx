import { emptyVaultSnapshot } from '@holi/shared'
import userEvent from '@testing-library/user-event'
import { atom, createStore, Provider } from 'jotai'
import { beforeEach, expect, test, vi } from 'vitest'

import { fireEvent, render, screen, waitFor } from '@/test/render'
import { coreContributionAtom, installedPluginsAtom } from '@/state/plugins'
import { newAppRequestAtom } from '@/features/apps/new-app-request'
import { useShortcutHandlers } from '@/hooks/use-shortcuts'
import { activeRemoteAtom, snapshotAtom } from '@/state/vaults'
import { CommandMenu } from '../command-menu'
import { vimCodeEditingAtom } from '@/state/preferences'

const search = vi.hoisted(() => vi.fn())
vi.mock('@/lib/trpc', () => ({
  trpc: { notes: { search: { query: search } } },
}))

beforeEach(() => {
  search.mockReset().mockResolvedValue([])
})

function Live({ split }: { split: () => void }) {
  useShortcutHandlers({ 'pane.split': split })
  return null
}

function setup({
  start,
  plugin,
  openScratchpad,
  vim = false,
  newApp = false,
}: {
  vim?: boolean
  newApp?: boolean
  start?: (text: string) => void
  plugin?: (id: string) => void
  openScratchpad?: () => void
} = {}) {
  const store = createStore()
  store.set(vimCodeEditingAtom, vim)
  if (plugin !== undefined) {
    store.set(installedPluginsAtom, [
      {
        info: { id: 'holis-stand-in', label: 'Holis', default: true },
        commandMenu: {
          entries: atom([
            { id: 'inbox', label: 'Inbox', group: 'go', icon: () => null },
            { id: 'new', label: 'New Holi', group: 'action', icon: () => null },
            { id: 'holi:ada', label: 'Ada', group: 'Holis', icon: () => null },
          ]),
          run: atom(null, (_get, _set, id: string) => plugin(id)),
        },
      },
    ])
  }
  if (start !== undefined) {
    const startAtom = atom(null, async (_get, _set, { text }: { text: string }) => {
      start(text)
      return { ok: true as const }
    })
    store.set(installedPluginsAtom, [
      {
        info: { id: 'stand-in', label: 'Stand-in', default: true },
        agentsSlot: { start: startAtom },
      },
    ])
  }
  if (newApp) {
    store.set(coreContributionAtom, {
      rail: [],
      claims: [],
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
  }
  store.set(activeRemoteAtom, 'o/notes')
  store.set(snapshotAtom, {
    ...emptyVaultSnapshot(),
    docs: [
      {
        path: 'plans/roadmap.md',
        kind: 'note',
        updatedAt: '2026-09-02T00:00:00Z',
      },
      { path: 'ideas.md', kind: 'note', updatedAt: '2026-09-01T00:00:00Z' },
    ],
  })
  const onOpen = vi.fn()
  const split = vi.fn()
  const onOpenChange = vi.fn()
  render(
    <Provider store={store}>
      <Live split={split} />
      <CommandMenu
        open
        onOpenChange={onOpenChange}
        onOpen={onOpen}
        onAddVault={() => undefined}
        onOpenScratchpad={openScratchpad}
      />
    </Provider>,
  )
  return { onOpen, split, onOpenChange, store }
}

test('untyped, it offers the newest documents, places and live actions', () => {
  setup()
  expect(screen.getByRole('group', { name: 'Recent' })).toBeInTheDocument()
  const options = screen.getAllByRole('option').map((o) => o.textContent)
  expect(options[0]).toContain('roadmap')
  expect(options).toEqual(expect.arrayContaining([expect.stringContaining('Board')]))
  expect(options).toEqual(expect.arrayContaining([expect.stringContaining('Split view')]))
  expect(options.some((o) => o?.includes('Toggle terminal'))).toBe(false)
})

test('Vim mode clears the query with Escape, then closes the command menu', async () => {
  search.mockResolvedValue([])
  const { onOpen, onOpenChange } = setup({ vim: true })
  const input = screen.getByRole('combobox')
  await userEvent.type(input, 'road')
  await userEvent.keyboard('{Escape}')
  expect(input).toHaveValue('')
  expect(screen.getByRole('dialog')).toBeInTheDocument()
  expect(onOpenChange).not.toHaveBeenCalled()
  await userEvent.keyboard('{Escape}')
  expect(onOpenChange).toHaveBeenCalledWith(false)
  expect(onOpen).not.toHaveBeenCalled()
})

test('Vim mode has an explicit keyboard-close action without opening a document', async () => {
  search.mockResolvedValue([])
  const { onOpen, onOpenChange } = setup({ vim: true })
  const input = screen.getByRole('combobox')
  await userEvent.type(input, 'road')
  expect(screen.getByRole('option', { name: /roadmap/ })).toBeInTheDocument()
  const footerKeys = [...document.querySelectorAll('[data-slot=kbd]')]
  await userEvent.keyboard('{Escape}')
  expect([...document.querySelectorAll('[data-slot=kbd]')]).toEqual(footerKeys)
  expect(onOpen).not.toHaveBeenCalled()
  expect(onOpenChange).not.toHaveBeenCalled()
  await userEvent.tab()
  expect(screen.getByRole('button', { name: 'Close command menu' })).toHaveFocus()
  await userEvent.keyboard('{Enter}')
  expect(onOpenChange).toHaveBeenCalledWith(false)
  expect(onOpen).not.toHaveBeenCalled()
})

test.each([false, true])(
  'IME Escape preserves the command menu query before ordinary Escape handling (Vim: %s)',
  (vim) => {
    const { onOpenChange } = setup({ vim })
    const input = screen.getByRole('combobox')
    fireEvent.change(input, { target: { value: 'road' } })
    fireEvent.compositionStart(input)

    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    input.dispatchEvent(escape)
    expect(escape.defaultPrevented).toBe(false)
    expect(input).toHaveValue('road')
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(onOpenChange).not.toHaveBeenCalled()

    fireEvent.compositionEnd(input)
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(input).toHaveValue('')
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(onOpenChange).not.toHaveBeenCalled()
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(onOpenChange).toHaveBeenCalledWith(false)
  },
)

test('Escape clears a query before closing the command menu', async () => {
  const { onOpenChange } = setup()
  const input = screen.getByRole('combobox')
  await userEvent.type(input, 'road')

  await userEvent.keyboard('{Escape}')
  expect(input).toHaveValue('')
  expect(screen.getByRole('dialog')).toBeInTheDocument()
  expect(onOpenChange).not.toHaveBeenCalled()

  await userEvent.keyboard('{Escape}')
  expect(onOpenChange).toHaveBeenCalledWith(false)
})

test.each([false, true])('Escape closes an initially empty command menu (Vim: %s)', async (vim) => {
  const { onOpenChange } = setup({ vim })
  await userEvent.click(screen.getByRole('combobox'))
  await userEvent.keyboard('{Escape}')
  expect(onOpenChange).toHaveBeenCalledWith(false)
})

test('a document opens, and the menu closes first', async () => {
  search.mockResolvedValue([])
  const { onOpen, onOpenChange } = setup()
  await userEvent.type(screen.getByRole('combobox'), 'road')
  await userEvent.keyboard('{Enter}')
  expect(onOpenChange).toHaveBeenCalledWith(false)
  await waitFor(() => expect(onOpen).toHaveBeenCalledWith('plans/roadmap.md', false))
})

test('⌘↵ opens it beside', async () => {
  search.mockResolvedValue([])
  const { onOpen } = setup()
  await userEvent.type(screen.getByRole('combobox'), 'road')
  await userEvent.keyboard('{Meta>}{Enter}{/Meta}')
  await waitFor(() => expect(onOpen).toHaveBeenCalledWith('plans/roadmap.md', true))
})

test("> lists actions only, and an action runs its shortcut's handler", async () => {
  const { split } = setup()
  await userEvent.type(screen.getByRole('combobox'), '>split')
  const options = screen.getAllByRole('option').map((o) => o.textContent)
  expect(options).toEqual([expect.stringContaining('Split view')])
  await userEvent.keyboard('{Enter}')
  await waitFor(() => expect(split).toHaveBeenCalled())
})

test('New app runs from the actions and asks for an app at the vault root', async () => {
  const { store } = setup({ newApp: true })
  await userEvent.type(screen.getByRole('combobox'), '>new app')
  await userEvent.click(screen.getByRole('option', { name: /^New app/ }))
  await waitFor(() =>
    expect(store.get(newAppRequestAtom)).toEqual({ remote: 'o/notes', parent: '' }),
  )
})

test('there is no New app action while the apps plugin gives no prompt', async () => {
  setup()
  await userEvent.type(screen.getByRole('combobox'), '>new app')
  expect(screen.queryByRole('option', { name: /^New app/ })).toBeNull()
})

test('the scratchpad action calls the shell action', async () => {
  const openScratchpad = vi.fn()
  setup({ openScratchpad })
  await userEvent.type(screen.getByRole('combobox'), '>scratchpad')
  await userEvent.keyboard('{Enter}')
  await waitFor(() => expect(openScratchpad).toHaveBeenCalledOnce())
})

test('notes whose text matches follow the name matches', async () => {
  search.mockResolvedValue([{ path: 'ideas.md', match: 'body', snippet: '…a quarterly plan…' }])
  setup()
  await userEvent.type(screen.getByRole('combobox'), 'quarterly')
  expect(await screen.findByRole('group', { name: 'In text' })).toBeInTheDocument()
  expect(await screen.findByText('…a quarterly plan…')).toBeInTheDocument()
  expect(search).toHaveBeenLastCalledWith({ remote: 'o/notes', q: 'quarterly' })
})

test('a failed text search offers a retry', async () => {
  search.mockRejectedValueOnce(new Error('offline')).mockResolvedValue([])
  setup()
  await userEvent.type(screen.getByRole('combobox'), 'zz')
  const retry = await screen.findByRole('option', {
    name: /Couldn’t search note text/,
  })
  expect(search).toHaveBeenCalledTimes(1)
  expect(search).toHaveBeenLastCalledWith({ remote: 'o/notes', q: 'zz' })
  await userEvent.click(retry)
  await waitFor(() => expect(search).toHaveBeenCalledTimes(2))
  expect(search).toHaveBeenNthCalledWith(2, { remote: 'o/notes', q: 'zz' })
})

test('nothing matching says so and clears', async () => {
  search.mockResolvedValue([])
  setup()
  await userEvent.type(screen.getByRole('combobox'), '>qqqq')
  expect(screen.getByText('Nothing matches “qqqq”.')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Clear search' }))
  expect(screen.getByRole('combobox')).toHaveValue('')
})

test('typed text can go to the agent as a new chat, the only row when nothing matches', async () => {
  search.mockResolvedValue([])
  const start = vi.fn()
  setup({ start })
  await userEvent.type(screen.getByRole('combobox'), 'draft a launch plan')
  await screen.findByRole('option', { name: /Ask the agent/ })
  await waitFor(() => expect(screen.queryByText('Searching note text…')).not.toBeInTheDocument())
  expect(screen.getAllByRole('option')).toHaveLength(1)
  await userEvent.keyboard('{Enter}')
  await waitFor(() => expect(start).toHaveBeenCalledWith('draft a launch plan'))
})

test('without an agent, there is no Ask row', async () => {
  search.mockResolvedValue([])
  setup()
  await userEvent.type(screen.getByRole('combobox'), 'road')
  expect(screen.queryByRole('option', { name: /Ask the agent/ })).toBeNull()
})

test("a plugin's rows sit with Go to and Actions; its long lists wait for typing", async () => {
  search.mockResolvedValue([])
  const plugin = vi.fn()
  setup({ plugin })
  const untyped = screen.getAllByRole('option').map((o) => o.textContent)
  expect(untyped).toEqual(expect.arrayContaining([expect.stringContaining('Inbox')]))
  expect(untyped).toEqual(expect.arrayContaining([expect.stringContaining('New Holi')]))
  expect(untyped.some((o) => o?.includes('Ada'))).toBe(false)

  await userEvent.type(screen.getByRole('combobox'), 'ada')
  expect(screen.getByRole('group', { name: 'Holis' })).toBeInTheDocument()
  await userEvent.click(screen.getByRole('option', { name: /Ada/ }))
  await waitFor(() => expect(plugin).toHaveBeenCalledWith('holi:ada'))
})

test("typing finds Settings' pages and the theme", async () => {
  search.mockResolvedValue([])
  setup()
  await userEvent.type(screen.getByRole('combobox'), '>theme')
  expect(screen.getByRole('group', { name: 'Theme' })).toBeInTheDocument()
  expect(screen.getByRole('option', { name: /Dark theme/ })).toBeInTheDocument()
  await userEvent.clear(screen.getByRole('combobox'))
  await userEvent.type(screen.getByRole('combobox'), '>appearance')
  expect(screen.getByRole('group', { name: 'Settings' })).toBeInTheDocument()
})
