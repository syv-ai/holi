/**
 * The agent dock: the open sessions as bubbles over every tab. One press
 * shows a session's small chat, two open it as a tab; + describes a new task;
 * a finished one is archived from its chat or its name; ⋯ holds the rest; and
 * a bubble dragged into a group stays there.
 */
import { act, render, screen, waitFor, within } from '@/test/render'
import userEvent from '@testing-library/user-event'
import { Provider, createStore } from 'jotai'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { activeRemoteAtom, appModeAtom } from '@/plugin-api'
import { SidebarProvider } from '@/components/ui/sidebar'
import { AgentDock } from '../renderer/dock/agent-dock'
import { subline } from '../renderer/dock/rows'
import { dockChatAtom, dockGroupsAtom, dockPanelAtom, showDockAtom } from '../renderer/dock/state'
import { agentsViewAtom } from '../renderer/state/agents-view'
import { sessionsOpenAtom, type SessionRow } from '../renderer/state/session-list'
import { agentSessionsAtom, type AgentSession } from '../renderer/state/sessions'

const agentCap = vi.hoisted(() => ({
  stop: vi.fn(async () => ({ ok: true })),
  open: vi.fn(async () => ({ ok: true, terminalId: 't1' })),
  detach: vi.fn(async () => ({ ok: true })),
  start: vi.fn(async () => ({ ok: true, sessionId: 'job-new', terminalId: 't-new' })),
  message: vi.fn(async () => ({ ok: true })),
  exchange: vi.fn(async () => ({
    prompt: 'Tidy the notes',
    reply: 'Done. I merged `a.md` into `b.md`.',
    activity: null,
  })),
}))
vi.mock('../renderer/agent-cap', () => ({ agentCap }))
// A session's terminal is an xterm, which jsdom cannot draw.
vi.mock('../renderer/agents/agents-view', async (orig) => ({
  ...(await orig<typeof import('../renderer/agents/agents-view')>()),
  SessionView: ({ id }: { id: string }) => <div data-testid="terminal">{id}</div>,
}))

const NOW = Date.UTC(2026, 10, 5, 12)

function session(over: Partial<AgentSession> & { id: string }): AgentSession {
  return { provider: 'claude', name: over.id, state: 'idle', startedAt: NOW - 60_000, ...over }
}

function setup(sessions: AgentSession[]) {
  const store = createStore()
  store.set(activeRemoteAtom, 'git@example.com:me/vault.git')
  store.set(sessionsOpenAtom, { since: 0, opened: {}, closed: {} })
  store.set(agentSessionsAtom, sessions)
  render(
    <Provider store={store}>
      <SidebarProvider>
        <AgentDock />
      </SidebarProvider>
    </Provider>,
  )
  return store
}

