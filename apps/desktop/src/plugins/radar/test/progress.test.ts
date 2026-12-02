/**
 * Conversations: the turns read out of a transcript, the reading run's answer
 * checked, a conversation's next step on the item its branch already is, and
 * a finished one's Dash task suggested for closing.
 */
import { describe, expect, it } from 'vitest'
import {
  dashTaskOf,
  sessionOf,
  excerpt,
  finishedCloses,
  parseProgress,
  progressPrompt,
  progressSignals,
  turnsOf,
  wentOnCloses,
  type ConversationRead,
  type Progress,
} from '../shared/progress'
import { rank, viewItems } from '../shared/rank'
import { EMPTY_STATE, type RadarState, type Signal } from '../shared/signal'

const NOW = Date.parse('2026-12-02T10:00:00Z')
const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString()

const line = (o: Record<string, unknown>) =>
  JSON.stringify({ sessionId: 's1', cwd: '/w/smaller', gitBranch: 'smaller-219', ...o })

describe('turnsOf', () => {
  it('keeps what was typed and what the agent said, not tools, echoes or side chains', () => {
    const t = turnsOf([
      line({ type: 'user', timestamp: at(30), message: { content: 'Start the dev server' } }),
      line({
        type: 'assistant',
        timestamp: at(29),
        message: { content: [{ type: 'tool_use', name: 'Bash' }] },
      }),
      line({
        type: 'user',
        timestamp: at(29),
        message: { content: [{ type: 'tool_result', content: 'ok' }] },
      }),
      line({ type: 'user', isMeta: true, message: { content: 'Caveat: …' } }),
      line({ type: 'user', message: { content: '<command-name>/compact</command-name>' } }),
      line({ type: 'user', turnOrigin: 'sdk', message: { content: 'Summarise this file' } }),
      line({ type: 'user', turnOrigin: 'human', message: { content: 'And restart it' } }),
      line({
        type: 'user',
        isCompactSummary: true,
        message: {
          content:
            'Earlier: built it\nIf you need specific details from before compaction, read the transcript',
        },
      }),
      line({
        type: 'assistant',
        isSidechain: true,
        message: { content: [{ type: 'text', text: 'sub' }] },
      }),
      line({
        type: 'assistant',
        timestamp: at(28),
        message: { content: [{ type: 'text', text: 'It is up on :3005.' }] },
      }),
      line({
        type: 'assistant',
        timestamp: at(28),
        message: { content: [{ type: 'text', text: 'Test it there.' }] },
      }),
      'not json',
    ])
    expect(t.turns).toEqual([
      { who: 'me', text: 'Start the dev server', at: at(30) },
      { who: 'me', text: 'And restart it' },
      { who: 'summary', text: 'Earlier: built it' },
      { who: 'agent', text: 'It is up on :3005.\nTest it there.', at: at(28) },
    ])
    expect(t).toMatchObject({ session: 's1', cwd: '/w/smaller', branch: 'smaller-219', at: at(28) })
  })

  it('keeps the newest turns that fit, oldest first', () => {
    const turns = [
      { who: 'me' as const, text: 'a'.repeat(50) },
      { who: 'agent' as const, text: 'newest' },
    ]
    expect(excerpt(turns, 30)).toBe('[agent] newest')
    expect(excerpt(turns)).toMatch(/^\[me\] a+\n\n\[agent\] newest$/)
  })
})

describe('parseProgress', () => {
  it('keeps the fields that pass, for keys in the batch only', () => {
    const parsed = parseProgress(
      JSON.stringify({
        conversations: [
          {
            key: 'c1',
            topic: 'Outlook add-in',
            next: { on: 'me', title: 'Deploy the outlook-addin branch', who: 'ignored' },
            waiting: [{ title: 'Calendar read access', who: 'the admin' }, { title: 'no who' }],
            done: ['Built the button'],
            same: ['4a1b2c3d', 'c1', 7],
          },
          { key: 'c1', topic: 'twice' },
          { key: 'c9', topic: 'not asked' },
          { key: 'c2', topic: 'Finished', next: { on: 'them' } },
        ],
      }),
      new Set(['c1', 'c2']),
    )
    expect(parsed).toEqual([
      {
        key: 'c1',
        topic: 'Outlook add-in',
        next: { on: 'me', title: 'Deploy the outlook-addin branch' },
        waiting: [{ title: 'Calendar read access', who: 'the admin' }],
        done: ['Built the button'],
        decisions: [],
        // Not itself, and only keys.
        same: ['4a1b2c3d'],
      },
      // A step with no words is no step.
      {
        key: 'c2',
        topic: 'Finished',
        next: { on: 'none' },
        waiting: [],
        done: [],
        decisions: [],
        same: [],
      },
    ])
    expect(() => parseProgress('nope', new Set())).toThrow(/not JSON/)
  })
})

