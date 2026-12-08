/**
 * The chat's sessions as the window keeps them (renderer/state.ts,
 * renderer/threads.ts, renderer/commands.ts, renderer/chat-input.tsx): a
 * thread is not forgotten for a session the agent has not listed yet, the
 * commands in flight are kept per vault and stopped once their turn is over
 * after a reload, the agent's list counts as loaded only once it answered for
 * the vault, and `/dash` answers a Dash task that waits on the person.
 */
import { act, render, screen, waitFor } from '@/test/render'
import userEvent from '@testing-library/user-event'
import { Provider, createStore } from 'jotai'
import { beforeEach, expect, test, vi } from 'vitest'
import { activeRemoteAtom } from '@/plugin-api'
import type { RadarPayload } from '../main/radar'
import type { Item } from '../shared/rank'
import { RadarView } from '../renderer/radar-view'
import {
  commandsAtom,
  radarAtom,
  radarVault,
  sessionsLoadedAtom,
  sessionWatchAtom,
  threadsAtom,
} from '../renderer/state'

const run = vi.hoisted(() => vi.fn())
vi.mock('@/lib/trpc', () => ({
  trpc: {
    cap: {
      run: { mutate: (input: unknown) => run(input) },
      names: { query: async () => [] },
    },
  },
}))

const stopAgent = vi.hoisted(() => vi.fn())
/** The agent's live sessions, set by a test. */
const agentRows = vi.hoisted(() => ({ atom: null as unknown }))
vi.mock('@/state/agent-service', async (original) => {
  const { atom } = await import('jotai')
  const rows = atom<unknown[]>([])
  agentRows.atom = rows
  const service = {
    name: 'Claude',
    sessions: rows,
    targets: atom({ sessions: [], default: 'new' }),
    ask: async () => ({ ok: true }),
    start: async () => ({ ok: true }),
    begin: async () => ({ ok: true, session: 'new' }),
    message: async () => ({ ok: true }),
    stop: (args: unknown) => stopAgent(args),
    Window: ({ session }: { session: string }) => (
      <div role="log" aria-label={`Session ${session}`} />
    ),
  }
  return {
    ...(await original<typeof import('@/state/agent-service')>()),
    agentSessionRowsAtom: rows,
    useAgentService: () => service,
  }
})

const AT = '2026-12-08T08:00:00Z'
const VAULT = 'syv/vault'

const item = (id: string, over: Partial<Item> = {}): Item => ({
  id,
  signalId: id,
  source: 'tasks',
  kind: 'task',
  title: `Item ${id}`,
  reason: 'Due today',
  tier: 2,
  pinned: false,
  version: 'v1',
  at: AT,
  ...over,
})

const reply = item('tasks:reply', { title: 'Reply to Simon', project: 'Nationalmuseet' })

const payload = (now: Item[] = [reply]): RadarPayload => ({
  view: {
    now,
    next: [],
    waiting: [],
    agentAsks: [],
    asks: [],
    followUps: [],
    later: [],
    blocked: [],
    people: [],
    projects: ['Nationalmuseet'],
    setAside: [],
    unread: 0,
    unreadable: 0,
    snoozed: 0,
    nextMeeting: null,
  },
  sources: [],
  triage: { state: 'idle' },
  review: {
    today: [],
    week: [],
    switchesToday: 0,
    closedToday: 0,
    closedWeek: 0,
    focusWeekMinutes: 0,
    activeProjects: 0,
  },
  focus: null,
  today: null,
  configWarnings: [],
  projectLimit: 0,
  proposals: [],
  curator: { state: 'idle' },
  closed: [],
  projectItems: 0,
  projectNames: ['Nationalmuseet'],
  writing: [],
  cases: [],
  keeper: { state: 'idle' },
})

function radar(s = createStore(), p: RadarPayload = payload()) {
  s.set(activeRemoteAtom, VAULT)
  s.set(radarAtom, p)
  render(
    <Provider store={s}>
      <RadarView />
    </Provider>,
  )
  return s
}

