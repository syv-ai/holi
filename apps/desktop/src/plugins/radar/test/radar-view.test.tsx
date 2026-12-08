/**
 * The Radar app: the bands main ranked, each row's Done going to main, a new
 * task going to main's writer in the project it was asked for, a focus
 * block's check-in going to main as the person chose, what each card says of
 * urgency and people, Ask Radar starting an assistant, and the
 * status tray naming a source that stopped or the block's time.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@/test/render'
import userEvent from '@testing-library/user-event'
import { Provider, createStore } from 'jotai'
import { beforeEach, expect, test, vi } from 'vitest'
import { activeRemoteAtom, useAppTarget } from '@/plugin-api'
import type { RadarPayload } from '../main/radar'
import { caseViews, parseCase } from '../shared/cases'
import type { Item } from '../shared/rank'
import { RadarStatusItem } from '../renderer/radar-status-item'
import { RadarView } from '../renderer/radar-view'
import {
  commandsDoneAtom,
  overviewGroupAtom,
  radarAtom,
  radarTabAtom,
  sessionsLoadedAtom,
  shownItemAtom,
  type OverviewGroup,
  type RadarTab,
} from '../renderer/state'

const run = vi.hoisted(() => vi.fn())
// The vault's capabilities at the UI door: none but Radar's, unless a test
// says otherwise.
const capNames = vi.hoisted(() => vi.fn((): string[] => []))
vi.mock('@/lib/trpc', () => ({
  trpc: {
    cap: {
      run: { mutate: (input: unknown) => run(input) },
      names: { query: async () => capNames() },
    },
  },
}))

const startAgent = vi.hoisted(() => vi.fn())
const beginAgent = vi.hoisted(() => vi.fn())
const messageAgent = vi.hoisted(() => vi.fn())
const stopAgent = vi.hoisted(() => vi.fn())
/** The agent's live sessions, set by a test. */
const agentRows = vi.hoisted(() => ({ atom: null as unknown }))
vi.mock('@/state/agent-service', async (original) => {
  const { atom } = await import('jotai')
  const rows = atom<unknown[]>([])
  agentRows.atom = rows
  // One service for the whole file: a new one per render would read as the
  // agent coming and going.
  const service = {
    name: 'Claude',
    sessions: rows,
    targets: atom({ sessions: [], default: 'new' }),
    ask: async () => ({ ok: true }),
    start: (args: unknown) => startAgent(args),
    begin: (args: unknown) => beginAgent(args),
    message: (args: unknown) => messageAgent(args),
    stop: (args: unknown) => stopAgent(args),
    Window: ({ session }: { session: string }) => (
      <div role="log" aria-label={`Session ${session}`} />
    ),
  }
  return {
    ...(await original<typeof import('@/state/agent-service')>()),
    useAgentService: () => service,
  }
})

const item = (id: string, over: Partial<Item> = {}): Item => ({
  id,
  signalId: id,
  source: 'github',
  kind: 'review',
  title: `Item ${id}`,
  reason: 'anna is waiting, for 2 hours',
  tier: 2,
  pinned: false,
  version: 'v1',
  at: '2026-12-01T08:00:00Z',
  ...over,
})

