import { describe, expect, it } from 'vitest'
import { applyOverride, applySweep, applyVerdict, countTries, triageQueue } from '../shared/merge'
import { rank, TRIAGE_TRIES, viewItems } from '../shared/rank'
import { EMPTY_STATE, type RadarState, type Signal } from '../shared/signal'

const NOW = Date.parse('2026-12-01T10:00:00Z')
const HOUR = 60 * 60_000

function signal(over: Partial<Signal> & Pick<Signal, 'id'>): Signal {
  return {
    source: 'tasks',
    kind: 'task',
    title: over.id,
    at: new Date(NOW - HOUR).toISOString(),
    version: 'v1',
    ...over,
  }
}

function state(signals: Signal[], extra: Partial<RadarState> = {}): RadarState {
  const bySource: RadarState['signals'] = {}
  for (const s of signals) (bySource[s.source] ??= []).push(s)
  return { ...EMPTY_STATE, signals: bySource, ...extra }
}

describe('rank', () => {
  it('puts due, blocking and stuck work in Now, in that order', () => {
    const view = rank(
      state([
        signal({ id: 'plain' }),
        signal({
          id: 'stuck',
          source: 'github',
          kind: 'pull-request',
          stuck: true,
          detail: 'CI failing',
        }),
        signal({ id: 'review', source: 'github', kind: 'review', blocking: true, who: 'anna' }),
        signal({ id: 'due', due: '2026-12-01' }),
      ]),
      NOW,
    )
    expect(view.now.map((i) => i.id)).toEqual(['due', 'review', 'stuck'])
    expect(view.now[1]!.reason).toMatch(/^anna is waiting/)
    expect(view.next.map((i) => i.id)).toEqual(['plain'])
  })

  it('keeps Now to three and Next to seven, the rest in Later', () => {
    const many = Array.from({ length: 15 }, (_, n) =>
      signal({ id: `b${n}`, blocking: true, at: new Date(NOW - (n + 1) * HOUR).toISOString() }),
    )
    const view = rank(state(many), NOW)
    expect(view.now).toHaveLength(3)
    expect(view.next).toHaveLength(7)
    expect(view.later).toHaveLength(5)
    // Whoever waited longest first.
    expect(view.now[0]!.id).toBe('b14')
  })

  it('never fills Now with work that has no next step', () => {
    const view = rank(state([signal({ id: 'plain' })]), NOW)
    expect(view.now).toEqual([])
  })

  it('moves what I wait on others for out of the way', () => {
    const view = rank(
      state([signal({ id: 'w', source: 'github', kind: 'pull-request', waiting: true })]),
      NOW,
    )
    expect(view.waiting.map((i) => i.id)).toEqual(['w'])
    expect(view.next).toEqual([])
  })

  it('drops a branch the pull request from it already stands for', () => {
    const view = rank(
      state([
        signal({
          id: 'pr',
          source: 'github',
          kind: 'pull-request',
          repo: 'o/r',
          branch: 'feat',
          stuck: true,
        }),
        signal({ id: 'br', source: 'sessions', kind: 'branch', repo: 'o/r', branch: 'feat' }),
        signal({ id: 'br2', source: 'sessions', kind: 'branch', repo: 'o/r', branch: 'other' }),
      ]),
      NOW,
    )
    const ids = [...view.now, ...view.next].map((i) => i.id)
    expect(ids).toContain('br2')
    expect(ids).not.toContain('br')
  })

  it('leaves work that does not fit before the next meeting for Next', () => {
    const view = rank(
      state([signal({ id: 'long', blocking: true, minutes: 90 })], {
        nextMeeting: { title: 'Standup', start: new Date(NOW + 30 * 60_000).toISOString() },
      }),
      NOW,
    )
    expect(view.now).toEqual([])
    expect(view.next[0]!.reason).toMatch(/Longer than the time before Standup/)
  })

  it('pins first, and hides what is done for this version only', () => {
    let s = state([signal({ id: 'a' }), signal({ id: 'b', blocking: true })])
    s = applyOverride(s, 'a', { kind: 'pin', pinned: true }, NOW)
    expect(rank(s, NOW).now.map((i) => i.id)).toEqual(['a', 'b'])
    s = applyOverride(s, 'b', { kind: 'done', version: 'v1' }, NOW)
    expect(rank(s, NOW).now.map((i) => i.id)).toEqual(['a'])
    s = applySweep(
      s,
      'tasks',
      {
        ok: true,
        signals: [signal({ id: 'a' }), signal({ id: 'b', blocking: true, version: 'v2' })],
      },
      NOW,
    )
    expect(rank(s, NOW).now.map((i) => i.id)).toEqual(['a', 'b'])
  })

  it('counts snoozed items until they wake', () => {
    const s = applyOverride(
      state([signal({ id: 'a', blocking: true })]),
      'a',
      { kind: 'snooze', until: new Date(NOW + HOUR).toISOString() },
      NOW,
    )
    expect(rank(s, NOW).snoozed).toBe(1)
    expect(rank(s, NOW + 2 * HOUR).now.map((i) => i.id)).toEqual(['a'])
  })
})

