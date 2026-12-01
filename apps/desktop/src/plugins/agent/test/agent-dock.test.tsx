/**
 * The agents in the dock: each open session is a chat head. One press shows a
 * session's small chat, two open it as a tab; New task in the tray describes
 * one; a finished one is archived from its chat, or by dragging its head onto
 * Archive; one that finishes or waits on you puts up a bubble; and the Inbox
 * holds the rest, opening a session in its chat.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@/test/render'
import userEvent from '@testing-library/user-event'
import { Provider, createStore } from 'jotai'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { activeRemoteAtom, appModeAtom } from '@/plugin-api'
import { SidebarProvider } from '@/components/ui/sidebar'
import { AgentDock } from '../renderer/dock/agent-dock'
import { AgentTray } from '../renderer/dock/agent-tray'
import { subline } from '../renderer/dock/rows'
import { DockHeads } from '../renderer/dock/dock-heads'
import { dockChatAtom, dockNoticeAtom, dockPanelAtom, showDockAtom } from '../renderer/dock/state'
import { openInboxEntryAtom, type InboxEntry } from '../renderer/state/inbox'
import { agentsViewAtom } from '../renderer/state/agents-view'
import { sessionsOpenAtom, type SessionRow } from '../renderer/state/session-list'
import { agentHistoryAtom, agentSessionsAtom, type AgentSession } from '../renderer/state/sessions'

const agentCap = vi.hoisted(() => ({
  stop: vi.fn(async () => ({ ok: true })),
  open: vi.fn(async () => ({ ok: true, terminalId: 't1' })),
  respawn: vi.fn(async () => ({ ok: true, terminalId: 't1' })),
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
const REMOTE = 'git@example.com:me/vault.git'

function session(over: Partial<AgentSession> & { id: string }): AgentSession {
  return { provider: 'claude', name: over.id, state: 'idle', startedAt: NOW - 60_000, ...over }
}

/** The dock as core draws it around the agents: their heads, and the tray. */
function Dock() {
  return (
    <footer>
      <DockHeads />
      <AgentTray />
    </footer>
  )
}

function setup(sessions: AgentSession[]) {
  const store = createStore()
  store.set(activeRemoteAtom, REMOTE)
  store.set(sessionsOpenAtom, { since: 0, opened: {}, closed: {} })
  store.set(agentSessionsAtom, sessions)
  render(
    <Provider store={store}>
      <SidebarProvider>
        <Dock />
        <AgentDock />
      </SidebarProvider>
    </Provider>,
  )
  return store
}