beforeEach(() => {
  run.mockReset()
  run.mockResolvedValue(null)
  stopAgent.mockReset()
  stopAgent.mockResolvedValue({ ok: true })
  localStorage.clear()
})

test('a thread is kept until the agent has listed the vault’s sessions', () => {
  const s = createStore()
  s.set(threadsAtom, VAULT, () => ({ 'project:Nationalmuseet': { session: 's1' } }))
  // Seen running on an earlier visit; the list is empty after the switch.
  s.set(sessionWatchAtom, VAULT, () => ({ s1: 'live' }))
  radar(s)
  expect(s.get(threadsAtom)[VAULT]).toEqual({ 'project:Nationalmuseet': { session: 's1' } })
  act(() => s.set(sessionsLoadedAtom, VAULT))
  expect(s.get(threadsAtom)[VAULT]).toEqual({})
})

test('another vault’s watch does not forget this vault’s threads', () => {
  const s = createStore()
  s.set(threadsAtom, VAULT, () => ({ 'project:Nationalmuseet': { session: 's1' } }))
  s.set(sessionWatchAtom, 'syv/other', () => ({ s1: 'live' }))
  s.set(sessionsLoadedAtom, VAULT)
  radar(s)
  expect(s.get(threadsAtom)[VAULT]).toEqual({ 'project:Nationalmuseet': { session: 's1' } })
})

test('the commands are kept per vault, on this machine', () => {
  const s = createStore()
  s.set(activeRemoteAtom, VAULT)
  const command = { id: 's1', scope: 'all' as const, text: 'tell Simon yes', since: AT }
  s.set(commandsAtom, [command])
  s.set(activeRemoteAtom, 'syv/other')
  expect(s.get(commandsAtom)).toEqual([])
  s.set(activeRemoteAtom, VAULT)
  expect(s.get(commandsAtom)).toEqual([command])
  expect(JSON.parse(localStorage.getItem('holi:radar:commands')!)).toEqual({ [VAULT]: [command] })
})

test('a command kept from before a reload is stopped once its session is idle', async () => {
  localStorage.setItem(
    'holi:radar:commands',
    JSON.stringify({
      [VAULT]: [{ id: 's1', scope: 'all', text: 'tell Simon yes', since: AT, seen: 'listed' }],
    }),
  )
  const s = createStore()
  s.set(sessionsLoadedAtom, VAULT)
  s.set(
    agentRows.atom as never,
    [{ id: 's1', name: 'Radar: Reply to Simon', state: 'idle' }] as never,
  )
  radar(s)
  await waitFor(() => expect(stopAgent).toHaveBeenCalledWith({ session: 's1' }))
  expect(s.get(commandsAtom)).toEqual([])
})

test('the agent’s list counts as loaded once it answered for the vault', async () => {
  const s = createStore()
  run.mockResolvedValue(payload())
  const leave = radarVault(VAULT, s)
  // A change in the same turn is the vault switch, not the answer.
  s.set(agentRows.atom as never, [] as never)
  await Promise.resolve()
  expect(s.get(sessionsLoadedAtom)).toBeNull()
  s.set(agentRows.atom as never, [{ id: 's1', name: 'x', state: 'idle' }] as never)
  expect(s.get(sessionsLoadedAtom)).toBe(VAULT)
  leave()
  expect(s.get(sessionsLoadedAtom)).toBeNull()
})

test('/dash with words answers the Dash task that waits on the person', async () => {
  const user = userEvent.setup()
  const asking = item('dash:t9', {
    kind: 'dash-task',
    source: 'dash',
    signalId: 'dash:t9',
    title: 'Build the demo',
    dashState: 'waiting',
  })
  run.mockResolvedValue({ created: false })
  radar(createStore(), payload([asking]))
  await user.type(
    screen.getByRole('textbox', { name: 'Answer its Dash task' }),
    '/dash use the second layout{Enter}',
  )
  await waitFor(() =>
    expect(run).toHaveBeenCalledWith({
      remote: VAULT,
      name: 'radar.dash',
      paramsJson: JSON.stringify({ id: 'dash:t9', task: 't9', prompt: 'use the second layout' }),
    }),
  )
})
