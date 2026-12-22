import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TriggerInterest, VaultEvent } from '@holi/shared'
import type { PluginCtx } from '../../../main/plugin-api'
import type { GoogleData } from '../main/data'
import type { MailThreadSummary } from '../main/gmail'
import { startGoogleTriggers } from '../main/triggers'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => (resolve = done))
  return { promise, resolve }
}

const thread = (id: string): MailThreadSummary => ({
  id,
  messageCount: 1,
  date: '2026-11-13T12:00:00Z',
  subject: '',
  snippet: '',
  answered: false,
  from: { email: `${id}@example.test`, name: '' },
  unread: false,
  webUrl: '',
  starred: false,
  important: false,
  hasDraft: false,
  category: null,
  labels: [],
  unsubscribeUrl: null,
  hasInvite: false,
  replied: false,
  lastReplyAt: null,
  addressedAs: null,
  automated: false,
  needsReply: false,
})

function rig() {
  const controller = new AbortController()
  const listeners = new Set<(event: VaultEvent) => void>()
  const emitted: VaultEvent[] = []
  const ctx = {
    activationSignal: controller.signal,
    events: {
      on: (cb: (event: VaultEvent) => void) => {
        listeners.add(cb)
        return () => listeners.delete(cb)
      },
      emit: (event: VaultEvent) => emitted.push(event),
    },
  } as unknown as PluginCtx
  let interest: TriggerInterest = {
    task: false,
    calendar: [],
    mail: [{ account: 'account-a', query: 'in:inbox' }],
  }
  const setInterest = (next: TriggerInterest) => {
    interest = next
    for (const cb of listeners) cb({ type: 'interest', interest })
  }
  const announce = () => setInterest(interest)
  return { ctx, emitted, announce, setInterest, controller }
}

afterEach(() => vi.useRealTimers())

