/**
 * Focus (shared/focus.ts): which tasks are open and in what order, the slot
 * limit, the scope, what an agent is at or the person sent staying out, a
 * workflow step open only while it is the person's; where a task goes when
 * sent, what the card's buttons say and what its field is for, a review
 * looked over where it runs; which steps can be skipped; and what came back, newest first, less what was dismissed, a
 * workflow step that came back to the person among it, once.
 */
import { describe, expect, it } from 'vitest'
import {
  OPEN_SLOTS,
  dashReturnKey,
  flowKey,
  openTasksOf,
  returnsOf,
  seenStepsOf,
  sendRouteOf,
  cardLineOf,
  mainActionOf,
  quietActionsOf,
  skipChoicesOf,
  wordHintOf,
  type FocusSource,
} from '../shared/focus'
import type { Item, RadarView } from '../shared/rank'
import type { FlowView, StepId } from '../shared/workflow'

type Ball = FlowView['ball']
type PlaceKind = NonNullable<FlowView['place']>['kind']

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

const view = (over: Partial<RadarView> = {}): RadarView => ({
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
})

const radar = (over: Partial<RadarView> = {}, today: Item[] | null = null): FocusSource => ({
  view: view(over),
  today,
})

const STEPS: { id: StepId; title: string }[] = [
  { id: 'build', title: 'Build' },
  { id: 'review', title: 'Review' },
  { id: 'test', title: 'Test' },
  { id: 'pr', title: 'Pull request' },
  { id: 'merge', title: 'Merge' },
  { id: 'deploy', title: 'Deploy' },
]

/** A code-change step, as main draws it. */
const flow = (step: StepId, ball: Ball, over: Partial<FlowView> = {}): FlowView => {
  const index = STEPS.findIndex((s) => s.id === step)
  const place: PlaceKind = step === 'test' ? 'preview' : step === 'merge' ? 'github' : 'dash'
  return {
    workflow: 'code-change',
    step,
    title: STEPS[index]!.title,
    index,
    total: STEPS.length,
    steps: STEPS,
    ball,
    line: `At ${step}`,
    action: null,
    place: { kind: place, label: 'Open it' },
    ...over,
  }
}

/** What the card's primary button says for an item. */
const labelOf = (i: Item): string => mainActionOf(i).label

const NONE = new Set<string>()
const all = { shows: () => true, sent: {}, returned: NONE, busy: NONE }
const ids = (items: readonly Item[]): string[] => items.map((i) => i.id)

describe('openTasksOf', () => {
  it('takes the plan, Now and Next in order, then the chases, each once', () => {
    const a = item('a')
    const tasks = openTasksOf(
      radar({ now: [a, item('b')], next: [item('c')], followUps: [item('chase')] }, [item('p'), a]),
      all,
    )
    expect(ids(tasks.shown)).toEqual(['p', 'a', 'b', 'c'])
    expect(tasks.waiting).toBe(1)
  })

  it(`shows at most ${OPEN_SLOTS}, counting the rest that wait for a slot`, () => {
    const now = Array.from({ length: 10 }, (_, n) => item(`t${n}`))
    const tasks = openTasksOf(radar({ now }), all)
    expect(tasks.shown).toHaveLength(OPEN_SLOTS)
    expect(tasks.waiting).toBe(10 - OPEN_SLOTS)
  })

  it('leaves out what waits on somebody not yet due a chase, and what is on hold', () => {
    const held = item('held')
    const tasks = openTasksOf(
      radar({ next: [item('mine')], waiting: [held, item('them')], blocked: [item('after')] }, [
        held,
      ]),
      all,
    )
    expect(ids(tasks.shown)).toEqual(['mine'])
  })

  it('keeps to the chosen scope', () => {
    const tasks = openTasksOf(
      radar({ now: [item('a', { project: 'Holi' }), item('b', { project: 'Syddjurs' })] }),
      { ...all, shows: (id) => id === 'b' },
    )
    expect(ids(tasks.shown)).toEqual(['b'])
  })

  it('leaves out what an agent is at, in Dash or as a command', () => {
    const tasks = openTasksOf(
      radar({
        now: [
          item('dash', { dash: { task: 'd1', state: 'working' } }),
          item('starting', { dash: { task: 'd2', state: 'starting' } }),
          item('task', { kind: 'dash-task', dashState: 'working' }),
          item('command'),
          item('free'),
        ],
      }),
      { ...all, busy: new Set(['command']) },
    )
    expect(ids(tasks.shown)).toEqual(['free'])
  })

  it('shows a workflow step only while the ball is on the person, whatever its Dash task does', () => {
    const tasks = openTasksOf(
      radar({
        now: [
          item('review', { flow: flow('review', 'agent') }),
          item('deploy', { flow: flow('deploy', 'world') }),
          item('test', { flow: flow('test', 'you'), dash: { task: 'd1', state: 'working' } }),
          item('plain', {
            flow: { ...flow('build', 'agent'), workflow: 'plain' },
            dash: { task: 'd2', state: 'idle' },
          }),
        ],
      }),
      all,
    )
    expect(ids(tasks.shown)).toEqual(['test', 'plain'])
  })

  it('hides what was sent until something new happens to it, and what came back', () => {
    const sent = { a: { version: 'v1', at: '2026-12-08T09:00:00Z' } }
    const r = radar({ now: [item('a'), item('b'), item('c')] })
    expect(ids(openTasksOf(r, { ...all, sent, returned: new Set(['b']) }).shown)).toEqual(['c'])
    const moved = radar({ now: [item('a', { version: 'v2' })] })
    expect(ids(openTasksOf(moved, { ...all, sent }).shown)).toEqual(['a'])
  })
})