describe('triage in the ranking', () => {
  const mail = signal({
    id: 'mail:1',
    source: 'mail',
    kind: 'message',
    who: 'Anna',
    text: 'Can you send the offer by Friday?',
  })

  it('holds a message back as unread until triage reads it', () => {
    const view = rank(state([mail]), NOW)
    expect(view.unread).toBe(1)
    expect([...view.now, ...view.next]).toEqual([])
  })

  it('shows a message triage never read, after the grace', () => {
    const view = rank(state([mail]), NOW + 3 * HOUR)
    expect(view.unread).toBe(0)
    expect(view.next.map((i) => i.detail)).toEqual(['Not read by triage yet'])
  })

  it('shows a message triage gave up on at once', () => {
    let s = state([mail])
    for (let n = 0; n < TRIAGE_TRIES; n++) s = countTries(s, ['mail:1@v1'])
    expect(triageQueue(s, TRIAGE_TRIES)).toEqual([])
    expect(rank(s, NOW).next.map((i) => i.detail)).toEqual(['Triage could not read it'])
  })

  it('makes each ask an item, and drops the text once read', () => {
    let s = state([mail])
    expect(triageQueue(s, TRIAGE_TRIES).map((x) => x.id)).toEqual(['mail:1'])
    s = applyVerdict(s, 'mail:1', {
      version: 'v1',
      asks: [{ title: 'Send Anna the offer', due: '2026-12-04' }],
      at: new Date(NOW).toISOString(),
    })
    expect(s.signals.mail![0]!.text).toBeUndefined()
    const view = rank(s, NOW)
    expect(view.now.map((i) => [i.id, i.title, i.who])).toEqual([
      ['mail:1#0', 'Send Anna the offer', 'Anna'],
    ])
  })

  it('lists a message that asks nothing as set aside', () => {
    const s = applyVerdict(state([mail]), 'mail:1', {
      version: 'v1',
      asks: [],
      reason: 'newsletter',
      at: new Date(NOW).toISOString(),
    })
    expect(rank(s, NOW).setAside.map((x) => x.reason)).toEqual(['newsletter'])
  })

  it('reads a message again when its source reads it another way, its version kept', () => {
    const at = new Date(NOW).toISOString()
    let s = applyVerdict(state([mail]), 'mail:1', {
      version: 'v1',
      asks: [{ title: 'Send Anna the offer', due: '2026-12-04' }],
      at,
    })
    s = { ...s, signals: { ...s.signals, mail: [{ ...mail, read: 2 }] } }
    expect(triageQueue(s, TRIAGE_TRIES).map((x) => x.id)).toEqual(['mail:1'])
    // What it was read as stands until it is read again.
    expect(rank(s, NOW).now.map((i) => i.title)).toEqual(['Send Anna the offer'])
    s = applyVerdict(s, 'mail:1', { version: 'v1', asks: [], reason: 'already answered', at })
    expect(triageQueue(s, TRIAGE_TRIES)).toEqual([])
    expect(rank(s, NOW).now).toEqual([])
  })

  it('ignores a verdict for an older version', () => {
    const s = applyVerdict(state([{ ...mail, version: 'v2' }]), 'mail:1', {
      version: 'v1',
      asks: [],
      at: new Date(NOW).toISOString(),
    })
    expect(s.verdicts).toEqual({})
  })
})

