import { atom, createStore, Provider } from 'jotai'
import { expect, test, vi } from 'vitest'
import userEvent from '@testing-library/user-event'
import { act, fireEvent, render, screen, within } from '@/test/render'
import type { AskResult, RendererPlugin } from '@/plugin-api/types'
import { coreContributionAtom, installedPluginsAtom } from '@/state/plugins'
import { activeRemoteAtom } from '@/state/vaults'
import { NewAppDialog } from '../new-app-dialog'
import { newAppRequestAtom } from '../new-app-request'
import { useNewApp } from '../use-new-app'

type Start = (args: { name?: string; prompt: string }) => Promise<AskResult>
type Made = { ok: true; prompt: string } | { ok: false; message: string }
type Make = (remote: string, ask: { parent: string; ask: string }) => Promise<Made>

const MAX = 120

function agent(start: Start): RendererPlugin {
  return {
    info: { id: 'stand-in', label: 'Stand-in', default: true },
    agent: {
      name: 'Helper',
      sessions: atom([]),
      targets: atom({ sessions: [], default: 'new' }),
      ask: atom(null, async () => ({ ok: true as const })),
      start: atom(null, (_get, _set, args) => start(args)),
      show: atom(null, async () => ({ ok: true as const })),
      runs: {
        files: atom({}),
        reviewed: atom({}),
        load: atom(null, async () => {}),
        review: atom(null, () => {}),
        keep: atom(null, () => {}),
        revert: atom(null, async () => ({ ok: true as const })),
      },
    },
  }
}

const promptOf = (remote: string, ask: { parent: string; ask: string }) =>
  JSON.stringify({ remote, ...ask })

function Door({ parent }: { parent?: string }) {
  const newApp = useNewApp()
  return newApp === undefined ? null : (
    <button type="button" onClick={() => newApp(parent)}>
      door
    </button>
  )
}

function mount({
  plugin = true,
  parent,
  start = vi.fn<Start>(async () => ({ ok: true })),
  make = vi.fn<Make>(async (remote, ask) => ({ ok: true, prompt: promptOf(remote, ask) })),
}: {
  plugin?: boolean
  parent?: string
  start?: ReturnType<typeof vi.fn<Start>>
  make?: ReturnType<typeof vi.fn<Make>>
} = {}) {
  const store = createStore()
  store.set(activeRemoteAtom, 'syv-ai/site')
  store.set(installedPluginsAtom, [agent(start)])
  store.set(coreContributionAtom, {
    rail: [],
    claims: [],
    surfaces: [
      {
        kind: 'app',
        label: 'App',
        icon: () => null,
        render: () => null,
        ...(plugin ? { newPrompt: { maxLength: MAX, make } } : {}),
      },
    ],
  } as never)
  render(
    <Provider store={store}>
      <Door parent={parent} />
      <NewAppDialog />
    </Provider>,
  )
  return { store, start, make }
}

async function open() {
  await userEvent.click(screen.getByRole('button', { name: 'door' }))
  return screen.findByRole('dialog')
}

const field = () => screen.getByRole('textbox')

test('New app is offered whenever the apps plugin gives a prompt, whatever the agent', () => {
  mount()
  expect(screen.getByRole('button', { name: 'door' })).toBeInTheDocument()
})

test('New app is not offered while the apps plugin gives no prompt', () => {
  mount({ plugin: false })
  expect(screen.queryByRole('button', { name: 'door' })).toBeNull()
})

test('what the person asks for is checked by the plugin, then starts a session with its prompt', async () => {
  const { start, make } = mount({ parent: 'Finance' })
  const dialog = await open()
  await userEvent.type(field(), '  a burndown  {Enter}')
  await vi.waitFor(() => expect(dialog).not.toBeInTheDocument())
  expect(make).toHaveBeenCalledWith('syv-ai/site', { parent: 'Finance', ask: 'a burndown' })
  expect(start).toHaveBeenCalledTimes(1)
  expect(start).toHaveBeenCalledWith({
    name: 'a burndown',
    prompt: promptOf('syv-ai/site', { parent: 'Finance', ask: 'a burndown' }),
  })
})

test('nothing starts from an empty field', async () => {
  const { start, make } = mount()
  await open()
  await userEvent.type(field(), '   {Enter}')
  expect(make).not.toHaveBeenCalled()
  expect(start).not.toHaveBeenCalled()
  expect(screen.getByRole('dialog')).toBeInTheDocument()
})

test('the field takes no more than the plugin says main accepts', async () => {
  mount()
  await open()
  expect(field()).toHaveAttribute('maxlength', String(MAX))
})

