/**
 * Radar's Focus tab (renderer/focus/): at most four open tasks with a line
 * for the rest; Send taking each kind of task to its program and the card
 * leaving its slot, its field saying what its word does; what came back standing at the top right, opening and
 * dismissing; the chat folded while the scope has no conversation; a change
 * said in a toast with Undo; and the tabs, the Overview as it was.
 */
import { act, render, screen, waitFor, within } from '@/test/render'
import userEvent from '@testing-library/user-event'
import { Provider, createStore } from 'jotai'
import { beforeEach, expect, test, vi } from 'vitest'
import { activeRemoteAtom } from '@/plugin-api'
import type { RadarPayload } from '../main/radar'
import type { Item } from '../shared/rank'
import { RadarView } from '../renderer/radar-view'
import { radarAtom, radarTabAtom, sessionsLoadedAtom, type RadarTab } from '../renderer/state'

const run = vi.hoisted(() => vi.fn())
vi.mock('@/lib/trpc', () => ({
  trpc: {
    cap: {
      run: { mutate: (input: unknown) => run(input) },
      names: { query: async () => [] },
    },
  },
}))

/** Every toast said, with its action. */
const toasts = vi.hoisted(
  () => [] as { text: string; action?: { label: string; onClick: () => void } }[],
)
vi.mock('sonner', async (original) => {
  const real = await original<typeof import('sonner')>()
  const toast = Object.assign(
    (text: string, opts?: { action?: { label: string; onClick: () => void } }) => {
      toasts.push({ text, ...(opts?.action === undefined ? {} : { action: opts.action }) })
      return text
    },
    real.toast,
  )
  return { ...real, toast }
})

const beginAgent = vi.hoisted(() => vi.fn())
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
    begin: (args: unknown) => beginAgent(args),
    message: async () => ({ ok: true }),
    stop: async () => ({ ok: true }),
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
  at: '2026-12-08T08:00:00Z',
  ...over,
})

const payload = (over: Partial<RadarPayload['view']> = {}): RadarPayload => ({
  view: {
    now: [],
    next: [],
    waiting: [],
    agentAsks: [],
    asks: [],
    followUps: [],
    later: [],
    blocked: [],
    people: [],
    projects: [],
    setAside: [],
    unread: 0,
    unreadable: 0,
    snoozed: 0,
    nextMeeting: null,
    ...over,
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
  projectNames: [],
  writing: [],
  cases: [],
  keeper: { state: 'idle' },
})

/** Radar's capabilities as main answers them, by name. */
const answer = (by: Record<string, unknown> = {}) =>
  run.mockImplementation(async (input: unknown) => {
    const { name } = input as { name: string }
    return name === 'radar.log' ? { entries: [] } : by[name]
  })

/** What a capability was asked, by name, in order. */
const calls = (name: string): unknown[] =>
  run.mock.calls
    .map((c) => c[0] as { name: string; paramsJson?: string })
    .filter((c) => c.name === name)
    .map((c) => (c.paramsJson === undefined ? undefined : JSON.parse(c.paramsJson)))

function show(p: RadarPayload, tab: RadarTab = 'focus') {
  const s = createStore()
  s.set(activeRemoteAtom, VAULT)
  s.set(radarAtom, p)
  s.set(radarTabAtom, tab)
  render(
    <Provider store={s}>
      <RadarView />
    </Provider>,
  )
  return s
}

const openTasks = () => screen.getByRole('region', { name: 'Open tasks' })
const cardTitles = () =>
  within(openTasks())
    .getAllByRole('listitem')
    .map((c) => c.getAttribute('aria-label'))

beforeEach(() => {
  run.mockReset()
  beginAgent.mockReset()
  toasts.length = 0
  localStorage.clear()
})

test('shows four open tasks at most, and says how many more wait', () => {
  answer()
  show(payload({ now: Array.from({ length: 10 }, (_, n) => item(`t${n}`)) }))
  expect(cardTitles()).toEqual(['Item t0', 'Item t1', 'Item t2', 'Item t3'])
  expect(openTasks()).toHaveTextContent('6 more wait for a slot')
  // The first is expanded with its field; another expands on a click.
  expect(screen.getByRole('textbox', { name: 'A word for Item t0' })).toBeInTheDocument()
})

test('says when nothing needs the person, with New task', () => {
  answer()
  show(payload())
  expect(screen.getByText('Nothing needs you right now')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'New task' })).toBeInTheDocument()
})