const payload = (
  over: Partial<RadarPayload['view']> = {},
  sources: RadarPayload['sources'] = [],
): RadarPayload => ({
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
  sources,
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

const focus = (over: Partial<NonNullable<RadarPayload['focus']>> = {}) => ({
  itemId: 'a',
  title: 'Item a',
  started: '2026-12-01T08:00:00Z',
  until: '2026-12-01T08:50:00Z',
  over: true,
  arrived: [],
  ...over,
})

function store(
  p: RadarPayload | null,
  tab: RadarTab = 'overview',
  group: OverviewGroup = 'priority',
) {
  const s = createStore()
  s.set(activeRemoteAtom, 'syv/vault')
  s.set(radarAtom, p)
  s.set(radarTabAtom, tab)
  s.set(overviewGroupAtom, group)
  return s
}

beforeEach(() => {
  run.mockReset()
  startAgent.mockReset()
  beginAgent.mockReset()
  messageAgent.mockReset()
  stopAgent.mockReset()
  // The chat's size and session are kept on this machine. Folded unless a
  // test opens it: open, it shows the next item a second time.
  localStorage.clear()
  localStorage.setItem('holi:radar:chatSize', JSON.stringify('folded'))
})

/** The chat open, as it is on a machine that never folded it. */
const openChat = () => localStorage.removeItem('holi:radar:chatSize')

test('shows Now, Next and what waits on others, and counts Later', () => {
  render(
    <Provider
      store={store(
        payload({
          now: [item('a')],
          next: [item('b')],
          waiting: [item('w')],
          later: [item('l1'), item('l2')],
        }),
      )}
    >
      <RadarView />
    </Provider>,
  )
  expect(screen.getByRole('region', { name: 'Now' })).toHaveTextContent('Item a')
  expect(screen.getByRole('region', { name: 'Next' })).toHaveTextContent('Item b')
  expect(screen.getByRole('region', { name: 'Waiting on others' })).toHaveTextContent('Item w')
  expect(screen.getByRole('button', { name: /Later/ })).toHaveTextContent('2')
  expect(screen.queryByText('Item l1')).toBeNull()
})

test('says when nothing needs you, and offers to add something', () => {
  render(
    <Provider store={store(payload())}>
      <RadarView />
    </Provider>,
  )
  expect(screen.getByText('Nothing needs you')).toBeInTheDocument()
  expect(screen.getAllByRole('button', { name: 'New task' }).length).toBeGreaterThan(0)
})

test('Done goes to main, and the view shows what main answers', async () => {
  const s = store(payload({ now: [item('a')] }))
  run.mockResolvedValueOnce(payload())
  render(
    <Provider store={s}>
      <RadarView />
    </Provider>,
  )
  await userEvent.click(screen.getByRole('button', { name: 'Done' }))
  expect(run).toHaveBeenCalledWith({
    remote: 'syv/vault',
    name: 'radar.done',
    paramsJson: JSON.stringify({ id: 'a' }),
  })
  expect(s.get(radarAtom)?.view.now).toEqual([])
})

test('Close with a note sends why and what Radar should know along with the close', async () => {
  const s = store(payload({ now: [item('a')] }))
  run.mockResolvedValueOnce(payload())
  render(
    <Provider store={s}>
      <RadarView />
    </Provider>,
  )
  await userEvent.click(screen.getByRole('button', { name: 'Close with a note' }))
  const dialog = await screen.findByRole('dialog', { name: 'Close with a note' })
  const done = within(dialog).getByRole('button', { name: 'Done' })
  expect(done).toBeDisabled()
  await userEvent.click(within(dialog).getByRole('radio', { name: 'The real task is elsewhere' }))
  await userEvent.type(
    within(dialog).getByRole('textbox', { name: 'What should Radar know?' }),
    'It is the Dash task on outlook-addin',
  )
  await userEvent.click(done)
  expect(run).toHaveBeenCalledWith({
    remote: 'syv/vault',
    name: 'radar.done',
    paramsJson: JSON.stringify({
      id: 'a',
      why: 'elsewhere',
      note: 'It is the Dash task on outlook-addin',
    }),
  })
  expect(s.get(radarAtom)?.view.now).toEqual([])
})

test('an item shows the earlier ones later work settled into it', async () => {
  const s = store({
    ...payload({ now: [item('b', { title: 'Harald demo' })] }),
    closed: [
      {
        id: 'a',
        title: 'Add the logging clause to the contract',
        source: 'chats',
        at: '2026-12-01T10:00:00Z',
        byRadar: true,
        into: 'b',
        reason: 'You sent Adam the contract on 1 Dec',
      },
    ],
  })
  s.set(shownItemAtom, 'b')
  run.mockResolvedValue(null)
  render(
    <Provider store={s}>
      <RadarView />
    </Provider>,
  )
  const earlier = await screen.findByRole('region', { name: 'Earlier in this work' })
  expect(earlier).toHaveTextContent('Add the logging clause to the contract')
  expect(earlier).toHaveTextContent('You sent Adam the contract on 1 Dec')
})

test("a project's New task asks for a note, and main writes it in that project", async () => {
  run.mockResolvedValue(payload())
  render(
    <Provider store={store({ ...payload(), projectNames: ['Memoctopus'] }, 'overview', 'project')}>
      <RadarView />
    </Provider>,
  )
  await userEvent.click(screen.getByRole('button', { name: 'New task in Memoctopus' }))
  await userEvent.type(
    screen.getByRole('textbox', { name: 'What needs doing?' }),
    'send Adam the offer{Enter}',
  )
  expect(run).toHaveBeenCalledWith({
    remote: 'syv/vault',
    name: 'radar.write',
    paramsJson: JSON.stringify({ note: 'send Adam the offer', project: 'Memoctopus' }),
  })
})

test('a note being written stands in its column until the task is made', () => {
  render(
    <Provider
      store={store(
        {
          ...payload(),
          projectNames: ['Memoctopus'],
          writing: [{ key: 'w1', note: 'send Adam the offer', project: 'Memoctopus', at: '' }],
        },
        'overview',
        'project',
      )}
    >
      <RadarView />
    </Provider>,
  )
  const column = screen.getByRole('region', { name: 'Memoctopus' })
  expect(column).toHaveTextContent('send Adam the offer')
  expect(column).toHaveTextContent('An agent is writing it up')
})

test('a card says how urgent it is and who to write', () => {
  const p = payload({
    now: [
      item('a', { stance: 'blocking', who: 'Anna', kind: 'message', due: '2020-01-01T09:00:00Z' }),
    ],
    followUps: [item('f', { kind: 'follow-up', who: 'Adam', title: 'No answer to: offer' })],
  })
  render(
    <Provider store={store(p, 'overview', 'priority')}>
      <RadarView />
    </Provider>,
  )
  const card = (title: string) => screen.getByText(title).closest('[data-slot="item"]')
  expect(card('Item a')).toHaveTextContent('Overdue')
  expect(card('Item a')).toHaveTextContent('Answer Anna')
  expect(card('No answer to: offer')).toHaveTextContent('Chase Adam')
})

test('the status tray names a source that stopped, before the next thing', () => {
  const failing: RadarPayload['sources'] = [
    {
      id: 'github',
      label: 'GitHub',
      state: 'failing',
      health: { error: 'offline' },
      sweeping: false,
    },
  ]
  render(
    <Provider store={store(payload({ now: [item('a')] }, failing))}>
      <RadarStatusItem />
    </Provider>,
  )
  expect(
    screen.getByRole('button', { name: 'Radar has a source that is not current' }),
  ).toBeInTheDocument()
})

test('a block whose time is up asks how it went, on the Overview', async () => {
  run.mockResolvedValue(payload())
  render(
    <Provider store={store({ ...payload(), focus: focus() }, 'overview')}>
      <RadarView />
    </Provider>,
  )
  expect(screen.getByText('Time is up. How did it go?')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Done' }))
  expect(run).toHaveBeenCalledWith({
    remote: 'syv/vault',
    name: 'radar.focusEnd',
    paramsJson: JSON.stringify({ outcome: 'done' }),
  })
})

test('blocked asks on whom, and says so to main', async () => {
  run.mockResolvedValue(payload())
  render(
    <Provider store={store({ ...payload(), focus: focus() }, 'overview')}>
      <RadarView />
    </Provider>,
  )
  await userEvent.click(screen.getByRole('button', { name: 'Blocked…' }))
  await userEvent.type(screen.getByRole('textbox', { name: 'Who you wait on' }), 'Anna{Enter}')
  expect(run).toHaveBeenCalledWith({
    remote: 'syv/vault',
    name: 'radar.focusEnd',
    paramsJson: JSON.stringify({ outcome: 'blocked', who: 'Anna' }),
  })
})

test('the status tray shows a block that is over, before a stopped source', () => {
  const failing: RadarPayload['sources'] = [
    { id: 'dash', label: 'Dash', state: 'failing', health: { error: 'x' }, sweeping: false },
  ]
  render(
    <Provider store={store({ ...payload({ now: [item('a')] }, failing), focus: focus() })}>
      <RadarStatusItem />
    </Provider>,
  )
  expect(screen.getByRole('button', { name: 'Focus block over' })).toBeInTheDocument()
})

test('a suggestion closes only on a yes, by its key', async () => {
  run.mockResolvedValue(payload())
  const proposal = {
    kind: 'close' as const,
    key: 'close:a@v1',
    id: 'a',
    version: 'v1',
    title: 'No answer to: Samlet overslag',
    source: 'mail' as const,
    reason: 'You sent Adam the contract on 28 Nov.',
    at: '2026-12-01T09:00:00Z',
  }
  render(
    <Provider store={store({ ...payload({ now: [item('a')] }), proposals: [proposal] })}>
      <RadarView />
    </Provider>,
  )
  const suggested = screen.getByRole('region', { name: 'Suggested by Radar' })
  expect(suggested).toHaveTextContent('You sent Adam the contract on 28 Nov.')
  expect(run).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'Close it' }))
  expect(run).toHaveBeenCalledWith({
    remote: 'syv/vault',
    name: 'radar.accept',
    paramsJson: JSON.stringify({ key: 'close:a@v1' }),
  })
})

test('Projects stand side by side, most pressing first, each counting its open items', () => {
  const p = payload({
    now: [item('a', { project: 'Memoctopus', stance: 'blocking', who: 'felipe' })],
    next: [item('b', { tier: 5 }), item('d', { project: 'Memoctopus', tier: 5 })],
    followUps: [
      item('c', { project: 'Memoctopus', title: 'No answer to: Samlet overslag', who: 'Adam' }),
    ],
  })
  render(
    <Provider store={store({ ...p, projectItems: 2 }, 'overview', 'project')}>
      <RadarView />
    </Provider>,
  )
  const columns = screen
    .getAllByRole('region')
    .filter((r) => ['Memoctopus', 'Not in a project'].includes(r.getAttribute('aria-label') ?? ''))
  expect(columns.map((c) => c.getAttribute('aria-label'))).toEqual([
    'Memoctopus',
    'Not in a project',
  ])
  const [memo, none] = columns
  expect(memo).toHaveTextContent('felipe waits on you · chase Adam')
  expect(memo).toHaveTextContent('Samlet overslag')
  expect(screen.getByLabelText('3 open, more than your 2')).toBeInTheDocument()
  expect(none).toHaveTextContent('Item b')
})

test("Each item carries its source's colour", () => {
  const p = payload({
    now: [item('a'), item('m', { source: 'mail', kind: 'message', title: 'A mail' })],
  })
  render(
    <Provider store={store(p, 'overview', 'priority')}>
      <RadarView />
    </Provider>,
  )
  const mark = (title: string) =>
    screen
      .getByText(title)
      .closest('[data-slot="item"]')
      ?.querySelector('[data-slot="item-media"] > span')
  expect(mark('Item a')).toHaveClass('bg-purple-600')
  expect(mark('A mail')).toHaveClass('bg-blue-600')
})

test("A mail opens in the system's Mail on its thread, an invite in Calendar on its day", async () => {
  const shown = vi.fn()
  function Apps() {
    useAppTarget('mail', (at) => shown('mail', at))
    useAppTarget('calendar', (at) => shown('calendar', at))
    return null
  }
  run.mockResolvedValue({ in: 'mail' })
  const p = payload({
    now: [
      item('mail:t1', { signalId: 'mail:t1', source: 'mail', kind: 'message', title: 'A mail' }),
      item('calendar:e1', {
        signalId: 'calendar:e1',
        source: 'calendar',
        kind: 'invite',
        title: 'An invite',
        due: '2026-12-03T09:00:00Z',
        url: 'https://calendar.google.com/e1',
      }),
    ],
  })
  render(
    <Provider store={store(p, 'overview', 'priority')}>
      <RadarView />
      <Apps />
    </Provider>,
  )
  await userEvent.click(screen.getByRole('button', { name: 'Open in Mail' }))
  await userEvent.click(screen.getByRole('button', { name: 'Open in Calendar' }))
  // Holi's own Mail is not where a mail opens.
  expect(shown.mock.calls).toEqual([['calendar', '2026-12-03T09:00:00Z']])
  expect(run).toHaveBeenCalledWith({
    remote: 'syv/vault',
    name: 'radar.reveal',
    paramsJson: JSON.stringify({ href: 'mail:t1' }),
  })
})