const orb = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name},`) })
const heads = () => screen.getByRole('group', { name: 'Agents' })

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
})

afterEach(() => {
  // jsdom has no `elementsFromPoint`; a drag's test gives it one.
  Reflect.deleteProperty(document, 'elementsFromPoint')
})

test('the open sessions are heads in the dock, beside New task and the Inbox', () => {
  setup([
    session({ id: 'a', name: 'Tidy the notes' }),
    session({ id: 'b', name: 'Fix the build', state: 'needs-you', waitingFor: 'permission' }),
  ])
  const agents = heads()
  expect(within(agents).getAllByRole('button')).toHaveLength(2)
  expect(orb('Fix the build')).toHaveAccessibleName(/Needs you: permission/)
  expect(agents.querySelector('[data-mood="alert"]')).not.toBeNull()
  expect(screen.getByRole('button', { name: 'New task' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Inbox, 1 need you' })).toBeInTheDocument()
})

test('the dock shows six heads; the rest are a count that opens History', async () => {
  const user = userEvent.setup()
  const store = setup(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((id) => session({ id })))
  const agents = heads()
  expect(agents.querySelectorAll('[data-slot="dock-head"]')).toHaveLength(6)
  await user.click(within(agents).getByRole('button', { name: /^2 more/ }))
  expect(store.get(dockPanelAtom)).toBe('history')
})

test('one press shows its small chat, what was asked and what it said', async () => {
  const user = userEvent.setup()
  const store = setup([session({ id: 'a', name: 'Tidy the notes' })])
  await user.click(orb('Tidy the notes'))
  const chat = screen.getByRole('dialog', { name: 'Tidy the notes' })
  await waitFor(() => expect(chat).toHaveTextContent('Done. I merged a.md into b.md.'))
  expect(within(chat).getByText('Tidy the notes', { selector: '[data-slot="chat-prompt"]' }))
  expect(agentCap.exchange).toHaveBeenCalledWith(REMOTE, { id: 'a' })
  // The note in front stays.
  expect(store.get(appModeAtom)).toBe('documents')

  await user.click(orb('Tidy the notes'))
  expect(store.get(dockChatAtom)).toBeNull()
})

test('a reply that cannot be read says so, rather than that nothing was said', async () => {
  const user = userEvent.setup()
  agentCap.exchange.mockRejectedValueOnce(new Error('unknown capability'))
  setup([session({ id: 'a', name: 'Tidy the notes' })])
  await user.click(orb('Tidy the notes'))
  const chat = screen.getByRole('dialog', { name: 'Tidy the notes' })
  await waitFor(() => expect(chat).toHaveTextContent('can’t be read here'))
})

test('a Holi not restarted since the dock came says to restart', async () => {
  const user = userEvent.setup()
  agentCap.exchange.mockRejectedValueOnce(new Error('no such method: agent.exchange'))
  setup([session({ id: 'a', name: 'Tidy the notes' })])
  await user.click(orb('Tidy the notes'))
  const chat = screen.getByRole('dialog', { name: 'Tidy the notes' })
  await waitFor(() => expect(chat).toHaveTextContent('Restart Holi to see its replies here'))
})

test('two presses open the session as a tab', async () => {
  const user = userEvent.setup()
  const store = setup([session({ id: 'a', name: 'Tidy the notes' })])
  await user.dblClick(orb('Tidy the notes'))
  expect(store.get(agentsViewAtom)).toEqual({ kind: 'session', id: 'a' })
  expect(store.get(dockChatAtom)).toBeNull()
})

test('a reply goes to the session as its next turn', async () => {
  const user = userEvent.setup()
  setup([session({ id: 'a', name: 'Tidy the notes' })])
  await user.click(orb('Tidy the notes'))
  await user.type(
    screen.getByRole('textbox', { name: 'Reply to Tidy the notes' }),
    'And b.md{Enter}',
  )
  expect(agentCap.message).toHaveBeenCalledWith(REMOTE, { session: 'a', text: 'And b.md' })
})

test('New task describes one: Enter starts it, and the chat stays on it', async () => {
  const user = userEvent.setup()
  const store = setup([])
  await user.click(screen.getByRole('button', { name: 'New task' }))
  const field = screen.getByRole('textbox', { name: 'Describe the task' })
  expect(field).toHaveFocus()
  await user.type(field, 'Summarise this week{Enter}')
  expect(agentCap.start).toHaveBeenCalledWith(
    REMOTE,
    expect.objectContaining({ prompt: 'Summarise this week', name: 'Summarise this week' }),
  )
  expect(agentCap.detach).toHaveBeenCalledWith(REMOTE, { id: 't-new' })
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
  await user.click(orb('Tidy the notes'))
  const chat = screen.getByRole('dialog', { name: 'Tidy the notes' })
  await user.click(within(chat).getByRole('button', { name: 'Archive' }))
  expect(store.get(sessionsOpenAtom).closed['agent:a']).toBeDefined()
  expect(store.get(dockChatAtom)).toBeNull()
})

test('one waiting on you offers Answer, which shows its terminal', async () => {
  const user = userEvent.setup()
  setup([session({ id: 'a', name: 'Fix the build', state: 'needs-you', waitingFor: 'permission' })])
  await user.click(orb('Fix the build'))
  const chat = screen.getByRole('dialog', { name: 'Fix the build' })
  expect(within(chat).queryByRole('button', { name: 'Archive' })).toBeNull()
  await user.click(within(chat).getByRole('button', { name: 'Answer' }))
  expect(within(chat).getByTestId('terminal')).toHaveTextContent('a')
})

test('the Inbox holds what needs you, History and More; Memory opens as a tab', async () => {
  const user = userEvent.setup()
  const store = setup([session({ id: 'a', name: 'Fix the build', state: 'needs-you' })])
  await user.click(screen.getByRole('button', { name: 'Inbox, 1 need you' }))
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

test('a session that no longer runs opens its chat too, and resumes from it', async () => {
  const user = userEvent.setup()
  const store = setup([])
  // Stopped (Holi restarted since), but still open in the dock.
  act(() => {
    store.set(agentHistoryAtom, [session({ id: 'a', name: 'Tidy the notes' })])
    store.set(sessionsOpenAtom, { since: 0, opened: { 'agent:a': true }, closed: {} })
  })
  await user.click(orb('Tidy the notes'))
  const chat = screen.getByRole('dialog', { name: 'Tidy the notes' })
  await waitFor(() => expect(chat).toHaveTextContent('Done. I merged a.md into b.md.'))
  expect(within(chat).queryByRole('textbox')).toBeNull()
  await user.click(within(chat).getByRole('button', { name: 'Resume' }))
  // Started again in the background: the chat stays, and no tab opens.
  expect(agentCap.respawn).toHaveBeenCalledWith(REMOTE, { id: 'a' })
  expect(agentCap.open).not.toHaveBeenCalled()
  expect(store.get(dockChatAtom)).toMatchObject({ kind: 'session', id: 'a' })
})

describe('archiving by drag', () => {
  /** Drag the head called `name` to a point; `onArchive` says whether that
   *  point is over the Archive target. */
  function drag(name: string, onArchive: boolean) {
    document.elementsFromPoint = () => {
      const target = document.querySelector('[data-slot="archive-target"]')
      return onArchive && target !== null ? [target] : []
    }
    // jsdom has no PointerEvent; a mouse event of that name carries the
    // button and the point the drag reads.
    const pointer = (type: string, on: EventTarget, clientY: number) =>
      act(() => {
        on.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, clientX: 10, clientY }))
      })
    pointer('pointerdown', orb(name), 100)
    // The first move makes it a drag and puts Archive up; the next finds it.
    pointer('pointermove', window, 60)
    pointer('pointermove', window, 40)
    return () => pointer('pointerup', window, 40)
  }

  test('dragged, Archive shows above the dock; let go on it, the session is archived', () => {
    const store = setup([session({ id: 'a', name: 'Tidy' })])
    const drop = drag('Tidy', true)
    expect(document.querySelector('[data-slot="archive-target"]')).toHaveAttribute('data-over')
    drop()
    expect(store.get(sessionsOpenAtom).closed['agent:a']).toBeDefined()
    expect(document.querySelector('[data-slot="archive-target"]')).toBeNull()
  })

  test('let go anywhere else, it stays, and no chat opens', () => {
    const store = setup([session({ id: 'a', name: 'Tidy' })])
    const drop = drag('Tidy', false)
    expect(document.querySelector('[data-slot="archive-target"]')).not.toHaveAttribute('data-over')
    drop()
    fireEvent.click(orb('Tidy'))
    expect(orb('Tidy')).toBeInTheDocument()
    expect(store.get(sessionsOpenAtom).closed['agent:a']).toBeUndefined()
    expect(store.get(dockChatAtom)).toBeNull()
  })
})

describe('the bubble over a head', () => {
  test('one that finishes says so with the first line of its reply; a press opens its chat', async () => {
    const user = userEvent.setup()
    const store = setup([session({ id: 'a', name: 'Tidy the notes', state: 'working' })])
    expect(screen.queryByRole('status', { name: /Open its chat/ })).toBeNull()
    act(() => store.set(agentSessionsAtom, [session({ id: 'a', name: 'Tidy the notes' })]))
    const open = await screen.findByRole('button', {
      name: 'Tidy the notes: Done. I merged a.md into b.md.. Open its chat',
    })
    await user.click(open)
    expect(store.get(dockChatAtom)).toMatchObject({ kind: 'session', id: 'a' })
    expect(store.get(dockNoticeAtom)).toBeNull()
  })

  test('one that comes to wait on you says what for', () => {
    const store = setup([session({ id: 'a', name: 'Fix the build', state: 'working' })])
    act(() =>
      store.set(agentSessionsAtom, [
        session({ id: 'a', name: 'Fix the build', state: 'needs-you', waitingFor: 'permission' }),
      ]),
    )
    expect(
      screen.getByRole('button', { name: 'Fix the build: Needs you: permission. Open its chat' }),
    ).toBeInTheDocument()
  })

  test('nothing is said about sessions already there when the dock comes', () => {
    setup([session({ id: 'a', name: 'Tidy the notes' })])
    expect(screen.queryByRole('button', { name: /Open its chat/ })).toBeNull()
  })

  test('none while its chat is open: it is being watched', async () => {
    const user = userEvent.setup()
    const store = setup([session({ id: 'a', name: 'Tidy the notes', state: 'working' })])
    await user.click(orb('Tidy the notes'))
    act(() => store.set(agentSessionsAtom, [session({ id: 'a', name: 'Tidy the notes' })]))
    expect(store.get(dockNoticeAtom)).toBeNull()
  })
})

test('an Inbox entry or its banner opens the session in its chat, not a tab', () => {
  const store = setup([session({ id: 'a', name: 'Fix the build', state: 'needs-you' })])
  const entry = {
    id: 'e1',
    at: new Date(NOW).toISOString(),
    title: 'Fix the build',
    line: 'Waiting for permission',
    session: 'a',
  } as InboxEntry
  act(() => store.set(openInboxEntryAtom, entry))
  expect(screen.getByRole('dialog', { name: 'Fix the build' })).toBeInTheDocument()
  expect(agentCap.open).not.toHaveBeenCalled()
  expect(store.get(appModeAtom)).toBe('documents')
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