describe('account-scoped trigger baselines', () => {
  it('carries an unreadable thread through a partial poll without treating its recovery as new mail', async () => {
    vi.useFakeTimers()
    const r = rig()
    const existing = thread('existing')
    const arrival = thread('arrival')
    const newer = { ...existing, messageCount: 2, date: '2026-11-13T12:01:00Z' }
    const threads = vi.fn<GoogleData['threads']>()
    const data = { threads } as unknown as GoogleData
    const stop = startGoogleTriggers(r.ctx, {
      bind: async () => ({ data, isCurrent: async () => true }),
      overrides: async () => ({}),
      pollMs: 100,
    })
    const setPage = (rows: MailThreadSummary[], unreadableThreadIds?: string[]) => {
      threads.mockResolvedValue({
        threads: rows,
        nextPageToken: null,
        syncedAt: '2026-11-13T12:02:00Z',
        unreadableThreadIds,
      })
    }
    try {
      setPage([existing])
      r.announce()
      await vi.advanceTimersByTimeAsync(1)
      expect(r.emitted).toEqual([])

      setPage([arrival], [existing.id])
      await vi.advanceTimersByTimeAsync(100)
      expect(r.emitted).toEqual([expect.objectContaining({ id: arrival.id, source: 'mail' })])

      setPage([existing, arrival])
      await vi.advanceTimersByTimeAsync(100)
      expect(r.emitted).toHaveLength(1)

      setPage([newer, arrival])
      await vi.advanceTimersByTimeAsync(200)
      expect(r.emitted.slice(1)).toEqual([
        expect.objectContaining({ id: existing.id, source: 'mail', version: `2:${newer.date}` }),
      ])

      setPage([newer])
      await vi.advanceTimersByTimeAsync(100)
      setPage([newer, arrival])
      await vi.advanceTimersByTimeAsync(100)
      expect(r.emitted).toHaveLength(2)
    } finally {
      stop()
    }
  })

  it('baselines an initially unreadable thread without suppressing later arrivals', async () => {
    vi.useFakeTimers()
    const r = rig()
    const baseline = thread('baseline')
    const existing = thread('existing')
    const arrival = thread('arrival')
    const later = thread('later')
    const newer = { ...existing, messageCount: 2, date: '2026-11-13T12:01:00Z' }
    const threads = vi.fn<GoogleData['threads']>()
    const data = { threads } as unknown as GoogleData
    const stop = startGoogleTriggers(r.ctx, {
      bind: async () => ({ data, isCurrent: async () => true }),
      overrides: async () => ({}),
      pollMs: 100,
    })
    const setPage = (rows: MailThreadSummary[], unreadableThreadIds?: string[]) => {
      threads.mockResolvedValue({
        threads: rows,
        nextPageToken: null,
        syncedAt: '2026-11-13T12:02:00Z',
        unreadableThreadIds,
      })
    }
    try {
      setPage([baseline], [existing.id])
      r.announce()
      await vi.advanceTimersByTimeAsync(1)
      expect(r.emitted).toEqual([])

      setPage([baseline, arrival], [existing.id, later.id])
      await vi.advanceTimersByTimeAsync(100)
      expect(r.emitted).toEqual([expect.objectContaining({ id: arrival.id, source: 'mail' })])

      setPage([baseline, existing, arrival, later])
      await vi.advanceTimersByTimeAsync(100)
      expect(r.emitted.slice(1)).toEqual([
        expect.objectContaining({ id: later.id, source: 'mail' }),
      ])

      setPage([baseline, newer, arrival, later])
      await vi.advanceTimersByTimeAsync(200)
      expect(r.emitted.slice(2)).toEqual([
        expect.objectContaining({ id: existing.id, source: 'mail', version: `2:${newer.date}` }),
      ])
    } finally {
      stop()
    }
  })

  it("fires once per latest message for a thread that leaves a longer query's first page and returns", async () => {
    vi.useFakeTimers()
    const r = rig()
    const at = (id: string, minute: number): MailThreadSummary => ({
      ...thread(id),
      date: new Date(Date.UTC(2026, 10, 13, 12, minute)).toISOString(),
    })
    const top = at('top', 30)
    const old = at('old', 10)
    const deeper = at('deeper', 5)
    const [first, second, third, fourth, fifth] = [40, 45, 46, 52, 53].map((minute) =>
      at(`arrival-${minute}`, minute),
    )
    const answeredByOther = { ...old, messageCount: 2, date: at('old', 50).date }
    const answeredByOwner = {
      ...answeredByOther,
      messageCount: 3,
      date: at('old', 55).date,
      answered: true,
    }
    const threads = vi.fn<GoogleData['threads']>()
    const data = { threads } as unknown as GoogleData
    const stop = startGoogleTriggers(r.ctx, {
      bind: async () => ({ data, isCurrent: async () => true }),
      overrides: async () => ({}),
      pollMs: 100,
    })
    const setPage = (rows: MailThreadSummary[]) => {
      threads.mockResolvedValue({
        threads: rows,
        nextPageToken: 'more',
        syncedAt: '2026-11-13T13:00:00Z',
      })
    }
    try {
      setPage([top, old])
      r.announce()
      await vi.advanceTimersByTimeAsync(1)

      setPage([first!, top])
      await vi.advanceTimersByTimeAsync(100)
      expect(r.emitted).toEqual([expect.objectContaining({ id: first!.id, source: 'mail' })])

      setPage([top, old])
      await vi.advanceTimersByTimeAsync(100)
      setPage([old, deeper])
      await vi.advanceTimersByTimeAsync(100)
      expect(r.emitted).toHaveLength(1)

      const forOld = () =>
        r.emitted.filter((event) => event.type === 'happened' && event.id === old.id)
      setPage([third!, second!])
      await vi.advanceTimersByTimeAsync(100)
      setPage([answeredByOther, third!])
      await vi.advanceTimersByTimeAsync(100)
      expect(forOld()).toEqual([
        expect.objectContaining({ source: 'mail', version: `2:${answeredByOther.date}` }),
      ])

      setPage([fifth!, fourth!])
      await vi.advanceTimersByTimeAsync(100)
      setPage([answeredByOwner, fifth!])
      await vi.advanceTimersByTimeAsync(100)
      expect(forOld()).toHaveLength(1)
    } finally {
      await stop()
    }
  })

  it('starts a fresh baseline when a vault switches accounts, rather than treating B mail as new A mail', async () => {
    vi.useFakeTimers()
    const r = rig()
    const first = {
      threads: vi.fn(async () => ({ threads: [thread('a')] })),
    } as unknown as GoogleData
    const second = {
      threads: vi.fn(async () => ({ threads: [thread('b')] })),
    } as unknown as GoogleData
    let current: GoogleData | null = first
    const stop = startGoogleTriggers(r.ctx, {
      bind: async () =>
        current ? { data: current, isCurrent: async () => current !== null } : null,
      overrides: async () => ({}),
      pollMs: 100,
    })
    try {
      r.announce()
      await vi.advanceTimersByTimeAsync(1)
      current = second
      await vi.advanceTimersByTimeAsync(100)
      expect(r.emitted.filter((event) => event.type === 'happened')).toEqual([])
      vi.mocked(second.threads).mockResolvedValue({
        threads: [thread('b'), thread('new')],
        nextPageToken: null,
        syncedAt: '2026-11-13T12:00:00Z',
      })
      await vi.advanceTimersByTimeAsync(100)
      expect(r.emitted.filter((event) => event.type === 'happened')).toEqual([
        expect.objectContaining({ id: 'new', source: 'mail' }),
      ])
    } finally {
      stop()
    }
  })

  it('binds only the requested account and polls same-query interests independently', async () => {
    vi.useFakeTimers()
    const r = rig()
    const requested: string[] = []
    const pages = new Map<string, MailThreadSummary[]>([
      ['account-a', [thread('same')]],
      ['account-b', [thread('same')]],
    ])
    const dataFor = (account: string): GoogleData =>
      ({
        threads: vi.fn(async () => ({ threads: pages.get(account)! })),
      }) as unknown as GoogleData
    const data = new Map([
      ['account-a', dataFor('account-a')],
      ['account-b', dataFor('account-b')],
    ])
    const stop = startGoogleTriggers(r.ctx, {
      bind: async (account) => {
        requested.push(account)
        return data.has(account) ? { data: data.get(account)!, isCurrent: async () => true } : null
      },
      overrides: async () => ({}),
      pollMs: 100,
    })
    try {
      r.setInterest({
        task: false,
        calendar: [],
        mail: [
          { account: 'account-a', query: 'in:inbox' },
          { account: 'account-b', query: 'in:inbox' },
        ],
      })
      await vi.advanceTimersByTimeAsync(1)
      expect(requested).toEqual(['account-a', 'account-b'])
      pages.set('account-a', [thread('same'), thread('new-a')])
      pages.set('account-b', [thread('same'), thread('new-b')])
      await vi.advanceTimersByTimeAsync(100)
      expect(r.emitted.filter((event) => event.type === 'happened')).toEqual([
        expect.objectContaining({ account: 'account-a', id: 'new-a' }),
        expect.objectContaining({ account: 'account-b', id: 'new-b' }),
      ])
    } finally {
      await stop()
    }
  })

  it('drops a response for a removed and re-added query, letting the new watch baseline', async () => {
    vi.useFakeTimers()
    const r = rig()
    const page = (threads: MailThreadSummary[]) => ({
      threads,
      nextPageToken: null,
      syncedAt: '2026-11-13T12:00:00Z',
    })
    const pending = deferred<ReturnType<typeof page>>()
    const threads = vi
      .fn<GoogleData['threads']>()
      .mockResolvedValueOnce(page([thread('base')]))
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce(page([thread('fresh-base')]))
    const data = { threads } as unknown as GoogleData
    const stop = startGoogleTriggers(r.ctx, {
      bind: async () => ({ data, isCurrent: async () => true }),
      overrides: async () => ({}),
      pollMs: 100,
    })
    try {
      r.announce()
      await vi.advanceTimersByTimeAsync(1)
      await vi.advanceTimersByTimeAsync(100)
      r.setInterest({ task: false, calendar: [], mail: [] })
      r.setInterest({
        task: false,
        calendar: [],
        mail: [{ account: 'account-a', query: 'in:inbox' }],
      })
      await vi.advanceTimersByTimeAsync(1)
      pending.resolve(page([thread('base'), thread('stale')]))
      await vi.advanceTimersByTimeAsync(1)
      expect(r.emitted.filter((event) => event.type === 'happened')).toEqual([])
      r.setInterest({
        task: false,
        calendar: [],
        mail: [{ account: 'account-a', query: 'in:inbox' }],
      })
      threads.mockResolvedValue(page([thread('fresh-base'), thread('new')]))
      await vi.advanceTimersByTimeAsync(100)
      expect(r.emitted.filter((event) => event.type === 'happened')).toEqual([
        expect.objectContaining({ id: 'new' }),
      ])
    } finally {
      await stop()
    }
  })

  it('drops an old account response that finishes after unlinking, including its baseline', async () => {
    vi.useFakeTimers()
    const r = rig()
    const pending = deferred<{ threads: MailThreadSummary[] }>()
    const first = {
      threads: vi
        .fn()
        .mockResolvedValueOnce({ threads: [thread('a')] })
        .mockReturnValueOnce(pending.promise),
    } as unknown as GoogleData
    let current: GoogleData | null = first
    const stop = startGoogleTriggers(r.ctx, {
      bind: async () =>
        current ? { data: current, isCurrent: async () => current !== null } : null,
      overrides: async () => ({}),
      pollMs: 100,
    })
    try {
      r.announce()
      await vi.advanceTimersByTimeAsync(1)
      await vi.advanceTimersByTimeAsync(100)
      current = null
      pending.resolve({ threads: [thread('a'), thread('stale')] })
      await vi.advanceTimersByTimeAsync(1)
      expect(r.emitted.filter((event) => event.type === 'happened')).toEqual([])
    } finally {
      stop()
    }
  })
})