test("A web page opens in the system's browser, where the person is signed in", async () => {
  const opened = vi.fn(async () => undefined)
  const holi = window.holi
  Object.assign(window, { holi: { ...holi, openExternal: opened } })
  const p = payload({
    now: [
      item('github:pr1', { url: 'https://github.com/syv/holi/pull/1', title: 'A pull request' }),
    ],
  })
  render(
    <Provider store={store(p, 'overview', 'priority')}>
      <RadarView />
    </Provider>,
  )
  await userEvent.click(screen.getByRole('button', { name: 'Open in your browser' }))
  expect(opened).toHaveBeenCalledWith('https://github.com/syv/holi/pull/1')
  Object.assign(window, { holi })
})

test("A chase writes to whom it waits on in the system's mail app, the address found in the mail", async () => {
  capNames.mockReturnValue(['google.search'])
  const shown = vi.fn(async () => undefined)
  const holi = window.holi
  Object.assign(window, { holi: { ...holi, openExternal: shown } })
  const chase = item('chats:s1~0', {
    signalId: 'chats:s1',
    source: 'chats',
    kind: 'follow-up',
    title: 'Written OK from Syddjurs before the move',
    who: 'the Syddjurs admin',
    stance: 'waiting',
  })
  render(
    <Provider store={store(payload({ waiting: [chase] }), 'overview', 'priority')}>
      <RadarView />
    </Provider>,
  )
  run.mockResolvedValueOnce({ name: 'Chris Holm', email: 'chris@syddjurs.dk' })
  await userEvent.click(await screen.findByRole('button', { name: 'Write to the Syddjurs admin' }))
  await waitFor(() => expect(shown).toHaveBeenCalledWith('mailto:chris%40syddjurs.dk'))
  Object.assign(window, { holi })
  expect(run).toHaveBeenCalledWith({
    remote: 'syv/vault',
    name: 'radar.contact',
    paramsJson: JSON.stringify({ id: 'chats:s1~0' }),
  })
  capNames.mockReturnValue([])
})

test('A title opens the whole item, with its text read from its source', async () => {
  const p = payload({
    now: [
      item('tasks:T/a.md', { source: 'tasks', kind: 'task', title: 'Send the offer', who: 'Adam' }),
    ],
  })
  run.mockResolvedValueOnce({
    from: 'The task',
    text: 'The revised one, with **hosting**.',
    markdown: true,
  })
  render(
    <Provider store={store(p, 'overview', 'priority')}>
      <RadarView />
    </Provider>,
  )
  await userEvent.click(screen.getByRole('button', { name: 'Send the offer' }))
  const sheet = await screen.findByRole('dialog')
  expect(run).toHaveBeenCalledWith({
    remote: 'syv/vault',
    name: 'radar.details',
    paramsJson: JSON.stringify({ id: 'tasks:T/a.md' }),
  })
  expect(await within(sheet).findByText('hosting')).toHaveProperty('tagName', 'STRONG')
  expect(sheet).toHaveTextContent('Adam')
  expect(within(sheet).getByRole('button', { name: 'Done' })).toBeInTheDocument()
})

test('A conversation opens on how it was made, and copies the command that resumes it', async () => {
  const user = userEvent.setup()
  const p = payload({
    now: [item('chats:s1', { source: 'chats', kind: 'conversation', title: 'Mistral OCR' })],
  })
  run.mockResolvedValueOnce({
    from: 'The conversation',
    text: '**Its last turns**\n\n**You**\n\n> OCR the scanned pages too',
    markdown: true,
    resume: "cd '/w/flows' && claude --resume s1",
  })
  render(
    <Provider store={store(p, 'overview', 'priority')}>
      <RadarView />
    </Provider>,
  )
  await user.click(screen.getByRole('button', { name: 'Mistral OCR' }))
  const sheet = await screen.findByRole('dialog')
  expect(await within(sheet).findByText('OCR the scanned pages too')).toBeInTheDocument()
  await user.click(within(sheet).getByRole('button', { name: 'Copy the command that resumes it' }))
  expect(await navigator.clipboard.readText()).toBe("cd '/w/flows' && claude --resume s1")
})

test('The sheet opens where an item came from: the conversation, in Dash or the Claude app', async () => {
  const p = payload({
    now: [item('chats:s1', { source: 'chats', kind: 'conversation', title: 'Mistral OCR' })],
  })
  run.mockResolvedValueOnce(null)
  render(
    <Provider store={store(p, 'overview', 'priority')}>
      <RadarView />
    </Provider>,
  )
  await userEvent.click(screen.getByRole('button', { name: 'Mistral OCR' }))
  const sheet = await screen.findByRole('dialog')
  run.mockResolvedValueOnce({ in: 'claude' })
  // The header's, the first of the two: the card's own sits in the footer.
  await userEvent.click(within(sheet).getAllByRole('button', { name: 'Open the conversation' })[0]!)
  // Main opens it, Dash or `claude://`: nothing of Holi's starts.
  await waitFor(() =>
    expect(run).toHaveBeenCalledWith({
      remote: 'syv/vault',
      name: 'radar.conversation',
      paramsJson: JSON.stringify({ id: 'chats:s1' }),
    }),
  )
  expect(startAgent).not.toHaveBeenCalled()
})

test('A chase from a conversation writes from its card, and its sheet opens the conversation', async () => {
  capNames.mockReturnValue(['google.search'])
  const chase = item('chats:s1~0', {
    signalId: 'chats:s1',
    source: 'chats',
    kind: 'follow-up',
    title: 'Written OK from Syddjurs',
    who: 'Syddjurs',
    stance: 'waiting',
  })
  run.mockResolvedValueOnce(null)
  render(
    <Provider store={store(payload({ waiting: [chase] }), 'overview', 'priority')}>
      <RadarView />
    </Provider>,
  )
  await userEvent.click(await screen.findByRole('button', { name: 'Written OK from Syddjurs' }))
  const sheet = await screen.findByRole('dialog')
  expect(within(sheet).getByRole('button', { name: 'Open the conversation' })).toBeInTheDocument()
  expect(within(sheet).getByRole('button', { name: 'Write to Syddjurs' })).toBeInTheDocument()
  capNames.mockReturnValue([])
})

test('Closing work does not move the columns; Tidy up now ranks them again', async () => {
  const columns = () =>
    screen
      .getAllByRole('region')
      .map((r) => r.getAttribute('aria-label'))
      .filter((n) => n === 'Holi' || n === 'Memoctopus')
  const holiFirst = payload({
    now: [item('a', { project: 'Holi', tier: 1 }), item('b', { project: 'Memoctopus' })],
  })
  const memoFirst = payload({
    now: [item('b', { project: 'Memoctopus', tier: 1 })],
    next: [item('c', { project: 'Holi', tier: 5 })],
  })
  const s = store(holiFirst, 'overview', 'project')
  render(
    <Provider store={s}>
      <RadarView />
    </Provider>,
  )
  expect(columns()).toEqual(['Holi', 'Memoctopus'])
  act(() => s.set(radarAtom, memoFirst))
  expect(columns()).toEqual(['Holi', 'Memoctopus'])

  run.mockResolvedValueOnce(memoFirst)
  await userEvent.click(screen.getByRole('button', { name: 'Tidy up now' }))
  await vi.waitFor(() => expect(columns()).toEqual(['Memoctopus', 'Holi']))
})

