import { Provider, createStore } from 'jotai'
import { act, useState } from 'react'
import { beforeEach, expect, test, vi } from 'vitest'
import {
  SETTINGS_LOCAL_FILE,
  VAULT_SETTING_DEFAULTS,
  emptyVaultSnapshot,
  type ResolvedVaultSettings,
} from '@holi/shared'

import { fireEvent, render, screen, waitFor, within } from '@/test/render'
import type { RendererPlugin } from '@/plugin-api/types'
import { installedPluginsAtom } from '@/state/plugins'
import { openSettingsSectionAtom } from '@/state/settings-section'
import { agentProviderSettingAtom, vaultSettingsAtom } from '@/state/settings'
import { vimCodeEditingAtom } from '@/state/preferences'
import { openTabAtom, shellWorkspaceAtom } from '@/state/shell-tabs'
import { closeTab as closeShellTab, entryIds, selectEntry } from '@/state/shell-workspace'
import { parseTabKey, SETTINGS_KEY, tabKey } from '@/state/tab-descriptor'
import { EditorPage } from '../pages/editor-page'
import { GeneralPage } from '../pages/general-page'
import { activeRemoteAtom, openedRemoteAtom, snapshotAtom, vaultsAtom } from '@/state/vaults'

const write = vi.fn(async (_input: unknown) => ({
  ok: true as const,
  warnings: [] as string[],
}))
const githubCollaborators = vi.hoisted(() => vi.fn())

const SETTINGS: ResolvedVaultSettings = {
  ...VAULT_SETTING_DEFAULTS,
  warnings: [],
}

const AGENTS = {
  agents: [
    {
      harness: {
        id: 'claude',
        label: 'Claude Code',
        integration: 'claude',
        command: { bin: 'claude', args: [] },
      },
      builtIn: true,
      edited: false,
      path: '/usr/local/bin/claude',
      unattended: null,
    },
    {
      harness: {
        id: 'codex',
        label: 'Codex',
        integration: 'codex',
        command: { bin: 'codex', args: [] },
      },
      builtIn: true,
      edited: false,
      path: '/usr/local/bin/codex',
      unattended: null,
    },
    {
      harness: { id: 'pi', label: 'Pi', integration: 'pi', command: { bin: 'pi', args: [] } },
      builtIn: true,
      edited: false,
      path: '/usr/local/bin/pi',
      unattended: null,
    },
    {
      harness: {
        id: 'aider',
        label: 'Aider',
        command: { bin: 'aider', args: ['--no-auto-commits'] },
      },
      builtIn: false,
      edited: false,
      path: '/usr/local/bin/aider',
      unattended: 'Aider runs only in a terminal you watch.',
    },
  ],
  file: '/data/agent-harnesses.json',
  ignored: 0,
  unreadable: null,
}

const capRun = vi.fn(async (input: { name: string }) =>
  input.name === 'agent.harnesses' ? AGENTS : { ok: true },
)

vi.mock('@/lib/trpc', () => {
  const answer = (name: string): unknown =>
    name === 'settings.read'
      ? SETTINGS
      : name === 'settings.pluginFailures'
        ? {}
        : name === 'github.collaborators'
          ? { visibility: 'private', collaborators: [] }
          : name === 'github.repoSize'
            ? { sizeKb: 7 * 1024 * 1024 }
            : null
  const procedure = (name: string) => ({
    query: async () => (name === 'github.collaborators' ? githubCollaborators() : answer(name)),
    mutate:
      name === 'settings.write' ? write : name === 'cap.run' ? capRun : async () => ({ ok: true }),
    subscribe: () => ({ unsubscribe() {} }),
  })
  const router = (routerName: string) =>
    new Proxy(
      {},
      {
        get: (_t, key) => (typeof key === 'string' ? procedure(`${routerName}.${key}`) : undefined),
      },
    )
  const trpc = new Proxy(
    {},
    { get: (_t, key) => (typeof key === 'string' ? router(key) : undefined) },
  )
  return { trpc }
})

vi.mock('@/components/ui/resizable', () => ({
  ResizablePanelGroup: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  ResizablePanel: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  ResizableHandle: () => <div />,
}))

