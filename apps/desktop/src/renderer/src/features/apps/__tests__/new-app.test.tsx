import { atom, createStore, Provider } from 'jotai'
import { expect, test, vi } from 'vitest'
import userEvent from '@testing-library/user-event'
import { act, fireEvent, render, screen, within } from '@/test/render'
import type { AskResult, RendererPlugin } from '@/plugin-api/types'
import { Toaster } from '@/components/ui/sonner'
import { coreContributionAtom, installedPluginsAtom } from '@/state/plugins'
import { activeRemoteAtom } from '@/state/vaults'
import { NewAppDialog } from '../new-app-dialog'
import { askNewAppAtom, newAppRequestAtom, newAppSurvivorsAtom } from '../new-app-request'
import { useNewApp } from '../use-new-app'

type Start = (args: { name?: string; prompt: string }) => Promise<AskResult>
type Made = { ok: true; prompt: string } | { ok: false; message: string }
type Make = (remote: string, ask: { parent: string; ask: string }) => Promise<Made>

const MAX = 120

type Show = (args: { session: string; live: boolean }) => Promise<AskResult>

function agent(start: Start, show: Show): RendererPlugin {
  return {
    info: { id: 'stand-in', label: 'Stand-in', default: true },
    agent: {
      name: 'Helper',
      sessions: atom([]),
      targets: atom({ sessions: [], default: 'new' }),
      ask: atom(null, async () => ({ ok: true as const })),
      start: atom(null, (_get, _set, args) => start(args)),
      startOnce: atom(null, async () => ({ ok: true as const })),
      show: atom(null, (_get, _set, args) => show(args)),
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
  show = vi.fn<Show>(async () => ({ ok: true })),
  make = vi.fn<Make>(async (remote, ask) => ({ ok: true, prompt: promptOf(remote, ask) })),
}: {
  plugin?: boolean
  parent?: string
  start?: ReturnType<typeof vi.fn<Start>>
  show?: ReturnType<typeof vi.fn<Show>>
  make?: ReturnType<typeof vi.fn<Make>>
} = {}) {
  const store = createStore()
  store.set(activeRemoteAtom, 'syv-ai/site')
  store.set(installedPluginsAtom, [agent(start, show)])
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
      <Toaster />
    </Provider>,
  )
  return { store, start, show, make }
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

test('a text past the bound is kept whole, says so, and cannot start', async () => {
  const { make } = mount()
  const dialog = await open()
  const long = 'x'.repeat(MAX + 5)
  await userEvent.click(field())
  await userEvent.paste(long)
  expect(field()).toHaveValue(long)
  expect(within(dialog).getByRole('alert')).toBeInTheDocument()
  expect(within(dialog).getByRole('button', { name: 'Start session' })).toBeDisabled()
  await userEvent.type(field(), '{Enter}')
  expect(make).not.toHaveBeenCalled()

  await userEvent.clear(field())
  await userEvent.paste(`${'x'.repeat(MAX)}   `)
  expect(within(dialog).queryByRole('alert')).toBeNull()
  expect(within(dialog).getByRole('button', { name: 'Start session' })).toBeEnabled()
})

test('a text of characters that do not show starts nothing', async () => {
  const { make } = mount()
  const dialog = await open()
  await userEvent.click(field())
  await userEvent.paste('\u200B\u2060\u00AD')
  expect(within(dialog).getByRole('button', { name: 'Start session' })).toBeDisabled()
  await userEvent.type(field(), '{Enter}')
  expect(make).not.toHaveBeenCalled()
})

test('a closed dialog keeps what was written for the vault, and a started one does not', async () => {
  mount()
  const first = await open()
  await userEvent.type(field(), 'a burndown')
  await userEvent.keyboard('{Escape}')
  await vi.waitFor(() => expect(first).not.toBeInTheDocument())

  const second = await open()
  expect(field()).toHaveValue('a burndown')
  await userEvent.type(field(), '{Enter}')
  await vi.waitFor(() => expect(second).not.toBeInTheDocument())

  await open()
  expect(field()).toHaveValue('')
})

test('a second New app while the dialog is open changes nothing in it', async () => {
  const { store } = mount({ parent: 'Finance' })
  await open()
  await userEvent.type(field(), 'a burndown')
  act(() => store.set(askNewAppAtom, 'Other'))
  expect(field()).toHaveValue('a burndown')
  expect(store.get(newAppRequestAtom)).toEqual({ remote: 'syv-ai/site', parent: 'Finance' })
})

test('reopening after a refusal shows the text and not the old reason', async () => {
  const start = vi.fn<Start>(async () => ({ ok: false, message: 'refused' }))
  mount({ start })
  const first = await open()
  await userEvent.type(field(), 'a burndown{Enter}')
  expect(await within(first).findByRole('alert')).toBeInTheDocument()
  await userEvent.click(within(first).getByRole('button', { name: 'Cancel' }))
  await vi.waitFor(() => expect(first).not.toBeInTheDocument())

  const second = await open()
  expect(within(second).queryByRole('alert')).toBeNull()
  expect(field()).toHaveValue('a burndown')
})

test('a vault round trip before validation resolves cannot launch the old request', async () => {
  let done: (made: Made) => void = () => {}
  const make = vi.fn<Make>(
    () =>
      new Promise<Made>((resolve) => {
        done = resolve
      }),
  )
  const { store, start } = mount({ make })
  await open()
  await userEvent.type(field(), 'a burndown{Enter}')
  await vi.waitFor(() => expect(make).toHaveBeenCalledTimes(1))
  act(() => {
    store.set(activeRemoteAtom, 'syv-ai/other')
    store.set(activeRemoteAtom, 'syv-ai/site')
  })
  await act(async () => done({ ok: true, prompt: 'built for the first vault' }))
  expect(start).not.toHaveBeenCalled()
})

test('a vault switch while main checks the request starts no session in the next vault', async () => {
  let done: (made: Made) => void = () => {}
  const make = vi.fn<Make>(
    () =>
      new Promise<Made>((resolve) => {
        done = resolve
      }),
  )
  const { store, start } = mount({ make })
  const dialog = await open()
  await userEvent.type(field(), 'a burndown{Enter}')
  await vi.waitFor(() => expect(make).toHaveBeenCalledTimes(1))
  act(() => store.set(activeRemoteAtom, 'syv-ai/other'))
  await vi.waitFor(() => expect(dialog).not.toBeInTheDocument())
  await act(async () => done({ ok: true, prompt: 'built for the first vault' }))
  expect(start).not.toHaveBeenCalled()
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

test('while the session starts, the field takes no text it would lose, a second Enter starts no other and Escape does not close', async () => {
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
  await userEvent.type(field(), ' and two{Enter}')
  await userEvent.keyboard('{Escape}')
  expect(start).toHaveBeenCalledTimes(1)
  expect(field()).toHaveValue('a burndown')
  expect(field()).toHaveFocus()
  expect(dialog).toBeInTheDocument()
  await act(async () => done({ ok: true }))
  await vi.waitFor(() => expect(dialog).not.toBeInTheDocument())
})

test('a vault switch closes the dialog, drops the request and keeps the text for its vault', async () => {
  const { store } = mount()
  const dialog = await open()
  await userEvent.type(field(), 'a burndown')
  act(() => store.set(activeRemoteAtom, 'syv-ai/other'))
  await vi.waitFor(() => expect(dialog).not.toBeInTheDocument())
  expect(store.get(newAppRequestAtom)).toBeNull()

  act(() => store.set(activeRemoteAtom, 'syv-ai/site'))
  await open()
  expect(field()).toHaveValue('a burndown')
})

const toasts = () =>
  [...document.querySelectorAll<HTMLElement>('[data-sonner-toast]')].filter(
    (toast) => toast.dataset.removed !== 'true',
  )

test('a session that may still run after a vault switch is told in its own vault until it is opened', async () => {
  let done: (result: AskResult) => void = () => {}
  const start = vi.fn<Start>(
    () =>
      new Promise<AskResult>((resolve) => {
        done = resolve
      }),
  )
  const { store, show } = mount({ start })
  const dialog = await open()
  await userEvent.type(field(), 'a burndown{Enter}')
  await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1))
  act(() => store.set(activeRemoteAtom, 'syv-ai/other'))
  await vi.waitFor(() => expect(dialog).not.toBeInTheDocument())
  await act(async () =>
    done({ ok: false, message: 'unconfirmed', cleanupUnconfirmed: true, sessionId: 'survivor' }),
  )
  expect(store.get(newAppSurvivorsAtom)['syv-ai/site']).toHaveLength(1)
  expect(toasts()).toHaveLength(0)

  act(() => store.set(activeRemoteAtom, 'syv-ai/site'))
  await vi.waitFor(() => expect(toasts()).toHaveLength(1))
  act(() => store.set(activeRemoteAtom, 'syv-ai/other'))
  await vi.waitFor(() => expect(toasts()).toHaveLength(0))
  act(() => store.set(activeRemoteAtom, 'syv-ai/site'))
  await vi.waitFor(() => expect(toasts()).toHaveLength(1))

  show.mockResolvedValueOnce({ ok: false, message: 'refused' })
  const action = () => toasts().flatMap((t) => [...t.querySelectorAll('[data-action]')])
  fireEvent.click(action()[0]!)
  await vi.waitFor(() => expect(toasts()).toHaveLength(2))
  expect(show).toHaveBeenCalledWith({ session: 'survivor', live: true })

  fireEvent.click(action()[0]!)
  await vi.waitFor(() => expect(action()).toHaveLength(0))
  act(() => store.set(activeRemoteAtom, 'syv-ai/other'))
  act(() => store.set(activeRemoteAtom, 'syv-ai/site'))
  expect(action()).toHaveLength(0)
})

test('uncertain sessions in one vault keep independent recovery actions', async () => {
  let calls = 0
  const start = vi.fn<Start>(async () => {
    calls += 1
    return {
      ok: false,
      message: `unconfirmed ${calls}`,
      cleanupUnconfirmed: true,
      ...(calls === 1 ? { sessionId: 'survivor-one' } : {}),
    }
  })
  const { store, show } = mount({ start })
  await open()
  await userEvent.type(field(), 'first app{Enter}')
  await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1))
  await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  await open()
  await userEvent.clear(field())
  await userEvent.type(field(), 'second app{Enter}')
  await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(2))
  await vi.waitFor(() => expect(toasts()).toHaveLength(2))
  expect(toasts().some((toast) => toast.textContent?.includes('unconfirmed 1'))).toBe(true)
  expect(toasts().some((toast) => toast.textContent?.includes('unconfirmed 2'))).toBe(true)
  expect(toasts().flatMap((toast) => [...toast.querySelectorAll('[data-action]')])).toHaveLength(1)

  act(() => store.set(activeRemoteAtom, 'syv-ai/other'))
  await vi.waitFor(() => expect(toasts()).toHaveLength(0))
  act(() => store.set(activeRemoteAtom, 'syv-ai/site'))
  await vi.waitFor(() => expect(toasts()).toHaveLength(2))
  const unopenable = toasts().find((toast) => toast.textContent?.includes('unconfirmed 2'))!
  fireEvent.click(unopenable.querySelector('button[aria-label*="close" i]')!)
  await vi.waitFor(() =>
    expect(toasts().some((toast) => toast.textContent?.includes('unconfirmed 2'))).toBe(false),
  )
  expect(toasts().some((toast) => toast.textContent?.includes('unconfirmed 1'))).toBe(true)
  const action = toasts().flatMap((toast) => [...toast.querySelectorAll('[data-action]')])[0]!
  fireEvent.click(action)
  await vi.waitFor(() =>
    expect(toasts().some((toast) => toast.textContent?.includes('unconfirmed 1'))).toBe(false),
  )
  expect(show).toHaveBeenCalledWith({ session: 'survivor-one', live: true })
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