test('A Dash task starts only with the context the person gives, before the brief', async () => {
  const p = payload({ now: [item('a', { title: 'Send the offer' })] })
  run
    .mockResolvedValueOnce({ projects: [{ id: 'p1', name: 'holi' }], suggested: 'p1', tasks: [] })
    .mockResolvedValueOnce({ taskId: 'd9', created: true })
  render(
    <Provider store={store(p, 'overview', 'priority')}>
      <RadarView />
    </Provider>,
  )
  await userEvent.click(screen.getByRole('button', { name: 'Send to an agent' }))
  await userEvent.click(screen.getByRole('radio', { name: 'Dash' }))
  expect(await screen.findByRole('combobox', { name: 'Dash project' })).toHaveTextContent('holi')
  const start = screen.getByRole('button', { name: 'Start in Dash' })
  expect(start).toBeDisabled()
  expect(screen.queryByRole('dialog', { name: 'Start a Dash task on this' })).toBeNull()
  await userEvent.type(
    screen.getByRole('textbox', { name: 'What should it know?' }),
    'Only the PDF.',
  )
  expect(start).toBeEnabled()
  await userEvent.click(start)
  const call = run.mock.calls.find((c) => (c[0] as { name: string }).name === 'radar.dash')
  const params = JSON.parse((call![0] as { paramsJson: string }).paramsJson) as {
    id: string
    project: string
    prompt: string
  }
  expect(params).toMatchObject({ id: 'a', project: 'p1' })
  expect(params.prompt.startsWith('Only the PDF.\n\n')).toBe(true)
  expect(params.prompt).toContain('From Radar (GitHub): Send the offer')
})

test('Sent to the Claude app, the prompt is written into a new chat there, and the choice is kept', async () => {
  const p = payload({ now: [item('a', { title: 'Send the offer' })] })
  run.mockResolvedValue({ ok: true })
  const { unmount } = render(
    <Provider store={store(p, 'overview', 'priority')}>
      <RadarView />
    </Provider>,
  )
  await userEvent.click(screen.getByRole('button', { name: 'Send to an agent' }))
  // A Holi agent first, Dash and the Claude app beside it.
  expect(screen.getByRole('radio', { name: 'A Holi agent' })).toBeChecked()
  await userEvent.click(screen.getByRole('radio', { name: 'The Claude app' }))
  // Only written in there, so nothing more is needed to send it.
  await userEvent.click(screen.getByRole('button', { name: 'Open in Claude' }))
  const call = run.mock.calls.find((c) => (c[0] as { name: string }).name === 'radar.inClaude')
  const { prompt } = JSON.parse((call![0] as { paramsJson: string }).paramsJson) as {
    prompt: string
  }
  expect(prompt).toContain('From Radar (GitHub): Send the offer')
  unmount()
  render(
    <Provider store={store(p, 'overview', 'priority')}>
      <RadarView />
    </Provider>,
  )
  await userEvent.click(screen.getByRole('button', { name: 'Send to an agent' }))
  expect(screen.getByRole('radio', { name: 'The Claude app' })).toBeChecked()
})

test('Sent elsewhere, an item’s Dash task is closed once the new start has gone through, if the person keeps it ticked', async () => {
  const p = payload({ now: [item('a', { dash: { task: 'd1', state: 'working' } })] })
  run.mockResolvedValue({ ok: true })
  render(
    <Provider store={store(p, 'overview', 'priority')}>
      <RadarView />
    </Provider>,
  )
  await userEvent.click(screen.getByRole('button', { name: 'Send to an agent' }))
  await userEvent.click(screen.getByRole('radio', { name: 'The Claude app' }))
  expect(
    screen.getByRole('checkbox', { name: 'Close its Dash task (archived in Dash)' }),
  ).toBeChecked()
  run.mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce(p)
  await userEvent.click(screen.getByRole('button', { name: 'Open in Claude' }))
  expect(run.mock.calls.map((c) => (c[0] as { name: string }).name)).toEqual([
    'radar.inClaude',
    'radar.closeDash',
  ])
})

test('A conversation’s card opens Send on the conversation; sent elsewhere, it says the chat stays', async () => {
  const chat = item('chats:s1', { signalId: 'chats:s1', source: 'chats', kind: 'conversation' })
  render(
    <Provider store={store(payload({ now: [chat] }), 'overview', 'priority')}>
      <RadarView />
    </Provider>,
  )
  await userEvent.click(screen.getByRole('button', { name: 'Send to an agent' }))
  expect(screen.getByRole('radio', { name: 'The Claude app' })).toBeChecked()
  expect(screen.getByText('This conversation is in the Claude app.')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('radio', { name: 'A Holi agent' }))
  expect(
    screen.getByText('Its conversation stays open in the Claude app: Holi cannot close it there.'),
  ).toBeInTheDocument()
  expect(screen.queryByRole('checkbox')).toBeNull()
})

test('A card has its actions along the bottom: a note on the left, open first and Done last on the right', () => {
  const p = payload({
    now: [item('a', { project: 'Holi', url: 'https://github.com/syv/holi/pull/1' })],
  })
  render(
    <Provider store={store(p, 'overview', 'project')}>
      <RadarView />
    </Provider>,
  )
  const card = within(screen.getByRole('region', { name: 'Holi' })).getByRole('listitem')
  const foot = card.querySelector<HTMLElement>('[data-slot="item-footer"]')!
  expect(
    within(foot)
      .getAllByRole('button')
      .map((b) => b.getAttribute('aria-label')),
  ).toEqual([
    'Close with a note',
    'Open in your browser',
    'Send to an agent',
    'Snooze',
    'More',
    'Done',
  ])
})

test('An item says what its Dash task does, with its question, and opens it in one click', async () => {
  const p = payload({
    now: [item('a', { dash: { task: 'd1', state: 'waiting', question: 'Which branch?' } })],
  })
  run.mockResolvedValueOnce({ taskId: 'd1', created: false })
  render(
    <Provider store={store(p, 'overview', 'priority')}>
      <RadarView />
    </Provider>,
  )
  const status = screen.getByRole('status', { name: 'Dash' })
  expect(status).toHaveTextContent('Dash needs an answer')
  expect(status).toHaveTextContent('Which branch?')
  await userEvent.click(within(status).getByRole('button', { name: 'Open in Dash' }))
  expect(run).toHaveBeenCalledWith({
    remote: 'syv/vault',
    name: 'radar.dash',
    paramsJson: JSON.stringify({ id: 'a' }),
  })
  // Sent again, it opens on Dash, which opens the task going rather than
  // starting one.
  await userEvent.click(screen.getByRole('button', { name: 'Send to an agent' }))
  expect(screen.getByRole('radio', { name: 'Dash' })).toBeChecked()
  expect(screen.getByText('A Dash task is on this already.')).toBeInTheDocument()
})

test('An item moves to another project from its menu, not by dragging', async () => {
  const p = {
    ...payload({ now: [item('a', { project: 'Holi' })] }),
    projectNames: ['Holi', 'Memoctopus'],
  }
  run.mockResolvedValueOnce(p)
  render(
    <Provider store={store(p, 'overview', 'project')}>
      <RadarView />
    </Provider>,
  )
  const holi = screen.getByRole('region', { name: 'Holi' })
  expect(holi.querySelector('[data-slot="kanban-item"]')).toBeNull()
  await userEvent.click(within(holi).getByRole('button', { name: 'More' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Move to project' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Memoctopus' }))
  expect(run).toHaveBeenCalledWith({
    remote: 'syv/vault',
    name: 'radar.place',
    paramsJson: JSON.stringify({ id: 'a', project: 'Memoctopus' }),
  })
})

test('Enlarging the start keeps what was written, and shows the whole prompt', async () => {
  const p = payload({ now: [item('a', { title: 'Send the offer' })] })
  run.mockResolvedValue({ projects: [{ id: 'p1', name: 'holi' }], suggested: 'p1', tasks: [] })
  render(
    <Provider store={store(p, 'overview', 'priority')}>
      <RadarView />
    </Provider>,
  )
  await userEvent.click(screen.getByRole('button', { name: 'Send to an agent' }))
  await userEvent.click(screen.getByRole('radio', { name: 'Dash' }))
  await userEvent.type(
    screen.getByRole('textbox', { name: 'What should it know?' }),
    'Only the PDF.',
  )
  await userEvent.click(screen.getByRole('button', { name: 'Edit the whole prompt' }))
  const full = await screen.findByRole('dialog', { name: 'Start a Dash task on this' })
  expect(
    within(full).getByRole('textbox', { name: 'What should it know? (required)' }),
  ).toHaveValue('Only the PDF.')
  expect(
    (within(full).getByRole('textbox', { name: "Radar's brief" }) as HTMLTextAreaElement).value,
  ).toContain('From Radar (GitHub): Send the offer')
})

