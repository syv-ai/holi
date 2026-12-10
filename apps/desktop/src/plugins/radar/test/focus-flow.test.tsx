/**
 * Radar's Focus tab with workflows (renderer/focus/): a card's step line and
 * why it is at its step; where the task lives above its title, which opens
 * the task itself; the step's action as the card's one primary button, in
 * words, with its place beside it and no field; Send going to the step's
 * place; a review looked over in its preview, its pull request or Dash; a
 * step that came back to the person standing as a return once, opening its
 * place; steering the step from the step line's menu (any step at once, a
 * step skipped or brought back, added or taken out, not code work) and
 * Waiting on someone from the card's short menu, each with Undo; a workflow
 * Radar guessed settled from the card; the path's slash commands in the
 * chat. Main's capabilities are faked.
 */
import { act, render, screen, waitFor, within } from '@/test/render'
import userEvent from '@testing-library/user-event'
import { Provider, createStore } from 'jotai'
import { beforeEach, expect, test, vi } from 'vitest'
import { activeRemoteAtom } from '@/plugin-api'
import type { RadarPayload } from '../main/radar'
import type { Item } from '../shared/rank'
import type { FlowView, StepAction, StepId } from '../shared/workflow'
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
  ball: FlowView['ball'],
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

test('where the task lives is one line above its title: project and case, the project alone, or nothing', () => {
  answer()
  const login = item('c', { title: 'Fix login', project: 'Holi' })
  show({
    ...payload({ now: [login, item('d', { title: 'Plan', project: 'Holi' }), item('e')] }),
    cases: [
      {
        path: 'Cases/login.md',
        title: 'Login',
        project: 'Holi',
        done: false,
        summary: '',
        items: [],
        steps: [],
        log: [],
        turn: { on: 'me', why: 'x', by: 'rule' },
        progress: { done: 0, total: 1 },
        open: [login],
        gone: [],
      },
    ],
  })
  const card = screen.getByRole('listitem', { name: 'Fix login' })
  // First on the card, before the title.
  expect(card.textContent!.startsWith('Holi · LoginFix login')).toBe(true)
  expect(screen.getByRole('listitem', { name: 'Plan' }).textContent!.startsWith('HoliPlan')).toBe(
    true,
  )
  expect(screen.getByRole('listitem', { name: 'Item e' }).textContent!.startsWith('Item e')).toBe(
    true,
  )
  expect(card).not.toHaveTextContent('No project')
})

