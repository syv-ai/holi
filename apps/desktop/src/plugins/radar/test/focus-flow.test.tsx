/**
 * Radar's Focus tab with workflows (renderer/focus/): a card's step line and
 * why it is at its step; the step's action as the card's one primary
 * button, with its place beside it; Send going to the step's place; a step
 * that came back to the person standing as a return once, opening its
 * place; and steering the step, the workflow, and Needs more information
 * from the card's menu, each with Undo. Main's capabilities are faked.
 */
import { act, render, screen, waitFor, within } from '@/test/render'
import userEvent from '@testing-library/user-event'
import { Provider, createStore } from 'jotai'
import { beforeEach, expect, test, vi } from 'vitest'
import { activeRemoteAtom } from '@/plugin-api'
import type { RadarPayload } from '../main/radar'
import type { Item } from '../shared/rank'
import type { Ball, FlowView, StepAction, StepId } from '../shared/workflow'
import { RadarView } from '../renderer/radar-view'
import { radarAtom, radarTabAtom, type RadarTab } from '../renderer/state'

const run = vi.hoisted(() => vi.fn())
vi.mock('@/lib/trpc', () => ({
  trpc: {
    cap: {
      run: { mutate: (input: unknown) => run(input) },
      names: { query: async () => [] },
    },
  },
}))