test('a case stands at the top of its column with where the ball is, and its items carry it', async () => {
  const inCase = item('a', {
    project: 'Memoctopus',
    title: 'Login via Intra?',
    who: 'Brian',
    stance: 'blocking',
  })
  const kase = caseViews(
    [
      parseCase(
        'Radar/cases/rollekatalog.md',
        [
          '---',
          'project: Memoctopus',
          'items: [a]',
          'ball:',
          '  on: me',
          '  from: Brian',
          '  why: Brian asked about login; no reply since.',
          '  since: 2026-11-24',
          '  at: 2026-12-01T09:00:00Z',
          '---',
          '# Rollekatalog',
          '',
          '## Done when',
          '',
          '- [x] Login confirmed',
          '- [ ] Roles mapped',
          '',
          '## Log',
          '',
          '- 2026-11-24 · Brian → me: Asked whether login is only via Intra · [Mail](mail:t42)',
          '- 2026-11-25 · me → An agent: Started the fix · [Dash task](dash:d1)',
          '',
        ].join('\n'),
      ),
    ],
    [{ ...inCase, at: '2026-11-24T08:00:00Z' }],
    [],
  )
  const shown = vi.fn()
  function Apps() {
    useAppTarget('mail', (at) => shown(at))
    return null
  }
  run.mockResolvedValue(payload())
  render(
    <Provider
      store={store(
        { ...payload({ now: [inCase, item('b', { project: 'Memoctopus' })] }), cases: kase },
        'overview',
        'project',
      )}
    >
      <RadarView />
      <Apps />
    </Provider>,
  )
  const column = screen.getByRole('region', { name: 'Memoctopus' })
  await userEvent.click(within(column).getByRole('button', { name: 'Expand Rollekatalog' }))
  const card = within(column).getByRole('listitem', { name: 'Case: Rollekatalog' })
  expect(card).toHaveTextContent('On you')
  expect(within(card).getByRole('img', { name: 'Brian to you' })).toBeInTheDocument()
  expect(card).toHaveTextContent('1 of 2 done')
  // Its item keeps its own card, tagged with the case, which opens it.
  const tagged = within(column).getByText('Login via Intra?').closest('[role="listitem"]')!
  expect(
    within(tagged as HTMLElement).getByRole('button', { name: 'Case: Rollekatalog' }),
  ).toBeInTheDocument()

  await userEvent.click(within(card).getByRole('button', { name: 'Rollekatalog' }))
  const sheet = await screen.findByRole('dialog')
  expect(within(sheet).getByRole('status', { name: 'Where the ball is' })).toHaveTextContent(
    'Your turn',
  )
  expect(within(sheet).getByRole('region', { name: 'Who waits on whom' })).toHaveTextContent(
    'BrianWaits on you',
  )
  // What waits on you first, with when it last moved; nothing to chase.
  expect(sheet).toHaveTextContent(/Case · Memoctopus · updated/)
  expect(within(sheet).getByRole('region', { name: 'Yours' })).toHaveTextContent(
    /Login via Intra\?.*ago|Login via Intra\?.*on /,
  )
  expect(within(sheet).queryByRole('region', { name: 'To chase' })).toBeNull()
  const story = within(sheet).getByRole('region', { name: 'How it got here' })
  expect(within(story).getByRole('img', { name: 'Brian to you' })).toBeInTheDocument()
  // Newest first: reading down goes back in time.
  const told = story.textContent ?? ''
  expect(told.indexOf('Started the fix')).toBeLessThan(
    told.indexOf('Asked whether login is only via Intra'),
  )
  // Each step opens where it took place: the mail in the system's Mail, the
  // task in Dash.
  await userEvent.click(within(story).getByRole('button', { name: 'Mail' }))
  expect(shown).not.toHaveBeenCalled()
  expect(run).toHaveBeenCalledWith({
    remote: 'syv/vault',
    name: 'radar.reveal',
    paramsJson: JSON.stringify({ href: 'mail:t42' }),
  })
  await userEvent.click(within(story).getByRole('button', { name: 'Dash task' }))
  expect(run).toHaveBeenCalledWith({
    remote: 'syv/vault',
    name: 'radar.reveal',
    paramsJson: JSON.stringify({ href: 'dash:d1' }),
  })
  await userEvent.click(within(sheet).getByRole('button', { name: /Done when/ }))
  await userEvent.click(within(sheet).getByRole('checkbox', { name: 'Roles mapped' }))
  expect(run).toHaveBeenCalledWith({
    remote: 'syv/vault',
    name: 'radar.caseStep',
    paramsJson: JSON.stringify({
      path: 'Radar/cases/rollekatalog.md',
      step: 'Roles mapped',
      done: true,
    }),
  })
})

test('shows a case as strands: what can move now, with what waits for it under it', async () => {
  const lars = item('lars', {
    title: 'Lars confirms the admin',
    kind: 'follow-up',
    who: 'Lars',
    stance: 'waiting',
    unlocks: [{ id: 'admin', title: 'Admin connects the roles' }],
  })
  const admin = item('admin', {
    title: 'Admin connects the roles',
    kind: 'follow-up',
    who: 'the admin',
    stance: 'waiting',
    reason: 'Waits for: Lars confirms the admin',
    after: [{ id: 'lars', title: 'Lars confirms the admin' }],
  })
  const kase = caseViews(
    [parseCase('Radar/cases/strands.md', '---\nitems: [lars, admin]\n---\n# Strands\n')],
    [lars, admin],
    [],
  )
  run.mockResolvedValue(payload())
  render(
    <Provider store={store({ ...payload({ waiting: [lars], blocked: [admin] }), cases: kase })}>
      <RadarView />
    </Provider>,
  )
  // The one that holds the other up says so; the other is folded away.
  const waiting = screen.getByRole('region', { name: 'Waiting on others' })
  expect(waiting).toHaveTextContent('Unlocks 1')
  expect(waiting).not.toHaveTextContent('Admin connects the roles')

  const card = screen.getByRole('listitem', { name: 'Case: Strands' })
  await userEvent.click(within(card).getByRole('button', { name: 'Strands' }))
  const sheet = await screen.findByRole('dialog')
  const chase = within(sheet).getByRole('region', { name: 'To chase' })
  expect(chase).toHaveTextContent('To chase 1')
  expect(within(chase).getByRole('list', { name: 'Then' })).toHaveTextContent(
    'Admin connects the roles (the admin)',
  )
  // Nobody is chased for what cannot start yet.
  expect(within(sheet).getByRole('region', { name: 'Who waits on whom' })).not.toHaveTextContent(
    'the admin',
  )
})

test('a case starts minimized with its items folded in, and stays as it was left', async () => {
  const inCase = item('a', { project: 'Memoctopus', title: 'Login via Intra?' })
  const kase = caseViews(
    [
      parseCase(
        'Radar/cases/rollekatalog.md',
        ['---', 'project: Memoctopus', 'items: [a]', '---', '# Rollekatalog', ''].join('\n'),
      ),
    ],
    [inCase],
    [],
  )
  const radar = {
    ...payload({ now: [inCase, item('b', { project: 'Memoctopus', title: 'Not in it' })] }),
    cases: kase,
  }
  const first = render(
    <Provider store={store(radar, 'overview', 'project')}>
      <RadarView />
    </Provider>,
  )
  let column = screen.getByRole('region', { name: 'Memoctopus' })
  const card = within(column).getByRole('listitem', { name: 'Case: Rollekatalog' })
  expect(card).toHaveTextContent('1 open')
  expect(within(column).queryByText('Login via Intra?')).toBeNull()
  expect(within(column).getByText('Not in it')).toBeInTheDocument()
  await userEvent.click(within(column).getByRole('button', { name: 'Expand Rollekatalog' }))
  expect(within(column).getByText('Login via Intra?')).toBeInTheDocument()

  // Kept on this machine: the board drawn again still has it expanded.
  first.unmount()
  render(
    <Provider store={store(radar, 'overview', 'project')}>
      <RadarView />
    </Provider>,
  )
  column = screen.getByRole('region', { name: 'Memoctopus' })
  expect(within(column).getByText('Login via Intra?')).toBeInTheDocument()
  await userEvent.click(within(column).getByRole('button', { name: 'Minimize Rollekatalog' }))
  expect(within(column).queryByText('Login via Intra?')).toBeNull()
})