test('the title opens the task itself where it lives, not where its step happens', async () => {
  answer({ 'radar.where': { kind: 'url', url: 'https://github.com/syv/holi/pull/9' } })
  show(
    payload({
      now: [
        issue('a', flow('merge', 'you', { at: 'github' }), {
          url: 'https://github.com/syv/holi/issues/4',
        }),
      ],
    }),
  )
  await userEvent.click(screen.getByRole('button', { name: 'Fix a' }))
  expect(openExternal).toHaveBeenCalledWith('https://github.com/syv/holi/issues/4')
  expect(calls('radar.where')).toEqual([])
  // Opening it is not sending it: the card stays.
  expect(cardTitles()).toEqual(['Fix a'])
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

test('the step’s action is the card’s one primary button, with no field; Mark tested is said with Undo', async () => {
  run.mockImplementation(async (input: unknown) => {
    const { name } = input as { name: string }
    if (name === 'radar.log') return undoable('a')
    return name === 'radar.step' ? payload() : undefined
  })
  show(payload({ now: [issue('a', flow('test', 'you', { action: TESTED, at: 'preview' }))] }))
  const card = screen.getByRole('listitem', { name: 'Fix a' })
  // One primary button, saying what it does; no Send beside it, and no
  // field: the action takes no word.
  expect(within(card).getAllByRole('button', { name: /: Fix a$/ })).toHaveLength(1)
  expect(within(card).queryByRole('textbox')).toBeNull()
  await userEvent.click(within(card).getByRole('button', { name: 'Mark tested: Fix a' }))
  await waitFor(() => expect(toasts.some((t) => t.text === 'Marked tested')).toBe(true))
  // One change per call: tested alone moves Test on.
  expect(calls('radar.step')).toEqual([{ id: 'a', tested: true, by: 'you', scope: 'all' }])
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
  await userEvent.click(screen.getByRole('button', { name: 'Merge: Fix a' }))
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
  const button = screen.getByRole('button', { name: 'Open the PR: Fix a' })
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
  await userEvent.click(screen.getByRole('button', { name: 'Open the PR: Fix a' }))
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
  expect(within(card).getByRole('button', { name: 'Merge: Fix a' })).toBeInTheDocument()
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
  expect(screen.getByRole('button', { name: 'Merge: Fix a' })).toBeEnabled()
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
  show(
    payload({
      now: [
        issue('a', flow('pr', 'you', { action: { id: 'open-pr', label: 'Open the PR' } }), {
          dash: { task: 'd1', state: 'idle' },
        }),
      ],
    }),
  )
  await userEvent.click(screen.getByRole('button', { name: 'Open in Dash' }))
  await waitFor(() => expect(calls('radar.dash')).toEqual([{ id: 'a' }]))
  expect(calls('radar.where')).toEqual([])
  expect(calls('radar.act')).toEqual([])
})

/** A review that came back with findings, its Dash task at rest. */
const reviewed = (over: Partial<FlowView> = {}) =>
  issue(
    'a',
    flow('review', 'you', {
      line: 'Review: Two findings',
      note: { step: 'review', text: 'Two findings', at: '2026-12-08T10:00:00Z', ok: false },
      action: { id: 'review-again', label: 'Review again' },
      ...over,
    }),
    { dash: { task: 'd1', state: 'idle' } },
  )

test('a review that came back opens its preview, started by main, and the card leaves', async () => {
  answer({ 'radar.where': { kind: 'url', url: 'http://localhost:7473' } })
  show(
    payload({
      now: [
        reviewed({
          preview: { label: 'Open the preview', running: false, where: 'localhost:7473' },
        }),
        item('b'),
      ],
    }),
  )
  const card = screen.getByRole('listitem', { name: 'Fix a' })
  // The preview is the primary button, so it is not offered twice; Review
  // again is quiet beside it.
  expect(within(card).getAllByRole('button', { name: /Open the preview/ })).toHaveLength(1)
  expect(within(card).getByRole('button', { name: 'Review again' })).toBeInTheDocument()
  expect(within(card).getByRole('textbox', { name: 'A word for Fix a' })).toHaveAttribute(
    'placeholder',
    'Tell Radar what to do with it (optional)',
  )
  await userEvent.click(within(card).getByRole('button', { name: 'Open the preview: Fix a' }))
  expect(cardTitles()).toEqual(['Item b'])
  await waitFor(() => expect(openExternal).toHaveBeenCalledWith('http://localhost:7473'))
  expect(calls('radar.where')).toEqual([{ id: 'a', preview: true }])
  expect(toasts.map((t) => t.text)).toContain('Started the preview at localhost:7473')
  expect(calls('radar.act')).toEqual([])
})

test('a review that came back with no preview opens its pull request', async () => {
  answer()
  show(payload({ now: [reviewed({ pr: 'https://github.com/syv/holi/pull/9' })] }))
  await userEvent.click(screen.getByRole('button', { name: 'Open the PR: Fix a' }))
  await waitFor(() =>
    expect(openExternal).toHaveBeenCalledWith('https://github.com/syv/holi/pull/9'),
  )
  expect(calls('radar.where')).toEqual([])
  expect(calls('radar.act')).toEqual([])
  expect(toasts.map((t) => t.text)).toContain('Opened the pull request')
})

test('a review that came back with neither opens its Dash task, where a word goes too', async () => {
  answer({ 'radar.dash': { taskId: 'd1', created: false } })
  show(payload({ now: [reviewed()] }))
  const card = screen.getByRole('listitem', { name: 'Fix a' })
  // Dash is the primary button: no place beside it saying the same.
  expect(within(card).queryByRole('button', { name: 'Open in Dash' })).toBeNull()
  const field = within(card).getByRole('textbox', { name: 'A word for Fix a' })
  expect(field).toHaveAttribute('placeholder', 'Tell the agent what to do next (optional)')
  await userEvent.type(field, 'Fix both{Enter}')
  await waitFor(() =>
    expect(calls('radar.dash')).toEqual([{ id: 'a', task: 'd1', prompt: 'Fix both' }]),
  )
})

test('Review again stays a click away, beside the look', async () => {
  answer({ 'radar.act': { ok: true }, 'radar.state': payload({ now: [reviewed()] }) })
  show(payload({ now: [reviewed()] }))
  await userEvent.click(screen.getByRole('button', { name: 'Review again' }))
  await waitFor(() => expect(toasts.map((t) => t.text)).toContain('The review runs again'))
  expect(calls('radar.act')).toEqual([
    { id: 'a', action: 'review-again', step: 'review', by: 'you', scope: 'all' },
  ])
})

test('Send with no action goes to the step’s place, and the card leaves its slot', async () => {
  answer({ 'radar.where': { kind: 'url', url: 'https://github.com/syv/holi/pull/9' } })
  show(
    payload({
      now: [issue('a', flow('merge', 'you', { at: 'github' })), item('b')],
    }),
  )
  await userEvent.click(screen.getByRole('button', { name: /: Fix a$/ }))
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

/** Open the step menu on a card's step line, named by where it is. */
const stepMenu = async (at: string) => userEvent.click(screen.getByRole('button', { name: at }))

test('the step menu goes to any step at once, forwards or back, each with Undo', async () => {
  const at = issue('a', flow('test', 'you', { action: TESTED, at: 'preview' }))
  const moved = payload({ now: [issue('a', flow('merge', 'you', { at: 'github' }))] })
  run.mockImplementation(async (input: unknown) => {
    const { name } = input as { name: string }
    if (name === 'radar.log') return undoable('a')
    return name === 'radar.step' || name === 'radar.workflow' ? moved : undefined
  })
  show(payload({ now: [at] }))

  await stepMenu('Test · 3 of 6')
  // The whole path, where it is now checked.
  expect(
    (await screen.findAllByRole('menuitemradio')).map((r) => [
      r.textContent,
      r.getAttribute('aria-checked'),
    ]),
  ).toEqual([
    ['Build', 'false'],
    ['Review', 'false'],
    ['Test', 'true'],
    ['Pull request', 'false'],
    ['Merge', 'false'],
    ['Deploy', 'false'],
  ])
  // Two steps on at once.
  await userEvent.click(screen.getByRole('menuitemradio', { name: 'Merge' }))
  await waitFor(() => expect(toasts.map((t) => t.text)).toContain('At Merge'))
  expect(calls('radar.step')).toEqual([{ id: 'a', to: 'merge', by: 'you', scope: 'all' }])
  expect(toasts.find((t) => t.text === 'At Merge')!.action?.label).toBe('Undo')
  // Where the person steered it is no return.
  expect(screen.queryByRole('region', { name: 'What came back' })).toBeNull()

  // And back past several, from where it is now.
  await stepMenu('Merge · 5 of 6')
  await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Build' }))
  await waitFor(() => expect(calls('radar.step')).toHaveLength(2))
  expect(calls('radar.step')[1]).toEqual({ id: 'a', to: 'build', by: 'you', scope: 'all' })

  // Where it is now does nothing.
  await stepMenu('Merge · 5 of 6')
  await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Merge' }))
  expect(calls('radar.step')).toHaveLength(2)

  await stepMenu('Merge · 5 of 6')
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Not code work' }))
  await waitFor(() => expect(calls('radar.workflow')).toHaveLength(1))
  expect(calls('radar.workflow')[0]).toEqual({
    id: 'a',
    workflow: 'plain',
    by: 'you',
    scope: 'all',
  })
})

test('the card’s menu is short, and puts a task with no workflow into code change', async () => {
  answer({ 'radar.workflow': payload() })
  show(payload({ now: [item('a', { title: 'Answer Anna' })] }))
  expect(screen.queryByRole('button', { name: /of \d/ })).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'More for Answer Anna' }))
  expect((await screen.findAllByRole('menuitem')).map((m) => m.textContent)).toEqual([
    'Snooze',
    'Waiting on someone…',
    'Done',
    'Done with a note…',
    'This is wrong…',
    'Show details',
    'Treat as code work',
    'Not mine: never show it',
  ])
  await userEvent.click(screen.getByRole('menuitem', { name: 'Treat as code work' }))
  await waitFor(() =>
    expect(calls('radar.workflow')).toEqual([
      { id: 'a', workflow: 'code-change', by: 'you', scope: 'all' },
    ]),
  )
})

test('a task with a workflow changes it on its step line, not in the card’s menu', async () => {
  answer()
  show(payload({ now: [issue('a', flow('test', 'you', { action: TESTED, at: 'preview' }))] }))
  await menuOf('Fix a')
  const items = (await screen.findAllByRole('menuitem')).map((m) => m.textContent)
  expect(items).not.toContain('Treat as code work')
  expect(items.some((t) => /step|workflow/i.test(t ?? ''))).toBe(false)
})

test('Waiting on someone snoozes the task until the person named writes', async () => {
  run.mockImplementation(async (input: unknown) => {
    const { name } = input as { name: string }
    if (name === 'radar.log') return undoable('a')
    return name === 'radar.snooze' ? payload() : undefined
  })
  show(payload({ now: [issue('a', flow('test', 'you', { action: TESTED, at: 'preview' }))] }))
  await menuOf('Fix a')
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Waiting on someone…' }))
  const dialog = await screen.findByRole('dialog', { name: 'Waiting on someone' })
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
  // Nothing is left to open: Close puts it away, Reopen undoes the close.
  const card = within(back).getByRole('listitem', { name: 'Fix a' })
  expect(within(card).queryByRole('button', { name: 'Open Fix a' })).toBeNull()
  expect(within(card).getByRole('button', { name: 'Close' })).toBeInTheDocument()
  await userEvent.click(within(card).getByRole('button', { name: 'Reopen' }))
  await waitFor(() => expect(calls('radar.undo')).toEqual([{ id: 'r9' }]))
  await waitFor(() => expect(toasts.map((t) => t.text)).toContain('Reopened'))
  await waitFor(() => expect(screen.queryByRole('listitem', { name: 'Fix a' })).toBeNull())
})

test('Close on merged work with nothing left open puts the card away and changes nothing', async () => {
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
  await userEvent.click(screen.getByRole('button', { name: 'Close' }))
  await waitFor(() => expect(screen.queryByRole('listitem', { name: 'Fix a' })).toBeNull())
  expect(calls('radar.undo')).toEqual([])
  expect(calls('radar.done')).toEqual([])
})

test('merged work whose Dash task is still open offers Close task, which is Done on that task', async () => {
  const task = issue('dash:d7', flow('build', 'you'), { source: 'dash', kind: 'dash-task' })
  const merged = {
    id: 'a',
    title: 'Fix a',
    source: 'github' as const,
    at: '2026-12-08T09:00:00Z',
    byRadar: true as const,
    reason: 'Merged',
    task: 'd7',
  }
  run.mockImplementation(async (input: unknown) => {
    const { name } = input as { name: string }
    if (name === 'radar.log') return { entries: [] }
    return name === 'radar.done' || name === 'radar.state' ? payload() : undefined
  })
  const s = show(payload({ now: [issue('a', flow('merge', 'you', { at: 'github' }))] }))
  act(() => {
    s.set(radarAtom, { ...payload({ later: [task] }), closed: [merged] })
  })
  const back = screen.getByRole('region', { name: 'What came back' })
  const card = within(back).getByRole('listitem', { name: 'Fix a' })
  expect(card).toHaveTextContent('Merged: close its Dash task')
  expect(within(card).queryByRole('button', { name: 'Open Fix a' })).toBeNull()
  await userEvent.click(within(card).getByRole('button', { name: 'Close task' }))
  await waitFor(() => expect(calls('radar.done')).toEqual([{ id: 'dash:d7', by: 'you' }]))
  await waitFor(() => expect(toasts.map((t) => t.text)).toContain('Closed its Dash task'))
  await waitFor(() => expect(screen.queryByRole('listitem', { name: 'Fix a' })).toBeNull())
})

/** Main's answer to every change: the same task, so it stays on screen. */
const answering = (p: RadarPayload, names: readonly string[]) =>
  run.mockImplementation(async (input: unknown) => {
    const { name } = input as { name: string }
    if (name === 'radar.log') return undoable('a')
    return names.includes(name) ? p : undefined
  })

const menuOf = async (title: string) =>
  userEvent.click(screen.getByRole('button', { name: `More for ${title}` }))

/** Code change with Review skipped and Estimate, the person's own step,
 *  put before Test. */
const OWN_PATH: FlowView['steps'] = [
  { id: 'build', title: 'Build' },
  { id: 'x:est', title: 'Estimate', extra: true },
  { id: 'test', title: 'Test' },
  { id: 'pr', title: 'Pull request' },
  { id: 'merge', title: 'Merge' },
  { id: 'deploy', title: 'Deploy' },
]

/** At Estimate, as main draws a step of the person's own. */
const atEstimate = (): FlowView => ({
  workflow: 'code-change',
  step: 'x:est',
  title: 'Estimate',
  index: 1,
  total: OWN_PATH.length,
  steps: OWN_PATH,
  skipped: ['review'],
  ball: 'you',
  line: 'Estimate (your own step)',
  action: { id: 'done-step', label: 'Mark done' },
  place: { kind: 'source', label: 'Open it' },
})

test('a task’s own path: skipped steps left out, its own step a dot in place, and Mark done its primary button', async () => {
  const p = payload({ now: [issue('a', atEstimate())] })
  answering(p, ['radar.step'])
  show(p)
  const card = screen.getByRole('listitem', { name: 'Fix a' })
  expect(card).toHaveTextContent('Estimate · 2 of 6')
  expect(card).toHaveTextContent('Estimate (your own step)')
  const marks = [...card.querySelectorAll('[data-step]')]
  expect(marks.map((m) => m.getAttribute('data-step'))).toEqual([
    'done',
    'now',
    'ahead',
    'ahead',
    'ahead',
    'ahead',
  ])
  expect(marks.map((m) => m.hasAttribute('data-own'))).toEqual([
    false,
    true,
    false,
    false,
    false,
    false,
  ])
  expect(within(card).getAllByRole('button', { name: /: Fix a$/ })).toHaveLength(1)
  await userEvent.click(within(card).getByRole('button', { name: 'Mark done: Fix a' }))
  await waitFor(() => expect(toasts.map((t) => t.text)).toContain('Marked done'))
  expect(calls('radar.step')).toEqual([{ id: 'a', done: true, by: 'you', scope: 'all' }])
  expect(calls('radar.act')).toEqual([])
  expect(toasts.find((t) => t.text === 'Marked done')!.action?.label).toBe('Undo')
})

test('on a step of the person’s own, the step menu offers the task’s path and takes it out', async () => {
  const p = payload({ now: [issue('a', atEstimate())] })
  answering(p, ['radar.step'])
  show(p)
  await stepMenu('Estimate · 2 of 6')
  // Review is skipped: it is not on the path to go to.
  expect((await screen.findAllByRole('menuitemradio')).map((r) => r.textContent)).toEqual([
    'Build',
    'Estimate',
    'Test',
    'Pull request',
    'Merge',
    'Deploy',
  ])
  expect(screen.getByRole('menuitemradio', { name: 'Estimate' })).toHaveAttribute(
    'aria-checked',
    'true',
  )
  await userEvent.click(screen.getByRole('menuitem', { name: 'Remove this step' }))
  await waitFor(() => expect(toasts.map((t) => t.text)).toContain('Took out Estimate'))
  expect(calls('radar.step')).toEqual([{ id: 'a', remove: 'x:est', by: 'you', scope: 'all' }])
  expect(toasts.find((t) => t.text === 'Took out Estimate')!.action?.label).toBe('Undo')
})

test('a workflow step is no step of the person’s own: nothing to remove', async () => {
  answer()
  show(payload({ now: [issue('a', flow('test', 'you', { action: TESTED, at: 'preview' }))] }))
  await stepMenu('Test · 3 of 6')
  await screen.findByRole('menuitem', { name: 'Add a step…' })
  expect(screen.queryByRole('menuitem', { name: 'Remove this step' })).toBeNull()
})

/** The workflow's steps under Skip a step, each with whether it is kept
 *  and whether it can be changed. */
const skipChoices = async () => {
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Skip a step' }))
  return (await screen.findAllByRole('menuitemcheckbox')).map((c) => [
    c.textContent,
    c.getAttribute('aria-checked'),
    c.hasAttribute('data-disabled'),
  ])
}

test('skipping a step, the one it is at among them, and bringing one back, each with Undo', async () => {
  const path = STEPS.filter((s) => s.id !== 'review')
  const at = issue(
    'a',
    flow('test', 'you', {
      action: TESTED,
      at: 'preview',
      steps: path,
      index: 1,
      total: path.length,
      skipped: ['review'],
    }),
  )
  const p = payload({ now: [at] })
  answering(p, ['radar.step'])
  show(p)
  expect(screen.getByRole('listitem', { name: 'Fix a' })).toHaveTextContent('Test · 2 of 5')

  await stepMenu('Test · 2 of 5')
  expect(await skipChoices()).toEqual([
    ['Build', 'true', false],
    ['Review', 'false', false],
    ['Test', 'true', false],
    ['Pull request', 'true', false],
    ['Merge', 'true', false],
    ['Deploy', 'true', false],
  ])
  await userEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Test' }))
  await waitFor(() => expect(toasts.map((t) => t.text)).toContain('Skipping Test'))
  expect(calls('radar.step')).toEqual([{ id: 'a', skip: 'test', by: 'you', scope: 'all' }])
  expect(toasts.find((t) => t.text === 'Skipping Test')!.action?.label).toBe('Undo')

  await stepMenu('Test · 2 of 5')
  await skipChoices()
  await userEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Deploy' }))
  await waitFor(() => expect(calls('radar.step')).toHaveLength(2))
  expect(calls('radar.step')[1]).toEqual({ id: 'a', skip: 'deploy', by: 'you', scope: 'all' })

  await stepMenu('Test · 2 of 5')
  await skipChoices()
  await userEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Review' }))
  await waitFor(() => expect(toasts.map((t) => t.text)).toContain('Review is back'))
  expect(calls('radar.step')[2]).toEqual({ id: 'a', unskip: 'review', by: 'you', scope: 'all' })
})

test('Add a step asks for its title, and puts it in as the person’s own', async () => {
  const p = payload({ now: [issue('a', flow('test', 'you', { action: TESTED, at: 'preview' }))] })
  answering(p, ['radar.step'])
  show(p)
  await stepMenu('Test · 3 of 6')
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Add a step…' }))
  const dialog = await screen.findByRole('dialog')
  expect(within(dialog).getByRole('button', { name: 'Add the step' })).toBeDisabled()
  await userEvent.type(
    within(dialog).getByRole('textbox', { name: 'What has to happen first?' }),
    'Estimate{Enter}',
  )
  await waitFor(() => expect(toasts.map((t) => t.text)).toContain('Added Estimate'))
  expect(calls('radar.step')).toEqual([{ id: 'a', add: 'Estimate', by: 'you', scope: 'all' }])
  expect(screen.queryByRole('dialog')).toBeNull()
})

test('a guessed workflow says so in one quiet line: Yes keeps it, Not code makes it plain, one click at a time', async () => {
  const guessed = item('a', {
    title: 'Fix the login bug',
    project: 'Holi',
    flow: flow('build', 'you', { guessed: true, quiet: true, line: 'Not started' }),
  })
  let finish: (v: unknown) => void = () => undefined
  run.mockImplementation(async (input: unknown) => {
    const { name } = input as { name: string }
    if (name === 'radar.log') return undoable('a')
    if (name === 'radar.workflow') return new Promise((resolve) => (finish = resolve))
    return undefined
  })
  show(payload({ now: [guessed, issue('b', flow('build', 'you'))] }))
  const card = screen.getByRole('listitem', { name: 'Fix the login bug' })
  const guess = within(card).getByRole('group', { name: 'Radar’s guess' })
  expect(guess).toHaveTextContent('Radar’s guess: code work')
  // A workflow Radar did not guess says nothing of the kind.
  expect(
    within(screen.getByRole('listitem', { name: 'Fix b' })).queryByRole('group', {
      name: 'Radar’s guess',
    }),
  ).toBeNull()

  await userEvent.click(within(guess).getByRole('button', { name: 'Not code' }))
  await waitFor(() => expect(within(guess).getByRole('button', { name: 'Yes' })).toBeDisabled())
  await userEvent.click(within(guess).getByRole('button', { name: 'Yes' }))
  expect(calls('radar.workflow')).toEqual([
    { id: 'a', workflow: 'plain', by: 'you', scope: 'project:Holi' },
  ])
  act(() => finish(payload({ now: [guessed] })))
  await waitFor(() => expect(toasts.map((t) => t.text)).toContain('Not code work'))
  expect(toasts.find((t) => t.text === 'Not code work')!.action?.label).toBe('Undo')

  await waitFor(() => expect(within(guess).getByRole('button', { name: 'Yes' })).toBeEnabled())
  await userEvent.click(within(guess).getByRole('button', { name: 'Yes' }))
  act(() => finish(payload({ now: [guessed] })))
  await waitFor(() => expect(toasts.map((t) => t.text)).toContain('Code work, as Radar guessed'))
  expect(calls('radar.workflow')[1]).toEqual({
    id: 'a',
    workflow: 'code-change',
    by: 'you',
    scope: 'project:Holi',
  })
})

test('the path’s slash commands act on the expanded task as the person’s, with no agent', async () => {
  const p = payload({ now: [issue('a', flow('test', 'you', { action: TESTED, at: 'preview' }))] })
  answering(p, ['radar.step', 'radar.workflow'])
  show(p)
  const input = screen.getByRole('textbox', { name: 'Ask Radar' })
  await userEvent.type(input, '/skip test{Enter}')
  await waitFor(() => expect(toasts.map((t) => t.text)).toContain('Skipping Test'))
  expect(input).toHaveValue('')
  await userEvent.type(input, '/step back{Enter}')
  await waitFor(() => expect(calls('radar.step')).toHaveLength(2))
  await userEvent.type(input, '/step merge{Enter}')
  await waitFor(() => expect(calls('radar.step')).toHaveLength(3))
  await userEvent.type(input, '/add Estimate{Enter}')
  await waitFor(() => expect(calls('radar.step')).toHaveLength(4))
  await userEvent.type(input, '/workflow plain{Enter}')
  await waitFor(() => expect(calls('radar.workflow')).toHaveLength(1))
  const by = { by: 'you', scope: 'all' }
  expect(calls('radar.step')).toEqual([
    { id: 'a', skip: 'test', ...by },
    { id: 'a', to: 'back', ...by },
    { id: 'a', to: 'merge', ...by },
    { id: 'a', add: 'Estimate', ...by },
  ])
  expect(calls('radar.workflow')).toEqual([{ id: 'a', workflow: 'plain', ...by }])
  expect(toasts.map((t) => t.text)).toEqual(
    expect.arrayContaining(['Back a step', 'At Merge', 'Added Estimate', 'Now Plain']),
  )
  // A step that is none is said, and nothing runs.
  await userEvent.type(input, '/skip the preview{Enter}')
  expect(toasts.map((t) => t.text)).toContain(
    'Say which step: /skip test. The steps are build, review, test, pr, merge, deploy',
  )
  expect(calls('radar.step')).toHaveLength(4)
  expect(beginAgent).not.toHaveBeenCalled()
})

test('nothing after the step: it cannot be skipped, and Done closes it, with Undo', async () => {
  const path = STEPS.filter((s) => s.id === 'build' || s.id === 'review' || s.id === 'test')
  const last = issue(
    'a',
    flow('test', 'you', {
      at: 'preview',
      steps: path,
      index: 2,
      total: path.length,
      skipped: ['pr', 'merge', 'deploy'],
      last: true,
      line: 'Test it, then close it: nothing follows Test',
      action: { id: 'close', label: 'Done' },
    }),
  )
  const p = payload({ now: [last] })
  answering(p, ['radar.done'])
  show(p)
  await stepMenu('Test · 3 of 3')
  expect((await skipChoices()).find((c) => c[0] === 'Test')).toEqual(['Test', 'true', true])
  await userEvent.keyboard('{Escape}{Escape}')
  const card = screen.getByRole('listitem', { name: 'Fix a' })
  await userEvent.click(within(card).getByRole('button', { name: 'Done: Fix a' }))
  await waitFor(() => expect(toasts.map((t) => t.text)).toContain('Done'))
  expect(calls('radar.done')).toEqual([{ id: 'a', by: 'you', scope: 'all' }])
  expect(calls('radar.act')).toEqual([])
  expect(calls('radar.step')).toEqual([])
})

test('a step of the person’s own with nothing after it is not offered to be taken out', async () => {
  const path: FlowView['steps'] = [
    { id: 'build', title: 'Build' },
    { id: 'x:est', title: 'Estimate', extra: true },
  ]
  const own = issue('a', {
    ...atEstimate(),
    steps: path,
    total: 2,
    skipped: ['review', 'test', 'pr', 'merge', 'deploy'],
    last: true,
  })
  answer()
  show(payload({ now: [own] }))
  await stepMenu('Estimate · 2 of 2')
  await screen.findByRole('menuitem', { name: 'Add a step…' })
  expect(screen.queryByRole('menuitem', { name: 'Remove this step' })).toBeNull()
  // Build is the workflow's one step left: skipping it would leave none.
  expect((await skipChoices()).find((c) => c[0] === 'Build')).toEqual(['Build', 'true', true])
})

test('one change at a time per task, whichever part asks: the step menu and the chat share the guard', async () => {
  const p = payload({ now: [issue('a', flow('test', 'you', { action: TESTED, at: 'preview' }))] })
  let finish: (v: unknown) => void = () => undefined
  run.mockImplementation(async (input: unknown) => {
    const { name } = input as { name: string }
    if (name === 'radar.log') return undoable('a')
    if (name === 'radar.step') return new Promise((resolve) => (finish = resolve))
    return undefined
  })
  show(p)
  await stepMenu('Test · 3 of 6')
  await skipChoices()
  await userEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Test' }))
  await waitFor(() => expect(calls('radar.step')).toHaveLength(1))
  // The chat's slash command, while the menu's change is under way: nothing.
  const input = screen.getByRole('textbox', { name: 'Ask Radar' })
  await userEvent.type(input, '/step back{Enter}')
  expect(calls('radar.step')).toHaveLength(1)
  act(() => finish(p))
  await waitFor(() => expect(toasts.map((t) => t.text)).toContain('Skipping Test'))
  // Once it is through, the next change goes.
  await userEvent.clear(input)
  await userEvent.type(input, '/step back{Enter}')
  await waitFor(() => expect(calls('radar.step')).toHaveLength(2))
  act(() => finish(p))
})
