/**
 * Radar's engine: sources swept and merged, a stale source told apart from
 * one that is off, triage answering only for its own run, and the notices.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { JsonFileStore } from '../../../main/plugin-api'
import type { Collector } from '../main/collectors/types'
import { createRadar, stateOf, type RadarPayload } from '../main/radar'
import { createTriage, type Launched } from '../main/triage'
import type { DoneLine } from '../shared/done-log'
import { parseCase } from '../shared/cases'
import { viewItems } from '../shared/rank'
import { EMPTY_STATE, type RadarState, type Signal } from '../shared/signal'

const NOW = Date.parse('2026-12-01T10:00:00Z')

/** The state in memory: the engine's own file store is the platform's. */
async function store(initial: RadarState = EMPTY_STATE): Promise<JsonFileStore<RadarState>> {
  let value = initial
  let queue: Promise<unknown> = Promise.resolve()
  return {
    read: async () => value,
    update(change) {
      const next = queue.then(async () => {
        value = await change(value)
        return value
      })
      queue = next.catch(() => undefined)
      return next
    },
  }
}

const mail: Signal = {
  id: 'mail:1',
  source: 'mail',
  kind: 'message',
  title: 'Offer',
  who: 'Anna',
  at: new Date(NOW).toISOString(),
  version: 'v1',
  text: 'Can you send the offer by Friday?',
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
})
afterEach(() => {
  vi.useRealTimers()
})

describe('stateOf', () => {
  const every = 5 * 60_000
  it('tells off, failing, stale and ok apart', () => {
    const at = (ms: number) => new Date(NOW - ms).toISOString()
    expect(stateOf(undefined, every, NOW)).toBe('pending')
    expect(stateOf({ off: 'no Dash', tried: at(0) }, every, NOW)).toBe('off')
    expect(stateOf({ tried: at(0), error: 'x' }, every, NOW)).toBe('failing')
    expect(stateOf({ ok: at(0), tried: at(0) }, every, NOW)).toBe('ok')
    expect(stateOf({ ok: at(4 * every), tried: at(0), error: 'x' }, every, NOW)).toBe('stale')
  })
})

describe('triage', () => {
  async function setup(provider = 'claude', mails = [mail]) {
    const s = await store({ ...EMPTY_STATE, signals: { mail: mails } })
    const launches: unknown[] = []
    const stops: string[] = []
    const triage = createTriage({
      store: s,
      launch: async (args): Promise<Launched> => {
        launches.push(args)
        return { ok: true, sessionId: 'abcd1234' }
      },
      stop: async (id) => void stops.push(id),
      provider: async () => provider,
      model: async () => 'haiku',
      now: () => NOW,
      changed: () => undefined,
      log: () => undefined,
    })
    return { s, triage, launches, stops }
  }

  it('starts a run held to one command, and saves its verdict', async () => {
    const { s, triage, launches, stops } = await setup()
    triage.kick()
    await vi.runOnlyPendingTimersAsync()
    expect(launches).toHaveLength(1)
    expect(launches[0]).toMatchObject({
      allow: ['Bash(holi radar verdict:*)'],
      deny: expect.arrayContaining(['Read', 'WebFetch', 'Edit(//**)']),
      model: 'haiku',
    })
    expect(triage.status()).toEqual({ state: 'running', count: 1 })
    await expect(triage.verdict('someone-else', '{}')).rejects.toThrow(/only Radar/)
    const r = await triage.verdict(
      'abcd1234',
      JSON.stringify({ verdicts: [{ key: 'm1', asks: [{ title: 'Send Anna the offer' }] }] }),
    )
    expect(r).toEqual({ saved: 1, left: 0 })
    await vi.runOnlyPendingTimersAsync()
    expect(stops).toEqual(['abcd1234'])
    const state = await s.read()
    expect(state.verdicts['mail:1']?.asks).toEqual([{ title: 'Send Anna the offer' }])
    expect(state.signals.mail?.[0]?.text).toBeUndefined()
  })

  it('counts a try for what a run that read others left unanswered', async () => {
    const { s, triage } = await setup('claude', [mail, { ...mail, id: 'mail:2' }])
    triage.kick()
    await vi.runOnlyPendingTimersAsync()
    await triage.verdict('abcd1234', JSON.stringify({ verdicts: [{ key: 'm1', asks: [] }] }))
    triage.turnEnded('abcd1234')
    await vi.advanceTimersByTimeAsync(0)
    expect(Object.values((await s.read()).triageTries)).toEqual([1])
  })

  it('charges nothing for a run that read nothing, says why, and reads again when asked', async () => {
    const { s, triage, launches } = await setup()
    triage.kick()
    await vi.runOnlyPendingTimersAsync()
    triage.turnEnded('abcd1234')
    await vi.advanceTimersByTimeAsync(0)
    expect((await s.read()).triageTries).toEqual({})
    expect(triage.status()).toMatchObject({ state: 'failed', why: expect.stringMatching(/sign/) })
    // Not again a minute later: a run that read nothing waits.
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(launches).toHaveLength(1)
    await s.update((st) => ({ ...st, triageTries: { 'mail:1@v1': 3 } }))
    await triage.retry()
    await vi.advanceTimersByTimeAsync(0)
    expect((await s.read()).triageTries).toEqual({})
    expect(launches).toHaveLength(2)
  })

  it('says why it cannot run on another agent', async () => {
    const { triage, launches } = await setup('codex')
    triage.kick()
    await vi.runOnlyPendingTimersAsync()
    expect(launches).toEqual([])
    expect(triage.status()).toMatchObject({ state: 'unavailable' })
  })
})

