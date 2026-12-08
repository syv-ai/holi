/**
 * Radar's conversations and commands (docs/features/radar.md, Ask Radar):
 * what is kept of the threads, how the older chats fold in, which thread
 * shows and which is forgotten, and when a command is over. The slash
 * commands are in `slash.test.ts`.
 */
import { describe, expect, it } from 'vitest'
import type { ScopeId } from '../shared/receipts'
import {
  COMMAND_GRACE_MS,
  commandsFrom,
  commandsSettled,
  foldLegacyChats,
  idleSessions,
  legacyChatsFrom,
  nextCommandCheck,
  threadSession,
  threadsFrom,
  threadsToForget,
  threadThatNeedsYou,
  type Command,
} from '../shared/threads'

const threads = {
  all: { session: 's-all' },
  'project:Holi': { session: 's-holi' },
  'case:Radar/cases/portal.md': { session: 's-portal' },
} as const

describe('threadsFrom', () => {
  it('keeps what is well formed, per vault', () => {
    expect(threadsFrom({ 'o/v': threads })).toEqual({ 'o/v': threads })
  })

  it('drops what is not a thread or not under a scope', () => {
    expect(threadsFrom(null)).toEqual({})
    expect(threadsFrom([threads])).toEqual({})
    expect(
      threadsFrom({
        'o/v': { all: { session: 's' }, a: { session: 'x' }, 'project:Holi': { session: 1 } },
        'o/w': 'nope',
      }),
    ).toEqual({ 'o/v': { all: { session: 's' } } })
  })
})

describe('legacyChatsFrom', () => {
  it('reads one vault’s Radar chat and item chats, dropping what is not one', () => {
    expect(
      legacyChatsFrom(
        { 'o/v': 'r1', 'o/w': 'r2' },
        { 'o/v': { a: { session: 'i1', title: 'Answer Anna' }, b: { title: 'no session' } } },
        'o/v',
      ),
    ).toEqual({ radar: 'r1', items: { a: 'i1' } })
    expect(legacyChatsFrom(undefined, 'x', 'o/v')).toEqual({ items: {} })
  })
})

describe('foldLegacyChats', () => {
  const placed: Readonly<Record<string, ScopeId>> = {
    a: 'case:Radar/cases/portal.md',
    b: 'project:Holi',
    c: 'project:Holi',
    d: 'all',
  }
  const place = (id: string): ScopeId | null => placed[id] ?? null

  it('makes the Radar chat Everything’s thread and each item chat its scope’s', () => {
    expect(foldLegacyChats({}, { radar: 'r1', items: { a: 'i1', b: 'i2' } }, place, [])).toEqual({
      threads: {
        all: { session: 'r1' },
        'case:Radar/cases/portal.md': { session: 'i1' },
        'project:Holi': { session: 'i2' },
      },
      stop: [],
      keep: { items: {} },
    })
  })

  it('stops what has nowhere to go while it is idle, and forgets what is not listed', () => {
    const out = foldLegacyChats(
      { all: { session: 'r0' } },
      { radar: 'r1', items: { b: 'i2', c: 'i3', d: 'i4', gone: 'i5' } },
      place,
      [
        { id: 'r1', state: 'idle' },
        { id: 'i3', state: 'idle' },
        { id: 'i4', state: 'idle' },
      ],
    )
    expect(out.threads).toEqual({ all: { session: 'r0' }, 'project:Holi': { session: 'i2' } })
    expect(out.stop).toEqual(['r1', 'i3', 'i4'])
    expect(out.keep).toEqual({ items: {} })
  })

  it('leaves a session mid-turn running, and keeps its record to fold again', () => {
    const out = foldLegacyChats(
      { all: { session: 'r0' } },
      { radar: 'r1', items: { gone: 'i3', d: 'i4' } },
      place,
      [
        { id: 'r1', state: 'working' },
        { id: 'i3', state: 'needs-you' },
        { id: 'i4', state: 'idle' },
      ],
    )
    expect(out.stop).toEqual(['i4'])
    expect(out.keep).toEqual({ radar: 'r1', items: { gone: 'i3' } })
  })

  it('never stops a session that is already a thread', () => {
    const out = foldLegacyChats({ all: { session: 'r1' } }, { radar: 'r1', items: {} }, place, [
      { id: 'r1', state: 'idle' },
    ])
    expect(out.stop).toEqual([])
    expect(out.keep).toEqual({ items: {} })
  })
})

describe('idleSessions', () => {
  it('is what the agent lists idle: one mid-turn or not listed is left alone', () => {
    expect(
      idleSessions(
        ['a', 'b', 'c', 'd'],
        [
          { id: 'a', state: 'idle' },
          { id: 'b', state: 'working' },
          { id: 'c', state: 'needs-you' },
        ],
      ),
    ).toEqual(['a'])
  })
})

describe('threadSession', () => {
  it('shows a running thread, or one this window began that is not listed yet', () => {
    expect(threadSession(threads, 'project:Holi', new Set(['s-holi']), {})).toBe('s-holi')
    expect(threadSession(threads, 'project:Holi', new Set(), { 's-holi': 'begun' })).toBe('s-holi')
  })

  it('shows none for a scope without one, or one kept from an earlier run', () => {
    expect(threadSession(threads, 'project:Other', new Set(['s-holi']), {})).toBeNull()
    expect(threadSession(threads, 'project:Holi', new Set(), {})).toBeNull()
  })
})