test('⌘ with the scroll wheel zooms at the pointer: the spot under it stays put both ways', () => {
  localStorage.clear()
  render(
    <Provider
      store={store(payload({ now: [item('a', { project: 'Memoctopus' })] }), 'overview', 'project')}
    >
      <RadarView />
    </Provider>,
  )
  const board = screen.getByRole('group', { name: 'Projects' })
  // jsdom lays nothing out: the board's sideways scroll area, and the page
  // that scrolls down, with the board's box where the two scrolls put it.
  const sideways = board.closest<HTMLElement>('[data-slot="scroll-area-viewport"]')!
  const page = document.createElement('div')
  page.style.overflowY = 'auto'
  Object.defineProperty(page, 'scrollHeight', { value: 2000 })
  Object.defineProperty(page, 'clientHeight', { value: 800 })
  sideways.parentElement!.replaceWith(page)
  page.append(sideways.parentElement!)
  sideways.scrollLeft = 500
  page.scrollTop = 300
  board.getBoundingClientRect = () => {
    const zoom = Number(board.style.zoom)
    return {
      left: 40 - sideways.scrollLeft,
      top: 100 - page.scrollTop,
      width: 2000 * zoom,
      height: 1000 * zoom,
    } as DOMRect
  }
  // The spot 860 px into the board and 500 down, under the pointer.
  const spot = () => {
    const box = board.getBoundingClientRect()
    const zoom = Number(board.style.zoom)
    return [box.left + 860 * zoom, box.top + 500 * zoom]
  }
  expect(spot()).toEqual([400, 300])
  fireEvent.wheel(board, { deltaY: 200, metaKey: true, clientX: 400, clientY: 300 })
  expect(Number(board.style.zoom)).toBeCloseTo(0.67, 2)
  const [x, y] = spot()
  expect(x).toBeCloseTo(400)
  expect(y).toBeCloseTo(300)
})

test('⌘ with the scroll wheel zooms the board, and Reset zoom puts it back', async () => {
  localStorage.clear()
  render(
    <Provider
      store={store(payload({ now: [item('a', { project: 'Memoctopus' })] }), 'overview', 'project')}
    >
      <RadarView />
    </Provider>,
  )
  const board = screen.getByRole('group', { name: 'Projects' })
  fireEvent.wheel(board, { deltaY: 200 })
  expect(screen.queryByRole('button', { name: /Reset zoom/ })).toBeNull()
  fireEvent.wheel(board, { deltaY: 200, metaKey: true })
  // Only the number shows; it is named for what clicking it does.
  expect(screen.getByRole('button', { name: 'Reset zoom to 100%' })).toHaveTextContent(/^67%$/)
  await userEvent.click(screen.getByRole('button', { name: /Reset zoom/ }))
  expect(screen.queryByRole('button', { name: /Reset zoom/ })).toBeNull()
})

/** Radar's capabilities as main answers them in the desk's tests: the log
 *  of receipts, and each other verb's answer by name. */
const answer = (by: Record<string, unknown> = {}, log: unknown[] = []) =>
  run.mockImplementation(async (input: unknown) => {
    const { name } = input as { name: string }
    return name === 'radar.log' ? { entries: log } : by[name]
  })

/** What a capability was asked, by name, in order. */
const calls = (name: string): unknown[] =>
  run.mock.calls
    .map((c) => c[0] as { name: string; paramsJson?: string })
    .filter((c) => c.name === name)
    .map((c) => (c.paramsJson === undefined ? undefined : JSON.parse(c.paramsJson)))

type Row = { id: string; state: 'needs-you' | 'working' | 'idle' }
/** The agent lists the vault's sessions: its list has loaded. */
const rows = (s: ReturnType<typeof store>, list: Row[]) =>
  act(() => {
    s.set(agentRows.atom as never, list.map((r) => ({ name: 'Radar', ...r })) as never)
    s.set(sessionsLoadedAtom, 'syv/vault')
  })

/** The conversations kept on this machine, by scope. */
const keepThreads = (threads: Record<string, { session: string }>) =>
  localStorage.setItem('holi:radar:threads', JSON.stringify({ 'syv/vault': threads }))

const anna = item('a', { title: 'Answer Anna', who: 'anna', project: 'Holi' })
const offer = item('b', { title: 'Write the offer' })

test('With no item, the input asks the scope’s conversation, briefed to act and to record its questions', async () => {
  openChat()
  answer()
  beginAgent.mockResolvedValue({ ok: true, session: 'r1' })
  const s = store(payload())
  render(
    <Provider store={s}>
      <RadarView />
    </Provider>,
  )
  const desk = screen.getByRole('complementary', { name: 'Radar chat' })
  expect(desk).toHaveTextContent('No conversation about all your work yet')
  expect(screen.getAllByRole('textbox', { name: 'Ask Radar' })).toHaveLength(1)
  await userEvent.type(
    within(desk).getByRole('textbox', { name: 'Ask Radar' }),
    'what can I close?{Enter}',
  )
  expect(beginAgent).toHaveBeenCalledTimes(1)
  expect(startAgent).not.toHaveBeenCalled()
  const { prompt } = beginAgent.mock.calls[0]![0] as { prompt: string }
  expect(prompt).toContain('holi radar list --brief')
  expect(prompt).toContain("--by chat --scope 'all'")
  expect(prompt).toContain('finished, not-mine, not-a-task, elsewhere, instead')
  expect(prompt).toContain('--until-item')
  expect(prompt).toContain("holi radar ask 'all'")
  expect(prompt).toContain('Do not ask "should I?"')
  expect(prompt.endsWith('What I want now: what can I close?')).toBe(true)
  expect(JSON.parse(localStorage.getItem('holi:radar:threads')!)).toEqual({
    'syv/vault': { all: { session: 'r1' } },
  })
  // Once the agent lists it, its terminal is the conversation.
  rows(s, [{ id: 'r1', state: 'working' }])
  expect(screen.getByRole('log', { name: 'Session r1' })).toBeInTheDocument()
  expect(within(desk).getByRole('status', { name: 'Chat state' })).toHaveTextContent('Working')
})

test('The chat shows what is next and where the ball is, and steps through the queue', async () => {
  openChat()
  const p = payload({
    now: [item('a', { title: 'Answer Anna' })],
    next: [item('b', { title: 'Write the offer' })],
    waiting: [
      item('dash:d3', { source: 'dash', kind: 'dash-task', dashState: 'working' }),
      item('c', { title: 'Bo owes a reply' }),
    ],
  })
  answer({ 'radar.done': payload({ now: [item('a', { title: 'Answer Anna' })] }) })
  // The board, so the items stand once outside the chat.
  render(
    <Provider store={store(p, 'time')}>
      <RadarView />
    </Provider>,
  )
  const next = screen.getByRole('region', { name: 'Next up' })
  expect(next).toHaveTextContent('1 of 2')
  expect(within(next).getByRole('status', { name: 'Where the ball is' })).toHaveTextContent(
    '2 on you1 agent working1 with others',
  )
  expect(within(next).getByRole('listitem')).toHaveTextContent('Answer Anna')
  await userEvent.click(within(next).getByRole('button', { name: 'The one after' }))
  expect(within(next).getByRole('listitem')).toHaveTextContent('Write the offer')
  expect(within(next).getByRole('button', { name: 'The one after' })).toBeDisabled()

  // Done on it is Radar's own Done.
  await userEvent.click(within(next).getByRole('button', { name: 'Done' }))
  expect(calls('radar.done')).toHaveLength(1)
  await vi.waitFor(() =>
    expect(within(next).getByRole('listitem')).toHaveTextContent('Answer Anna'),
  )
})