describe('what Send says and the card shows', () => {
  it('names where the task goes', () => {
    expect(labelOf(item('a', { dash: { task: 'd1', state: 'waiting' } }))).toBe('Answer in Dash')
    expect(labelOf(item('a', { dash: { task: 'd1', state: 'stopped' } }))).toBe('Open in Dash')
    expect(labelOf(item('a', { kind: 'issue', source: 'github' }))).toBe('Start in Dash')
    expect(labelOf(item('a', { source: 'meetings' }))).toBe('Open the minutes')
    expect(labelOf(item('a', { source: 'mail' }))).toBe('Open in Mail')
    expect(labelOf(item('a'))).toBe('Open the task')
    expect(labelOf(item('a', { source: 'sessions' }))).toBe('Open where it lives')
  })

  it('starts code work in Dash from its Build step, whatever it came from', () => {
    const build = flow('build', 'you', { quiet: true })
    const ask = item('a', { source: 'meetings', flow: build })
    expect(sendRouteOf(ask)).toEqual({ to: 'dash-new' })
    expect(labelOf(ask)).toBe('Start in Dash')
    // Plain work from the same source opens where it lives.
    expect(sendRouteOf(item('a', { source: 'meetings' }))).toEqual({ to: 'source' })
  })

  it('shows the recorded next step before the reason, and a step’s own line before both', () => {
    expect(cardLineOf(item('a'))).toBe('Due today')
    expect(cardLineOf(item('a', { next: 'Write to Simon' }))).toBe('Next: Write to Simon')
    expect(cardLineOf(item('a', { next: 'Write to Simon', reason: 'Next: Write to Simon' }))).toBe(
      'Next: Write to Simon',
    )
    const quiet = flow('build', 'you', { quiet: true })
    expect(cardLineOf(item('a', { next: 'Write to Simon', flow: quiet }))).toBe(
      'Next: Write to Simon',
    )
    expect(cardLineOf(item('a', { next: 'Write to Simon', flow: flow('review', 'you') }))).toBe(
      flow('review', 'you').line,
    )
  })
})