describe('what a mail trigger takes for new', () => {
  const at = (id: string, minute: number, messageCount = 1): MailThreadSummary => ({
    ...thread(id),
    messageCount,
    date: new Date(Date.UTC(2026, 10, 13, 12, minute)).toISOString(),
  })
  const undated = (id: string): MailThreadSummary => ({ ...thread(id), date: '' })
  const t = (minute: number) => at(`t${minute}`, minute)
  const n = (minute: number) => at(`n${minute}`, minute)
  type Look = {
    rows?: MailThreadSummary[]
    more?: boolean
    unreadable?: string[]
    fires: string[]
  }
  const more = (rows: MailThreadSummary[], fires: string[] = [], unreadable?: string[]): Look => ({
    rows,
    more: true,
    fires,
    unreadable,
  })
  const whole = (rows: MailThreadSummary[], fires: string[] = [], unreadable?: string[]): Look => ({
    rows,
    fires,
    unreadable,
  })
  const failed: Look = { fires: [] }
  const baseline = more([t(50), t(40), t(30)])
  const burst = more([n(90), n(80), n(70)], ['n90', 'n80', 'n70'])

  it.each<[string, Look[], number?]>([
    [
      'fires a thread a burst pushed under the page, and not the old page when it returns',
      [baseline, burst, more([n(80), n(70), n(60)], ['n60']), more([n(70), n(60), t(50)])],
    ],
    [
      'fires a known thread whose new mail a burst pushed under the page',
      [baseline, burst, more([n(80), n(70), at('t40', 55, 2)], ['t40'])],
    ],
    [
      'fires what a changed thread and a burst pushed under the page',
      [
        baseline,
        more([at('t40', 95, 2), n(90), n(80)], ['t40', 'n90', 'n80']),
        more([at('t40', 95, 2), n(80), n(70)], ['n70']),
        more([at('t40', 95, 2), n(70), n(60)], ['n60']),
      ],
    ],
    [
      'fires what failed looks let slip under the page',
      [baseline, failed, failed, burst, more([n(70), n(60), t(50)], ['n60'])],
    ],
    [
      'fires a thread two bursts kept under the page',
      [
        baseline,
        burst,
        more([at('m130', 130), at('m120', 120), at('m110', 110)], ['m130', 'm120', 'm110']),
        more([n(80), n(70), at('h', 60)], ['h']),
      ],
    ],
    [
      'fires a thread that shares its time with the oldest one on a later page',
      [baseline, burst, more([n(80), n(70), at('h', 70)], ['h'])],
    ],
    [
      'fires new mail that could not be read when it came and was then pushed under the page',
      [
        baseline,
        more([n(60), t(50)], ['n60'], ['u']),
        more([n(80), n(70), n(60)], ['n80', 'n70']),
        more([n(70), n(60), at('u', 55)], ['u']),
      ],
    ],
    [
      'fires a known thread whose new mail could not be read when it came',
      [
        baseline,
        more([n(60), t(50)], ['n60'], ['t40']),
        more([n(80), n(70), n(60)], ['n80', 'n70']),
        more([n(70), n(60), at('t40', 55, 2)], ['t40']),
      ],
    ],
    [
      'fires a thread first read after the page stopped ending the query',
      [
        whole([]),
        whole([at('a', 43)], ['a'], ['b']),
        more([at('d', 46), at('c', 45), at('a', 43)], ['d', 'c']),
        whole([at('d', 46), at('c', 45), at('b', 42)], ['b']),
      ],
    ],
    [
      'takes no floor from a first look that could read no thread',
      [
        more([], [], ['t50', 't40', 't30']),
        more([n(60), t(50), t(40)], ['n60']),
        more([n(60), t(50), at('x', 20)], ['x']),
      ],
    ],
    [
      'takes no floor from a first look without a readable date',
      [
        more([undated('a'), undated('b'), undated('c')]),
        more([n(60), undated('a'), at('x', 20)], ['n60', 'x']),
      ],
    ],
    [
      'takes no floor from a first look that ends the query',
      [whole([t(20), t(10)]), whole([t(20), t(10), at('old', 5)], ['old'])],
    ],
    [
      'stays quiet for threads from under the first page, after a burst too',
      [baseline, burst, more([t(40), t(30), t(20)]), more([t(30), t(20), t(10)])],
    ],
    [
      'fires a known thread on a change that leaves it under the floor',
      [baseline, more([t(50), t(40), at('t30', 30, 2)], ['t30'])],
    ],
    [
      'remembers a thread from under the first page, so a change to it fires',
      [baseline, more([t(40), t(30), t(20)]), more([t(40), t(30), at('t20', 20, 2)], ['t20'])],
    ],
    [
      'forgets that a thread was unreadable at the first look once it is off the page',
      [whole([], [], ['a']), whole([]), whole([at('a', 44, 2)], ['a'])],
    ],
    [
      'stays quiet for a thread as old as the oldest one on the first page',
      [more([t(50), t(40), at('a', 30)]), more([t(40), at('a', 30), at('b', 30)])],
    ],
    [
      'fires a thread newer than the oldest one on the first page',
      [baseline, more([t(50), t(40), at('x', 35)], ['x'])],
    ],
    [
      'fires a thread without a readable date that it has not read',
      [baseline, more([undated('n'), t(50), t(40)], ['n'])],
    ],
    [
      'takes the floor from the dated threads of the first page',
      [more([t(50), t(40), undated('u')]), more([t(50), t(40), at('x', 20)])],
    ],
    [
      'keeps the first floor when the page moves up',
      [
        baseline,
        more([n(70), n(60), t(50)], ['n70', 'n60']),
        more([n(60), t(50), t(40)]),
        more([n(60), t(50), at('x', 45)], ['x']),
      ],
    ],
    [
      'keeps the first floor when the page moves down',
      [baseline, more([t(40), t(30), t(20)]), more([t(40), t(30), at('y', 25)])],
    ],
    [
      'keeps the first floor once the page ends the query',
      [
        baseline,
        whole([t(50), t(40), at('under', 25)]),
        whole([t(50), at('under', 25), at('late', 20)]),
      ],
    ],
    [
      'keeps what it knew through a look that could read no thread',
      [baseline, more([], [], ['t50', 't40', 't30']), more([t(40), t(30), t(20)])],
    ],
    [
      'fires a thread that left the query only when it returns with new mail',
      [
        whole([t(50), t(40)]),
        whole([t(50)]),
        whole([t(50), t(40)]),
        whole([t(50)]),
        whole([at('t40', 60, 2), t(50)], ['t40']),
      ],
    ],
    [
      'forgets the thread seen longest ago beyond what it may remember',
      [
        whole([t(50), t(40), t(30)]),
        whole([n(90), n(80), n(70)], ['n90', 'n80', 'n70']),
        whole([n(90), t(40), t(30)], ['t40']),
      ],
      4,
    ],
    [
      'counts a thread as seen each time it is on the page',
      [
        whole([t(50), t(40), t(30)]),
        whole([n(70), n(60), t(50)], ['n70', 'n60']),
        whole([n(70), n(60), t(50)]),
      ],
      4,
    ],
  ])('%s', async (_name, looks, remembered) => {
    vi.useFakeTimers()
    const r = rig()
    const threads = vi.fn<GoogleData['threads']>()
    const data = { threads } as unknown as GoogleData
    const stop = startGoogleTriggers(r.ctx, {
      bind: async () => ({ data, isCurrent: async () => true }),
      overrides: async () => ({}),
      pollMs: 100,
      remembered,
      log: () => {},
    })
    try {
      const fired: string[][] = []
      for (const [index, look] of looks.entries()) {
        if (look.rows === undefined) threads.mockRejectedValue(new Error('offline'))
        else
          threads.mockResolvedValue({
            threads: look.rows,
            nextPageToken: look.more ? 'more' : null,
            syncedAt: '2026-11-13T13:00:00Z',
            ...(look.unreadable ? { unreadableThreadIds: look.unreadable } : {}),
          })
        const from = r.emitted.length
        if (index === 0) r.announce()
        await vi.advanceTimersByTimeAsync(index === 0 ? 1 : 100)
        fired.push(
          r.emitted.slice(from).map((event) => (event.type === 'happened' ? event.id : '')),
        )
      }
      expect(fired).toEqual(looks.map((look) => look.fires))
    } finally {
      await stop()
    }
  })
})