test('The next item says which project and which case it is in', async () => {
  openChat()
  answer()
  const a = item('a', { title: 'Answer Anna', project: 'Holi' })
  const b = item('b', { title: 'Write the offer' })
  const kase = caseViews(
    [parseCase('Radar/cases/portal.md', '---\nproject: Holi\nitems: [a]\n---\n# Portal\n')],
    [a],
    [],
  )
  render(
    <Provider store={store({ ...payload({ now: [a], next: [b] }), cases: kase }, 'time')}>
      <RadarView />
    </Provider>,
  )
  const next = screen.getByRole('region', { name: 'Next up' })
  const where = within(next).getByRole('group', { name: 'Where it belongs' })
  expect(where).toHaveTextContent('Holi')
  await userEvent.click(within(where).getByRole('button', { name: 'Case: Portal' }))
  expect(await screen.findByRole('dialog')).toHaveTextContent('Portal')
  await userEvent.keyboard('{Escape}')
  await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

  await userEvent.click(within(next).getByRole('button', { name: 'The one after' }))
  expect(within(next).getByRole('group', { name: 'Where it belongs' })).toHaveTextContent(
    'No project',
  )
  expect(within(next).queryByRole('button', { name: /^Case:/ })).toBeNull()
})

test('The card keeps the item it shows when an earlier one closes', async () => {
  openChat()
  answer()
  const a = item('a', { title: 'Answer Anna' })
  const b = item('b', { title: 'Write the offer' })
  const c = item('c', { title: 'Call Bo' })
  const s = store(payload({ now: [a], next: [b, c] }), 'time')
  render(
    <Provider store={s}>
      <RadarView />
    </Provider>,
  )
  const next = screen.getByRole('region', { name: 'Next up' })
  await userEvent.click(within(next).getByRole('button', { name: 'The one after' }))
  expect(within(next).getByRole('listitem')).toHaveTextContent('Write the offer')
  act(() => s.set(radarAtom, payload({ now: [b], next: [c] })))
  expect(within(next).getByRole('listitem')).toHaveTextContent('Write the offer')
  expect(next).toHaveTextContent('1 of 2')
})

test('Next up and the input keep to the scope chosen', async () => {
  openChat()
  answer()
  localStorage.setItem('holi:radar:deskScope', JSON.stringify({ 'syv/vault': 'project:Holi' }))
  render(
    <Provider store={store(payload({ now: [offer, anna], projects: ['Holi'] }), 'time')}>
      <RadarView />
    </Provider>,
  )
  const next = screen.getByRole('region', { name: 'Next up' })
  expect(next).toHaveTextContent('1 of 1')
  expect(within(next).getByRole('listitem')).toHaveTextContent('Answer Anna')
  expect(screen.getByRole('button', { name: 'Scope: Holi' })).toBeInTheDocument()
  expect(
    screen.getByRole('button', { name: 'About Answer Anna: ask the conversation instead' }),
  ).toBeInTheDocument()
})

test('A word about the item up next runs as a command: briefed to act, no tab, stopped once done', async () => {
  openChat()
  answer()
  stopAgent.mockResolvedValue({ ok: true })
  beginAgent.mockResolvedValue({ ok: true, session: 'i1' })
  const s = store(payload({ now: [anna], next: [offer], projects: ['Holi'] }), 'time')
  render(
    <Provider store={s}>
      <RadarView />
    </Provider>,
  )
  await userEvent.type(
    screen.getByRole('textbox', { name: 'Tell Radar about this' }),
    'Anna said Bo takes it{Enter}',
  )
  expect(beginAgent).toHaveBeenCalledTimes(1)
  expect(startAgent).not.toHaveBeenCalled()
  const { prompt } = beginAgent.mock.calls[0]![0] as { prompt: string }
  expect(prompt).toContain('`a`')
  expect(prompt).toContain('Answer Anna')
  expect(prompt).toContain("--by chat --scope 'project:Holi'")
  expect(prompt).toContain('my yes to act on it now')
  expect(prompt).not.toContain('Write the offer')
  expect(prompt.endsWith('My word: Anna said Bo takes it')).toBe(true)

  // It runs in the background, with no terminal of its own on screen.
  expect(screen.queryByRole('log', { name: 'Session i1' })).toBeNull()
  rows(s, [{ id: 'i1', state: 'working' }])
  rows(s, [{ id: 'i1', state: 'idle' }])
  await vi.waitFor(() => expect(stopAgent).toHaveBeenCalledWith({ session: 'i1' }))
  expect(s.get(commandsDoneAtom)['syv/vault']).toEqual([
    expect.objectContaining({ session: 'i1', itemId: 'a', text: 'Anna said Bo takes it' }),
  ])
})

test('A command that waits for a permission is offered in the conversation’s header', async () => {
  openChat()
  answer()
  beginAgent.mockResolvedValue({ ok: true, session: 'i1' })
  const s = store(payload({ now: [anna] }), 'time')
  render(
    <Provider store={s}>
      <RadarView />
    </Provider>,
  )
  await userEvent.type(
    screen.getByRole('textbox', { name: 'Tell Radar about this' }),
    'Mail Anna the offer{Enter}',
  )
  rows(s, [{ id: 'i1', state: 'needs-you' }])
  await userEvent.click(screen.getByRole('button', { name: 'A command asks your permission' }))
  expect(screen.getByRole('log', { name: 'Session i1' })).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Back to the conversation' }))
  expect(screen.queryByRole('log', { name: 'Session i1' })).toBeNull()
})

test('Slash commands go straight to Radar as the person’s, with no agent', async () => {
  openChat()
  const after = payload({ now: [anna], projects: ['Holi'] })
  answer({ 'radar.snooze': after, 'radar.done': after })
  render(
    <Provider store={store(after, 'time')}>
      <RadarView />
    </Provider>,
  )
  const input = screen.getByRole('textbox', { name: 'Tell Radar about this' })
  await userEvent.type(input, '/d')
  expect(
    screen.getAllByRole('option').map((o) => /^\/[a-z]+/.exec(o.textContent ?? '')?.[0]),
  ).toEqual(['/done', '/dash'])
  await userEvent.keyboard('{Enter}')
  expect(input).toHaveValue('/done ')
  await userEvent.type(input, 'not mine{Enter}')
  expect(calls('radar.done')).toEqual([
    { id: 'a', why: 'not-mine', by: 'you', scope: 'project:Holi' },
  ])
  await userEvent.type(input, '/snooze until we have a signed contract{Enter}')
  expect(calls('radar.snooze')).toEqual([
    { id: 'a', untilEvent: 'we have a signed contract', by: 'you', scope: 'project:Holi' },
  ])
  expect(beginAgent).not.toHaveBeenCalled()
})

test('The docked chat stacks its regions so none overlaps another', async () => {
  openChat()
  answer()
  render(
    <Provider store={store(payload({ now: [anna] }), 'time')}>
      <RadarView />
    </Provider>,
  )
  // Next up keeps its size; the conversation takes the rest; the input
  // stays at the bottom.
  const next = screen.getByRole('region', { name: 'Next up' })
  expect(next).toHaveClass('shrink-0')
  const column = next.parentElement!
  expect(column).toHaveClass('min-h-0', 'overflow-hidden')
  const conversation = next.nextElementSibling!
  expect(conversation).toHaveClass('min-h-24', 'flex-1')
  expect(conversation).toHaveTextContent('No conversation about all your work yet')
  expect(conversation.nextElementSibling).toHaveClass('shrink-0')
  // Folded, the conversation is its header, and the input stays at the
  // bottom.
  await userEvent.click(within(conversation as HTMLElement).getAllByRole('button')[0]!)
  expect(conversation).toHaveClass('shrink-0', 'mb-auto')
  expect(screen.queryByRole('region', { name: 'Feed' })).toBeNull()
})