function reading(over: Partial<Progress> & Pick<Progress, 'session'>): Progress {
  return {
    file: `/p/${over.session}.jsonl`,
    cwd: '/w',
    topic: 'Smaller features',
    next: { on: 'me', title: 'Test it on localhost:3005' },
    waiting: [],
    done: [],
    decisions: [],
    at: at(10),
    read: at(5),
    ...over,
  }
}

function withSignals(signals: Signal[]): RadarState {
  const bySource: RadarState['signals'] = {}
  for (const s of signals) (bySource[s.source] ??= []).push(s)
  return { ...EMPTY_STATE, signals: bySource }
}

const dashTask: Signal = {
  id: 'dash:t1',
  source: 'dash',
  kind: 'dash-task',
  title: 'Smaller features (memoctopus-mvp)',
  at: '2026-11-24T10:00:00Z',
  version: 'stopped|',
  dashState: 'stopped',
  detail: 'Stopped in Dash',
  branch: 'smaller-219',
  repo: 'o/memoctopus',
}

describe('a conversation on the board', () => {
  it('puts its next step on the item its branch is, as my work stopped', () => {
    const talk = progressSignals(
      { s1: reading({ session: 's1', repo: 'o/memoctopus', branch: 'smaller-219' }) },
      NOW,
    )
    const items = viewItems(rank(withSignals([dashTask, ...talk]), NOW))
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      id: 'dash:t1',
      tier: 3,
      reason: 'Next: Test it on localhost:3005',
      next: 'Test it on localhost:3005',
      at: at(10),
    })
    // A new step is a new version, so the case it is in is read again.
    expect(items[0]!.version).not.toBe(dashTask.version)
  })

  it('stands alone on no known branch, and what it waits on is a follow-up', () => {
    const talk = progressSignals(
      {
        s2: reading({
          session: 's2',
          topic: 'Server clean-up',
          next: { on: 'me', title: 'Ask Chris when to wipe the server' },
          waiting: [{ title: 'Export of the old data', who: 'Droids' }],
        }),
      },
      NOW,
    )
    const view = rank(withSignals(talk), NOW)
    expect(viewItems(view).map((i) => [i.id, i.kind, i.reason])).toEqual([
      ['chats:s2', 'conversation', 'Next: Ask Chris when to wipe the server'],
      ['chats:s2~0', 'follow-up', 'Server clean-up'],
    ])
    expect(view.waiting[0]).toMatchObject({ who: 'Droids', stance: 'waiting' })
  })

  it('says nothing for a finished conversation or one gone quiet for two weeks', () => {
    expect(
      progressSignals(
        {
          done: reading({ session: 'done', next: { on: 'none' } }),
          old: reading({ session: 'old', at: new Date(NOW - 15 * 24 * 3_600_000).toISOString() }),
        },
        NOW,
      ),
    ).toEqual([])
  })
})

describe('a finished conversation', () => {
  const finished = reading({
    session: 's3',
    repo: 'o/memoctopus',
    branch: 'smaller-219',
    next: { on: 'none' },
    done: ['Merged the seven features'],
  })

  it('suggests closing its stopped Dash task, keyed by the task’s version', () => {
    const state = { ...withSignals([dashTask]), progress: { s3: finished } }
    expect(finishedCloses(state, viewItems(rank(state, NOW)))).toEqual([
      {
        kind: 'close',
        key: 'close:dash:t1@stopped|',
        id: 'dash:t1',
        version: 'stopped|',
        title: dashTask.title,
        source: 'dash',
        reason: `Its conversation says the work is finished (${finished.at.slice(0, 10)}): Merged the seven features`,
        at: finished.read,
      },
    ])
  })

  it('suggests nothing while an agent works on it, or when a newer reading has a step', () => {
    const working = { ...dashTask, dashState: 'working' as const, waiting: true }
    const busy = { ...withSignals([working]), progress: { s3: finished } }
    expect(finishedCloses(busy, viewItems(rank(busy, NOW)))).toEqual([])
    const resumed = {
      ...withSignals([dashTask]),
      progress: {
        s3: finished,
        s4: reading({ session: 's4', branch: 'smaller-219', at: at(1) }),
      },
    }
    expect(finishedCloses(resumed, viewItems(rank(resumed, NOW)))).toEqual([])
  })

  it('takes nothing on a default branch, which many conversations share', () => {
    const onMain = { ...dashTask, branch: 'main' }
    const state = {
      ...withSignals([onMain]),
      progress: { s3: { ...finished, branch: 'main' } },
    }
    expect(finishedCloses(state, viewItems(rank(state, NOW)))).toEqual([])
    const talk = { s5: reading({ session: 's5', repo: 'o/memoctopus', branch: 'main' }) }
    const stepping = withSignals([onMain, ...progressSignals(talk, NOW)])
    // The step stands as its own item, not on the task that shares main.
    expect(viewItems(rank(stepping, NOW)).map((i) => [i.id, i.next])).toEqual([
      ['chats:s5', 'Test it on localhost:3005'],
      ['dash:t1', undefined],
    ])
  })
})