describe('sendRouteOf', () => {
  it('answers a Dash task that waits on the person', () => {
    expect(sendRouteOf(item('a', { dash: { task: 'd1', state: 'waiting' } }))).toEqual({
      to: 'dash-answer',
      task: 'd1',
    })
    expect(
      sendRouteOf(item('dash:t9', { kind: 'dash-task', signalId: 'dash:t9', dashState: 'idle' })),
    ).toEqual({ to: 'dash-answer', task: 't9' })
  })

  it('opens a Dash task that is there, and starts one for code work', () => {
    expect(sendRouteOf(item('a', { dash: { task: 'd1', state: 'stopped' } }))).toEqual({
      to: 'dash-open',
    })
    for (const kind of ['review', 'pull-request', 'issue', 'branch', 'conversation'] as const) {
      expect(sendRouteOf(item('a', { kind }))).toEqual({ to: 'dash-new' })
    }
    // A task done in Dash is no task to open: the work starts again.
    expect(
      sendRouteOf(item('a', { kind: 'review', dash: { task: 'd1', state: 'finished' } })),
    ).toEqual({ to: 'dash-new' })
  })

  it('goes to where a workflow step happens away from Dash, and to Dash as before', () => {
    expect(sendRouteOf(item('a', { kind: 'issue', flow: flow('test', 'you') }))).toEqual({
      to: 'place',
    })
    expect(sendRouteOf(item('a', { kind: 'issue', flow: flow('merge', 'you') }))).toEqual({
      to: 'place',
    })
    expect(sendRouteOf(item('a', { kind: 'issue', flow: flow('build', 'you') }))).toEqual({
      to: 'dash-new',
    })
  })

  it('opens anything else where it lives', () => {
    expect(sendRouteOf(item('mail:x#0', { source: 'mail', kind: 'message' }))).toEqual({
      to: 'source',
    })
    expect(sendRouteOf(item('a', { kind: 'checkbox' }))).toEqual({ to: 'source' })
    expect(sendRouteOf(item('m', { source: 'meetings', kind: 'action-point' }))).toEqual({
      to: 'source',
    })
  })
})

describe('a review the person looks over', () => {
  const note = {
    step: 'review' as const,
    text: 'Two findings',
    at: '2026-12-08T10:00:00Z',
    ok: false,
  }
  const again = { id: 'review-again' as const, label: 'Review again' }
  const preview = { label: 'Open the preview' as const, running: true, where: 'localhost:5173' }
  const came = (over: Partial<FlowView> = {}, i: Partial<Item> = {}) =>
    item('a', {
      kind: 'issue',
      source: 'github',
      dash: { task: 'd1', state: 'idle' },
      flow: flow('review', 'you', { note, action: again, ...over }),
      ...i,
    })

  it('opens the preview when its Dash task has one, the pull request when not, else Dash', () => {
    expect(sendRouteOf(came({ preview }))).toEqual({ to: 'preview' })
    expect(labelOf(came({ preview }))).toBe('Open the preview')
    const pr = 'https://github.com/o/r/pull/9'
    expect(sendRouteOf(came({ pr }))).toEqual({ to: 'pr', url: pr })
    expect(labelOf(came({ pr }))).toBe('Open the PR')
    expect(sendRouteOf(came())).toEqual({ to: 'dash-open' })
    expect(labelOf(came())).toBe('Open in Dash')
  })

  it('makes the look the primary button and Review again a quiet one beside its place', () => {
    expect(mainActionOf(came({ preview }))).toEqual({
      kind: 'send',
      label: 'Open the preview',
      route: { to: 'preview' },
    })
    expect(quietActionsOf(came({ preview }))).toEqual([
      { kind: 'act', label: 'Review again' },
      { kind: 'place', label: 'Open it' },
    ])
    // Dash is the look itself: no place beside it.
    expect(quietActionsOf(came())).toEqual([{ kind: 'act', label: 'Review again' }])
  })

  it('is a review asked of the person, at Merge on GitHub: the PR, not GitHub twice', () => {
    const asked = item('gh:9', {
      kind: 'review',
      source: 'github',
      url: 'https://github.com/o/r/pull/9',
      flow: flow('merge', 'you'),
    })
    expect(mainActionOf(asked)).toEqual({
      kind: 'send',
      label: 'Open the PR',
      route: { to: 'pr', url: 'https://github.com/o/r/pull/9' },
    })
    expect(quietActionsOf(asked)).toEqual([])
    expect(sendRouteOf({ ...asked, flow: flow('merge', 'you', { preview }) })).toEqual({
      to: 'preview',
    })
  })

  it('is not one while the review is yet to start, or its Dash task asks', () => {
    const start = came({
      note: undefined,
      action: { id: 'start-review', label: 'Start the review' },
    })
    expect(mainActionOf(start)).toEqual({ kind: 'act', label: 'Start the review' })
    const asks = came({ preview }, { dash: { task: 'd1', state: 'waiting' } })
    expect(sendRouteOf(asks)).toEqual({ to: 'dash-answer', task: 'd1' })
  })
})