vi.mock('@/features/sidebar/app-sidebar', async () => {
  const { SettingsNavBody, SettingsNavHeader } = await import('@/features/settings/settings-nav')
  return {
    AppSidebar: ({
      collapsed,
      front,
      onLeaveSettings,
    }: {
      collapsed?: boolean
      front?: string
      onLeaveSettings?: () => void
    }) =>
      collapsed ? (
        <div>Rail</div>
      ) : front === 'settings' ? (
        <>
          <SettingsNavHeader onBack={onLeaveSettings ?? (() => {})} />
          <SettingsNavBody />
        </>
      ) : (
        <div>Documents</div>
      ),
  }
})

const { AppShell } = await import('@/features/shell/app-shell')

const CONNECTIONS: RendererPlugin = {
  info: { id: 'google', label: 'Google', default: true },
  settingsSections: [
    {
      id: 'connections',
      label: 'Connections',
      headings: [],
      files: [],
      within: 'connections',
      Component: ConnectionsSettings,
    },
    {
      id: 'plugin-draft',
      label: 'Plugin draft',
      headings: [],
      files: [],
      within: 'plugins',
      Component: ConnectionsSettings,
    },
  ],
}

const OPTIONAL_CONNECTION: RendererPlugin = {
  info: { id: 'optional', label: 'Optional', default: false },
  settingsSections: [
    {
      id: 'optional-connections',
      label: 'Optional Connections',
      headings: [],
      files: [],
      within: 'connections',
      Component: OptionalSettings,
    },
  ],
}

function OptionalSettings() {
  return <p>Optional settings mounted</p>
}

const AGENT_PLUGIN = {
  info: { id: 'stand-in', label: 'Stand-in', default: true },
  agent: { name: 'Claude' },
} as never

function ConnectionsSettings() {
  const [draft, setDraft] = useState('')
  return (
    <label>
      Connection draft
      <input value={draft} onChange={(event) => setDraft(event.target.value)} />
    </label>
  )
}

function mount({ agent = false, optional = false }: { agent?: boolean; optional?: boolean } = {}) {
  const store = createStore()
  store.set(activeRemoteAtom, 'mara/notes')
  store.set(openedRemoteAtom, 'mara/notes')
  store.set(vaultsAtom, [
    {
      remote: 'mara/notes',
      path: '/vaults/mara/notes',
      name: 'notes',
      lastOpenedAt: '2026-10-23T10:00:00.000Z',
    },
  ] as never)
  store.set(snapshotAtom, emptyVaultSnapshot())
  store.set(installedPluginsAtom, [
    CONNECTIONS,
    ...(optional ? [OPTIONAL_CONNECTION] : []),
    ...(agent ? [AGENT_PLUGIN] : []),
  ])
  store.set(vaultSettingsAtom, { remote: 'mara/notes', settings: SETTINGS })
  render(
    <Provider store={store}>
      <AppShell onAddVault={() => {}} />
    </Provider>,
  )
  return store
}

beforeEach(() => {
  write.mockClear()
  capRun.mockReset()
  capRun.mockImplementation(async (input: { name: string }) =>
    input.name === 'agent.harnesses' ? AGENTS : { ok: true },
  )
  githubCollaborators.mockResolvedValue({ visibility: 'private', collaborators: [] })
})

test('the machine-wide Vim switch works while vault settings load and never writes vault settings', async () => {
  localStorage.removeItem('holi:vimCodeEditing')
  const store = createStore()
  store.set(activeRemoteAtom, 'mara/notes')
  store.set(openedRemoteAtom, 'mara/notes')
  store.set(vaultSettingsAtom, null)
  render(
    <Provider store={store}>
      <EditorPage />
    </Provider>,
  )

  expect(screen.getByRole('status', { name: 'Reading the settings' })).toBeInTheDocument()
  const toggle = screen.getByRole('switch', { name: 'Vim mode' })
  expect(
    screen.getByText(
      'Use Vim editing in notes, code, plain-text files, mail bodies, recipients and subjects, ordinary Holi text fields, and plain browser text fields on this machine. In notes, code, plain-text and mail editors and Holi fields, f in normal mode labels available Holi controls. Terminals keep their own keys. On macOS, held keys repeat everywhere in Holi instead of showing accents, from the next launch.',
    ),
  ).toBeVisible()
  fireEvent.click(toggle)
  expect(store.get(vimCodeEditingAtom)).toBe(true)
  expect(localStorage.getItem('holi:vimCodeEditing')).toBe('true')
  expect(write).not.toHaveBeenCalled()
  expect(await screen.findByRole('switch', { name: 'Keep a daily note' })).toBeInTheDocument()
  expect(write).not.toHaveBeenCalled()
})

