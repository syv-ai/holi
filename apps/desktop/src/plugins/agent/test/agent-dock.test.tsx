/**
 * The agents in the dock: each open session is an orb inside its space. One
 * press shows a session's small chat, two open it as a tab; New task in the
 * tray describes one; a finished one is archived from its chat; the Inbox
 * holds the rest; and an orb dragged onto another space sits there.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@/test/render'
import userEvent from '@testing-library/user-event'
import { Provider, createStore, useAtomValue } from 'jotai'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { activeRemoteAtom, appModeAtom, spaceListAtom } from '@/plugin-api'
import { SidebarProvider } from '@/components/ui/sidebar'
import { AgentDock } from '../renderer/dock/agent-dock'
import { AgentTray } from '../renderer/dock/agent-tray'
import { subline } from '../renderer/dock/rows'
import { SpaceAgents } from '../renderer/dock/space-agents'
import { spaceMembersAtom } from '../renderer/dock/space-members'
import { dockChatAtom, dockPanelAtom, showDockAtom } from '../renderer/dock/state'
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
const REMOTE = 'git@example.com:me/vault.git'

function session(over: Partial<AgentSession> & { id: string }): AgentSession {
  return { provider: 'claude', name: over.id, state: 'idle', startedAt: NOW - 60_000, ...over }
}

/** The dock as core draws it around the agents: a pill per space with the
 *  space's agents inside, and the tray. */
function Dock() {
  const { spaces } = useAtomValue(spaceListAtom)
  return (
    <footer>
      {spaces.map((space) => (
        <div key={space.id} role="group" aria-label={space.name} data-space={space.id}>
          <SpaceAgents space={space.id} />
        </div>
      ))}
      <AgentTray />
    </footer>
  )
}

/** The vault with two spaces, Main in front, as this machine stored them. */
function storeTwoSpaces() {
  localStorage.setItem(
    `holi.spaces.${REMOTE}`,
    JSON.stringify({
      active: 'main',
      spaces: [
        { id: 'main', name: 'Main', active: null, entries: [] },
        { id: 'research', name: 'Research', active: null, entries: [] },
      ],
    }),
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
const space = (name: string) => screen.getByRole('group', { name })

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
})

afterEach(() => {
  // jsdom has no `elementsFromPoint`; a drag's test gives it one.
  Reflect.deleteProperty(document, 'elementsFromPoint')
})

test('the open sessions are orbs in the space in front, beside New task and the Inbox', () => {
  setup([
    session({ id: 'a', name: 'Tidy the notes' }),
    session({ id: 'b', name: 'Fix the build', state: 'needs-you', waitingFor: 'permission' }),
  ])
  const agents = within(space('Main')).getByRole('group', { name: 'Agents' })
  expect(within(agents).getAllByRole('button')).toHaveLength(2)
  expect(orb('Fix the build')).toHaveAccessibleName(/Needs you: permission/)
  expect(agents.querySelector('[data-mood="alert"]')).not.toBeNull()
  expect(screen.getByRole('button', { name: 'New task' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Inbox, 1 need you' })).toBeInTheDocument()
})

test('a space shows four orbs; the rest are a count that opens History', async () => {
  const user = userEvent.setup()
  const store = setup(['a', 'b', 'c', 'd', 'e', 'f'].map((id) => session({ id })))
  const agents = within(space('Main')).getByRole('group', { name: 'Agents' })
  expect(agents.querySelectorAll('[data-slot="space-orb"]')).toHaveLength(4)
  await user.click(within(agents).getByRole('button', { name: /^2 more here/ }))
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

describe('an orb and its space', () => {
  /** Drag the orb called `name` to a point that is over `target`, or over
   *  nothing of the dock's. */
  function drag(name: string, target: Element | null) {
    document.elementsFromPoint = () => (target === null ? [] : [target])
    // jsdom has no PointerEvent; a mouse event of that name carries the
    // button and the point the drag reads.
    const pointer = (type: string, on: EventTarget, clientX: number) =>
      act(() => {
        on.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, clientX, clientY: 10 }))
      })
    pointer('pointerdown', orb(name), 10)
    pointer('pointermove', window, 80)
    return () => pointer('pointerup', window, 80)
  }

  test('a session first seen joins the space in front, and stays when another comes forward', () => {
    storeTwoSpaces()
    const store = setup([session({ id: 'a', name: 'Tidy' })])
    expect(within(space('Main')).getByRole('button', { name: /^Tidy,/ })).toBeInTheDocument()
    expect(within(space('Research')).queryByRole('group', { name: 'Agents' })).toBeNull()
    expect(store.get(spaceMembersAtom)).toEqual({ 'agent:a': 'main' })
  })

  test('dragged, every other space shows where it would land; let go there, it moves', () => {
    storeTwoSpaces()
    const store = setup([session({ id: 'a', name: 'Tidy' })])
    const drop = drag('Tidy', space('Research'))
    expect(space('Research').querySelector('[data-slot="orb-landing"]')).toHaveAttribute(
      'data-over',
    )
    expect(space('Main').querySelector('[data-slot="orb-landing"]')).toBeNull()
    drop()
    expect(within(space('Research')).getByRole('button', { name: /^Tidy,/ })).toBeInTheDocument()
    expect(within(space('Main')).queryByRole('button', { name: /^Tidy,/ })).toBeNull()
    expect(store.get(spaceMembersAtom)).toEqual({ 'agent:a': 'research' })
    expect(document.querySelector('[data-slot="orb-landing"]')).toBeNull()
  })

  test('let go anywhere else, it stays where it was, and no chat opens', () => {
    storeTwoSpaces()
    const store = setup([session({ id: 'a', name: 'Tidy' })])
    const drop = drag('Tidy', null)
    drop()
    fireEvent.click(orb('Tidy'))
    expect(within(space('Main')).getByRole('button', { name: /^Tidy,/ })).toBeInTheDocument()
    expect(store.get(dockChatAtom)).toBeNull()
  })

  test('its menu moves it to another space, too', async () => {
    storeTwoSpaces()
    const user = userEvent.setup()
    const store = setup([session({ id: 'a', name: 'Tidy' })])
    await user.pointer({ keys: '[MouseRight]', target: orb('Tidy') })
    await user.click(screen.getByRole('menuitem', { name: 'Move to space' }))
    // A plain click: moving the pointer there first would leave the
    // submenu's trigger, and jsdom's pointer has no grace area to cross.
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Research' }))
    expect(store.get(spaceMembersAtom)).toEqual({ 'agent:a': 'research' })
  })

  test('one whose space was closed is drawn in the first space', () => {
    localStorage.setItem('holi.agent-dock.spaces', JSON.stringify({ 'agent:a': 'closed' }))
    storeTwoSpaces()
    setup([session({ id: 'a', name: 'Tidy' })])
    expect(within(space('Main')).getByRole('button', { name: /^Tidy,/ })).toBeInTheDocument()
  })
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
