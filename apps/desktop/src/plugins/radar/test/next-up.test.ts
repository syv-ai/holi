/**
 * What the Radar chat shows first (docs/features/radar.md, Next up): the
 * queue the person works down, and where the ball is across the whole view.
 */
import { describe, expect, it } from 'vitest'
import { caseViews, parseCase, withCaseFronts } from '../shared/cases'
import { ballCounts, dashTaskToAnswer, nextQueue } from '../shared/next-up'
import { rank, viewItems, type Item, type RadarView } from '../shared/rank'
import { EMPTY_STATE, type RadarState, type Signal } from '../shared/signal'

const item = (id: string, over: Partial<Item> = {}): Item => ({
  id,
  signalId: id,
  source: 'tasks',
  kind: 'task',
  title: id,
  reason: 'r',
  tier: 2,
  pinned: false,
  version: 'v1',
  at: '2026-12-01T08:00:00Z',
  ...over,
})

const view = (over: Partial<RadarView>): RadarView =>
  ({
    now: [],
    next: [],
    waiting: [],
    agentAsks: [],
    followUps: [],
    later: [],
    blocked: [],
    ...over,
  }) as RadarView

it('queues today’s plan first, then now, then next, each item once', () => {
  const v = view({ now: [item('a'), item('b')], next: [item('c')] })
  expect(nextQueue([item('b')], v).map((i) => i.id)).toEqual(['b', 'a', 'c'])
  expect(nextQueue(null, v).map((i) => i.id)).toEqual(['a', 'b', 'c'])
})

it('says where the ball is: on me, asked by an agent, with an agent, with others', () => {
  const asks = item('asks', { dash: { task: 'd1', state: 'waiting' } })
  const own = item('dash:d2', { kind: 'dash-task', source: 'dash', dashState: 'error' })
  const working = item('dash:d3', { kind: 'dash-task', source: 'dash', dashState: 'working' })
  const sent = item('sent', { dash: { task: 'd4', state: 'starting' } })
  const v = view({
    now: [asks, own, item('plain')],
    waiting: [working, sent, item('anna')],
    followUps: [item('chase')],
  })
  expect(ballCounts(v)).toEqual({ onMe: 3, asked: 2, agents: 2, others: 2 })
})

it('counts the ball only in the chosen scope when told what it keeps', () => {
  const v = view({
    now: [item('a', { project: 'Holi' }), item('b', { project: 'Syddjurs' })],
    waiting: [item('c', { project: 'Syddjurs' }), item('d', { project: 'Holi' })],
    followUps: [item('e', { project: 'Holi' })],
  })
  expect(ballCounts(v, (i) => i.project === 'Syddjurs')).toEqual({
    onMe: 1,
    asked: 0,
    agents: 0,
    others: 1,
  })
  expect(ballCounts(v)).toEqual({ onMe: 2, asked: 0, agents: 0, others: 3 })
})

it('names the Dash task an answer goes to, only while that task waits on the person', () => {
  expect(dashTaskToAnswer(item('a', { dash: { task: 'd1', state: 'waiting' } }))).toBe('d1')
  expect(dashTaskToAnswer(item('a', { dash: { task: 'd1', state: 'idle' } }))).toBe('d1')
  expect(dashTaskToAnswer(item('a', { dash: { task: 'd1', state: 'working' } }))).toBeNull()
  expect(
    dashTaskToAnswer(item('dash:d2', { kind: 'dash-task', source: 'dash', dashState: 'waiting' })),
  ).toBe('d2')
  expect(dashTaskToAnswer(item('plain'))).toBeNull()
})

it('counts on me all of Now and Next, the rest of the work included, but not what an agent is at', () => {
  const working = item('w', { tier: 5, dash: { task: 'd1', state: 'working' } })
  const v = view({ now: [item('a')], next: [item('b', { tier: 5 }), working] })
  expect(ballCounts(v).onMe).toBe(2)
})