describe('the card’s buttons and field', () => {
  it('makes the step’s action the primary button, with its place and the preview quiet beside it', () => {
    const merge = item('a', {
      kind: 'issue',
      flow: flow('merge', 'you', {
        action: { id: 'merge', label: 'Merge' },
        preview: { label: 'Open the preview', running: false, where: 'localhost:7473' },
      }),
    })
    expect(mainActionOf(merge)).toEqual({ kind: 'act', label: 'Merge' })
    expect(quietActionsOf(merge)).toEqual([
      { kind: 'preview', label: 'Open the preview' },
      { kind: 'place', label: 'Open it' },
    ])
  })

  it('makes Send the primary button with no action, which goes to the place itself', () => {
    const merge = item('a', { kind: 'issue', flow: flow('merge', 'you') })
    expect(mainActionOf(merge)).toEqual({ kind: 'send', label: 'Open it', route: { to: 'place' } })
    expect(quietActionsOf(merge)).toEqual([])
    expect(quietActionsOf(item('a'))).toEqual([])
  })

  it('says what the field’s word does, by where the task goes, and has none for a step action', () => {
    expect(wordHintOf(item('a', { kind: 'issue', source: 'github' }))).toBe(
      'Tell the agent what to do (optional)',
    )
    expect(wordHintOf(item('a', { dash: { task: 'd1', state: 'waiting' } }))).toBe(
      'Answer the agent',
    )
    expect(wordHintOf(item('a', { dash: { task: 'd1', state: 'stopped' } }))).toBe(
      'Tell the agent what to do next (optional)',
    )
    for (const other of [
      item('m', { source: 'mail', kind: 'message' }),
      item('m', { source: 'meetings', kind: 'action-point' }),
      item('t'),
      item('a', { kind: 'issue', flow: flow('merge', 'you') }),
    ]) {
      expect(wordHintOf(other)).toBe('Tell Radar what to do with it (optional)')
    }
    const tested = flow('test', 'you', { action: { id: 'tested', label: 'Mark tested' } })
    expect(wordHintOf(item('a', { kind: 'issue', flow: tested }))).toBeNull()
  })
})

describe('skipChoicesOf', () => {
  it('lists the workflow’s steps, kept or skipped, in its order', () => {
    const choices = skipChoicesOf(flow('test', 'you', { skipped: ['review'] }))
    expect(choices.map((c) => [c.id, c.kept, c.locked])).toEqual([
      ['build', true, false],
      ['review', false, false],
      ['test', true, false],
      ['pr', true, false],
      ['merge', true, false],
      ['deploy', true, false],
    ])
  })

  it('locks the step it is at with nothing after it, and the last step left', () => {
    const last = skipChoicesOf(
      flow('test', 'you', { skipped: ['pr', 'merge', 'deploy'], last: true }),
    )
    expect(last.filter((c) => c.locked).map((c) => c.id)).toEqual(['test'])
    const one = skipChoicesOf(
      flow('build', 'you', { skipped: ['review', 'test', 'pr', 'merge', 'deploy'], last: true }),
    )
    expect(one.filter((c) => c.locked).map((c) => c.id)).toEqual(['build'])
  })
})