test('General exposes independent vault-tool switches that persist only their own setting', async () => {
  const store = createStore()
  store.set(activeRemoteAtom, 'mara/notes')
  store.set(openedRemoteAtom, 'mara/notes')
  store.set(vaultsAtom, [
    {
      remote: 'mara/notes',
      path: '/vaults/mara/notes',
      name: 'notes',
      lastOpenedAt: '2026-10-23T10:00:00.000Z',
    },
  ] as never)
  store.set(vaultSettingsAtom, { remote: 'mara/notes', settings: SETTINGS })
  render(
    <Provider store={store}>
      <GeneralPage />
    </Provider>,
  )

  for (const [label, key] of [
    ['Inbox', 'agentInbox'],
    ['History', 'agentHistory'],
    ['Memory', 'agentMemory'],
  ] as const) {
    fireEvent.click(screen.getByRole('switch', { name: label }))
    await waitFor(() =>
      expect(write).toHaveBeenLastCalledWith({
        remote: 'mara/notes',
        committedJson: JSON.stringify({ [key]: false }),
      }),
    )
  }
  expect(screen.getByRole('switch', { name: 'Inbox' })).toBeEnabled()
  expect(screen.getByRole('switch', { name: 'History' })).toBeEnabled()
  expect(screen.getByRole('switch', { name: 'Memory' })).toBeEnabled()
})

test('⌘, opens Settings as a tab, its nav in place of the files', async () => {
  mount()
  expect(screen.queryByRole('tab', { name: /Settings/ })).toBeNull()
  fireEvent.keyDown(window, { key: ',', metaKey: true })
  expect(await screen.findByRole('tab', { name: /Settings/ })).toBeTruthy()
  const nav = screen.getByRole('navigation', { name: 'Settings' })
  expect(within(nav).getByText('Vault')).toBeTruthy()
  expect(screen.getByRole('heading', { level: 1, name: 'General' })).toBeTruthy()
  expect(screen.queryByText('Documents')).toBeNull()
})

test('Ctrl+, opens it too', async () => {
  mount()
  fireEvent.keyDown(window, { key: ',', ctrlKey: true })
  expect(await screen.findByRole('tab', { name: /Settings/ })).toBeTruthy()
})

test('Pi can be the default agent without a warning in Settings', async () => {
  const store = mount()
  act(() => store.set(openSettingsSectionAtom, 'general'))
  await screen.findByRole('heading', { level: 1, name: 'General' })

  act(() =>
    store.set(vaultSettingsAtom, {
      remote: 'mara/notes',
      settings: { ...SETTINGS, agentProvider: 'pi' },
    }),
  )
  const agents = screen.getByRole('heading', { level: 2, name: 'Agents' }).closest('section')!
  const piRow = within(agents).getByText('Pi').closest('[data-slot="field"]') as HTMLElement
  expect(within(piRow).getByText('Default')).toBeVisible()
  expect(within(agents).queryByRole('alert')).toBeNull()
})

test('a default agent that cannot be read is no agent in the window, and the Agents card says so', async () => {
  const store = mount()
  act(() => store.set(openSettingsSectionAtom, 'general'))
  await screen.findByRole('heading', { level: 1, name: 'General' })
  const agents = screen.getByRole('heading', { level: 2, name: 'Agents' }).closest('section')!
  await within(agents).findByText('Pi')
  expect(within(agents).queryByRole('alert')).toBeNull()
  act(() =>
    store.set(vaultSettingsAtom, {
      remote: 'mara/notes',
      settings: {
        ...SETTINGS,
        defaultAgentFault: { file: SETTINGS_LOCAL_FILE, reason: 'unreadable' },
      },
    }),
  )
  expect(within(agents).getByRole('alert')).toBeVisible()
  expect(store.get(agentProviderSettingAtom)).toBeNull()
})