describe('applySweep', () => {
  it('keeps the last signals when a sweep fails, and says why', () => {
    let s = state([signal({ id: 'a' })])
    s = applySweep(s, 'tasks', { ok: true, signals: [signal({ id: 'a' })] }, NOW)
    s = applySweep(s, 'tasks', { ok: false, error: 'offline' }, NOW + HOUR)
    expect(s.signals.tasks).toHaveLength(1)
    expect(s.health.tasks).toEqual({
      ok: new Date(NOW).toISOString(),
      tried: new Date(NOW + HOUR).toISOString(),
      error: 'offline',
    })
  })

  it('clears a source that is not set up here', () => {
    const s = applySweep(
      state([signal({ id: 'd', source: 'dash' })]),
      'dash',
      { ok: false, off: 'Dash is not installed' },
      NOW,
    )
    expect(s.signals.dash).toBeUndefined()
    expect(s.health.dash?.off).toBe('Dash is not installed')
  })

  it('forgets verdicts of signals that went', () => {
    let s = state([signal({ id: 'mail:1', source: 'mail', kind: 'message', text: 'x' })])
    s = applyVerdict(s, 'mail:1', { version: 'v1', asks: [], at: new Date(NOW).toISOString() })
    s = applySweep(s, 'mail', { ok: true, signals: [] }, NOW)
    expect(s.verdicts).toEqual({})
  })

  it('forgets corrections and questions about items gone a month, keeping the rest', () => {
    const DAY = 24 * HOUR
    const old = new Date(NOW - 40 * DAY).toISOString()
    const fresh = new Date(NOW - DAY).toISOString()
    let s = state([signal({ id: 'tasks:here' }), signal({ id: 'mail:2', source: 'mail' })], {
      corrections: {
        'mail:1#0': { ball: 'me', version: 'v1', at: old },
        'mail:2#0': { ball: 'me', version: 'v1', at: old },
        'tasks:new': { next: 'call', version: 'v1', at: fresh },
      },
      asks: [
        { id: 'a1', at: old, scope: 'all', question: 'Gone?', itemId: 'mail:1#0' },
        { id: 'a2', at: old, scope: 'all', question: 'Still here?', itemId: 'tasks:here' },
        { id: 'a3', at: old, scope: 'all', question: 'About nothing in particular?' },
        { id: 'a4', at: fresh, scope: 'all', question: 'Lately?', itemId: 'tasks:new' },
      ],
    })
    s = applySweep(
      s,
      'mail',
      { ok: true, signals: [signal({ id: 'mail:2', source: 'mail' })] },
      NOW,
    )
    expect(Object.keys(s.corrections)).toEqual(['mail:2#0', 'tasks:new'])
    expect(s.asks.map((a) => a.id)).toEqual(['a2', 'a3', 'a4'])
  })
})

describe('a Dash task Radar started for an item', () => {
  const mail = signal({ id: 'mail:t1', source: 'mail', kind: 'follow-up', waiting: true })
  const task = (dashState: Signal['dashState'], over: Partial<Signal> = {}) =>
    signal({ id: 'dash:d1', source: 'dash', kind: 'dash-task', dashState, ...over })
  const linked = (signals: Signal[], dashOk?: string) =>
    state(signals, {
      dashLinks: { 'mail:t1': { task: 'd1', at: new Date(NOW - HOUR).toISOString() } },
      ...(dashOk === undefined ? {} : { health: { dash: { ok: dashOk, tried: dashOk } } }),
    })
  const all = (s: RadarState) => {
    const v = rank(s, NOW)
    return [...v.now, ...v.next, ...v.later, ...v.waiting, ...v.followUps]
  }

  it('shows on the item, not as an item of its own', () => {
    const items = all(linked([mail, task('working', { waiting: true })]))
    expect(items.map((i) => i.id)).toEqual(['mail:t1'])
    expect(items[0]!.dash).toMatchObject({ task: 'd1', state: 'working' })
  })

  it('makes the item stopped work while it waits for me', () => {
    const items = all(
      linked([
        mail,
        task('waiting', { stuck: true, detail: 'Waiting for you in Dash: a question' }),
      ]),
    )
    expect(items[0]).toMatchObject({
      tier: 3,
      reason: 'Its Dash task asks: a question',
      dash: { state: 'waiting', question: 'a question' },
    })
  })

  it('is starting until Dash lists it, and done once Dash stops listing it', () => {
    expect(all(linked([mail], new Date(NOW - 2 * HOUR).toISOString()))[0]!.dash?.state).toBe(
      'starting',
    )
    expect(all(linked([mail], new Date(NOW).toISOString()))[0]!.dash?.state).toBe('finished')
  })

  it('stands on its own again once the item is done', () => {
    const s = linked([mail, task('idle')])
    const done = {
      ...s,
      overrides: { 'mail:t1': { doneVersion: 'v1', at: new Date(NOW).toISOString() } },
    }
    expect(all(done).map((i) => i.id)).toEqual(['dash:d1'])
  })
})

describe('the rest, fresh before stale', () => {
  const DAY = 24 * HOUR
  const ago = (ms: number) => new Date(NOW - ms).toISOString()

  it('puts the newest first and a leftover untouched two weeks last, marked stale', () => {
    const view = rank(
      state([
        signal({ id: 'old', at: ago(40 * DAY) }),
        signal({ id: 'week', at: ago(7 * DAY) }),
        signal({ id: 'fresh', at: ago(2 * HOUR) }),
        signal({ id: 'older', at: ago(20 * DAY) }),
      ]),
      NOW,
    )
    expect(view.next.map((i) => [i.id, i.stale ?? false])).toEqual([
      ['fresh', false],
      ['week', false],
      ['older', true],
      ['old', true],
    ])
  })

  it('never calls stale what has a due date or waits on somebody', () => {
    const view = rank(
      state([
        signal({ id: 'due', at: ago(30 * DAY), due: '2026-12-20' }),
        signal({ id: 'owed', kind: 'follow-up', waiting: true, at: ago(30 * DAY) }),
      ]),
      NOW,
    )
    expect(viewItems(view).filter((i) => i.stale === true)).toEqual([])
  })
})

