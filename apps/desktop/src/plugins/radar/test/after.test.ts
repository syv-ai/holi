/**
 * After (docs/features/radar.md, After): an item that cannot move before
 * another open one is blocked, out of every band until that one closes; the
 * links come from a conversation's reading, the curator and the person; and
 * a case's open items read as strands.
 */
import { describe, expect, it } from 'vitest'
import { ballOf, parseCase, threadsOf, waitsOnMe } from '../shared/cases'
import { parseCuration } from '../shared/curate'
import { applyAfter, applyCuration } from '../shared/merge'
import { parseProgress, progressSignals, type Progress } from '../shared/progress'
import { EMPTY_CONFIG } from '../shared/projects'
import { rank, viewItems, type Item } from '../shared/rank'
import { EMPTY_STATE, type RadarState, type Signal } from '../shared/signal'

const NOW = Date.parse('2026-12-04T14:00:00Z')
const at = (ms: number) => new Date(NOW - ms).toISOString()
const HOUR = 60 * 60_000
const DAY = 24 * HOUR

const waitOn = (id: string, who: string, over: Partial<Signal> = {}): Signal => ({
  id,
  source: 'chats',
  kind: 'follow-up',
  title: `${who} answers`,
  who,
  waiting: true,
  at: at(3 * DAY),
  version: 'v1',
  ...over,
})

const state = (signals: Signal[], over: Partial<RadarState> = {}): RadarState => ({
  ...EMPTY_STATE,
  signals: { chats: signals },
  ...over,
})

describe('an item that waits for another', () => {
  const lars = waitOn('chats:s~0', 'Lars')
  const chris = waitOn('chats:s~1', 'Chris', { after: ['chats:s~0'] })

  it('is blocked while the other is open: in no band, and nobody to chase', () => {
    const view = rank(state([lars, chris]), NOW)
    expect(view.followUps.map((i) => i.id)).toEqual(['chats:s~0'])
    expect(view.blocked.map((i) => i.id)).toEqual(['chats:s~1'])
    expect(view.blocked[0]!.reason).toBe('Waits for: Lars answers')
    expect(view.blocked[0]!.after).toEqual([{ id: 'chats:s~0', title: 'Lars answers' }])
    expect(view.followUps[0]!.unlocks).toEqual([{ id: 'chats:s~1', title: 'Chris answers' }])
    expect(view.people.map((p) => p.name)).toEqual(['Lars'])
    expect(viewItems(view)).toHaveLength(2)
  })

  it('comes back when the other closes, its wait counted from then', () => {
    const view = rank(
      state([chris], {
        closed: [{ id: 'chats:s~0', title: 'Lars answers', source: 'chats', at: at(HOUR) }],
      }),
      NOW,
    )
    expect(view.blocked).toEqual([])
    // Three days old, but free for an hour: nothing to chase yet.
    expect(view.followUps).toEqual([])
    expect(view.waiting[0]!.released).toEqual({ at: at(HOUR), by: 'Lars answers' })
  })

  it('stays blocked while the other is snoozed', () => {
    const view = rank(
      state([lars, chris], {
        overrides: { 'chats:s~0': { snoozedUntil: at(-DAY), at: at(0) } },
      }),
      NOW,
    )
    expect(view.blocked.map((i) => i.id)).toEqual(['chats:s~1'])
  })

  it('never waits for itself, directly or in a circle', () => {
    const a = waitOn('chats:a', 'A', { after: ['chats:a', 'chats:b'] })
    const b = waitOn('chats:b', 'B', { after: ['chats:a'] })
    const view = rank(state([a, b]), NOW)
    expect(view.blocked.map((i) => i.id)).toEqual(['chats:a'])
  })

  it('takes the curator’s links with its source’s, and the person’s word over both', () => {
    const third = waitOn('chats:t', 'Jon')
    const curated = state([lars, chris, third], {
      curation: { ...EMPTY_STATE.curation, after: { 'chats:t': ['chats:s~1'] } },
    })
    expect(
      rank(curated, NOW)
        .blocked.map((i) => i.id)
        .sort(),
    ).toEqual(['chats:s~1', 'chats:t'])
    const freed = applyAfter(curated, 'chats:s~1', [])
    expect(rank(freed, NOW).blocked.map((i) => i.id)).toEqual(['chats:t'])
    const mine = applyAfter(freed, 'chats:s~0', ['chats:t'])
    expect(rank(mine, NOW).blocked.map((i) => i.id)).toContain('chats:s~0')
    expect(applyAfter(mine, 'chats:s~0', null).linked).toEqual({ 'chats:s~1': [] })
  })

  it('follows a conversation folded into the branch it is on', () => {
    const branch: Signal = {
      id: 'sessions:o/r:feat',
      source: 'sessions',
      kind: 'branch',
      title: 'feat in o/r',
      repo: 'o/r',
      branch: 'feat',
      at: at(HOUR),
      version: 'v1',
    }
    const talk: Signal = {
      id: 'chats:s',
      source: 'chats',
      kind: 'conversation',
      title: 'Roles',
      next: 'Send Lars the mail',
      stuck: true,
      repo: 'o/r',
      branch: 'feat',
      at: at(HOUR),
      version: 'v1',
    }
    const view = rank(
      {
        ...state([talk, waitOn('chats:s~0', 'Lars', { after: ['chats:s'] })]),
        signals: {
          sessions: [branch],
          chats: [talk, waitOn('chats:s~0', 'Lars', { after: ['chats:s'] })],
        },
      },
      NOW,
    )
    expect(view.blocked[0]!.after).toEqual([{ id: 'sessions:o/r:feat', title: 'feat in o/r' }])
  })
})

