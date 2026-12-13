import { VAULT_SETTING_DEFAULTS } from '@holi/shared'
import { atom, createStore, Provider, useAtomValue } from 'jotai'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, test, vi } from 'vitest'

import { act, fireEvent, render, screen, waitFor, within } from '@/test/render'
import type { AskResult } from '@/state/plugin-types'
import { installedPluginsAtom } from '@/state/plugins'
import { vaultSettingsAtom } from '@/state/settings'
import { activeRemoteAtom } from '@/state/vaults'
import { openTabAtom } from '@/state/shell-tabs'
import { DocumentHeader } from '../document-header'
import { documentSessionCleanupAtom } from '@/state/agents-slots'
import {
  captureDocumentSessionAtom,
  openDocumentSessionAtom,
  shellWorkspaceAtom,
} from '@/state/shell-tabs'
import {
  activeEntry,
  combineOnStrip,
  entryId,
  entryViews,
  focusedTab,
} from '@/state/shell-workspace'
import { parseTabKey, tabKey } from '@/state/tab-descriptor'
// eslint-disable-next-line no-restricted-imports
import { agentCap } from '../../../../../plugins/agent/renderer/agent-cap'
// eslint-disable-next-line no-restricted-imports
import { agentRenderer } from '../../../../../plugins/agent/renderer/index'
// eslint-disable-next-line no-restricted-imports -- Exercise the real plugin view at the shell seam.
import { AgentsView } from '../../../../../plugins/agent/renderer/agents/agents-view'
// eslint-disable-next-line no-restricted-imports -- Supply the plugin's actual provider snapshot.
import { providersAtom } from '../../../../../plugins/agent/renderer/state/providers'
// eslint-disable-next-line no-restricted-imports -- Start through the real contributed slot.
import { startDocumentSessionAtom } from '../../../../../plugins/agent/renderer/state/document-session'

vi.mock('../../../../../plugins/agent/renderer/agent-cap', () => ({
  agentCap: {
    start: vi.fn(() =>
      Promise.resolve({ ok: true, sessionId: 'p123456789abc', terminalId: 'document-terminal' }),
    ),
    open: vi.fn(() => Promise.resolve({ ok: true, terminalId: 'document-terminal' })),
    stop: vi.fn(() => Promise.resolve({ ok: true })),
    detach: vi.fn(() => Promise.resolve({ ok: true })),
  },
}))

vi.mock('../../../../../plugins/agent/renderer/session-terminal', async () => {
  const React = await import('react')
  return {
    SessionTerminal: ({
      terminalId,
      sessionId,
      visible,
      provider,
    }: {
      terminalId: string
      sessionId?: string
      visible: boolean
      provider?: string
    }) =>
      React.createElement('div', {
        'data-testid': 'session-terminal',
        'data-terminal-id': terminalId,
        'data-session-id': sessionId,
        'data-visible': String(visible),
        'data-provider': provider,
      }),
  }
})

vi.mock('@/lib/trpc', () => ({
  trpc: {
    history: { list: { query: () => Promise.resolve([]) } },
    github: { fileContributors: { query: () => Promise.resolve([]) } },
  },
}))

const PATH = 'notes/Plan.md'
const start = vi.fn<(args: { path: string }) => Promise<AskResult>>()
const cleanup = vi.fn<(args: { remote: string; id: string }) => Promise<AskResult>>()
let store: ReturnType<typeof createStore>

beforeEach(() => {
  vi.mocked(agentCap.stop).mockClear()
  store = createStore()
  start.mockReset().mockResolvedValue({ ok: true })
  cleanup.mockReset().mockResolvedValue({ ok: true })
  store.set(activeRemoteAtom, 'syv/vault')
  store.set(vaultSettingsAtom, {
    remote: 'syv/vault',
    settings: { ...VAULT_SETTING_DEFAULTS, agentProvider: 'codex', warnings: [] },
  })
  store.set(installedPluginsAtom, [
    {
      info: { id: 'document-agent', label: 'Agent', default: true },
      documentSession: {
        available: atom((get) =>
          ['claude', 'codex', 'pi'].includes(get(vaultSettingsAtom)?.settings.agentProvider ?? ''),
        ),
        start: atom(null, (_get, _set, args: { path: string }) => start(args)),
        cleanup: atom(null, (_get, _set, args: { remote: string; id: string }) => cleanup(args)),
      },
    },
  ])
})

function header({ path = PATH, visible = true, locked = false } = {}) {
  store.set(openTabAtom, { kind: 'doc', path })
  return (
    <Provider store={store}>
      <DocumentHeader
        editor={null}
        path={path}
        title="Plan"
        saveState="saved"
        locked={locked}
        visible={visible}
        markdown={() => '# Plan\n'}
        fullWidth={false}
        smallText={false}
        onFullWidthChange={() => undefined}
        onSmallTextChange={() => undefined}
        onCreateVaultApp={null}
      />
    </Provider>
  )
}