test('Escape closes the dialog and starts nothing', async () => {
  const { start, make, store } = mount()
  const dialog = await open()
  await userEvent.type(field(), 'a burndown')
  await userEvent.keyboard('{Escape}')
  await vi.waitFor(() => expect(dialog).not.toBeInTheDocument())
  expect(make).not.toHaveBeenCalled()
  expect(start).not.toHaveBeenCalled()
  expect(store.get(newAppRequestAtom)).toBeNull()
})

test('Enter in an IME composition and Shift+Enter do not start', async () => {
  const { make } = mount()
  await open()
  await userEvent.type(field(), 'a burndown')
  fireEvent.keyDown(field(), { key: 'Enter', isComposing: true })
  fireEvent.keyDown(field(), { key: 'Enter', shiftKey: true })
  expect(make).not.toHaveBeenCalled()
  expect(screen.getByRole('dialog')).toBeInTheDocument()
})

test('a refused start stays open with the reason and the text, and a retry that starts closes it', async () => {
  const start = vi.fn<Start>(async () => ({ ok: false, message: 'refused' }))
  mount({ start })
  const dialog = await open()
  await userEvent.type(field(), 'a burndown{Enter}')
  expect(await within(dialog).findByRole('alert')).toBeInTheDocument()
  expect(field()).toHaveValue('a burndown')
  expect(field()).not.toHaveAttribute('aria-invalid')

  start.mockResolvedValueOnce({ ok: true })
  await userEvent.type(field(), '{Enter}')
  await vi.waitFor(() => expect(dialog).not.toBeInTheDocument())
  expect(start).toHaveBeenCalledTimes(2)
  expect(start).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'a burndown' }))
})

test('a folder main refuses starts no session and says why', async () => {
  const make = vi.fn<Make>(async () => ({ ok: false, message: 'refused' }))
  const { start } = mount({ make, parent: 'Budget.app' })
  const dialog = await open()
  await userEvent.type(field(), 'a burndown{Enter}')
  expect(await within(dialog).findByRole('alert')).toBeInTheDocument()
  expect(start).not.toHaveBeenCalled()
  expect(field()).toHaveValue('a burndown')
})

test('a start that throws stays open with the text', async () => {
  const start = vi.fn<Start>(async () => {
    throw new Error('spawn E2BIG')
  })
  mount({ start })
  const dialog = await open()
  await userEvent.type(field(), 'a burndown{Enter}')
  expect(await within(dialog).findByRole('alert')).toBeInTheDocument()
  expect(field()).toHaveValue('a burndown')
})

test('while the session starts, a second Enter starts no other and Escape does not close', async () => {
  let done: (result: AskResult) => void = () => {}
  const start = vi.fn<Start>(
    () =>
      new Promise<AskResult>((resolve) => {
        done = resolve
      }),
  )
  mount({ start })
  const dialog = await open()
  await userEvent.type(field(), 'a burndown{Enter}')
  await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1))
  await userEvent.type(field(), '{Enter}')
  await userEvent.keyboard('{Escape}')
  expect(start).toHaveBeenCalledTimes(1)
  expect(dialog).toBeInTheDocument()
  await act(async () => done({ ok: true }))
  await vi.waitFor(() => expect(dialog).not.toBeInTheDocument())
})

test('a vault switch closes the dialog and drops the request', async () => {
  const { store } = mount()
  const dialog = await open()
  await userEvent.type(field(), 'a burndown')
  act(() => store.set(activeRemoteAtom, 'syv-ai/other'))
  await vi.waitFor(() => expect(dialog).not.toBeInTheDocument())
  expect(store.get(newAppRequestAtom)).toBeNull()
})

test("an answer for a vault that was left says nothing in the next vault's dialog", async () => {
  let done: (result: AskResult) => void = () => {}
  const start = vi.fn<Start>(
    () =>
      new Promise<AskResult>((resolve) => {
        done = resolve
      }),
  )
  const { store } = mount({ start })
  const first = await open()
  await userEvent.type(field(), 'a burndown{Enter}')
  await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1))
  act(() => store.set(activeRemoteAtom, 'syv-ai/other'))
  await vi.waitFor(() => expect(first).not.toBeInTheDocument())

  const second = await open()
  expect(field()).toHaveValue('')
  expect(within(second).getByRole('button', { name: 'Cancel' })).toBeEnabled()
  await userEvent.type(field(), 'a ledger')
  await act(async () => done({ ok: false, message: 'refused' }))
  expect(within(second).queryByRole('alert')).toBeNull()
  expect(second).toBeInTheDocument()
  expect(field()).toHaveValue('a ledger')
})
