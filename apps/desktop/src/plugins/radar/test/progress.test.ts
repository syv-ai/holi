/**
 * Conversations: the turns read out of a transcript, the reading run's answer
 * checked, a conversation's next step on the item its branch already is, and
 * a finished one's Dash task suggested for closing.
 */
import { describe, expect, it } from 'vitest'
import {
  excerpt,
  finishedCloses,
  parseProgress,
  progressSignals,
  turnsOf,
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
      },
      // A step with no words is no step.
      { key: 'c2', topic: 'Finished', next: { on: 'none' }, waiting: [], done: [], decisions: [] },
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