test('Send takes code work to a new Dash task in its project, and the card leaves', async () => {
  answer({
    'radar.dashProjects': { projects: [{ id: 'p1', name: 'holi' }], suggested: 'p1', tasks: [] },
    'radar.dash': { taskId: 't1', created: true },
  })
  const pr = item('gh:pr', { kind: 'pull-request', source: 'github', title: 'Fix the import' })
  show(payload({ now: [pr, item('b')] }))
  const field = screen.getByRole('textbox', { name: 'A word for Fix the import' })
  expect(field).toHaveAttribute('placeholder', 'Tell the agent what to do (optional)')
  expect(screen.getByRole('button', { name: 'Start in Dash: Fix the import' })).toHaveTextContent(
    'Start in Dash',
  )
  await userEvent.type(field, 'Rebase it first{Enter}')
  expect(cardTitles()).toEqual(['Item b'])
  await waitFor(() => expect(calls('radar.dash')).toHaveLength(1))
  expect(calls('radar.dash')[0]).toEqual({
    id: 'gh:pr',
    project: 'p1',
    prompt: expect.stringMatching(/^Rebase it first\n\n/),
  })
})

test('Send asks which Dash project when none suggests itself, and the task stays', async () => {
  answer({ 'radar.dashProjects': { projects: [], suggested: null, tasks: [] } })
  show(payload({ now: [item('gh:pr', { kind: 'review', source: 'github', title: 'Review it' })] }))
  await userEvent.click(screen.getByRole('button', { name: 'Start in Dash: Review it' }))
  expect(await screen.findByRole('dialog')).toBeInTheDocument()
  expect(calls('radar.dash')).toEqual([])
  // Under the dialog, the card is still in its slot.
  expect(screen.getByRole('listitem', { name: 'Review it', hidden: true })).toBeInTheDocument()
})

test('Send opens a mail in Mail, and a word runs as a command about it', async () => {
  answer()
  beginAgent.mockResolvedValue({ ok: true, session: 'c1' })
  const mail = item('mail:t1#0', {
    source: 'mail',
    kind: 'message',
    signalId: 'mail:t1',
    title: 'Reply to Simon',
  })
  show(payload({ now: [mail, item('b')] }))
  const field = screen.getByRole('textbox', { name: 'A word for Reply to Simon' })
  expect(field).toHaveAttribute('placeholder', 'Tell Radar what to do with it (optional)')
  await userEvent.type(field, 'Say yes to Thursday{Enter}')
  expect(cardTitles()).toEqual(['Item b'])
  await waitFor(() => expect(beginAgent).toHaveBeenCalledTimes(1))
  expect(calls('radar.reveal')).toEqual([{ href: 'mail:t1' }])
  const { prompt } = beginAgent.mock.calls[0]![0] as { prompt: string }
  expect(prompt.endsWith('My word: Say yes to Thursday')).toBe(true)
  expect(toasts.map((t) => t.text)).toContain('Radar is on it')
})

test('Send with no word opens a task where it lives, with no agent', async () => {
  answer()
  show(payload({ now: [item('tasks:x', { path: 'Tasks/x.md', title: 'Write the offer' })] }))
  await userEvent.click(screen.getByRole('button', { name: 'Open the task: Write the offer' }))
  expect(screen.getByText('Nothing needs you right now')).toBeInTheDocument()
  expect(beginAgent).not.toHaveBeenCalled()
  // Show it again brings the card back.
  const opened = toasts.find((t) => t.text === 'Opened where it lives')
  act(() => opened!.action!.onClick())
  expect(cardTitles()).toEqual(['Write the offer'])
})

test('what came back stands at the top right, opens in its program and is put away', async () => {
  answer({ 'radar.dash': { taskId: 'd1', created: false } })
  const turn = item('a', {
    title: 'Fix the import',
    dash: { task: 'd1', state: 'idle', since: '2026-12-08T10:00:00Z' },
  })
  const asks = item('b', {
    title: 'Build the demo',
    dash: { task: 'd2', state: 'waiting', since: '2026-12-08T09:00:00Z', question: 'Which file?' },
  })
  show(payload({ now: [turn, asks] }))
  const back = screen.getByRole('region', { name: 'What came back' })
  expect(
    within(back)
      .getAllByRole('listitem')
      .map((c) => c.textContent),
  ).toEqual([
    expect.stringContaining('Its Dash task finished its turn'),
    expect.stringContaining('Its Dash task asks: Which file?'),
  ])
  // What came back takes no open slot meanwhile.
  expect(screen.queryByRole('region', { name: 'Open tasks' })).toBeNull()

  await userEvent.click(within(back).getByRole('button', { name: 'Open Fix the import' }))
  await waitFor(() => expect(calls('radar.dash')).toEqual([{ id: 'a' }]))
  expect(cardTitles()).toEqual(['Fix the import'])

  await userEvent.click(screen.getByRole('button', { name: 'Dismiss Build the demo' }))
  expect(screen.queryByRole('region', { name: 'What came back' })).toBeNull()
  expect(cardTitles()).toEqual(['Fix the import', 'Build the demo'])
  expect(JSON.parse(localStorage.getItem('holi:radar:focusDismissed')!)[VAULT]).toHaveLength(2)

  // A word on the task whose Dash task waits answers that task.
  await userEvent.click(screen.getByRole('listitem', { name: 'Build the demo' }))
  const reply = screen.getByRole('textbox', { name: 'A word for Build the demo' })
  expect(reply).toHaveAttribute('placeholder', 'Answer the agent')
  await userEvent.type(reply, 'The csv one{Enter}')
  await waitFor(() => expect(calls('radar.dash')).toHaveLength(2))
  expect(calls('radar.dash')[1]).toEqual({ id: 'b', task: 'd2', prompt: 'The csv one' })
})