/** Every toast said, with its action and description. */
const toasts = vi.hoisted(
  () =>
    [] as {
      text: string
      action?: { label: string; onClick: () => void }
      description?: unknown
    }[],
)
vi.mock('sonner', async (original) => {
  const real = await original<typeof import('sonner')>()
  const toast = Object.assign(
    (
      text: string,
      opts?: { action?: { label: string; onClick: () => void }; description?: unknown },
    ) => {
      toasts.push({
        text,
        ...(opts?.action === undefined ? {} : { action: opts.action }),
        ...(opts?.description === undefined ? {} : { description: opts.description }),
      })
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

const openExternal = vi.fn()

beforeEach(() => {
  run.mockReset()
  beginAgent.mockReset()
  openExternal.mockReset()
  toasts.length = 0
  localStorage.clear()
  // @ts-expect-error — the preload bridge is not typed onto window in tests.
  window.holi = { openExternal }
})

const STEPS: { id: StepId; title: string }[] = [
  { id: 'build', title: 'Build' },
  { id: 'review', title: 'Review' },
  { id: 'test', title: 'Test' },
  { id: 'pr', title: 'Pull request' },
  { id: 'merge', title: 'Merge' },
  { id: 'deploy', title: 'Deploy' },
]

const PLACES = {
  dash: 'Open in Dash',
  preview: 'Open the preview',
  github: 'Open on GitHub',
} as const

/** A code-change step, as main draws it. */
const flow = (
  step: StepId,
  ball: Ball,
  over: Partial<FlowView> & { at?: keyof typeof PLACES } = {},
): FlowView => {
  const index = STEPS.findIndex((s) => s.id === step)
  const { at = 'dash', ...rest } = over
  return {
    workflow: 'code-change',
    step,
    title: STEPS[index]!.title,
    index,
    total: STEPS.length,
    steps: STEPS,
    ball,
    line: `Why it is at ${step}`,
    action: null,
    place: { kind: at, label: PLACES[at] },
    ...rest,
  }
}

const TESTED: StepAction = { id: 'tested', label: 'Mark tested' }

/** An issue at a step. */
const issue = (id: string, f: FlowView, over: Partial<Item> = {}): Item =>
  item(id, { kind: 'issue', source: 'github', title: `Fix ${id}`, flow: f, ...over })

/** A receipt for the newest change to `itemId`, which Undo takes back. */
const undoable = (itemId: string) => ({
  entries: [
    {
      id: 'r1',
      at: '2026-12-08T09:00:00Z',
      by: 'you',
      verb: 'step',
      text: 'x',
      itemId,
      undoable: true,
    },
  ],
})

test('a card with a workflow shows its step and why, and a plain card shows as before', () => {
  answer()
  show(
    payload({
      now: [
        issue(
          'a',
          flow('test', 'you', { line: 'Test it at localhost:5173', action: TESTED, at: 'preview' }),
        ),
        item('b', { title: 'Answer Anna' }),
      ],
    }),
  )
  const card = screen.getByRole('listitem', { name: 'Fix a' })
  expect(card).toHaveTextContent('Test · 3 of 6')
  expect(card).toHaveTextContent('Test it at localhost:5173')
  expect(card).not.toHaveTextContent('Due today')
  const plain = screen.getByRole('listitem', { name: 'Answer Anna' })
  expect(plain).toHaveTextContent('Due today')
  expect(plain).not.toHaveTextContent(/of 6/)
})

test('a step line that says nothing of its own leaves the card its reason', () => {
  answer()
  show(
    payload({
      now: [
        issue(
          'a',
          flow('build', 'you', { line: 'Not started: Send starts it in Dash', quiet: true }),
          { reason: 'Asked by Anna in the standup' },
        ),
      ],
    }),
  )
  const card = screen.getByRole('listitem', { name: 'Fix a' })
  expect(card).toHaveTextContent('Asked by Anna in the standup')
  expect(card).not.toHaveTextContent('Not started')
})

test('the step’s action is the card’s one primary button; Mark tested is said with Undo', async () => {
  run.mockImplementation(async (input: unknown) => {
    const { name } = input as { name: string }
    if (name === 'radar.log') return undoable('a')
    return name === 'radar.step' ? payload() : undefined
  })
  show(payload({ now: [issue('a', flow('test', 'you', { action: TESTED, at: 'preview' }))] }))
  const card = screen.getByRole('listitem', { name: 'Fix a' })
  expect(within(card).queryByRole('button', { name: 'Send Fix a' })).toBeNull()
  await userEvent.click(within(card).getByRole('button', { name: 'Mark tested' }))
  await waitFor(() => expect(toasts.some((t) => t.text === 'Marked tested')).toBe(true))
  expect(calls('radar.step')).toEqual([
    { id: 'a', to: 'next', tested: true, by: 'you', scope: 'all' },
  ])
  expect(toasts.find((t) => t.text === 'Marked tested')!.action?.label).toBe('Undo')
})

test('Open the PR and Merge are main’s to do, told which action and step, and main opens the page', async () => {
  answer({
    'radar.act': { ok: true, opened: 'https://github.com/syv/holi/pull/9' },
    'radar.state': payload(),
  })
  show(
    payload({
      now: [
        issue('a', flow('merge', 'you', { action: { id: 'merge', label: 'Merge' }, at: 'github' })),
      ],
    }),
  )
  await userEvent.click(screen.getByRole('button', { name: 'Merge' }))
  await waitFor(() => expect(toasts.some((t) => t.text === 'Merged')).toBe(true))
  expect(calls('radar.act')).toEqual([
    { id: 'a', action: 'merge', step: 'merge', by: 'you', scope: 'all' },
  ])
  // Main opened it already: the window does not open it a second time.
  expect(openExternal).not.toHaveBeenCalled()
  expect(calls('radar.state')).toHaveLength(1)
})

test('a second click while the action is under way does nothing', async () => {
  let finish: (v: unknown) => void = () => undefined
  run.mockImplementation(async (input: unknown) => {
    const { name } = input as { name: string }
    if (name === 'radar.act') return new Promise((resolve) => (finish = resolve))
    return name === 'radar.state' ? payload() : undefined
  })
  show(
    payload({
      now: [issue('a', flow('pr', 'you', { action: { id: 'open-pr', label: 'Open the PR' } }))],
    }),
  )
  const button = screen.getByRole('button', { name: 'Open the PR' })
  await userEvent.click(button)
  await waitFor(() => expect(button).toBeDisabled())
  await userEvent.click(button)
  expect(calls('radar.act')).toHaveLength(1)
  act(() => finish({ ok: true }))
  await waitFor(() =>
    expect(toasts.some((t) => t.text === 'Its Dash task opens the pull request')).toBe(true),
  )
  expect(calls('radar.act')).toHaveLength(1)
})

test('a refused action says so, and nothing moves', async () => {
  answer({ 'radar.act': { ok: false } })
  show(
    payload({
      now: [issue('a', flow('pr', 'you', { action: { id: 'open-pr', label: 'Open the PR' } }))],
    }),
  )
  await userEvent.click(screen.getByRole('button', { name: 'Open the PR' }))
  await waitFor(() => expect(toasts.map((t) => t.text)).toContain('Could not do that: Open the PR'))
  expect(calls('radar.state')).toEqual([])
})

test('the place beside the action opens the preview, as main resolves it, and the card stays', async () => {
  answer({ 'radar.where': { kind: 'url', url: 'http://localhost:5173' } })
  show(payload({ now: [issue('a', flow('test', 'you', { action: TESTED, at: 'preview' }))] }))
  await userEvent.click(screen.getByRole('button', { name: 'Open the preview' }))
  await waitFor(() => expect(openExternal).toHaveBeenCalledWith('http://localhost:5173'))
  expect(calls('radar.where')).toEqual([{ id: 'a' }])
  expect(cardTitles()).toEqual(['Fix a'])
})

/** A pull request of mine ready to merge, its Dash task's preview offered
 *  beside GitHub. */
const readyWithPreview = () =>
  issue(
    'a',
    flow('merge', 'you', {
      action: { id: 'merge', label: 'Merge' },
      at: 'github',
      preview: { label: 'Open the preview', running: false, where: 'localhost:7473' },
    }),
    { kind: 'pull-request' },
  )

test('at Merge, the preview is a second place beside GitHub, started by main and opened once', async () => {
  let finish: (v: unknown) => void = () => undefined
  run.mockImplementation(async (input: unknown) => {
    const { name } = input as { name: string }
    if (name === 'radar.where') return new Promise((resolve) => (finish = resolve))
    return name === 'radar.log' ? { entries: [] } : undefined
  })
  show(payload({ now: [readyWithPreview()] }))
  const card = screen.getByRole('listitem', { name: 'Fix a' })
  expect(within(card).getByRole('button', { name: 'Open on GitHub' })).toBeInTheDocument()
  expect(within(card).getByRole('button', { name: 'Merge' })).toBeInTheDocument()
  const button = within(card).getByRole('button', { name: 'Open the preview' })
  await userEvent.click(button)
  await waitFor(() => expect(button).toBeDisabled())
  await userEvent.click(button)
  expect(calls('radar.where')).toEqual([{ id: 'a', preview: true }])
  act(() => finish({ kind: 'url', url: 'http://localhost:7473' }))
  await waitFor(() => expect(openExternal).toHaveBeenCalledWith('http://localhost:7473'))
  expect(openExternal).toHaveBeenCalledTimes(1)
  expect(toasts.map((t) => t.text)).toContain('Started the preview at localhost:7473')
  expect(calls('radar.act')).toEqual([])
  expect(cardTitles()).toEqual(['Fix a'])
  await waitFor(() => expect(button).toBeEnabled())
})

test('a preview that could not start says so, and the card stays as it is', async () => {
  run.mockImplementation(async (input: unknown) => {
    const { name } = input as { name: string }
    if (name === 'radar.where') throw new Error('Frontend has no port to open')
    return name === 'radar.log' ? { entries: [] } : undefined
  })
  show(payload({ now: [readyWithPreview()] }))
  await userEvent.click(screen.getByRole('button', { name: 'Open the preview' }))
  await waitFor(() =>
    expect(toasts.map((t) => t.text)).toContain(
      'Could not open the preview: Frontend has no port to open',
    ),
  )
  expect(openExternal).not.toHaveBeenCalled()
  expect(cardTitles()).toEqual(['Fix a'])
  expect(screen.getByRole('button', { name: 'Merge' })).toBeEnabled()
})

test('a port somebody else holds is the toast’s title, who holds it below, and no action', async () => {
  const refusal = [
    'Port 10300 (Backend) is already in use by something Dash did not start.',
    'Held by python3.1 in …/.claude/worktrees/date-picker-input-87f (pid 49443).',
    'Stop it, then open the preview again.',
  ]
  run.mockImplementation(async (input: unknown) => {
    const { name } = input as { name: string }
    if (name === 'radar.where') throw new Error(refusal.join('\n'))
    return name === 'radar.log' ? { entries: [] } : undefined
  })
  show(payload({ now: [readyWithPreview()] }))
  await userEvent.click(screen.getByRole('button', { name: 'Open the preview' }))
  await waitFor(() => expect(toasts.map((t) => t.text)).toContain(refusal[0]))
  const said = toasts.find((t) => t.text === refusal[0])!
  expect(said.action).toBeUndefined()
  // Kept as lines.
  const { container } = render(<>{said.description as React.ReactNode}</>)
  expect(container.textContent).toBe(refusal.slice(1).join('\n'))
  expect(container.querySelector('.whitespace-pre-wrap')).not.toBeNull()
  expect(openExternal).not.toHaveBeenCalled()
})

test('a step with no preview offers none', () => {
  answer()
  show(
    payload({
      now: [
        issue('a', flow('merge', 'you', { action: { id: 'merge', label: 'Merge' }, at: 'github' })),
      ],
    }),
  )
  expect(screen.getByRole('button', { name: 'Open on GitHub' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Open the preview' })).toBeNull()
})

test('the place in Dash opens the item’s Dash task', async () => {
  answer({ 'radar.dash': { taskId: 'd1', created: false } })
  const note = {
    step: 'review' as const,
    text: 'Two findings',
    at: '2026-12-08T10:00:00Z',
    ok: false,
  }
  show(
    payload({
      now: [
        issue(
          'a',
          flow('review', 'you', { note, action: { id: 'review-again', label: 'Review again' } }),
          { dash: { task: 'd1', state: 'idle' } },
        ),
      ],
    }),
  )
  await userEvent.click(screen.getByRole('button', { name: 'Open in Dash' }))
  await waitFor(() => expect(calls('radar.dash')).toEqual([{ id: 'a' }]))
  expect(calls('radar.where')).toEqual([])
})

test('Send with no action goes to the step’s place, and the card leaves its slot', async () => {
  answer({ 'radar.where': { kind: 'url', url: 'https://github.com/syv/holi/pull/9' } })
  show(
    payload({
      now: [issue('a', flow('merge', 'you', { at: 'github' })), item('b')],
    }),
  )
  await userEvent.click(screen.getByRole('button', { name: 'Send Fix a' }))
  expect(cardTitles()).toEqual(['Item b'])
  await waitFor(() =>
    expect(openExternal).toHaveBeenCalledWith('https://github.com/syv/holi/pull/9'),
  )
  expect(toasts.map((t) => t.text)).toContain('Opened where its step happens')
})

test('a step at an agent or the world takes no open slot', () => {
  answer()
  show(
    payload({
      now: [issue('a', flow('review', 'agent')), issue('b', flow('deploy', 'world')), item('c')],
    }),
  )
  expect(cardTitles()).toEqual(['Item c'])
})

test('a step that comes back to the person stands as a return once, and opens its place', async () => {
  answer({ 'radar.where': { kind: 'url', url: 'http://localhost:5173' } })
  const s = show(payload({ now: [issue('a', flow('review', 'agent')), item('b')] }))
  expect(screen.queryByRole('region', { name: 'What came back' })).toBeNull()

  // The review passed: Radar moved it on to the person's test.
  act(() => {
    s.set(
      radarAtom,
      payload({
        now: [
          issue(
            'a',
            flow('test', 'you', {
              line: 'Test it at localhost:5173',
              action: TESTED,
              at: 'preview',
            }),
          ),
          item('b'),
        ],
      }),
    )
  })
  const back = screen.getByRole('region', { name: 'What came back' })
  expect(within(back).getByRole('listitem', { name: 'Fix a' })).toHaveTextContent(
    'Test: Test it at localhost:5173',
  )
  // Standing as a return, it takes no open slot.
  expect(cardTitles()).toEqual(['Item b'])

  await userEvent.click(within(back).getByRole('button', { name: 'Open Fix a' }))
  await waitFor(() => expect(openExternal).toHaveBeenCalledWith('http://localhost:5173'))
  expect(screen.queryByRole('region', { name: 'What came back' })).toBeNull()
  expect(cardTitles()).toEqual(['Fix a', 'Item b'])
  const seen = JSON.parse(localStorage.getItem('holi:radar:focusSteps')!)[VAULT]
  expect(seen).toEqual({ a: 'flow:a:test@#you' })
})

test('a step seen for the first time is an open task, not a return', () => {
  answer()
  show(payload({ now: [issue('a', flow('merge', 'you', { at: 'github' }))] }))
  expect(screen.queryByRole('region', { name: 'What came back' })).toBeNull()
  expect(cardTitles()).toEqual(['Fix a'])
  expect(JSON.parse(localStorage.getItem('holi:radar:focusSteps')!)[VAULT]).toEqual({
    a: 'flow:a:merge@#you',
  })
})

test('steering from the menu: on, back, to a step, into another workflow, each with Undo', async () => {
  const at = issue('a', flow('test', 'you', { action: TESTED, at: 'preview' }))
  const moved = payload({ now: [issue('a', flow('merge', 'you', { at: 'github' }))] })
  run.mockImplementation(async (input: unknown) => {
    const { name } = input as { name: string }
    if (name === 'radar.log') return undoable('a')
    return name === 'radar.step' || name === 'radar.workflow' ? moved : undefined
  })
  show(payload({ now: [at] }))
  const menu = async () => {
    await userEvent.click(screen.getByRole('button', { name: 'More for Fix a' }))
  }

  await menu()
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Next step' }))
  await waitFor(() => expect(toasts.map((t) => t.text)).toContain('On to the next step'))
  expect(calls('radar.step')).toEqual([{ id: 'a', to: 'next', by: 'you', scope: 'all' }])
  expect(toasts.find((t) => t.text === 'On to the next step')!.action?.label).toBe('Undo')
  // Where the person steered it is no return.
  expect(screen.queryByRole('region', { name: 'What came back' })).toBeNull()

  await menu()
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Back a step' }))
  await waitFor(() => expect(calls('radar.step')).toHaveLength(2))
  expect(calls('radar.step')[1]).toEqual({ id: 'a', to: 'back', by: 'you', scope: 'all' })

  await menu()
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Go to step' }))
  // Where it is now cannot be chosen again.
  expect(await screen.findByRole('menuitem', { name: 'Merge' })).toHaveAttribute('data-disabled')
  await userEvent.click(screen.getByRole('menuitem', { name: 'Build' }))
  await waitFor(() => expect(calls('radar.step')).toHaveLength(3))
  expect(calls('radar.step')[2]).toEqual({ id: 'a', to: 'build', by: 'you', scope: 'all' })

  await menu()
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Switch workflow' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Plain' }))
  await waitFor(() => expect(calls('radar.workflow')).toHaveLength(1))
  expect(calls('radar.workflow')[0]).toEqual({
    id: 'a',
    workflow: 'plain',
    by: 'you',
    scope: 'all',
  })
  await waitFor(() => expect(toasts.map((t) => t.text)).toContain('Now Plain'))
})

test('a plain task can be put into a workflow, and has no steps to steer', async () => {
  answer({ 'radar.workflow': payload() })
  show(payload({ now: [item('a', { title: 'Answer Anna' })] }))
  await userEvent.click(screen.getByRole('button', { name: 'More for Answer Anna' }))
  expect(screen.queryByRole('menuitem', { name: 'Next step' })).toBeNull()
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Switch workflow' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Code change' }))
  await waitFor(() =>
    expect(calls('radar.workflow')).toEqual([
      { id: 'a', workflow: 'code-change', by: 'you', scope: 'all' },
    ]),
  )
})

test('Needs more information snoozes the task until the person named writes', async () => {
  run.mockImplementation(async (input: unknown) => {
    const { name } = input as { name: string }
    if (name === 'radar.log') return undoable('a')
    return name === 'radar.snooze' ? payload() : undefined
  })
  show(payload({ now: [issue('a', flow('test', 'you', { action: TESTED, at: 'preview' }))] }))
  await userEvent.click(screen.getByRole('button', { name: 'More for Fix a' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Needs more information…' }))
  const dialog = await screen.findByRole('dialog')
  await userEvent.type(
    within(dialog).getByRole('textbox', { name: 'Who has to tell you more?' }),
    'Bo',
  )
  await userEvent.click(within(dialog).getByRole('button', { name: 'Snooze until they write' }))
  await waitFor(() =>
    expect(calls('radar.snooze')).toEqual([
      { id: 'a', untilPerson: 'Bo', by: 'you', scope: 'all' },
    ]),
  )
  await waitFor(() => expect(toasts.map((t) => t.text)).toContain('Waits until Bo writes'))
  expect(screen.queryByRole('dialog')).toBeNull()
})

test('work Radar closed as merged comes back once, and its close can be undone from there', async () => {
  run.mockImplementation(async (input: unknown) => {
    const { name } = input as { name: string }
    if (name === 'radar.log') {
      return {
        entries: [
          {
            id: 'r9',
            at: '2026-12-08T09:00:00Z',
            by: 'radar',
            verb: 'done',
            text: 'Closed “Fix a”: its pull request merged',
            itemId: 'a',
            undoable: true,
          },
        ],
      }
    }
    return name === 'radar.state' ? payload() : undefined
  })
  const s = show(payload({ now: [issue('a', flow('merge', 'you', { at: 'github' }))] }))
  act(() => {
    s.set(radarAtom, {
      ...payload(),
      closed: [
        {
          id: 'a',
          title: 'Fix a',
          source: 'github',
          at: '2026-12-08T09:00:00Z',
          byRadar: true,
          reason: 'Merged',
        },
      ],
    })
  })
  const back = screen.getByRole('region', { name: 'What came back' })
  expect(within(back).getByRole('listitem', { name: 'Fix a' })).toHaveTextContent(
    'Merged, and done',
  )
  await userEvent.click(within(back).getByRole('button', { name: 'Open Fix a' }))
  await waitFor(() => expect(toasts.some((t) => t.text === 'Merged, and done')).toBe(true))
  const toast = toasts.find((t) => t.text === 'Merged, and done')!
  expect(toast.action?.label).toBe('Undo')
  toast.action!.onClick()
  await waitFor(() => expect(calls('radar.undo')).toEqual([{ id: 'r9' }]))
})