const bubble = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name},`) })
const stack = (id: string) => document.querySelector(`[data-slot="stack"][data-stack="${id}"]`)!

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
})

test('the open sessions are bubbles in the corner, with + and ⋯ beside them', () => {
  setup([
    session({ id: 'a', name: 'Tidy the notes' }),
    session({ id: 'b', name: 'Fix the build', state: 'needs-you', waitingFor: 'permission' }),
  ])
  const dock = screen.getByRole('region', { name: 'Agents' })
  expect(stack('home').querySelectorAll('[data-slot="bubble"]')).toHaveLength(2)
  expect(bubble('Fix the build')).toHaveAccessibleName(/Needs you: permission/)
  expect(dock.querySelector('[data-mood="alert"]')).not.toBeNull()
  expect(screen.getByRole('button', { name: 'New task' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: /^More: inbox, history, memory/ })).toBeInTheDocument()
})

test('one press shows its small chat, what was asked and what it said', async () => {
  const user = userEvent.setup()
  const store = setup([session({ id: 'a', name: 'Tidy the notes' })])
  await user.click(bubble('Tidy the notes'))
  const chat = screen.getByRole('dialog', { name: 'Tidy the notes' })
  await waitFor(() => expect(chat).toHaveTextContent('Done. I merged a.md into b.md.'))
  expect(within(chat).getByText('Tidy the notes', { selector: '[data-slot="chat-prompt"]' }))
  expect(agentCap.exchange).toHaveBeenCalledWith('git@example.com:me/vault.git', { id: 'a' })
  // The note in front stays.
  expect(store.get(appModeAtom)).toBe('documents')

  await user.click(bubble('Tidy the notes'))
  expect(store.get(dockChatAtom)).toBeNull()
})

test('a reply that cannot be read says so, rather than that nothing was said', async () => {
  const user = userEvent.setup()
  agentCap.exchange.mockRejectedValueOnce(new Error('unknown capability'))
  setup([session({ id: 'a', name: 'Tidy the notes' })])
  await user.click(bubble('Tidy the notes'))
  const chat = screen.getByRole('dialog', { name: 'Tidy the notes' })
  await waitFor(() => expect(chat).toHaveTextContent('can’t be read here'))
})

test('a Holi not restarted since the dock came says to restart', async () => {
  const user = userEvent.setup()
  agentCap.exchange.mockRejectedValueOnce(new Error('no such method: agent.exchange'))
  setup([session({ id: 'a', name: 'Tidy the notes' })])
  await user.click(bubble('Tidy the notes'))
  const chat = screen.getByRole('dialog', { name: 'Tidy the notes' })
  await waitFor(() => expect(chat).toHaveTextContent('Restart Holi to see its replies here'))
})

test('two presses open the session as a tab', async () => {
  const user = userEvent.setup()
  const store = setup([session({ id: 'a', name: 'Tidy the notes' })])
  await user.dblClick(bubble('Tidy the notes'))
  expect(store.get(agentsViewAtom)).toEqual({ kind: 'session', id: 'a' })
  expect(store.get(dockChatAtom)).toBeNull()
})

test('a reply goes to the session as its next turn', async () => {
  const user = userEvent.setup()
  setup([session({ id: 'a', name: 'Tidy the notes' })])
  await user.click(bubble('Tidy the notes'))
  await user.type(
    screen.getByRole('textbox', { name: 'Reply to Tidy the notes' }),
    'And b.md{Enter}',
  )
  expect(agentCap.message).toHaveBeenCalledWith('git@example.com:me/vault.git', {
    session: 'a',
    text: 'And b.md',
  })
})

test('+ describes a new task: Enter starts it, and the chat stays on it', async () => {
  const user = userEvent.setup()
  const store = setup([])
  await user.click(screen.getByRole('button', { name: 'New task' }))
  const field = screen.getByRole('textbox', { name: 'Describe the task' })
  expect(field).toHaveFocus()
  await user.type(field, 'Summarise this week{Enter}')
  expect(agentCap.start).toHaveBeenCalledWith(
    'git@example.com:me/vault.git',
    expect.objectContaining({ prompt: 'Summarise this week', name: 'Summarise this week' }),
  )
  expect(agentCap.detach).toHaveBeenCalledWith('git@example.com:me/vault.git', { id: 't-new' })
  expect(store.get(dockChatAtom)).toMatchObject({ kind: 'session', id: 'job-new' })
})

test('⌘J opens the new task', () => {
  const store = setup([session({ id: 'a' })])
  act(() => store.set(showDockAtom))
  expect(screen.getByRole('dialog', { name: 'New task' })).toBeInTheDocument()
})

test('a finished session is archived from its chat', async () => {
  const user = userEvent.setup()
  const store = setup([session({ id: 'a', name: 'Tidy the notes' })])
  await user.click(bubble('Tidy the notes'))
  const chat = screen.getByRole('dialog', { name: 'Tidy the notes' })
  await user.click(within(chat).getByRole('button', { name: 'Archive' }))
  expect(store.get(sessionsOpenAtom).closed['agent:a']).toBeDefined()
  expect(store.get(dockChatAtom)).toBeNull()
})

test('a finished session is archived from its name, too', async () => {
  const user = userEvent.setup()
  const store = setup([session({ id: 'a', name: 'Tidy the notes' })])
  await user.click(screen.getByRole('button', { name: 'Archive Tidy the notes' }))
  expect(store.get(sessionsOpenAtom).closed['agent:a']).toBeDefined()
})

test('one waiting on you offers Answer, which shows its terminal', async () => {
  const user = userEvent.setup()
  setup([session({ id: 'a', name: 'Fix the build', state: 'needs-you', waitingFor: 'permission' })])
  await user.click(bubble('Fix the build'))
  const chat = screen.getByRole('dialog', { name: 'Fix the build' })
  expect(within(chat).queryByRole('button', { name: 'Archive' })).toBeNull()
  await user.click(within(chat).getByRole('button', { name: 'Answer' }))
  expect(within(chat).getByTestId('terminal')).toHaveTextContent('a')
})

test('⋯ holds Inbox, History and More; Memory opens as a tab', async () => {
  const user = userEvent.setup()
  const store = setup([session({ id: 'a', name: 'Fix the build', state: 'needs-you' })])
  await user.click(screen.getByRole('button', { name: /^More: inbox, history, memory/ }))
  const panel = screen.getByRole('dialog', { name: 'Inbox' })
  expect(within(panel).getByRole('region', { name: 'Sessions waiting on you' })).toHaveTextContent(
    'Fix the build',
  )
  await user.click(within(panel).getByRole('button', { name: 'History' }))
  expect(screen.getByRole('searchbox')).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'More' }))
  await user.click(screen.getByRole('button', { name: 'Memory' }))
  expect(store.get(agentsViewAtom)).toEqual({ kind: 'memory' })

  await user.click(screen.getByRole('button', { name: 'Close' }))
  expect(store.get(dockPanelAtom)).toBeNull()
})

test('a bubble in a group stays there, apart from the corner', () => {
  localStorage.setItem(
    'holi.agent-dock.groups',
    JSON.stringify([{ id: 'g1', x: 0.2, y: 0.3, keys: ['agent:b'] }]),
  )
  const store = setup([session({ id: 'a', name: 'Tidy' }), session({ id: 'b', name: 'Build' })])
  expect(store.get(dockGroupsAtom)).toHaveLength(1)
  expect(within(stack('g1') as HTMLElement).getByRole('button', { name: /^Build,/ }))
  expect(within(stack('home') as HTMLElement).queryByRole('button', { name: /^Build,/ })).toBeNull()
  expect(within(stack('home') as HTMLElement).getByRole('button', { name: /^Tidy,/ }))
})

describe('rows', () => {
  const row = (over: Partial<SessionRow['item']>, state: SessionRow['state']): SessionRow => ({
    item: { key: 'agent:a', jobId: 'a', title: 'A', state: 'idle', updatedAt: NOW, ...over },
    state,
    current: false,
  })

  test('the subline says what it does and since when', () => {
    expect(subline(row({ waitingFor: 'permission' }, 'needs-you'), NOW + 5 * 60_000)).toBe(
      'Needs you: permission · 5 min ago',
    )
    expect(subline(row({}, 'working'), NOW)).toBe('Working… · just now')
    expect(subline(row({}, 'done'), NOW + 3 * 3_600_000)).toBe('Done, unread · 3 h ago')
    expect(subline(row({ updatedAt: 0 }, 'idle'), NOW)).toBe('Idle')
  })
})
