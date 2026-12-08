/**
 * Focus (shared/focus.ts): which tasks are open and in what order, the slot
 * limit, the scope, what an agent is at or the person sent staying out;
 * where a task goes when sent; and what came back, newest first, less what
 * was dismissed.
 */
import { describe, expect, it } from 'vitest'
import {
  OPEN_SLOTS,
  dashReturnKey,
  openTasksOf,
  returnsOf,
  sendRouteOf,
  type FocusSource,
} from '../shared/focus'
import type { Item, RadarView } from '../shared/rank'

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

  it('hides what was sent until something new happens to it, and what came back', () => {
    const sent = { a: { version: 'v1', at: '2026-12-08T09:00:00Z' } }
    const r = radar({ now: [item('a'), item('b'), item('c')] })
    expect(ids(openTasksOf(r, { ...all, sent, returned: new Set(['b']) }).shown)).toEqual(['c'])
    const moved = radar({ now: [item('a', { version: 'v2' })] })
    expect(ids(openTasksOf(moved, { ...all, sent }).shown)).toEqual(['a'])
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
})