describe('watch leases and independent account progress', () => {
  const interest = (accounts: string[], calendar: string[] = []): TriggerInterest => ({
    task: false,
    calendar,
    mail: accounts.map((account) => ({ account, query: 'in:inbox' })),
  })
  const page = (rows: MailThreadSummary[]) => ({
    threads: rows,
    nextPageToken: null,
    syncedAt: '2026-11-13T12:00:00Z',
  })

  it('lets B keep receiving mail while A waits, without redirecting a missing A to B', async () => {
    vi.useFakeTimers()
    const r = rig()
    const waiting = deferred<ReturnType<typeof page>>()
    let rows = [thread('base')]
    let aPresent = true
    const a = { threads: () => waiting.promise } as unknown as GoogleData
    const b = { threads: async () => page(rows) } as unknown as GoogleData
    const stop = startGoogleTriggers(r.ctx, {
      bind: async (account) =>
        account === 'a'
          ? aPresent
            ? { data: a, isCurrent: async () => aPresent }
            : null
          : account === 'b'
            ? { data: b, isCurrent: async () => true }
            : null,
      overrides: async () => ({}),
      pollMs: 100,
    })
    try {
      r.setInterest(interest(['a', 'b']))
      await vi.advanceTimersByTimeAsync(1)
      rows = [thread('base'), thread('new')]
      await vi.advanceTimersByTimeAsync(100)
      expect(r.emitted).toEqual([
        expect.objectContaining({ source: 'mail', account: 'b', id: 'new' }),
      ])
      aPresent = false
      waiting.resolve(page([thread('old-a')]))
      await vi.advanceTimersByTimeAsync(1)
      rows = [...rows, thread('later')]
      await vi.advanceTimersByTimeAsync(100)
      expect(r.emitted).toEqual([
        expect.objectContaining({ account: 'b', id: 'new' }),
        expect.objectContaining({ account: 'b', id: 'later' }),
      ])
    } finally {
      waiting.resolve(page([]))
      await stop()
    }
  })

  it('retains the original query baseline when a sibling watch is added and removed', async () => {
    vi.useFakeTimers()
    const r = rig()
    let rows = [thread('base')]
    const data = { threads: async () => page(rows) } as unknown as GoogleData
    const stop = startGoogleTriggers(r.ctx, {
      bind: async () => ({ data, isCurrent: async () => true }),
      overrides: async () => ({}),
      pollMs: 100,
    })
    try {
      r.setInterest(interest(['a']))
      await vi.advanceTimersByTimeAsync(1)
      rows = [thread('base'), thread('new')]
      r.setInterest({
        ...interest(['a']),
        mail: [...interest(['a']).mail, { account: 'a', query: 'other' }],
      })
      await vi.advanceTimersByTimeAsync(1)
      expect(r.emitted).toEqual([
        expect.objectContaining({ account: 'a', query: 'in:inbox', id: 'new' }),
      ])
      r.setInterest(interest(['a']))
      rows = [...rows, thread('later')]
      await vi.advanceTimersByTimeAsync(100)
      expect(r.emitted.slice(1)).toEqual([
        expect.objectContaining({ account: 'a', query: 'in:inbox', id: 'later' }),
      ])
    } finally {
      await stop()
    }
  })

  it('withdraws a calendar lease while mail stays active and rejects its delayed agenda', async () => {
    vi.useFakeTimers()
    const r = rig()
    const waiting = deferred<never[]>()
    const fetchAgenda = vi
      .fn<GoogleData['fetchAgenda']>()
      .mockResolvedValueOnce([])
      .mockReturnValueOnce(waiting.promise)
    const data = { fetchAgenda, threads: async () => page([]) } as unknown as GoogleData
    const stop = startGoogleTriggers(r.ctx, {
      bind: async () => ({ data, isCurrent: async () => true }),
      overrides: async () => ({}),
      pollMs: 100,
    })
    try {
      r.setInterest(interest(['a'], ['a']))
      await vi.advanceTimersByTimeAsync(1)
      expect(r.emitted).toEqual([
        { type: 'upcoming', source: 'calendar', account: 'a', moments: [] },
      ])
      await vi.advanceTimersByTimeAsync(100)
      r.setInterest(interest(['a']))
      expect(r.emitted.at(-1)).toEqual({
        type: 'upcoming',
        source: 'calendar',
        account: 'a',
        moments: null,
      })
      waiting.resolve([])
      await vi.advanceTimersByTimeAsync(1)
      expect(r.emitted).toHaveLength(2)
    } finally {
      waiting.resolve([])
      await stop()
    }
  })

  it('revokes on abort immediately and joins all outstanding work on repeated disposal', async () => {
    vi.useFakeTimers()
    const r = rig()
    const waiting = deferred<ReturnType<typeof page>>()
    const data = { threads: () => waiting.promise } as unknown as GoogleData
    const stop = startGoogleTriggers(r.ctx, {
      bind: async () => ({ data, isCurrent: async () => true }),
      overrides: async () => ({}),
      pollMs: 100,
    })
    r.setInterest(interest(['a']))
    await vi.advanceTimersByTimeAsync(1)
    r.controller.abort()
    let drained = false
    const first = Promise.resolve(stop()).then(() => {
      drained = true
    })
    const second = Promise.resolve(stop())
    await vi.advanceTimersByTimeAsync(100)
    expect(drained).toBe(false)
    waiting.resolve(page([thread('late')]))
    await Promise.all([first, second])
    expect(drained).toBe(true)
    expect(r.emitted).toEqual([])
  })
})
