/**
 * Radar's scopes (shared/scopes.ts): the rail's scopes with their ball and
 * count, the scope an item belongs to, and the chosen scope.
 */
import { describe, expect, it } from 'vitest'
import { caseViews, parseCase } from '../shared/cases'
import { inScope, knownScope, scopeOfItem, scopesOf, type ScopeSource } from '../shared/scopes'
import type { Item, RadarView } from '../shared/rank'
import type { Closed } from '../shared/signal'

/** Local times, so a day is the same day wherever the test runs. */
const local = (s: string): string => new Date(s).toISOString()

const item = (id: string, over: Partial<Item> = {}): Item => ({
  id,
  signalId: id.replace(/[#~]\d+$/, ''),
  source: 'tasks',
  kind: 'task',
  title: id,
  reason: 'r',
  tier: 5,
  pinned: false,
  version: 'v1',
  at: local('2026-12-01T08:00:00'),
  ...over,
})

const view = (over: Partial<RadarView>): RadarView =>
  ({
    now: [],
    next: [],
    waiting: [],
    followUps: [],
    later: [],
    blocked: [],
    agentAsks: [],
    asks: [],
    projects: [],
    ...over,
  }) as RadarView

const POC_CASE = `---
case: open
project: Nationalmuseet
items:
  - id: mail:simon#0
    title: Reply to Simon
  - id: tasks:poc
    title: Build the POC
  - id: tasks:kickoff
    title: Kick-off
ball:
  on: me
  why: Simon asked for the POC plan; you owe him a reply.
  since: 2026-12-03
  at: ${local('2026-12-08T09:00:00')}
---

# Nationalmuseet POC
`

const reply = item('mail:simon#0', {
  title: 'Reply to Simon',
  source: 'mail',
  project: 'Nationalmuseet',
  who: 'Simon',
})
const poc = item('tasks:poc', {
  title: 'Build the POC',
  project: 'Nationalmuseet',
  after: [{ id: 'mail:simon#0', title: 'Reply to Simon' }],
})

/** Radar with the Nationalmuseet POC case on me, its reply in Later. */
function radar(over: Partial<RadarView> = {}, closed: Closed[] = []): ScopeSource {
  const v = view({ later: [reply], blocked: [poc], projects: ['Nationalmuseet'], ...over })
  const open = [...v.now, ...v.next, ...v.followUps, ...v.waiting, ...v.later, ...v.blocked]
  return {
    view: v,
    cases: caseViews([parseCase('Radar/cases/nationalmuseet-poc.md', POC_CASE)], open, closed),
    closed,
  }
}

const CASE = 'case:Radar/cases/nationalmuseet-poc.md'

describe('scopesOf', () => {
  it('lists everything, then each project by name with its cases, each with ball and count', () => {
    const anna = item('mail:anna#0', { stance: 'waiting', who: 'Anna', project: 'Syddjurs' })
    const agent = item('tasks:agent', {
      project: 'Memoctopus',
      dash: { task: 'd1', state: 'working' },
      stance: 'waiting',
    })
    const scopes = scopesOf(
      radar({ waiting: [anna, agent], projects: ['Syddjurs', 'Nationalmuseet', 'Memoctopus'] }),
    )
    expect(scopes.map((s) => [s.id, s.kind, s.parent, s.ball, s.count])).toEqual([
      ['all', 'all', undefined, 'me', 4],
      ['project:Memoctopus', 'project', 'all', 'agent', 1],
      ['project:Nationalmuseet', 'project', 'all', 'me', 2],
      [CASE, 'case', 'project:Nationalmuseet', 'me', 2],
      ['project:Syddjurs', 'project', 'all', 'other', 1],
    ])
    expect(scopes[3]?.title).toBe('Nationalmuseet POC')
  })

  it('keeps a project the projects file names while nothing in it is open', () => {
    const scopes = scopesOf({ ...radar(), projectNames: ['Syddjurs', 'Nationalmuseet'] })
    expect(scopes.map((s) => [s.id, s.count])).toEqual([
      ['all', 2],
      ['project:Nationalmuseet', 2],
      [CASE, 2],
      ['project:Syddjurs', 0],
    ])
    expect(knownScope(scopes, 'project:Syddjurs')).toBe('project:Syddjurs')
  })

  it('puts work of the person’s own in the queue on them, outside a case', () => {
    const task = item('tasks:t', { project: 'Syddjurs' })
    const scopes = scopesOf(radar({ next: [task], projects: ['Nationalmuseet', 'Syddjurs'] }))
    expect(scopes.find((s) => s.id === 'project:Syddjurs')?.ball).toBe('me')
  })
})

describe('scopeOfItem', () => {
  it('is the item’s open case, else its project, else everything', () => {
    const lone = item('tasks:lone')
    const placed = item('tasks:placed', { project: 'Syddjurs' })
    const d = radar({ next: [lone, placed] }, [
      {
        id: 'tasks:gone',
        title: 'Gone',
        source: 'tasks',
        at: local('2026-12-08T09:00:00'),
        project: 'Syddjurs',
      },
    ])
    expect(scopeOfItem(d, 'mail:simon#0')).toBe(CASE)
    // A case lists a message; its asks go with it.
    expect(scopeOfItem(d, 'tasks:kickoff')).toBe(CASE)
    expect(scopeOfItem(d, 'tasks:placed')).toBe('project:Syddjurs')
    expect(scopeOfItem(d, 'tasks:gone')).toBe('project:Syddjurs')
    expect(scopeOfItem(d, 'tasks:lone')).toBe('all')
  })
})

describe('the chosen scope', () => {
  it('shows a case’s items under its project and everything under everything', () => {
    const anna = item('mail:anna#0', { stance: 'waiting', who: 'Anna', project: 'Syddjurs' })
    const d = radar({ waiting: [anna], projects: ['Nationalmuseet', 'Syddjurs'] })
    const scopes = scopesOf(d)
    expect(inScope(scopes, CASE, 'project:Nationalmuseet')).toBe(true)
    expect(inScope(scopes, CASE, 'project:Syddjurs')).toBe(false)
    expect(inScope(scopes, 'project:Syddjurs', 'all')).toBe(true)
  })

  it('falls back to everything for a scope that is gone', () => {
    const scopes = scopesOf(radar())
    expect(knownScope(scopes, CASE)).toBe(CASE)
    expect(knownScope(scopes, 'project:Renamed')).toBe('all')
  })
})

describe('an agent chat’s ask', () => {
  it('is counted once in its scope', () => {
    const asked = item('chats:c1#0', { agentAsk: true, project: 'Nationalmuseet' })
    const scopes = scopesOf(radar({ agentAsks: [asked] }))
    expect(scopes.find((s) => s.id === 'project:Nationalmuseet')?.count).toBe(3)
  })
})
