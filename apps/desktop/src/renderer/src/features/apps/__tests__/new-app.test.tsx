import { atom, createStore, Provider } from 'jotai'
import { expect, test, vi } from 'vitest'
import userEvent from '@testing-library/user-event'
import { render, screen } from '@/test/render'
import type { AskResult, RendererPlugin } from '@/plugin-api/types'
import { coreContributionAtom, installedPluginsAtom } from '@/state/plugins'
import { activeRemoteAtom } from '@/state/vaults'
import { NewAppDialog } from '../new-app-dialog'
import { useNewApp } from '../use-new-app'

function agent(
  start: (args: { name?: string; prompt: string }) => Promise<AskResult>,
  startable: boolean,
): RendererPlugin {
  return {
    info: { id: 'stand-in', label: 'Stand-in', default: true },
    agent: {
      name: 'Helper',
      sessions: atom([]),
      targets: atom({ sessions: [], default: 'new' }),
      ask: atom(null, async () => ({ ok: true as const })),
      start: atom(null, (_get, _set, args) => start(args)),
      startable: atom(startable),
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

const newPrompt = ({ parent, ask }: { parent: string; ask: string }) =>
  JSON.stringify({ parent, ask })

function Door({ parent }: { parent?: string }) {
  const newApp = useNewApp()
  return newApp === undefined ? null : (
    <button type="button" onClick={() => newApp(parent)}>
      door
    </button>
  )
}

function mount({
  startable = true,
  plugin = true,
  parent,
  start = vi.fn(async (_args: { name?: string; prompt: string }): Promise<AskResult> => ({
    ok: true,
  })),
}: {
  startable?: boolean
  plugin?: boolean
  parent?: string
  start?: ReturnType<typeof vi.fn<(args: { name?: string; prompt: string }) => Promise<AskResult>>>
} = {}) {
  const store = createStore()
  store.set(activeRemoteAtom, 'syv-ai/site')
  store.set(installedPluginsAtom, [agent(start, startable)])
  store.set(coreContributionAtom, {
    rail: [],
    claims: [],
    surfaces: [
      {
        kind: 'app',
        label: 'App',
        icon: () => null,
        render: () => null,
        ...(plugin ? { newPrompt } : {}),
      },
    ],
  } as never)
  render(
    <Provider store={store}>
      <Door parent={parent} />
      <NewAppDialog />
    </Provider>,
  )
  return { store, start }
}

test('New app is not offered until the agent says a session can start', () => {
  mount({ startable: false })
  expect(screen.queryByRole('button', { name: 'door' })).toBeNull()
})

test('New app is not offered while the apps plugin gives no prompt', () => {
  mount({ plugin: false })
  expect(screen.queryByRole('button', { name: 'door' })).toBeNull()
})

test('what the person asks for starts a session with the prompt the plugin makes of it', async () => {
  const { start } = mount({ parent: 'Finance' })
  await userEvent.click(screen.getByRole('button', { name: 'door' }))
  const dialog = await screen.findByRole('dialog')
  await userEvent.type(screen.getByRole('textbox'), '  a burndown  {Enter}')
  expect(start).toHaveBeenCalledTimes(1)
  expect(start).toHaveBeenCalledWith({
    name: 'a burndown',
    prompt: newPrompt({ parent: 'Finance', ask: 'a burndown' }),
  })
  await vi.waitFor(() => expect(dialog).not.toBeInTheDocument())
})

test('nothing starts from an empty field', async () => {
  const { start } = mount()
  await userEvent.click(screen.getByRole('button', { name: 'door' }))
  await screen.findByRole('dialog')
  await userEvent.type(screen.getByRole('textbox'), '   {Enter}')
  expect(start).not.toHaveBeenCalled()
  expect(screen.getByRole('dialog')).toBeInTheDocument()
})

test('Escape closes the dialog and starts nothing', async () => {
  const { start } = mount()
  await userEvent.click(screen.getByRole('button', { name: 'door' }))
  const dialog = await screen.findByRole('dialog')
  await userEvent.type(screen.getByRole('textbox'), 'a burndown')
  await userEvent.keyboard('{Escape}')
  await vi.waitFor(() => expect(dialog).not.toBeInTheDocument())
  expect(start).not.toHaveBeenCalled()
})

test('a refused start stays open with what was typed and says why', async () => {
  const start = vi.fn(async (_args: { name?: string; prompt: string }): Promise<AskResult> => ({
    ok: false,
    message: 'refused',
  }))
  mount({ start })
  await userEvent.click(screen.getByRole('button', { name: 'door' }))
  await screen.findByRole('dialog')
  await userEvent.type(screen.getByRole('textbox'), 'a burndown{Enter}')
  expect(await screen.findByRole('alert')).toBeInTheDocument()
  expect(screen.getByRole('textbox')).toHaveValue('a burndown')
})

test('a second Enter while the session starts does not start another', async () => {
  let done: (result: AskResult) => void = () => {}
  const start = vi.fn(
    (_args: { name?: string; prompt: string }) =>
      new Promise<AskResult>((resolve) => {
        done = resolve
      }),
  )
  mount({ start })
  await userEvent.click(screen.getByRole('button', { name: 'door' }))
  const dialog = await screen.findByRole('dialog')
  await userEvent.type(screen.getByRole('textbox'), 'a burndown{Enter}{Enter}')
  expect(start).toHaveBeenCalledTimes(1)
  done({ ok: true })
  await vi.waitFor(() => expect(dialog).not.toBeInTheDocument())
})