describe('the same work in two conversations', () => {
  const nav = reading({
    session: '461cfc0e-old',
    repo: 'o/flows',
    branch: 'projects-workflows',
    topic: 'Navigation overhaul PR (#1604)',
    next: { on: 'me', title: 'Reopen PR #1604 next week' },
    waiting: [{ title: 'Design sign-off', who: 'Maja' }],
    at: '2026-11-18T15:00:00Z',
  })
  const later = reading({
    session: '96e70c3f-new',
    repo: 'o/flows',
    branch: 'nav-overhaul',
    topic: 'Navigation overhaul, draft PR 1631',
    next: { on: 'me', title: 'Decide the three open questions in PR 1631' },
    at: '2026-11-25T15:00:00Z',
  })

  it('shows a run the other readings of the repository, and those in the same run', () => {
    const read = (session: string, repo: string, others?: Progress[]): ConversationRead => ({
      session,
      file: `/p/${session}.jsonl`,
      cwd: '/w/flows',
      repo,
      turns: [{ who: 'me', text: 'Open the draft PR' }],
      at: at(1),
      readTo: 10,
      ...(others === undefined ? {} : { others }),
    })
    const prompt = progressPrompt(
      [read('96e70c3f-new', 'o/flows', [nav]), read('abc', 'o/other'), read('def', 'o/flows')],
      '2026-12-02',
    )
    const first = prompt.slice(prompt.indexOf('### c1'), prompt.indexOf('### c2'))
    expect(first).toContain('other readings here:')
    expect(first).toContain('- c3: read in this run')
    expect(first).toContain(
      '- 461cfc0e: 2026-11-18, branch projects-workflows: Navigation overhaul PR (#1604); next mine: Reopen PR #1604 next week',
    )
    expect(first).not.toContain('c2:')
    // Alone in its repository: nothing to compare.
    const second = prompt.slice(prompt.indexOf('### c2'), prompt.indexOf('### c3'))
    expect(second).not.toContain('other readings here')
  })

  it('closes the older card and what it waited on into the item the newer one is on', () => {
    const pr: Signal = {
      id: 'github:pr:o/flows#1631',
      source: 'github',
      kind: 'pull-request',
      title: 'Navigation overhaul',
      at: at(60),
      version: 'v1',
      repo: 'o/flows',
      branch: 'nav-overhaul',
    }
    const talk = progressSignals({ [nav.session]: nav, [later.session]: later }, NOW)
    const items = viewItems(rank(withSignals([pr, ...talk]), NOW))
    const closes = wentOnCloses(items, [{ older: nav, newer: later }])
    expect(closes.map((c) => [c.item.id, c.into])).toEqual([
      ['chats:461cfc0e-old', 'github:pr:o/flows#1631'],
      ['chats:461cfc0e-old~0', 'github:pr:o/flows#1631'],
    ])
    expect(closes[0]!.reason).toBe(
      'Went on in a later conversation (2026-11-25): Navigation overhaul, draft PR 1631',
    )
    // With no item of its own branch, the newer reading's own card.
    expect(
      wentOnCloses(viewItems(rank(withSignals(talk), NOW)), [{ older: nav, newer: later }])[0]!
        .into,
    ).toBe('chats:96e70c3f-new')
  })

  it('makes no signal for a reading whose work went on in a later one', () => {
    expect(progressSignals({ [nav.session]: { ...nav, into: later.session } }, NOW)).toEqual([])
  })
})

describe("a conversation's Dash task", () => {
  it('is found by the session of its card or of a step it waits on', () => {
    expect(sessionOf('chats:4ea6-07d1')).toBe('4ea6-07d1')
    expect(sessionOf('chats:4ea6-07d1~2')).toBe('4ea6-07d1')
  })

  const task = (id: string, branch: string, repo?: string): Signal => ({
    id: `dash:${id}`,
    source: 'dash',
    kind: 'dash-task',
    title: id,
    at: '2026-12-01T08:00:00Z',
    version: 'v',
    branch,
    ...(repo === undefined ? {} : { repo }),
  })
  const dash = [task('d1', 'feat/ocr', 'syv/flows'), task('d2', 'main', 'syv/flows')]

  it('is the task on its branch, in its repository', () => {
    expect(dashTaskOf({ branch: 'feat/ocr', repo: 'syv/flows' }, dash)).toBe('d1')
    expect(dashTaskOf({ branch: 'feat/ocr', repo: 'syv/holi' }, dash)).toBeNull()
  })

  it('is none on a default branch, which names no one piece of work', () => {
    expect(dashTaskOf({ branch: 'main', repo: 'syv/flows' }, dash)).toBeNull()
    expect(dashTaskOf({ repo: 'syv/flows' }, dash)).toBeNull()
  })
})