describe('createRadar', () => {
  it('records each close, by the source or the person, and an item brought back', async () => {
    const s = await store()
    const pr: Signal = {
      id: 'github:pr:1',
      source: 'github',
      kind: 'pull-request',
      title: 'Fix sign-in',
      at: '2026-11-30T09:00:00Z',
      version: '1',
      url: 'https://github.com/o/r/pull/1',
    }
    const task: Signal = {
      ...pr,
      id: 'tasks:t',
      source: 'tasks',
      kind: 'task',
      title: 'Call the bank',
    }
    let open = [pr]
    const github: Collector = {
      source: 'github',
      everyMs: 60_000,
      sweep: async () => ({ ok: true, signals: open }),
    }
    const tasks: Collector = {
      source: 'tasks',
      everyMs: 60_000,
      sweep: async () => ({ ok: true, signals: [task] }),
    }
    const lines: DoneLine[] = []
    const radar = createRadar({
      store: s,
      collectors: [github, tasks],
      triage: {
        kick: vi.fn(),
        retry: vi.fn(),
        verdict: vi.fn(),
        turnEnded: vi.fn(),
        status: () => ({ state: 'idle' as const }),
        dispose: vi.fn(),
      },
      now: () => NOW,
      emit: () => undefined,
      notify: () => undefined,
      morningHour: async () => -1,
      logDone: async (l) => void lines.push(...l),
      log: () => undefined,
    })
    await radar.sweep()
    open = []
    await radar.sweep('github')
    await radar.override('tasks:t', {
      kind: 'done',
      version: '1',
      title: 'Call the bank',
      source: 'tasks',
    })
    await radar.override('tasks:t', { kind: 'restore' })
    expect(lines).toEqual([
      expect.objectContaining({
        event: 'closed',
        id: 'github:pr:1',
        by: 'source',
        kind: 'pull-request',
        since: '2026-11-30T09:00:00Z',
        url: 'https://github.com/o/r/pull/1',
      }),
      expect.objectContaining({ event: 'closed', id: 'tasks:t', by: 'you', kind: 'task' }),
      expect.objectContaining({ event: 'reopened', id: 'tasks:t' }),
    ])
    radar.dispose()
  })

  it('closes a thread again that was answered, written to and answered again, and has its case read at once', async () => {
    const thread = (at: string): Signal => ({ ...mail, id: 'mail:t', at, version: at })
    let open: Signal[] = [thread('2026-12-01T08:00:00Z')]
    const s = await store({
      ...EMPTY_STATE,
      verdicts: {
        'mail:t': {
          version: '2026-12-01T08:00:00Z',
          asks: [{ title: 'Answer Chris' }],
          at: '2026-12-01T08:00:00Z',
        },
      },
    })
    let now = NOW
    const kicked: (string | undefined)[] = []
    const radar = createRadar({
      store: s,
      collectors: [
        { source: 'mail', everyMs: 60_000, sweep: async () => ({ ok: true, signals: open }) },
      ],
      triage: {
        kick: vi.fn(),
        retry: vi.fn(),
        verdict: vi.fn(),
        turnEnded: vi.fn(),
        status: () => ({ state: 'idle' as const }),
        dispose: vi.fn(),
      },
      keeper: { kick: (path) => void kicked.push(path), status: () => ({ state: 'idle' }) },
      cases: async () => [
        parseCase('Radar/cases/login.md', '---\nitems: [\"mail:t#0\"]\n---\n# Login\n'),
        parseCase('Radar/cases/other.md', '---\nitems: [\"mail:u\"]\n---\n# Other\n'),
      ],
      now: () => now,
      emit: () => undefined,
      notify: () => undefined,
      morningHour: async () => -1,
      log: () => undefined,
    })
    const closedAt = async () => (await s.read()).closed.map((c) => [c.id, c.at])
    await radar.sweep('mail')
    open = [] // answered
    now += 60_000
    await radar.sweep('mail')
    expect(await closedAt()).toEqual([['mail:t', new Date(now).toISOString()]])
    expect(kicked).toContain('Radar/cases/login.md')
    expect(kicked).not.toContain('Radar/cases/other.md')
    // Chris writes again, and I answer again: a second close, which replaces the first.
    const again = new Date(now + 60_000).toISOString()
    open = [thread(again)]
    now += 2 * 60_000
    await radar.sweep('mail')
    await s.update((st) => ({
      ...st,
      verdicts: { 'mail:t': { version: again, asks: [{ title: 'Answer Chris' }], at: again } },
    }))
    open = []
    now += 60_000
    kicked.length = 0
    await radar.sweep('mail')
    expect(await closedAt()).toEqual([['mail:t', new Date(now).toISOString()]])
    expect(kicked).toContain('Radar/cases/login.md')
    radar.dispose()
  })

  it('shows a suggested case with only its items still open and in no case, and the same work once', async () => {
    const task = (id: string): Signal => ({
      id,
      source: 'tasks',
      kind: 'task',
      title: `Task ${id}`,
      at: '2026-11-30T09:00:00Z',
      version: '1',
    })
    const suggested = (key: string, ids: string[]) => ({
      kind: 'case' as const,
      key,
      title: key,
      items: ids.map((id) => ({ id, title: id })),
      steps: [],
      summary: 's',
      reason: 'r',
      at: '2026-12-01T09:00:00Z',
    })
    const s = await store({
      ...EMPTY_STATE,
      curation: {
        ...EMPTY_STATE.curation,
        proposals: [
          // One open, one in a case, one gone: no case left.
          suggested('case:Radar/cases/a.md', ['tasks:a', 'tasks:kept', 'tasks:gone']),
          // The same work suggested twice: shown once, as the newer.
          suggested('case:Radar/cases/b-older.md', ['tasks:b', 'tasks:a']),
          suggested('case:Radar/cases/b.md', ['tasks:a', 'tasks:b', 'tasks:gone']),
        ],
      },
    })
    const radar = createRadar({
      store: s,
      collectors: [
        {
          source: 'tasks',
          everyMs: 60_000,
          sweep: async () => ({
            ok: true,
            signals: ['tasks:a', 'tasks:b', 'tasks:kept'].map(task),
          }),
        },
      ],
      triage: {
        kick: vi.fn(),
        retry: vi.fn(),
        verdict: vi.fn(),
        turnEnded: vi.fn(),
        status: () => ({ state: 'idle' as const }),
        dispose: vi.fn(),
      },
      cases: async () => [
        parseCase('Radar/cases/kept.md', '---\nitems: [\"tasks:kept\"]\n---\n# Kept\n'),
      ],
      now: () => NOW,
      emit: () => undefined,
      notify: () => undefined,
      morningHour: async () => -1,
      log: () => undefined,
    })
    await radar.sweep('tasks')
    const p = (await radar.payload()) as RadarPayload
    expect(
      p.proposals.map((x) => [x.key, x.kind === 'case' ? x.items.map((i) => i.id) : []]),
    ).toEqual([['case:Radar/cases/b.md', ['tasks:a', 'tasks:b']]])
    radar.dispose()
  })

  it('keeps what the person said as they closed an item, and records it', async () => {
    const s = await store()
    const task: Signal = {
      id: 'tasks:t',
      source: 'tasks',
      kind: 'task',
      title: 'Call the bank',
      at: '2026-11-30T09:00:00Z',
      version: '1',
    }
    const lines: DoneLine[] = []
    const radar = createRadar({
      store: s,
      collectors: [
        { source: 'tasks', everyMs: 60_000, sweep: async () => ({ ok: true, signals: [task] }) },
      ],
      triage: {
        kick: vi.fn(),
        retry: vi.fn(),
        verdict: vi.fn(),
        turnEnded: vi.fn(),
        status: () => ({ state: 'idle' as const }),
        dispose: vi.fn(),
      },
      now: () => NOW,
      emit: () => undefined,
      notify: () => undefined,
      morningHour: async () => -1,
      logDone: async (l) => void lines.push(...l),
      log: () => undefined,
    })
    await radar.sweep()
    const item = [...(await radar.payload()).view.now, ...(await radar.payload()).view.next][0]!
    await radar.noteClose(item, { why: 'elsewhere', note: 'Anna has it in her board' })
    expect(lines).toEqual([
      expect.objectContaining({
        event: 'noted',
        id: 'tasks:t',
        by: 'you',
        why: 'elsewhere',
        note: 'Anna has it in her board',
        said: item.reason,
      }),
    ])
    expect((await s.read()).closeNotes).toEqual([
      expect.objectContaining({ id: 'tasks:t', why: 'elsewhere', title: 'Call the bank' }),
    ])
    radar.dispose()
  })

  it('closes what later work overtook as its own close, linked, and brings it back', async () => {
    const s = await store()
    const step: Signal = {
      id: 'tasks:t',
      source: 'tasks',
      kind: 'task',
      title: 'Add the clause to the contract',
      at: '2026-11-30T09:00:00Z',
      version: '1',
    }
    const lines: DoneLine[] = []
    const radar = createRadar({
      store: s,
      collectors: [
        { source: 'tasks', everyMs: 60_000, sweep: async () => ({ ok: true, signals: [step] }) },
      ],
      triage: {
        kick: vi.fn(),
        retry: vi.fn(),
        verdict: vi.fn(),
        turnEnded: vi.fn(),
        status: () => ({ state: 'idle' as const }),
        dispose: vi.fn(),
      },
      now: () => NOW,
      emit: () => undefined,
      notify: () => undefined,
      morningHour: async () => -1,
      logDone: async (l) => void lines.push(...l),
      log: () => undefined,
    })
    await radar.sweep()
    const p = await radar.payload()
    const item = [...p.view.now, ...p.view.next, ...p.view.later][0]!
    const after = await radar.overtaken([
      { item, reason: 'The contract went out on 1 Dec', into: 'chats:s2' },
    ])
    expect([...after.view.now, ...after.view.next, ...after.view.later]).toEqual([])
    expect(after.closed).toEqual([
      expect.objectContaining({ id: 'tasks:t', byRadar: true, into: 'chats:s2' }),
    ])
    await radar.override('tasks:t', { kind: 'restore' })
    expect(lines).toEqual([
      expect.objectContaining({ event: 'closed', id: 'tasks:t', by: 'radar', into: 'chats:s2' }),
      expect.objectContaining({ event: 'reopened', id: 'tasks:t' }),
    ])
    radar.dispose()
  })

  it('sweeps each source, sends the view, and tells about urgent work once', async () => {
    const s = await store()
    let urgent = false
    const tasks: Collector = {
      source: 'tasks',
      everyMs: 60_000,
      sweep: async () => ({
        ok: true,
        signals: urgent
          ? [
              {
                id: 'tasks:t',
                source: 'tasks',
                kind: 'task',
                title: 'Call the bank',
                at: new Date(NOW).toISOString(),
                version: '1',
                urgency: 'urgent',
              },
            ]
          : [],
      }),
    }
    const sent: RadarPayload[] = []
    const notices: string[] = []
    const triage = {
      kick: vi.fn(),
      retry: vi.fn(),
      verdict: vi.fn(),
      turnEnded: vi.fn(),
      status: () => ({ state: 'idle' as const }),
      dispose: vi.fn(),
    }
    const radar = createRadar({
      store: s,
      collectors: [tasks],
      triage,
      now: () => NOW,
      emit: (p) => void sent.push(p),
      notify: (n) => void notices.push(n.title),
      morningHour: async () => -1,
      log: () => undefined,
    })
    radar.start()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(sent.at(-1)?.sources).toEqual([
      expect.objectContaining({ id: 'tasks', state: 'ok', sweeping: false }),
    ])
    expect(notices).toEqual([])
    urgent = true
    await radar.sweep('tasks')
    await vi.advanceTimersByTimeAsync(0)
    expect(sent.at(-1)?.view.now.map((i) => i.title)).toEqual(['Call the bank'])
    expect(notices).toEqual(['Urgent: Call the bank'])
    await radar.sweep('tasks')
    await vi.advanceTimersByTimeAsync(0)
    expect(notices).toHaveLength(1)
    radar.dispose()
  })

  it('sends the morning notice once a day', async () => {
    const s = await store({
      ...EMPTY_STATE,
      signals: {
        tasks: [
          {
            id: 'tasks:t',
            source: 'tasks',
            kind: 'task',
            title: 'Review the deck',
            at: new Date(NOW).toISOString(),
            version: '1',
            blocking: true,
          },
        ],
      },
    })
    const notices: string[] = []
    const radar = createRadar({
      store: s,
      collectors: [],
      triage: {
        kick: vi.fn(),
        retry: vi.fn(),
        verdict: vi.fn(),
        turnEnded: vi.fn(),
        status: () => ({ state: 'idle' as const }),
        dispose: vi.fn(),
      },
      now: () => NOW,
      emit: () => undefined,
      notify: (n) => void notices.push(`${n.title}: ${n.body}`),
      morningHour: async () => 0,
      log: () => undefined,
    })
    radar.changed()
    await vi.advanceTimersByTimeAsync(0)
    radar.changed()
    await vi.advanceTimersByTimeAsync(0)
    expect(notices).toEqual(['Plan your day: Radar suggests: Review the deck'])
    radar.dispose()
  })
})