describe('threadsToForget', () => {
  it('forgets a thread whose scope went away, never Everything’s', () => {
    expect(
      threadsToForget(threads, {
        scopes: new Set<ScopeId>(['project:Holi']),
        live: new Set(['s-all', 's-holi', 's-portal']),
        watch: {},
        loaded: true,
      }),
    ).toEqual(['case:Radar/cases/portal.md'])
  })

  it('forgets one whose session ran here and ended, not one never seen', () => {
    const scopes = null
    expect(
      threadsToForget(threads, {
        scopes,
        live: new Set(['s-all']),
        watch: { 's-holi': 'live' },
        loaded: true,
      }),
    ).toEqual(['project:Holi'])
    expect(
      threadsToForget(threads, {
        scopes,
        live: new Set(),
        watch: { 's-holi': 'begun' },
        loaded: true,
      }),
    ).toEqual([])
  })

  it('forgets none for an ended session before the agent listed the vault’s sessions', () => {
    // A vault switch: the list is empty until the agent answers.
    expect(
      threadsToForget(threads, {
        scopes: null,
        live: new Set(),
        watch: { 's-all': 'live', 's-holi': 'live' },
        loaded: false,
      }),
    ).toEqual([])
  })

  it('never forgets Everything’s thread for an ended session', () => {
    expect(
      threadsToForget(
        { all: { session: 's-all' } },
        { scopes: null, live: new Set(), watch: { 's-all': 'live' }, loaded: true },
      ),
    ).toEqual([])
  })
})

describe('threadThatNeedsYou', () => {
  it('is Everything’s first, then the others in order', () => {
    const rows = [
      { id: 's-holi', state: 'needs-you' as const },
      { id: 's-all', state: 'needs-you' as const },
    ]
    expect(threadThatNeedsYou(threads, rows)).toBe('all')
    expect(threadThatNeedsYou(threads, rows.slice(0, 1))).toBe('project:Holi')
    expect(threadThatNeedsYou(threads, [{ id: 's-all', state: 'idle' }])).toBeNull()
  })
})

describe('commandsSettled', () => {
  const SENT = '2026-12-08T09:00:00Z'
  const soon = { now: Date.parse(SENT) + 5_000, loaded: true }
  const later = { now: Date.parse(SENT) + COMMAND_GRACE_MS, loaded: true }
  const cmd = (id: string, seen?: Command['seen']): Command => ({
    id,
    scope: 'all',
    text: 'w',
    since: SENT,
    ...(seen === undefined ? {} : { seen }),
  })

  it('notes how far each got', () => {
    expect(
      commandsSettled(
        [cmd('a'), cmd('b', 'listed'), cmd('c', 'working')],
        [
          { id: 'a', state: 'idle' },
          { id: 'b', state: 'working' },
          { id: 'c', state: 'needs-you' },
        ],
        soon,
      ),
    ).toEqual({ seen: { a: 'listed', b: 'working', c: 'needs-you' }, over: [], gone: [] })
  })

  it('is over once its turn ended after it worked, or its run settled', () => {
    expect(
      commandsSettled(
        [cmd('a', 'working'), cmd('b', 'needs-you'), cmd('c', 'listed'), cmd('d')],
        [
          { id: 'a', state: 'idle' },
          { id: 'b', state: 'idle' },
          { id: 'c', state: 'idle' },
          { id: 'd', state: 'working', outcome: 'completed' },
        ],
        soon,
      ),
    ).toEqual({ seen: {}, over: ['a', 'b', 'd'], gone: [] })
  })

  it('is over when it stands idle past the grace, its work never seen', () => {
    // Its turn ran while Radar was closed, or before a reload.
    expect(
      commandsSettled(
        [cmd('a', 'listed'), cmd('b'), cmd('c', 'listed')],
        [
          { id: 'a', state: 'idle' },
          { id: 'b', state: 'idle' },
          { id: 'c', state: 'working' },
        ],
        later,
      ),
    ).toEqual({ seen: { c: 'working' }, over: ['a', 'b'], gone: [] })
  })

  it('is gone when listed once and no more; not before it was ever listed', () => {
    expect(commandsSettled([cmd('a', 'working'), cmd('b')], [], soon)).toEqual({
      seen: {},
      over: [],
      gone: ['a'],
    })
  })

  it('is gone when never listed within the grace', () => {
    expect(commandsSettled([cmd('b')], [], later).gone).toEqual(['b'])
  })

  it('is never gone before the agent listed the vault’s sessions', () => {
    expect(
      commandsSettled([cmd('a', 'working'), cmd('b')], [], { ...later, loaded: false }),
    ).toEqual({ seen: {}, over: [], gone: [] })
  })
})

describe('nextCommandCheck', () => {
  it('is the first grace still to run out', () => {
    const c = (id: string, since: string): Command => ({ id, scope: 'all', text: 'w', since })
    const now = Date.parse('2026-12-08T09:00:30Z')
    expect(
      nextCommandCheck(
        [
          c('a', '2026-12-08T09:00:00Z'),
          c('b', '2026-12-08T09:00:10Z'),
          c('x', '2026-12-08T08:00:00Z'),
        ],
        now,
      ),
    ).toBe(Date.parse('2026-12-08T09:00:00Z') + COMMAND_GRACE_MS)
    expect(nextCommandCheck([c('x', '2026-12-08T08:00:00Z')], now)).toBeNull()
  })
})

describe('commandsFrom', () => {
  it('keeps the well formed commands per vault, dropping the rest', () => {
    const ok: Command = {
      id: 's1',
      scope: 'project:Holi',
      text: 'w',
      since: '2026-12-08T09:00:00Z',
    }
    expect(
      commandsFrom({
        'o/v': [ok, { ...ok, id: 2 }, { ...ok, scope: 'nope' }, { ...ok, seen: 'gone' }],
        'o/w': 'nope',
      }),
    ).toEqual({ 'o/v': [ok] })
    expect(commandsFrom(null)).toEqual({})
  })
})