describe('a case whose turn is mine', () => {
  const NOW = Date.parse('2026-12-08T10:00:00Z')
  const DAY = 24 * 3_600_000
  const sig = (id: string, over: Partial<Signal> = {}): Signal => ({
    id,
    source: 'tasks',
    kind: 'task',
    title: id,
    at: new Date(NOW - DAY).toISOString(),
    version: 'v1',
    ...over,
  })
  const withSignals = (signals: Signal[]): RadarState => ({
    ...EMPTY_STATE,
    signals: { tasks: signals },
  })
  // The keeper read the case after its last change: the turn is mine.
  const nationalmuseet = parseCase(
    'Radar/cases/nationalmuseet-poc.md',
    `---
case: open
project: Nationalmuseet
items:
  - id: tasks:Svar Simon.md
    title: Svar Simon
ball:
  on: me
  from: Simon
  why: Simon asked for the POC plan on 20 Nov.
  since: 2026-11-20
  at: 2026-12-08T09:00:00.000Z
---

# Nationalmuseet POC
`,
  )
  const queueOf = (state: RadarState) => {
    const ranked = rank(state, NOW)
    const cases = caseViews([nationalmuseet], viewItems(ranked), [])
    return { cases, view: withCaseFronts(ranked, cases) }
  }

  it('Svar Simon: its free front with no due date comes right after Now', () => {
    const state = withSignals([
      // Three things somebody waits on, in Now.
      ...['a', 'b', 'c'].map((id) => sig(id, { blocking: true, who: 'Anna' })),
      // Eight fresh asks that would fill Next before it.
      ...Array.from({ length: 8 }, (_, n) =>
        sig(`fresh${n}`, { at: new Date(NOW - n * 3_600_000).toISOString() }),
      ),
      // The reply, untouched for weeks: a stale leftover by its own lights.
      sig('tasks:Svar Simon.md', {
        title: 'Svar Simon',
        at: new Date(NOW - 30 * DAY).toISOString(),
      }),
    ])
    const { view, cases } = queueOf(state)
    expect(cases[0]!.turn.on).toBe('me')
    const queue = nextQueue(null, view)
    expect(queue.slice(0, 4).map((i) => i.id)).toEqual(['a', 'b', 'c', 'tasks:Svar Simon.md'])
    expect(queue[3]).toMatchObject({
      reason: 'Your turn in Nationalmuseet POC: Simon is waiting',
    })
    expect(queue[3]!.stale).toBeUndefined()
    // Next holds seven still: the last fresh ask went to Later, first.
    expect(view.next).toHaveLength(7)
    expect(view.later[0]!.id).toBe('fresh6')
    // Once each: not in Later too.
    expect(viewItems(view).filter((i) => i.id === 'tasks:Svar Simon.md')).toHaveLength(1)
  })

  it('puts first the free step that unlocks the most of the case', () => {
    const chain = ['Kortlæg', 'Eksempeldata', 'Forslag', 'Byg', 'Demo']
    const poc = parseCase(
      'Radar/cases/nationalmuseet-poc.md',
      `---
case: open
project: Nationalmuseet
items:
  - id: tasks:Find referencer.md
    title: Find referencer
  - id: tasks:Svar Simon.md
    title: Svar Simon
${chain.map((t) => `  - id: tasks:${t}.md\n    title: ${t}`).join('\n')}
ball:
  on: me
  from: Simon
  why: Simon asked for the POC plan on 20 Nov.
  at: 2026-12-08T09:00:00.000Z
---

# Nationalmuseet POC
`,
    )
    const state = withSignals([
      // Fresher, so Radar's own order has it first.
      sig('tasks:Find referencer.md', { title: 'Find referencer' }),
      sig('tasks:Svar Simon.md', {
        title: 'Svar Simon',
        at: new Date(NOW - 10 * DAY).toISOString(),
      }),
      ...chain.map((t, n) =>
        sig(`tasks:${t}.md`, {
          title: t,
          after: [n === 0 ? 'tasks:Svar Simon.md' : `tasks:${chain[n - 1]}.md`],
        }),
      ),
    ])
    const ranked = rank(state, NOW)
    const plain = viewItems(ranked).map((i) => i.title)
    expect(plain.indexOf('Find referencer')).toBeLessThan(plain.indexOf('Svar Simon'))
    const v = withCaseFronts(ranked, caseViews([poc], viewItems(ranked), []))
    expect(v.next.slice(0, 2).map((i) => i.title)).toEqual(['Svar Simon', 'Find referencer'])
  })

  it('leaves a front already in Now where it is, and moves nothing when the turn is theirs', () => {
    const urgent = withSignals([
      sig('tasks:Svar Simon.md', { title: 'Svar Simon', due: '2026-12-08' }),
    ])
    expect(queueOf(urgent).view.now.map((i) => i.id)).toEqual(['tasks:Svar Simon.md'])
    const theirs = parseCase(
      'Radar/cases/nationalmuseet-poc.md',
      `---
items:
  - id: tasks:Svar Simon.md
    title: Svar Simon
ball:
  on: them
  who: Simon
  why: Simon reads the plan.
  at: 2026-12-08T09:00:00.000Z
---
# Nationalmuseet POC
`,
    )
    const ranked = rank(withSignals([sig('tasks:Svar Simon.md'), sig('fresh')]), NOW)
    const v = withCaseFronts(ranked, caseViews([theirs], viewItems(ranked), []))
    expect(v).toBe(ranked)
  })
})