test("Open Connections lands on the plugin's own page", async () => {
  const store = mount()
  act(() => store.set(openSettingsSectionAtom, 'connections'))
  expect(await screen.findByRole('heading', { level: 1, name: 'Connections' })).toBeTruthy()
  expect(screen.getByLabelText('Connection draft')).toBeTruthy()
  const nav = screen.getByRole('navigation', { name: 'Settings' })
  expect(within(nav).getByRole('button', { name: 'Connections' })).toHaveAttribute(
    'aria-current',
    'page',
  )
})

test('settings controls write to the selected personal layer', async () => {
  const store = mount()
  act(() => store.set(openSettingsSectionAtom, 'editor'))
  const daily = await screen.findByRole('switch', {
    name: 'Keep a daily note',
  })
  fireEvent.click(daily)
  await waitFor(() => expect(write).toHaveBeenCalled())
  expect(write.mock.calls[0]![0]).toEqual({
    remote: 'mara/notes',
    localJson: JSON.stringify({ dailyNotes: false }),
  })

  write.mockClear()
  fireEvent.click(screen.getByRole('switch', { name: 'Space asks the agent' }))
  await waitFor(() => expect(write).toHaveBeenCalled())
  expect(write.mock.calls[0]![0]).toEqual({
    remote: 'mara/notes',
    localJson: JSON.stringify({ spaceAsksAgent: false }),
  })
})

test('closing the Settings tab gives the files back', async () => {
  mount()
  fireEvent.keyDown(window, { key: ',', metaKey: true })
  await screen.findByRole('tab', { name: /Settings/ })
  fireEvent.click(screen.getByRole('button', { name: 'Close Settings' }))
  await waitFor(() => expect(screen.queryByRole('navigation', { name: 'Settings' })).toBeNull())
  expect(screen.getByText('Documents')).toBeTruthy()
})

const FIRST = tabKey({ kind: 'doc', path: 'first.txt' })
const SECOND = tabKey({ kind: 'doc', path: 'second.txt' })
function openTwoTabs(store: ReturnType<typeof createStore>) {
  act(() => store.set(openTabAtom, { kind: 'doc', path: 'first.txt' }))
  act(() => store.set(openTabAtom, { kind: 'doc', path: 'second.txt' }))
}

async function clickBack() {
  await screen.findByRole('navigation', { name: 'Settings' })
  fireEvent.click(screen.getByRole('button', { name: 'Back' }))
}

test('Back from Settings as the only tab opens a New tab, Settings staying open', async () => {
  const store = mount()
  fireEvent.keyDown(window, { key: ',', metaKey: true })
  await clickBack()
  const ws = store.get(shellWorkspaceAtom)
  expect(parseTabKey(ws.active!)?.kind).toBe('new')
  expect(entryIds(ws)).toContain(SETTINGS_KEY)
})

test('Back after Settings opened as a plain tab (the Apps view) goes to the last tab used', async () => {
  const store = mount()
  openTwoTabs(store)
  act(() => store.set(openTabAtom, { kind: 'settings' }))
  await clickBack()
  expect(store.get(shellWorkspaceAtom).active).toBe(SECOND)
})

test('Back goes to the most recently used tab, not the one Settings first came from', async () => {
  const store = mount()
  openTwoTabs(store)
  fireEvent.keyDown(window, { key: ',', metaKey: true })
  await screen.findByRole('navigation', { name: 'Settings' })
  act(() => store.set(shellWorkspaceAtom, (ws) => selectEntry(ws, FIRST)))
  act(() => store.set(shellWorkspaceAtom, (ws) => selectEntry(ws, SETTINGS_KEY)))
  await clickBack()
  expect(store.get(shellWorkspaceAtom).active).toBe(FIRST)
})

test('every page in the nav opens to its own heading', async () => {
  mount()
  fireEvent.keyDown(window, { key: ',', metaKey: true })
  const nav = await screen.findByRole('navigation', { name: 'Settings' })
  const rows = within(nav)
    .getAllByRole('button')
    .filter((row) => row.textContent !== 'Back')
  expect(rows.map((row) => row.textContent)).toEqual([
    'General',
    'Members',
    'Editor',
    'Commits',
    'Plugins',
    'Appearance',
    'Updates',
    'Connections',
    'GitHub',
  ])
  for (const row of rows) {
    fireEvent.click(row)
    expect(await screen.findByRole('heading', { level: 1, name: row.textContent! })).toBeTruthy()
  }
})