function deferredResult() {
  let resolve!: (result: AskResult) => void
  const promise = new Promise<AskResult>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function WorkspaceAgents() {
  const workspace = useAtomValue(shellWorkspaceAtom)
  const entry = activeEntry(workspace)
  const pane = entry ? entryViews(entry).map((key) => parseTabKey(key)) : []
  const active = parseTabKey(focusedTab(workspace) ?? '')
  const sessionTab = pane.find((tab) => tab?.kind === 'session')
  const selection =
    sessionTab?.kind === 'session'
      ? { owner: sessionTab.owner, id: sessionTab.id }
      : active?.kind === 'session'
        ? { owner: active.owner, id: active.id }
        : null
  return <AgentsView selection={selection} />
}

test.each(['claude', 'codex', 'pi'])(
  'starting a %s document session selects its canonical session terminal in the workspace',
  async (provider) => {
    store.set(vaultSettingsAtom, {
      remote: 'syv/vault',
      settings: { ...VAULT_SETTING_DEFAULTS, agentProvider: provider, warnings: [] },
    })
    store.set(providersAtom, {
      kind: 'ready',
      providers: [
        {
          id: provider,
          label: provider,
          installed: true,
          documentContext: true,
          background: true,
          jobs: true,
          resumePicker: true,
        },
      ],
    })
    store.set(installedPluginsAtom, [
      {
        info: { id: 'agent', label: 'Agent', builtIn: true, default: true },
        documentSession: {
          available: agentRenderer.documentSession!.available,
          start: startDocumentSessionAtom,
          cleanup: agentRenderer.documentSession!.cleanup,
        },
      },
    ])
    render(
      <>
        {header()}
        <Provider store={store}>
          <WorkspaceAgents />
        </Provider>
      </>,
    )
    await userEvent.click(screen.getByRole('button', { name: 'Start document session' }))
    act(() =>
      agentRenderer.events!.sessions!(
        {
          remote: 'syv/vault',
          payload: [{ id: 'p123456789abc', provider, name: 'Plan', state: 'idle' }],
        },
        store,
      ),
    )
    const terminal = await screen.findByTestId('session-terminal')
    expect(terminal).toHaveAttribute('data-session-id', 'p123456789abc')
    expect(terminal).toHaveAttribute('data-terminal-id', 'document-terminal')
    expect(screen.queryByText(/start a session/i)).not.toBeInTheDocument()
    const paired = activeEntry(store.get(shellWorkspaceAtom))
    expect(paired && entryViews(paired)[0]).toBe(PATH)
    const action = screen.getByRole('button', { name: 'Close document agent' })
    expect(action).toHaveAttribute('aria-pressed', 'true')
    await userEvent.click(action)
    expect(screen.queryByTestId('session-terminal')).not.toBeInTheDocument()
    expect(activeEntry(store.get(shellWorkspaceAtom))).toBe(PATH)
    expect(agentCap.stop).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Start document session' })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
    act(() =>
      store.set(openTabAtom, { kind: 'session', owner: 'agent', id: 'session:p123456789abc' }),
    )
    expect(await screen.findByTestId('session-terminal')).toHaveAttribute(
      'data-session-id',
      'p123456789abc',
    )
  },
)

test('the compact accessible action starts the clicked document once and guards pending clicks', async () => {
  const pending = deferredResult()
  start.mockReturnValueOnce(pending.promise)
  render(header({ path: 'notes/Clicked.md' }))
  const action = screen.getByRole('button', { name: 'Start document session' })
  await act(async () => {
    fireEvent.click(action)
    fireEvent.click(action)
  })
  expect(start).toHaveBeenCalledExactlyOnceWith({ path: 'notes/Clicked.md' })
  expect(action).toHaveAttribute('aria-busy', 'true')
  expect(action).toHaveAttribute('aria-disabled', 'true')
  fireEvent.click(action)
  expect(start).toHaveBeenCalledOnce()
  await act(async () => pending.resolve({ ok: true }))
  expect(action).toHaveAttribute('aria-busy', 'false')
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

test('an ordinary start failure appears below the header and Retry starts the same path', async () => {
  start.mockResolvedValueOnce({ ok: false, message: 'The terminal could not open.' })
  render(header())
  await userEvent.click(screen.getByRole('button', { name: 'Start document session' }))
  const alert = await screen.findByRole('alert')
  expect(alert).toHaveTextContent('The terminal could not open.')
  expect(alert.closest('header')).toBeNull()
  await userEvent.click(within(alert).getByRole('button', { name: 'Retry' }))
  await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
  expect(start).toHaveBeenCalledTimes(2)
  expect(start).toHaveBeenLastCalledWith({ path: PATH })
})

test('unconfirmed cleanup stays explicit and neither Retry nor the action starts another session', async () => {
  start.mockResolvedValueOnce({
    ok: false,
    message: 'The session may still be running.',
    cleanupUnconfirmed: true,
  })
  const view = render(header())
  const action = screen.getByRole('button', { name: 'Start document session' })
  await userEvent.click(action)
  expect(await screen.findByRole('alert')).toHaveTextContent(/cleanup is unconfirmed/i)
  expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()
  expect(action).toHaveAttribute('aria-disabled', 'true')
  await userEvent.click(action)
  view.rerender(header({ visible: false }))
  view.rerender(header())
  expect(screen.getByRole('alert')).toHaveTextContent(/cleanup is unconfirmed/i)
  await userEvent.click(screen.getByRole('button', { name: 'Start document session' }))
  expect(start).toHaveBeenCalledOnce()
})

test('a late unconfirmed cleanup survives navigation and remounts with its session id', async () => {
  const pending = deferredResult()
  start.mockReturnValueOnce(pending.promise)
  const view = render(header())
  fireEvent.click(screen.getByRole('button', { name: 'Start document session' }))
  await waitFor(() => expect(start).toHaveBeenCalledOnce())
  view.rerender(header({ visible: false }))
  await act(async () =>
    pending.resolve({
      ok: false,
      message: 'The session may still be running.',
      cleanupUnconfirmed: true,
      sessionId: 'native-session-42',
    }),
  )
  view.rerender(header())
  expect(await screen.findByRole('alert')).toHaveTextContent(/cleanup is unconfirmed/i)
  expect(screen.getByRole('alert')).toHaveTextContent('native-session-42')
  const action = screen.getByRole('button', { name: 'Start document session' })
  expect(action).toHaveAttribute('aria-disabled', 'true')
  fireEvent.click(action)
  expect(start).toHaveBeenCalledOnce()
})

test('cleanup retry failures keep launch blocked; successful explicit retry clears it', async () => {
  start.mockResolvedValueOnce({
    ok: false,
    message: 'Could not confirm cleanup.',
    cleanupUnconfirmed: true,
    sessionId: 'native-session-77',
  })
  render(header())
  await userEvent.click(screen.getByRole('button', { name: 'Start document session' }))
  cleanup.mockRejectedValueOnce(new Error('IPC unavailable'))
  await userEvent.click(await screen.findByRole('button', { name: 'Retry cleanup' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('IPC unavailable')
  expect(screen.getByRole('button', { name: 'Start document session' })).toHaveAttribute(
    'aria-disabled',
    'true',
  )
  cleanup.mockResolvedValueOnce({ ok: true })
  await userEvent.click(screen.getByRole('button', { name: 'Retry cleanup' }))
  await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
  expect(start).toHaveBeenCalledOnce()
  expect(cleanup).toHaveBeenLastCalledWith({ remote: 'syv/vault', id: 'native-session-77' })
  expect(screen.getByRole('button', { name: 'Start document session' })).toHaveAttribute(
    'aria-disabled',
    'false',
  )
})

test('cleanup retry keeps its origin vault when the active vault changes', async () => {
  start.mockResolvedValueOnce({
    ok: false,
    message: 'Could not confirm cleanup.',
    cleanupUnconfirmed: true,
    sessionId: 'native-session-origin',
  })
  render(header())
  await userEvent.click(screen.getByRole('button', { name: 'Start document session' }))
  const pending = deferredResult()
  cleanup.mockReturnValueOnce(pending.promise)
  await userEvent.click(await screen.findByRole('button', { name: 'Retry cleanup' }))
  act(() => store.set(activeRemoteAtom, 'other/vault'))
  await act(async () => pending.resolve({ ok: false, message: 'Still running.' }))
  expect(cleanup).toHaveBeenCalledExactlyOnceWith({
    remote: 'syv/vault',
    id: 'native-session-origin',
  })
  act(() => store.set(activeRemoteAtom, 'syv/vault'))
  expect(store.get(documentSessionCleanupAtom)(PATH)).toMatchObject({
    cleanupUnconfirmed: true,
    sessionId: 'native-session-origin',
  })
  expect(start).toHaveBeenCalledOnce()
})

test('an unsupported custom default explains availability on keyboard focus and never switches providers', async () => {
  store.set(vaultSettingsAtom, {
    remote: 'syv/vault',
    settings: { ...VAULT_SETTING_DEFAULTS, agentProvider: 'custom', warnings: [] },
  })
  render(header())
  const action = screen.getByRole('button', { name: 'Start document session' })
  expect(action).toHaveAttribute('aria-disabled', 'true')
  act(() => action.focus())
  expect(action).toHaveFocus()
  expect(await screen.findByRole('tooltip')).toHaveTextContent(/default agent.*not support/i)
  await userEvent.keyboard('{Enter}')
  fireEvent.click(action)
  expect(start).not.toHaveBeenCalled()
  expect(store.get(vaultSettingsAtom)?.settings.agentProvider).toBe('custom')
})

test('locked and hidden documents cannot start a session', () => {
  const view = render(header({ locked: true }))
  const action = screen.getByRole('button', { name: 'Start document session' })
  expect(action).toHaveAttribute('aria-disabled', 'true')
  fireEvent.click(action)
  view.rerender(header({ visible: false }))
  expect(screen.queryByRole('button', { name: 'Start document session' })).not.toBeInTheDocument()
  expect(start).not.toHaveBeenCalled()
})

test.each(['path', 'visibility'] as const)(
  'a late failure after a %s change cannot paint the next document view',
  async (change) => {
    const pending = deferredResult()
    start.mockReturnValueOnce(pending.promise)
    const view = render(header())
    fireEvent.click(screen.getByRole('button', { name: 'Start document session' }))
    if (change === 'path') {
      view.rerender(header({ path: 'notes/Other.md' }))
    } else {
      view.rerender(header({ visible: false }))
      view.rerender(header())
    }
    await act(async () => pending.resolve({ ok: false, message: 'A stale failure.' }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Start document session' })).toHaveAttribute(
      'aria-busy',
      'false',
    )
  },
)

test('dismissing an agent preserves other split members and works while the document is locked', async () => {
  render(header({ locked: true }))
  act(() => {
    store.set(
      openTabAtom,
      { kind: 'session', owner: 'agent', id: 'session:existing' },
      { beside: true },
    )
    store.set(openTabAtom, { kind: 'doc', path: 'notes/Other.md' }, { beside: true })
  })
  await userEvent.click(screen.getByRole('button', { name: 'Close document agent' }))
  const entry = activeEntry(store.get(shellWorkspaceAtom))
  expect(entry && entryViews(entry)).toEqual([PATH, 'notes/Other.md'])
  expect(screen.getByRole('button', { name: 'Start document session' })).toHaveAttribute(
    'aria-disabled',
    'true',
  )
  expect(start).not.toHaveBeenCalled()
  expect(agentCap.stop).not.toHaveBeenCalled()
})

test('the second document closes only its own adjacent agent after combining two pairs', async () => {
  const secondPath = 'notes/Second.md'
  const firstSession = { kind: 'session', owner: 'agent', id: 'session:first' } as const
  const secondSession = { kind: 'session', owner: 'agent', id: 'session:second' } as const
  render(header({ path: secondPath }))
  act(() => {
    store.set(openTabAtom, { kind: 'doc', path: PATH })
    store.set(openDocumentSessionAtom, store.get(captureDocumentSessionAtom)(PATH)!, firstSession)
    const firstPair = activeEntry(store.get(shellWorkspaceAtom))!
    store.set(openTabAtom, { kind: 'doc', path: secondPath })
    store.set(
      openDocumentSessionAtom,
      store.get(captureDocumentSessionAtom)(secondPath)!,
      secondSession,
    )
    const secondPair = activeEntry(store.get(shellWorkspaceAtom))!
    store.set(shellWorkspaceAtom, (workspace) =>
      combineOnStrip(workspace, entryId(secondPair), entryId(firstPair)),
    )
  })
  await userEvent.click(screen.getByRole('button', { name: 'Close document agent' }))
  const remaining = activeEntry(store.get(shellWorkspaceAtom))!
  expect(entryViews(remaining)).toEqual([PATH, tabKey(firstSession), secondPath])
  expect(agentCap.stop).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'Start document session' }))
  expect(start).toHaveBeenCalledExactlyOnceWith({ path: secondPath })
  expect(entryViews(activeEntry(store.get(shellWorkspaceAtom))!)).toEqual([
    PATH,
    tabKey(firstSession),
    secondPath,
  ])
})

test('a session in another entry does not turn the document action into a close control', () => {
  render(header())
  act(() => store.set(openTabAtom, { kind: 'session', owner: 'agent', id: 'session:other' }))
  expect(screen.queryByRole('button', { name: 'Close document agent' })).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Start document session' })).toHaveAttribute(
    'aria-pressed',
    'false',
  )
  expect(store.get(shellWorkspaceAtom).entries).toContain(
    tabKey({ kind: 'session', owner: 'agent', id: 'session:other' }),
  )
})