test('Next up counts where the ball is in the chosen scope only', () => {
  openChat()
  answer()
  localStorage.setItem('holi:radar:deskScope', JSON.stringify({ 'syv/vault': 'project:Holi' }))
  const p = payload({
    now: [anna, item('x', { title: 'Elsewhere', project: 'Other' })],
    waiting: [item('w1', { project: 'Other' }), item('w2', { project: 'Other' })],
    projects: ['Holi', 'Other'],
  })
  render(
    <Provider store={store(p, 'time')}>
      <RadarView />
    </Provider>,
  )
  const next = screen.getByRole('region', { name: 'Next up' })
  expect(within(next).getByRole('status', { name: 'Where the ball is' })).toHaveTextContent(
    '1 on you0 with others',
  )
})

test('The older chats fold into the conversations of their scopes, and the rest are stopped', async () => {
  openChat()
  answer()
  stopAgent.mockResolvedValue({ ok: true })
  localStorage.setItem('holi:radar:chatSessions', JSON.stringify({ 'syv/vault': 'r1' }))
  localStorage.setItem(
    'holi:radar:itemChats',
    JSON.stringify({
      'syv/vault': {
        a: { session: 'i1', title: 'Answer Anna' },
        b: { session: 'i2', title: 'Write the offer' },
      },
    }),
  )
  const s = store(payload({ now: [anna], next: [offer], projects: ['Holi'] }), 'time')
  rows(s, [
    { id: 'r1', state: 'idle' },
    { id: 'i1', state: 'idle' },
    { id: 'i2', state: 'idle' },
  ])
  render(
    <Provider store={s}>
      <RadarView />
    </Provider>,
  )
  await vi.waitFor(() => expect(stopAgent).toHaveBeenCalledWith({ session: 'i2' }))
  expect(stopAgent).toHaveBeenCalledTimes(1)
  expect(JSON.parse(localStorage.getItem('holi:radar:threads')!)).toEqual({
    'syv/vault': { all: { session: 'r1' }, 'project:Holi': { session: 'i1' } },
  })
  expect(JSON.parse(localStorage.getItem('holi:radar:itemChats')!)).toEqual({})
  expect(screen.getByRole('log', { name: 'Session r1' })).toBeInTheDocument()
})

test('A conversation whose session ended is forgotten, and the next word starts a new one', async () => {
  openChat()
  answer()
  keepThreads({ all: { session: 'r1' } })
  beginAgent.mockResolvedValue({ ok: true, session: 'r2' })
  const s = store(payload(), 'time')
  rows(s, [{ id: 'r1', state: 'idle' }])
  render(
    <Provider store={s}>
      <RadarView />
    </Provider>,
  )
  expect(screen.getByRole('log', { name: 'Session r1' })).toBeInTheDocument()
  rows(s, [])
  expect(screen.queryByRole('log', { name: 'Session r1' })).toBeNull()
  await userEvent.type(screen.getByRole('textbox', { name: 'Ask Radar' }), 'Still there?{Enter}')
  expect(beginAgent).toHaveBeenCalledTimes(1)
  expect(messageAgent).not.toHaveBeenCalled()
})

test('A second word goes to the conversation that is there', async () => {
  openChat()
  answer()
  keepThreads({ all: { session: 'r1' } })
  messageAgent.mockResolvedValue({ ok: true })
  const s = store(payload(), 'time')
  rows(s, [{ id: 'r1', state: 'idle' }])
  render(
    <Provider store={s}>
      <RadarView />
    </Provider>,
  )
  await userEvent.type(screen.getByRole('textbox', { name: 'Ask Radar' }), 'And Bo?{Enter}')
  expect(messageAgent).toHaveBeenCalledWith({ session: 'r1', text: 'And Bo?' })
  expect(beginAgent).not.toHaveBeenCalled()
})

test('The folded rail flags a conversation that needs you, and opens on it', async () => {
  answer()
  keepThreads({ all: { session: 'r1' } })
  const s = store(payload({ now: [anna] }), 'time')
  rows(s, [{ id: 'r1', state: 'needs-you' }])
  render(
    <Provider store={s}>
      <RadarView />
    </Provider>,
  )
  expect(screen.queryByRole('log')).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'The Radar conversation needs you' }))
  expect(screen.getByRole('log', { name: 'Session r1' })).toBeInTheDocument()
})

test('A word about an item whose Dash task waits on the person answers that task', async () => {
  openChat()
  const asked = item('a', {
    title: 'Fix the import',
    dash: { task: 'd1', state: 'waiting', question: 'Which file?' },
  })
  const p = payload({ now: [asked] })
  answer({ 'radar.dash': { taskId: 'd1', created: false } })
  render(
    <Provider store={store(p, 'time')}>
      <RadarView />
    </Provider>,
  )
  expect(screen.getByRole('status', { name: 'Where the ball is' })).toHaveTextContent(
    '1 agent asks',
  )
  await userEvent.type(
    screen.getByRole('textbox', { name: 'Answer its Dash task' }),
    'The csv one{Enter}',
  )
  await vi.waitFor(() => expect(calls('radar.dash')).toHaveLength(1))
  expect(calls('radar.dash')[0]).toEqual({ id: 'a', task: 'd1', prompt: 'The csv one' })
  expect(beginAgent).not.toHaveBeenCalled()
  expect(messageAgent).not.toHaveBeenCalled()
})

test('An item goes to a Dash task that is there, with no project to pick', async () => {
  const p = payload({ now: [item('a', { title: 'Send the offer' })] })
  run
    .mockResolvedValueOnce({
      projects: [{ id: 'p1', name: 'holi' }],
      suggested: 'p1',
      tasks: [{ id: 'd4', name: 'Offer portal', project: 'holi' }],
    })
    .mockResolvedValueOnce({ taskId: 'd4', created: false })
  render(
    <Provider store={store(p, 'overview', 'priority')}>
      <RadarView />
    </Provider>,
  )
  await userEvent.click(screen.getByRole('button', { name: 'Send to an agent' }))
  await userEvent.click(screen.getByRole('radio', { name: 'Dash' }))
  await userEvent.click(await screen.findByRole('combobox', { name: 'Dash task' }))
  await userEvent.click(screen.getByRole('option', { name: 'Offer portal (holi)' }))
  expect(screen.queryByRole('combobox', { name: 'Dash project' })).toBeNull()
  await userEvent.type(
    screen.getByRole('textbox', { name: 'What should it know?' }),
    'Same job as the portal.',
  )
  await userEvent.click(screen.getByRole('button', { name: 'Send to that task' }))
  const call = run.mock.calls.find((c) => (c[0] as { name: string }).name === 'radar.dash')
  const params = JSON.parse((call![0] as { paramsJson: string }).paramsJson) as {
    task: string
    project?: string
    prompt: string
  }
  expect(params.task).toBe('d4')
  expect(params.project).toBeUndefined()
  expect(params.prompt.startsWith('Same job as the portal.')).toBe(true)
})

test('The chat folds and opens, and widens', async () => {
  openChat()
  answer()
  keepThreads({ all: { session: 'r1' } })
  const s = store(payload({ now: [item('a')] }), 'time')
  s.set(agentRows.atom as never, [{ id: 'r1', name: 'Radar', state: 'idle' }])
  render(
    <Provider store={s}>
      <RadarView />
    </Provider>,
  )

  await userEvent.click(screen.getByRole('button', { name: 'Fold the chat away' }))
  expect(screen.queryByRole('log', { name: 'Session r1' })).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Open the Radar chat' }))
  expect(screen.getByRole('log', { name: 'Session r1' })).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Make the chat wider' }))
  expect(screen.getByRole('button', { name: 'Make the chat narrower' })).toBeInTheDocument()
  // The conversation folds to its header.
  await userEvent.click(screen.getByRole('button', { name: 'Conversation about all your work' }))
  expect(screen.queryByRole('log', { name: 'Session r1' })).toBeNull()
})