test('General says what the repo weighs on GitHub, against what GitHub recommends', async () => {
  mount()
  fireEvent.keyDown(window, { key: ',', metaKey: true })
  expect(await screen.findByText('7.0 GB')).toBeTruthy()
  expect(screen.getByText('70%')).toBeTruthy()
  expect(
    screen.getByRole('progressbar', {
      name: "Share of GitHub's recommended size",
    }),
  ).toBeTruthy()
})

test('Codex describes the risk of unattended jobs without a separate switch', async () => {
  mount()
  fireEvent.keyDown(window, { key: ',', metaKey: true })
  const agents = (await screen.findByRole('heading', { level: 2, name: 'Agents' })).closest(
    'section',
  )!
  const codex = (await within(agents).findByText('Codex')).closest(
    '[data-slot="field"]',
  ) as HTMLElement
  expect(within(codex).getByText(/Ask AI, Holis and automations/)).toHaveTextContent(
    'read any file on this computer and write what they read into synced vault folders',
  )
  expect(within(agents).queryByRole('switch', { name: /Codex/ })).toBeNull()
})

test("an agent's Edit opens on that agent, every time, and saves it", async () => {
  mount()
  fireEvent.keyDown(window, { key: ',', metaKey: true })
  const editOf = async (label: string): Promise<HTMLElement> => {
    const more = await screen.findByRole('button', { name: `More for ${label}` })
    fireEvent.keyDown(more, { key: 'Enter' })
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Edit' }))
    return screen.findByRole('dialog', { name: `Edit ${label}` })
  }

  const claude = await editOf('Claude Code')
  expect(within(claude).getByLabelText('Program')).toHaveValue('claude')

  expect(within(claude).queryByLabelText('Arguments')).toBeNull()
  expect(within(claude).queryByLabelText('Environment')).toBeNull()
  fireEvent.click(within(claude).getByRole('button', { name: 'Cancel' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

  const aider = await editOf('Aider')
  expect(within(aider).getByLabelText('Program')).toHaveValue('aider')
  expect(within(aider).getByLabelText('Arguments')).toHaveValue('--no-auto-commits')
  fireEvent.click(within(aider).getByRole('button', { name: 'Save' }))
  await waitFor(() =>
    expect(capRun.mock.calls.some(([c]) => c.name === 'agent.harnessSave')).toBe(true),
  )
  const saved = capRun.mock.calls.find(([c]) => c.name === 'agent.harnessSave')![0] as unknown as {
    paramsJson: string
  }
  expect(JSON.parse(saved.paramsJson)).toMatchObject({ harness: { id: 'aider' }, create: false })
})

test('an agent Edit draft survives hiding Settings and reopening the same target', async () => {
  const store = mount()
  act(() => store.set(openSettingsSectionAtom, 'general'))
  const openEdit = async () => {
    const more = await screen.findByRole('button', { name: 'More for Aider' })
    fireEvent.keyDown(more, { key: 'Enter' })
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Edit' }))
    return screen.findByRole('dialog', { name: 'Edit Aider' })
  }
  const dialog = await openEdit()
  fireEvent.change(within(dialog).getByLabelText('Program'), { target: { value: 'draft-agent' } })

  act(() => store.set(openTabAtom, { kind: 'app', id: 'mail' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  act(() => store.set(openTabAtom, { kind: 'settings' }))
  const reopened = await openEdit()
  expect(within(reopened).getByLabelText('Program')).toHaveValue('draft-agent')

  fireEvent.click(within(reopened).getByRole('button', { name: 'Cancel' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  const resetAider = await openEdit()
  expect(within(resetAider).getByLabelText('Program')).toHaveValue('aider')
  fireEvent.click(within(resetAider).getByRole('button', { name: 'Cancel' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

  const claudeMore = await screen.findByRole('button', { name: 'More for Claude Code' })
  fireEvent.keyDown(claudeMore, { key: 'Enter' })
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Edit' }))
  const claude = await screen.findByRole('dialog', { name: 'Edit Claude Code' })
  expect(within(claude).getByLabelText('Program')).toHaveValue('claude')
})

test('an Add agent draft survives hiding Settings and reopening Add', async () => {
  const store = mount()
  act(() => store.set(openSettingsSectionAtom, 'general'))
  fireEvent.click(await screen.findByRole('button', { name: 'Add agent' }))
  const dialog = await screen.findByRole('dialog', { name: 'Add an agent' })
  fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Draft agent' } })
  fireEvent.change(within(dialog).getByLabelText('Program'), { target: { value: 'draft-bin' } })

  act(() => store.set(openTabAtom, { kind: 'app', id: 'mail' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  act(() => store.set(openTabAtom, { kind: 'settings' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Add agent' }))
  const reopened = await screen.findByRole('dialog', { name: 'Add an agent' })
  expect(within(reopened).getByLabelText('Name')).toHaveValue('Draft agent')
  expect(within(reopened).getByLabelText('Program')).toHaveValue('draft-bin')
})

test('Connections groups installed provider settings separately from Plugins', async () => {
  const store = mount()
  act(() => store.set(openSettingsSectionAtom, 'connections'))

  expect(await screen.findByRole('heading', { name: 'Connections' })).toBeTruthy()
  expect(screen.getByRole('heading', { name: 'Google' })).toBeTruthy()
  expect(screen.getByLabelText('Connection draft')).toBeTruthy()
  expect(screen.queryByRole('heading', { name: 'Plugin draft' })).toBeNull()
  expect(screen.getByRole('button', { name: 'Connections' })).toHaveAttribute(
    'aria-current',
    'page',
  )
})

test('local plugin overrides keep providers off in Connections without disabling the vault setting', async () => {
  const store = mount()
  act(() =>
    store.set(vaultSettingsAtom, {
      remote: 'mara/notes',
      settings: {
        ...SETTINGS,
        plugins: { vault: { google: true }, localOff: ['google'] },
      },
    }),
  )
  act(() => store.set(openSettingsSectionAtom, 'connections'))

  expect(await screen.findByRole('heading', { name: 'Google' })).toBeVisible()
  expect(screen.getByText('Off')).toBeVisible()
  expect(screen.queryByLabelText('Connection draft')).toBeNull()
})

test('disabled installed providers stay visible without mounting their settings', async () => {
  const store = mount({ optional: true })
  act(() => store.set(openSettingsSectionAtom, 'connections'))

  fireEvent.mouseDown(await screen.findByRole('tab', { name: /Optional/ }), { button: 0 })
  expect(await screen.findByRole('heading', { name: 'Optional' })).toBeVisible()
  expect(screen.getByText('Off')).toBeVisible()
  expect(screen.getByRole('button', { name: 'Manage plugins' })).toBeEnabled()
  expect(screen.queryByText('Optional settings mounted')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Manage plugins' }))
  expect(await screen.findByRole('heading', { level: 1, name: 'Plugins' })).toBeVisible()
})

test('the current settings page keeps its draft across tab switches', async () => {
  const store = mount()
  act(() => store.set(openSettingsSectionAtom, 'connections'))
  const draft = await screen.findByLabelText('Connection draft')
  fireEvent.change(draft, { target: { value: 'unfinished connection' } })

  act(() => store.set(openTabAtom, { kind: 'app', id: 'mail' }))
  expect(screen.getByLabelText('Connection draft').closest('[inert]')).not.toBeNull()
  act(() => store.set(openTabAtom, { kind: 'settings' }))
  const returnedDraft = await screen.findByLabelText('Connection draft')
  expect(returnedDraft).toHaveValue('unfinished connection')
  expect(returnedDraft).toBe(draft)
})

test('unrelated vault settings refresh keeps a plugin settings draft and its input mounted', async () => {
  const store = mount()
  act(() => store.set(openSettingsSectionAtom, 'connections'))
  const input = await screen.findByLabelText('Connection draft')
  fireEvent.change(input, { target: { value: 'unfinished connection' } })

  act(() => store.set(openTabAtom, { kind: 'app', id: 'mail' }))
  act(() =>
    store.set(vaultSettingsAtom, {
      remote: 'mara/notes',
      settings: { ...SETTINGS, colorScheme: 'dark', dailyNotes: !SETTINGS.dailyNotes },
    }),
  )
  act(() => store.set(openTabAtom, { kind: 'settings' }))

  const returned = await screen.findByLabelText('Connection draft')
  expect(returned).toBe(input)
  expect(returned).toHaveValue('unfinished connection')
})

test('nested plugin settings drafts survive an unrelated Settings refresh', async () => {
  const store = mount()
  act(() => store.set(openSettingsSectionAtom, 'plugins'))
  const input = await screen.findByLabelText('Connection draft')
  fireEvent.change(input, { target: { value: 'nested plugin draft' } })
  act(() =>
    store.set(vaultSettingsAtom, {
      remote: 'mara/notes',
      settings: { ...SETTINGS, colorScheme: 'dark', dailyNotes: !SETTINGS.dailyNotes },
    }),
  )
  const returned = await screen.findByLabelText('Connection draft')
  expect(returned).toBe(input)
  expect(returned).toHaveValue('nested plugin draft')
})

test('changing settings pages and closing Settings reset page-local drafts', async () => {
  const store = mount()
  act(() => store.set(openSettingsSectionAtom, 'connections'))
  fireEvent.change(await screen.findByLabelText('Connection draft'), {
    target: { value: 'unfinished connection' },
  })

  act(() => store.set(openSettingsSectionAtom, 'editor'))
  expect(await screen.findByRole('heading', { level: 1, name: 'Editor' })).toBeTruthy()
  act(() => store.set(openSettingsSectionAtom, 'connections'))
  expect(await screen.findByLabelText('Connection draft')).toHaveValue('')
  fireEvent.change(screen.getByLabelText('Connection draft'), {
    target: { value: 'discard on close' },
  })

  act(() => store.set(shellWorkspaceAtom, (workspace) => closeShellTab(workspace, SETTINGS_KEY)))
  fireEvent.keyDown(window, { key: ',', metaKey: true })
  expect(await screen.findByLabelText('Connection draft')).toHaveValue('')
})

test('the file-size picker closes when Settings is hidden and stays closed on return', async () => {
  const store = mount()
  act(() => store.set(openSettingsSectionAtom, 'commits'))
  const picker = await screen.findByRole('combobox', { name: 'Largest file to commit' })
  fireEvent.click(picker)
  expect(await screen.findByRole('option', { name: '100 MB' })).toBeTruthy()

  act(() => store.set(openTabAtom, { kind: 'app', id: 'mail' }))
  await waitFor(() => expect(screen.queryByRole('option', { name: '100 MB' })).toBeNull())
  act(() => store.set(openTabAtom, { kind: 'settings' }))
  expect(screen.queryByRole('option', { name: '100 MB' })).toBeNull()
})

test('a late agent test response cannot reopen its dialog after Settings is hidden', async () => {
  const store = mount()
  let resolveTest!: () => void
  capRun.mockImplementation(async (input: { name: string }) => {
    if (input.name === 'agent.harnessTest') {
      return new Promise((resolve) => {
        resolveTest = () => resolve({ ok: true, output: 'finished' } as never)
      })
    }
    return input.name === 'agent.harnesses' ? AGENTS : { ok: true }
  })
  act(() => store.set(openSettingsSectionAtom, 'general'))
  fireEvent.click(
    await screen.findAllByRole('button', { name: 'Test' }).then((buttons) => buttons[0]!),
  )
  expect(await screen.findByRole('dialog', { name: 'Test Claude Code' })).toBeTruthy()

  act(() => store.set(openTabAtom, { kind: 'app', id: 'mail' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  act(() => store.set(openTabAtom, { kind: 'settings' }))
  await act(async () => resolveTest())
  expect(screen.queryByRole('dialog')).toBeNull()
})

test('agent rows remain mounted while their list refreshes after returning to Settings', async () => {
  let refresh!: (value: typeof AGENTS) => void
  let reads = 0
  capRun.mockImplementation(async (input: { name: string }) => {
    if (input.name !== 'agent.harnesses') return { ok: true }
    reads++
    return reads === 1
      ? AGENTS
      : new Promise((resolve) => {
          refresh = resolve
        })
  })
  const store = mount()
  act(() => store.set(openSettingsSectionAtom, 'general'))
  expect(await screen.findByText('Claude Code')).toBeTruthy()
  act(() => store.set(openTabAtom, { kind: 'app', id: 'mail' }))
  act(() => store.set(openTabAtom, { kind: 'settings' }))
  expect(screen.getAllByText('Claude Code').length).toBeGreaterThan(0)
  expect(screen.queryByRole('status', { name: 'Reading the agents' })).toBeNull()
  await act(async () => refresh(AGENTS))
})

test('member rows remain mounted while GitHub refreshes after returning to Settings', async () => {
  const collaborator = {
    accountId: 7,
    login: 'reader',
    avatarUrl: '',
    permission: 'read',
  }
  let refresh!: (value: unknown) => void
  let reads = 0
  githubCollaborators.mockImplementation(() => {
    reads++
    return reads === 1
      ? { visibility: 'private', collaborators: [collaborator] }
      : new Promise((resolve) => {
          refresh = resolve
        })
  })
  const store = mount()
  act(() => store.set(openSettingsSectionAtom, 'members'))
  expect(await screen.findByText('reader')).toBeTruthy()
  act(() => store.set(openTabAtom, { kind: 'app', id: 'mail' }))
  act(() => store.set(openTabAtom, { kind: 'settings' }))
  expect(screen.getByText('reader')).toBeTruthy()
  expect(screen.queryByRole('status', { name: 'Reading the members' })).toBeNull()
  await act(async () => refresh({ visibility: 'private', collaborators: [collaborator] }))
})

test('a settings dialog closes when its tab is hidden and stays closed on return', async () => {
  const store = mount()
  act(() => store.set(openSettingsSectionAtom, 'account'))
  fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }))
  expect(await screen.findByRole('alertdialog')).toBeTruthy()

  act(() => store.set(openTabAtom, { kind: 'app', id: 'mail' }))
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  act(() => store.set(openTabAtom, { kind: 'settings' }))
  expect(screen.queryByRole('alertdialog')).toBeNull()
})

test('a settings menu closes and releases focus when its tab is hidden', async () => {
  const store = mount({ agent: true })
  act(() => store.set(openSettingsSectionAtom, 'general'))
  fireEvent.keyDown(await screen.findByRole('button', { name: 'More for Aider' }), {
    key: 'Enter',
  })
  expect(await screen.findByRole('menuitem', { name: 'Edit' })).toBeTruthy()

  act(() => store.set(openTabAtom, { kind: 'app', id: 'mail' }))
  await waitFor(() => expect(screen.queryByRole('menuitem', { name: 'Edit' })).toBeNull())
  act(() => store.set(openTabAtom, { kind: 'settings' }))
  expect(screen.queryByRole('menuitem', { name: 'Edit' })).toBeNull()
})

test('leaving a vault disposes its plugin settings draft', async () => {
  const store = mount()
  act(() => store.set(openSettingsSectionAtom, 'connections'))
  fireEvent.change(await screen.findByLabelText('Connection draft'), {
    target: { value: 'vault-only draft' },
  })
  act(() => store.set(activeRemoteAtom, null))
  expect(screen.queryByLabelText('Connection draft')).toBeNull()
  act(() => {
    store.set(activeRemoteAtom, 'mara/notes')
    store.set(openedRemoteAtom, 'mara/notes')
  })
  act(() => store.set(openSettingsSectionAtom, 'connections'))
  expect(await screen.findByLabelText('Connection draft')).toHaveValue('')
})

test('disabling a plugin keeps Connections open and reports it off', async () => {
  const store = mount()
  act(() => store.set(openSettingsSectionAtom, 'connections'))
  expect(await screen.findByLabelText('Connection draft')).toBeTruthy()
  act(() =>
    store.set(vaultSettingsAtom, {
      remote: 'mara/notes',
      settings: {
        ...SETTINGS,
        plugins: {
          ...SETTINGS.plugins,
          vault: { ...SETTINGS.plugins.vault, google: false },
        },
      },
    }),
  )
  expect(await screen.findByRole('heading', { level: 1, name: 'Connections' })).toBeTruthy()
  expect(screen.queryByLabelText('Connection draft')).toBeNull()
  expect(screen.getByText('Off')).toBeVisible()
})