test('a question Radar asked comes back, and opens the chat to answer it', async () => {
  answer()
  show(
    payload({
      asks: [{ id: 'q1', at: '2026-12-08T09:00:00Z', scope: 'all', question: 'Is Bo on it?' }],
    }),
  )
  await userEvent.click(screen.getByRole('button', { name: 'Open Is Bo on it?' }))
  const chat = screen.getByRole('region', { name: 'Radar chat' })
  expect(within(chat).getByRole('textbox', { name: 'Answer Radar' })).toHaveFocus()
  expect(within(chat).getByRole('status', { name: 'Radar asks' })).toHaveTextContent('Is Bo on it?')
})

test('the chat is folded while the scope has no conversation, and open once it has', async () => {
  answer()
  localStorage.setItem(
    'holi:radar:threads',
    JSON.stringify({ [VAULT]: { all: { session: 'r1' } } }),
  )
  const s = show(payload({ now: [item('a')] }))
  const chat = screen.getByRole('region', { name: 'Radar chat' })
  expect(within(chat).queryByText(/No conversation about/)).toBeNull()
  expect(within(chat).getByRole('textbox', { name: 'Ask Radar' })).toHaveAttribute(
    'placeholder',
    'Add, change or close a task in your work',
  )
  act(() => {
    s.set(agentRows.atom as never, [{ id: 'r1', name: 'Radar', state: 'idle' }] as never)
    s.set(sessionsLoadedAtom, VAULT)
  })
  expect(within(chat).getByRole('log', { name: 'Session r1' })).toBeInTheDocument()
})

test('Done from a card’s menu says so with Undo, which takes it back', async () => {
  answer({ 'radar.done': payload(), 'radar.undo': { ok: true }, 'radar.state': payload() })
  run.mockImplementation(async (input: unknown) => {
    const { name } = input as { name: string }
    if (name === 'radar.log') {
      return {
        entries: [
          {
            id: 'r9',
            at: '2026-12-08T09:00:00Z',
            by: 'you',
            verb: 'done',
            text: 'Done',
            itemId: 'a',
            undoable: true,
          },
        ],
      }
    }
    return name === 'radar.done' || name === 'radar.state' ? payload() : { ok: true }
  })
  show(payload({ now: [item('a', { title: 'Answer Anna', project: 'Holi' })], projects: ['Holi'] }))
  await userEvent.click(screen.getByRole('button', { name: 'More for Answer Anna' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Done' }))
  await waitFor(() => expect(toasts.some((t) => t.text === 'Done')).toBe(true))
  expect(calls('radar.done')).toEqual([{ id: 'a', by: 'you', scope: 'project:Holi' }])
  const done = toasts.find((t) => t.text === 'Done')!
  expect(done.action?.label).toBe('Undo')
  act(() => done.action!.onClick())
  await waitFor(() => expect(calls('radar.undo')).toEqual([{ id: 'r9' }]))
})

test('Focus sits between the Overview and Time, is remembered, and leaves the Overview as it was', async () => {
  answer()
  // A size an older Holi kept for its desk reads as the chat open.
  localStorage.setItem('holi:radar:chatSize', JSON.stringify('desk'))
  show(payload({ now: [item('a', { title: 'Answer Anna' })] }), 'overview')
  expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual([
    expect.stringMatching(/^Overview/),
    'Focus',
    'Time',
  ])
  expect(screen.getByRole('complementary', { name: 'Radar chat' })).toBeInTheDocument()
  expect(screen.getByRole('region', { name: 'Next up' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Open the desk' })).toBeNull()

  await userEvent.click(screen.getByRole('tab', { name: 'Focus' }))
  expect(cardTitles()).toEqual(['Answer Anna'])
  expect(screen.queryByRole('complementary', { name: 'Radar chat' })).toBeNull()
  expect(JSON.parse(localStorage.getItem('holi:radar:tab')!)).toBe('focus')

  await userEvent.click(screen.getByRole('tab', { name: /^Overview/ }))
  expect(screen.getByRole('complementary', { name: 'Radar chat' })).toBeInTheDocument()
  expect(screen.queryByRole('region', { name: 'Open tasks' })).toBeNull()
})