it('closes an item once when the Dash task started for it is archived in Dash', async () => {
  const { radar, closed, gone } = await dashLinked()
  await radar.sweep()
  expect(closed).toEqual([]) // still listed in Dash
  gone()
  await radar.sweep('dash')
  expect(closed).toEqual([['github:review:PR_1', 'Its Dash task was archived']])
  // Once: brought back by the person, it stays back.
  await radar.sweep('dash')
  expect(closed).toHaveLength(1)
})

it('keeps an item open when its Dash task was closed because its work went elsewhere', async () => {
  const { radar, closed, gone } = await dashLinked()
  await radar.sweep()
  await radar.unlinkDash('github:review:PR_1')
  gone()
  await radar.sweep('dash')
  expect(closed).toEqual([])
  const item = viewItems((await radar.payload()).view).find((i) => i.id === 'github:review:PR_1')
  expect(item?.dash).toBeUndefined()
})

/** An item with the Dash task Radar started for it; `gone` takes the task
 *  off Dash's list, as archiving it there does. */
async function dashLinked() {
  const review: Signal = {
    id: 'github:review:PR_1',
    source: 'github',
    kind: 'review',
    title: 'Review fix(auth)',
    who: 'felipe',
    blocking: true,
    at: new Date(NOW - 60_000).toISOString(),
    version: 'v1',
  }
  const task: Signal = {
    id: 'dash:t9',
    source: 'dash',
    kind: 'dash-task',
    title: 'Review fix(auth)',
    at: new Date(NOW).toISOString(),
    version: 'idle|',
    dashState: 'idle',
  }
  let listed: Signal[] = [task]
  const github: Collector = {
    source: 'github',
    everyMs: 60_000,
    sweep: async () => ({ ok: true, signals: [review] }),
  }
  const dash: Collector = {
    source: 'dash',
    everyMs: 60_000,
    sweep: async () => ({ ok: true, signals: listed }),
  }
  const closed: [string, string][] = []
  const s = await store({
    ...EMPTY_STATE,
    dashLinks: { 'github:review:PR_1': { task: 't9', at: new Date(NOW - 30_000).toISOString() } },
  })
  const radar = createRadar({
    store: s,
    collectors: [github, dash],
    triage: {
      kick: vi.fn(),
      retry: vi.fn(),
      verdict: vi.fn(),
      turnEnded: vi.fn(),
      status: () => ({ state: 'idle' as const }),
      dispose: vi.fn(),
    },
    now: () => NOW,
    emit: () => undefined,
    notify: () => undefined,
    morningHour: async () => -1,
    done: async (id, reason) => void closed.push([id, reason]),
    log: () => undefined,
  })
  return { radar, closed, gone: () => (listed = []) }
}