describe("a step from the person's own agent chat", () => {
  const chat = (over: Partial<Signal> & Pick<Signal, 'id'>) =>
    signal({ source: 'chats', kind: 'conversation', stuck: true, next: 'Decide X', ...over })

  it('is listed on its own, never in Now, while customer work takes Now', () => {
    const view = rank(
      state([
        chat({ id: 'chats:s1' }),
        chat({ id: 'chats:s2' }),
        signal({ id: 'review', source: 'github', kind: 'review', blocking: true, who: 'Simon' }),
      ]),
      NOW,
    )
    expect(view.now.map((i) => i.id)).toEqual(['review'])
    expect(view.agentAsks.map((i) => [i.id, i.agentAsk])).toEqual([
      ['chats:s1', true],
      ['chats:s2', true],
    ])
    expect(viewItems(view).map((i) => i.id)).toContain('chats:s1')
  })

  it('goes to Now when something more pressing than the chat says so', () => {
    const view = rank(state([chat({ id: 'chats:s1', due: '2026-12-01' })]), NOW)
    expect(view.now.map((i) => i.id)).toEqual(['chats:s1'])
    expect(view.agentAsks).toEqual([])
  })

  it('counts on a pull request only when the step came from the conversation', () => {
    const pr = signal({
      id: 'pr',
      source: 'github',
      kind: 'pull-request',
      branch: 'b1',
      repo: 'o/r',
    })
    const talk = chat({ id: 'chats:s3', branch: 'b1', repo: 'o/r' })
    expect(rank(state([pr, talk]), NOW).agentAsks.map((i) => i.id)).toEqual(['pr'])
    const failing = { ...pr, stuck: true, detail: 'CI failing' }
    const own = rank(state([failing, talk]), NOW)
    expect(own.now.map((i) => i.id)).toEqual(['pr'])
    expect(own.agentAsks).toEqual([])
  })
})

describe("the person's correction", () => {
  const at = new Date(NOW).toISOString()

  it('puts the ball with somebody else: waiting on them, said to be the person’s word', () => {
    const view = rank(
      state([signal({ id: 't', blocking: true, who: 'anna' })], {
        corrections: { t: { ball: 'Simon', version: 'v1', at } },
      }),
      NOW,
    )
    expect(view.now).toEqual([])
    expect(view.waiting.map((i) => [i.id, i.who, i.stance, i.origin])).toEqual([
      ['t', 'Simon', 'waiting', 'your word · just now'],
    ])
  })

  it('puts the ball on me and gives the next step', () => {
    const view = rank(
      state([signal({ id: 'f', kind: 'follow-up', waiting: true, who: 'Lars' })], {
        corrections: { f: { ball: 'me', next: 'Send the contract', version: 'v1', at } },
      }),
      NOW,
    )
    expect(view.waiting).toEqual([])
    expect(view.next.map((i) => [i.id, i.reason])).toEqual([['f', 'Send the contract']])
  })

  it('holds only until something new happens there', () => {
    const view = rank(
      state([signal({ id: 't', version: 'v2', blocking: true, who: 'anna' })], {
        corrections: { t: { ball: 'Simon', version: 'v1', at } },
      }),
      NOW,
    )
    expect(view.now.map((i) => [i.id, i.who])).toEqual([['t', 'anna']])
    expect(view.now[0]!.origin).toBe('Tasks · 1h ago')
  })
})

describe('the waiting band', () => {
  it('says why each item waits, and since when', () => {
    const view = rank(
      state([signal({ id: 'w', kind: 'follow-up', waiting: true, who: 'Lars', detail: 'x' })]),
      NOW,
    )
    expect(view.waiting[0]!.waitingOn).toEqual({
      reason: view.waiting[0]!.reason,
      since: new Date(NOW - HOUR).toISOString(),
    })
  })

  it('carries the questions Radar asked the person', () => {
    const ask = {
      id: 'q1',
      at: new Date(NOW).toISOString(),
      scope: 'all' as const,
      question: 'Which offer?',
    }
    expect(rank(state([], { asks: [ask] }), NOW).asks).toEqual([ask])
  })
})