describe('returnsOf', () => {
  const at = (h: number): string => `2026-12-08T${String(h).padStart(2, '0')}:00:00Z`

  it('names an item’s Dash task that finished its turn, ended, stopped or asks', () => {
    const r = radar({
      now: [
        item('asks', { dash: { task: 'd1', state: 'waiting', since: at(9), question: 'Which?' } }),
        item('turn', { dash: { task: 'd2', state: 'idle', since: at(10) } }),
        item('error', { dash: { task: 'd3', state: 'error', since: at(8) } }),
        item('working', { dash: { task: 'd4', state: 'working', since: at(11) } }),
      ],
      later: [item('done', { dash: { task: 'd5', state: 'finished', since: at(7) } })],
    })
    const back = returnsOf(r, [], NONE)
    expect(back.map((b) => [b.itemId, b.line])).toEqual([
      ['turn', 'Its Dash task finished its turn'],
      ['asks', 'Its Dash task asks: Which?'],
      ['error', 'Its Dash task stopped on an error'],
      ['done', 'Its Dash task is done: look it over'],
    ])
  })

  it('names a Dash task of its own only when it asks', () => {
    const r = radar({
      now: [
        item('dash:a', { kind: 'dash-task', dashState: 'idle' }),
        item('dash:b', { kind: 'dash-task', dashState: 'needs-trust' }),
      ],
    })
    expect(returnsOf(r, [], NONE).map((b) => b.itemId)).toEqual(['dash:b'])
  })

  it('names a command that finished or asks, and Radar’s questions, newest first', () => {
    const r = radar({
      now: [item('a', { title: 'Answer Anna' })],
      asks: [{ id: 'q1', at: at(12), scope: 'all', question: 'Is Bo on it?', itemId: 'a' }],
    })
    const back = returnsOf(
      r,
      [
        { session: 's1', itemId: 'a', text: 'tell her yes', at: at(10), state: 'done' },
        { session: 's2', text: 'mail Bo', at: at(11), state: 'needs-you' },
      ],
      NONE,
    )
    expect(back.map((b) => [b.kind, b.title, b.line, b.session])).toEqual([
      ['ask', 'Is Bo on it?', 'Radar asks you about Answer Anna', undefined],
      ['command', 'mail Bo', 'Waits for your permission: mail Bo', 's2'],
      ['command', 'Answer Anna', 'Radar did what you said: tell her yes', undefined],
    ])
  })

  it('leaves out what was dismissed, until the same item comes back anew', () => {
    const asking = item('a', { dash: { task: 'd1', state: 'waiting', since: at(9) } })
    const key = dashReturnKey(asking)!
    expect(returnsOf(radar({ now: [asking] }), [], new Set([key]))).toEqual([])
    const again = item('a', { dash: { task: 'd1', state: 'idle', since: at(10) } })
    expect(dashReturnKey(again)).not.toBe(key)
    expect(returnsOf(radar({ now: [again] }), [], new Set([key]))).toHaveLength(1)
  })

  describe('a workflow step', () => {
    const atTest = item('a', { title: 'Fix login', flow: flow('test', 'you'), at: at(9) })
    /** A step's key as `flowKey` writes it. */
    const k = (id: string, step: string, ball: string, note = '') =>
      `flow:${id}:${step}@${note}#${ball}`

    it('comes back when it moved to the person since it was seen, once', () => {
      const r = radar({ now: [atTest] })
      const seen = { a: k('a', 'review', 'agent') }
      const back = returnsOf(r, [], NONE, seen)
      expect(back.map((b) => [b.kind, b.key, b.title, b.line])).toEqual([
        ['flow', k('a', 'test', 'you'), 'Fix login', 'Test: At test'],
      ])
      expect(returnsOf(r, [], new Set([k('a', 'test', 'you')]), seen)).toEqual([])
    })

    it('comes back when its step turns to the person: the pull request ready to merge', () => {
      const ready = item('a', { title: 'Fix login', flow: flow('merge', 'you') })
      const back = returnsOf(radar({ now: [ready] }), [], NONE, { a: k('a', 'merge', 'world') })
      expect(back.map((b) => b.key)).toEqual([k('a', 'merge', 'you')])
    })

    it('is no return the first time it is seen, at the step it was seen at, or with an agent', () => {
      expect(returnsOf(radar({ now: [atTest] }), [], NONE, {})).toEqual([])
      expect(returnsOf(radar({ now: [atTest] }), [], NONE, { a: flowKey(atTest)! })).toEqual([])
      const reviewing = item('a', { flow: flow('review', 'agent') })
      expect(
        returnsOf(radar({ now: [reviewing] }), [], NONE, { a: k('a', 'build', 'you') }),
      ).toEqual([])
      // Seen under a key of an earlier form: as good as not seen.
      expect(returnsOf(radar({ now: [atTest] }), [], NONE, { a: 'flow:a:review:' })).toEqual([])
    })

    it('comes back again at the same step with a new outcome', () => {
      const note = { step: 'review' as const, text: 'Two findings', at: at(11), ok: false }
      const failed = item('a', {
        flow: flow('review', 'you', { note, line: 'Review: Two findings' }),
      })
      const back = returnsOf(radar({ now: [failed] }), [], NONE, { a: k('a', 'review', 'you') })
      expect(back.map((b) => [b.key, b.line, b.at])).toEqual([
        [k('a', 'review', 'you', at(11)), 'Review: Two findings', at(11)],
      ])
    })

    it('says merged and done only of Radar’s own close of merged work', () => {
      const closed = [
        {
          id: 'a',
          title: 'Fix login',
          source: 'github' as const,
          at: at(12),
          byRadar: true as const,
          reason: 'Merged',
        },
      ]
      const seen = { a: k('a', 'merge', 'you') }
      const back = returnsOf({ view: view(), closed }, [], NONE, seen)
      expect(back.map((b) => [b.key, b.line])).toEqual([['flow:a:done', 'Merged, and done']])
      // Closed by its source, the person, Radar for another reason, or
      // before its merge: no such return.
      const { byRadar: _r, reason: _w, ...bySource } = closed[0]!
      for (const c of [
        bySource,
        { ...bySource, byPerson: true as const },
        { ...closed[0]!, reason: 'Done in another item' },
      ]) {
        expect(returnsOf({ view: view(), closed: [c] }, [], NONE, seen)).toEqual([])
      }
      expect(returnsOf({ view: view(), closed }, [], NONE, { a: k('a', 'test', 'you') })).toEqual(
        [],
      )
    })

    it('offers closing the Dash task left open on merged work, while it is open', () => {
      const closed = [
        {
          id: 'a',
          title: 'Fix login',
          source: 'github' as const,
          at: at(12),
          byRadar: true as const,
          reason: 'Merged',
          task: 'd7',
        },
      ]
      const seen = { a: k('a', 'merge', 'you') }
      const task = item('dash:d7', { source: 'dash', kind: 'dash-task' })
      const merged = (v: RadarView) =>
        returnsOf({ view: v, closed }, [], NONE, seen).filter((b) => b.kind === 'flow')
      expect(merged(view({ later: [task] })).map((b) => [b.line, b.closes])).toEqual([
        ['Merged: close its Dash task', 'dash:d7'],
      ])
      // Closed since: nothing is left to do.
      expect(merged(view()).map((b) => [b.line, b.closes, b.settled])).toEqual([
        ['Merged, and done', undefined, true],
      ])
    })

    it('says a pull request closed without merging so', () => {
      const note = { step: 'merge' as const, text: 'Closed without merging', at: at(12), ok: false }
      const closed = item('a', {
        title: 'Fix login',
        flow: flow('merge', 'you', { note, line: 'Closed without merging' }),
      })
      const back = returnsOf(radar({ now: [closed] }), [], NONE, { a: k('a', 'merge', 'world') })
      expect(back.map((b) => b.line)).toEqual(['Merge: Closed without merging'])
    })

    it('stands instead of its Dash task finishing, but not of its Dash task asking', () => {
      const idle = item('a', { flow: flow('review', 'agent'), dash: { task: 'd1', state: 'idle' } })
      expect(dashReturnKey(idle)).toBeNull()
      const asks = item('b', { flow: flow('build', 'you'), dash: { task: 'd2', state: 'waiting' } })
      expect(returnsOf(radar({ now: [idle, asks] }), [], NONE).map((b) => b.itemId)).toEqual(['b'])
    })

    it('is seen where it is once drawn, unless it stands as a return', () => {
      const other = item('b', { flow: flow('review', 'agent') })
      const seen = {
        a: k('a', 'review', 'agent'),
        b: k('b', 'build', 'you'),
        gone: k('gone', 'test', 'you'),
      }
      expect(seenStepsOf([atTest, other, item('c')], seen, new Set(['a']))).toEqual({
        a: k('a', 'review', 'agent'),
        b: k('b', 'review', 'agent'),
      })
      expect(seenStepsOf([atTest], seen, NONE)).toEqual({ a: k('a', 'test', 'you') })
      // A closed item whose return stands is kept until it is put away.
      expect(seenStepsOf([], { a: k('a', 'merge', 'you') }, new Set(['a']))).toEqual({
        a: k('a', 'merge', 'you'),
      })
    })
  })
})