describe('a conversation’s reading', () => {
  it('keeps what waits for what, by its place in the list', () => {
    const [p] = parseProgress(
      JSON.stringify({
        conversations: [
          {
            key: 'c1',
            topic: 'Roles',
            next: { on: 'me', title: 'Send Lars the mail' },
            waiting: [
              { title: 'Lars confirms', who: 'Lars', after: 'next' },
              { who: 'nobody' },
              { title: 'Admin connects the roles', who: 'the admin', after: 0 },
              { title: 'Itself', who: 'x', after: 3 },
            ],
          },
        ],
      }),
      new Set(['c1']),
    )
    expect(p!.waiting).toEqual([
      { title: 'Lars confirms', who: 'Lars', after: 'next' },
      { title: 'Admin connects the roles', who: 'the admin', after: 0 },
      { title: 'Itself', who: 'x' },
    ])
  })

  it('makes signals that name each other', () => {
    const reading: Progress = {
      session: 's',
      file: 'f',
      cwd: '/x',
      topic: 'Roles',
      next: { on: 'me', title: 'Send Lars the mail' },
      waiting: [
        { title: 'Lars confirms', who: 'Lars', after: 'next' },
        { title: 'Admin connects the roles', who: 'the admin', after: 0 },
      ],
      done: [],
      decisions: [],
      at: at(HOUR),
      read: at(HOUR),
    }
    const signals = progressSignals({ s: reading }, NOW)
    expect(signals.map((s) => [s.id, s.after])).toEqual([
      ['chats:s', undefined],
      ['chats:s~0', ['chats:s']],
      ['chats:s~1', ['chats:s~0']],
    ])
    const view = rank(state(signals), NOW)
    expect(view.blocked.map((i) => i.id)).toEqual(['chats:s~0', 'chats:s~1'])
  })
})

describe('the curator', () => {
  const ids = new Set(['a', 'b', 'c'])
  it('orders the items it was given, and nothing it closes', () => {
    const parsed = parseCuration(
      JSON.stringify({
        close: [{ item: 'c', reason: 'Sent on 3 Dec' }],
        after: [
          { item: 'a', on: ['b', 'a', 'nope', 'c'] },
          { item: 'c', on: ['a'] },
          { item: 'nope', on: ['a'] },
        ],
      }),
      ids,
    )
    expect(parsed.after).toEqual({ a: ['b'] })
  })

  it('replaces what it said before of the items it read', () => {
    const item = (id: string): Item => ({
      id,
      signalId: id,
      source: 'mail',
      kind: 'message',
      title: id,
      reason: 'r',
      tier: 5,
      pinned: false,
      version: 'v',
      at: at(0),
    })
    const before: RadarState = {
      ...EMPTY_STATE,
      curation: { ...EMPTY_STATE.curation, after: { a: ['b'], z: ['y'] } },
    }
    const next = applyCuration(
      before,
      { assign: {}, projects: [], cases: [], close: [], after: { b: ['a'] } },
      [item('a'), item('b')],
      EMPTY_CONFIG,
      NOW,
    )
    expect(next.curation.after).toEqual({ z: ['y'], b: ['a'] })
  })
})

describe('a case’s strands', () => {
  const item = (id: string, over: Partial<Item> = {}): Item => ({
    id,
    signalId: id,
    source: 'chats',
    kind: 'follow-up',
    title: id,
    reason: 'r',
    tier: 5,
    pinned: false,
    version: 'v',
    at: at(HOUR),
    stance: 'waiting',
    ...over,
  })
  const ref = (id: string) => ({ id, title: id })
  const open = [
    item('lars'),
    item('admin', { after: [ref('lars')] }),
    item('roles', { after: [ref('admin')] }),
    item('mine', { stance: 'blocking' }),
    item('held', { after: [ref('elsewhere')] }),
  ]

  it('are what can move now, each with what comes after it', () => {
    const { threads, held } = threadsOf(open)
    expect(threads.map((t) => [t.front.id, t.then.map((i) => i.id)])).toEqual([
      ['lars', ['admin', 'roles']],
      ['mine', []],
    ])
    expect(held.map((i) => i.id)).toEqual(['held'])
  })

  it('leave what is blocked out of whose turn it is', () => {
    const blockedMine = item('later', { stance: 'blocking', after: [ref('lars')] })
    expect(waitsOnMe(blockedMine)).toBe(false)
    const c = parseCase('Radar/cases/x.md', '---\ncase: open\n---\n\n# X\n')
    expect(ballOf(c, [blockedMine, item('lars', { who: 'Lars' })], [])).toMatchObject({
      on: 'them',
      who: 'Lars',
    })
  })
})
