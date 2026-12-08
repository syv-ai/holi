/**
 * Projects in order: urgency, people waiting and people to chase outweigh a
 * long list of small things, and what only waits on others barely counts.
 */
import { describe, expect, it } from 'vitest'
import { NO_PROJECT, nextOrder, pressure, projectRows } from '../shared/project-rank'
import type { Item, RadarView } from '../shared/rank'

const item = (id: string, over: Partial<Item> = {}): Item => ({
  id,
  signalId: id,
  source: 'github',
  kind: 'task',
  title: id,
  reason: 'r',
  tier: 5,
  pinned: false,
  version: 'v',
  at: '2026-12-01T08:00:00Z',
  ...over,
})

const view = (over: Partial<RadarView>): RadarView => ({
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

it('puts the project with urgent work and people waiting above a long tail', () => {
  const rows = projectRows(
    view({
      now: [
        item('due', { project: 'Kunde', tier: 1 }),
        item('review', { project: 'Kunde', tier: 2, stance: 'blocking', who: 'Anna' }),
      ],
      later: Array.from({ length: 6 }, (_, n) => item(`small${n}`, { project: 'Holi' })),
      waiting: Array.from({ length: 8 }, (_, n) =>
        item(`ci${n}`, { project: 'Flows', stance: 'waiting' }),
      ),
      followUps: [item('chase', { stance: 'waiting', who: 'Bo' })],
    }),
  )
  expect(rows.map((r) => [r.name, r.score])).toEqual([
    ['Kunde', 8 + 5 + 4],
    ['Holi', 6],
    [NO_PROJECT, 3 + 2],
    ['Flows', 4],
  ])
  expect(pressure(rows[0]!)).toBe('1 urgent · Anna waits on you')
  expect(pressure(rows[3]!)).toBe('8 waiting on others')
  expect(rows[0]!.open).toBe(2)
})

describe('the board holds its columns', () => {
  it('ranks once, then keeps the order however the ranking moves', () => {
    const first = nextOrder(null, ['A', 'B', 'C'], 't1')
    expect(first).toEqual({ names: ['A', 'B', 'C'] })
    expect(nextOrder(first, ['C', 'A', 'B'], 't2').names).toEqual(['A', 'B', 'C'])
  })

  it('puts a new project at the end, and one that comes back in its place', () => {
    const held = { names: ['A', 'B', 'C'] }
    expect(nextOrder(held, ['D', 'A', 'C'], 't1').names).toEqual(['A', 'B', 'C', 'D'])
  })

  it("ranks again when the tidy-up's answer lands, and then holds", () => {
    const asked = { names: ['A', 'B'], after: 't1' }
    const waiting = nextOrder(asked, ['B', 'A'], 't1')
    expect(waiting).toEqual({ names: ['A', 'B'], after: 't1' })
    const answered = nextOrder(waiting, ['B', 'A'], 't2')
    expect(answered).toEqual({ names: ['B', 'A'] })
    expect(nextOrder(answered, ['A', 'B'], 't3').names).toEqual(['B', 'A'])
  })
})
