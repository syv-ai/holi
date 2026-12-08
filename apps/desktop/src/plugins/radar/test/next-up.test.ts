/**
 * What the Radar chat shows first (docs/features/radar.md, Next up): the
 * queue the person works down, and where the ball is across the whole view.
 */
import { expect, it } from 'vitest'
import { ballCounts, dashTaskToAnswer, nextQueue } from '../shared/next-up'
import type { Item, RadarView } from '../shared/rank'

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
  ({ now: [], next: [], waiting: [], followUps: [], later: [], blocked: [], ...over }) as RadarView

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

it('names the Dash task an answer goes to, only while that task waits on the person', () => {
  expect(dashTaskToAnswer(item('a', { dash: { task: 'd1', state: 'waiting' } }))).toBe('d1')
  expect(dashTaskToAnswer(item('a', { dash: { task: 'd1', state: 'idle' } }))).toBe('d1')
  expect(dashTaskToAnswer(item('a', { dash: { task: 'd1', state: 'working' } }))).toBeNull()
  expect(
    dashTaskToAnswer(item('dash:d2', { kind: 'dash-task', source: 'dash', dashState: 'waiting' })),
  ).toBe('d2')
  expect(dashTaskToAnswer(item('plain'))).toBeNull()
})
