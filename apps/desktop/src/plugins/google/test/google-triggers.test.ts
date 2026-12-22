import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TriggerInterest, VaultEvent } from '@holi/shared'
import type { PluginCtx } from '../../../main/plugin-api'
import { GoogleApi } from '../main/api'
import { openGoogleCache } from '../main/cache'
import { createGoogleData } from '../main/data'
import { startGoogleTriggers } from '../main/triggers'

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => (resolve = done))
  return { promise, resolve }
}

const epoch = Date.UTC(2026, 10, 13, 12)
const sender = 'sender@example.test'
const inbox = 'in:inbox'
const profile = '/profile'
const history = '/history'
const threads = '/threads'
const calendarEvents = '/calendar/v3/calendars/primary/events'

type Message = {
  id: string
  threadId: string
  internalDate: string
  labelIds: string[]
  payload: { headers: { name: string; value: string }[] }
}

type TimedEvent = {
  id: string
  summary: string
  start: { dateTime: string }
  end: { dateTime: string }
}

type HistoryChange = {
  id: string
  messagesAdded?: { message: Pick<Message, 'id' | 'threadId'> }[]
  labelsAdded?: { message: Pick<Message, 'id' | 'threadId'>; labelIds: string[] }[]
  labelsRemoved?: { message: Pick<Message, 'id' | 'threadId'>; labelIds: string[] }[]
}

function mailbox(account: string, pageSize = Infinity) {
  const emailAddress = `${account}@example.test`
  const messages = new Map<string, Message>()
  const changes: HistoryChange[] = []
  let head = 100
  const faults = new Map<string, number>()
  const nextPauses = new Map<
    string,
    { started: boolean; release: () => void; wait: Promise<void> }
  >()
  const releases = new Set<() => void>()
  const reads: string[] = []
  let events: TimedEvent[] = []

  function add(id: string, { threadId = id, minute = 0, labels = ['INBOX'], from = sender } = {}) {
    messages.set(id, {
      id,
      threadId,
      internalDate: String(epoch + minute * 60_000),
      labelIds: labels,
      payload: { headers: [{ name: 'From', value: `Sender <${from}>` }] },
    })
    changes.push({ id: String(++head), messagesAdded: [{ message: { id, threadId } }] })
  }

  function label(id: string, ...labelIds: string[]) {
    const message = messages.get(id)!
    const added = labelIds.filter((label) => !message.labelIds.includes(label))
    const removed = message.labelIds.filter((label) => !labelIds.includes(label))
    const ref = { id, threadId: message.threadId }
    message.labelIds = labelIds
    changes.push({
      id: String(++head),
      ...(added.length ? { labelsAdded: [{ message: ref, labelIds: added }] } : {}),
      ...(removed.length ? { labelsRemoved: [{ message: ref, labelIds: removed }] } : {}),
    })
  }

  function pause(path: string) {
    const gate = deferred()
    const paused = { started: false, release: gate.resolve, wait: gate.promise }
    nextPauses.set(path, paused)
    releases.add(gate.resolve)
    return paused
  }

  function failure(status: number) {
    return Response.json({ error: { code: status, message: 'Fixture read failed' } }, { status })
  }

  function reply(path: string, params: URLSearchParams): Response {
    const fault = faults.get(path)
    if (fault) return failure(fault)
    const limit = Math.min(Number(params.get('maxResults') ?? 100), pageSize)
    const offset = Number(params.get('pageToken') ?? 0)
    if (path === profile) {
      return Response.json({
        emailAddress,
        historyId: String(head),
        messagesTotal: messages.size,
        threadsTotal: new Set([...messages.values()].map(({ threadId }) => threadId)).size,
      })
    }
    if (path === history) {
      const start = Number(params.get('startHistoryId'))
      if (start < 100 || start > head) return failure(404)
      const types = params.getAll('historyTypes')
      const after = changes.filter(
        (change) =>
          Number(change.id) > start &&
          (!types.length ||
            (types.includes('messageAdded') && change.messagesAdded) ||
            (types.includes('labelAdded') && change.labelsAdded) ||
            (types.includes('labelRemoved') && change.labelsRemoved)),
      )
      return Response.json({
        history: after.slice(offset, offset + limit),
        historyId: String(head),
        ...(offset + limit < after.length ? { nextPageToken: String(offset + limit) } : {}),
      })
    }
    if (path.startsWith('/messages/')) {
      const message = messages.get(decodeURIComponent(path.slice('/messages/'.length)))
      if (!message) return failure(404)
      return Response.json(message)
    }
    if (path === threads) {
      const query = params.get('q')
      if (query !== inbox && query !== 'is:unread') throw new Error(`Unsupported query: ${query}`)
      const matching = [...messages.values()]
        .filter(
          ({ labelIds }) =>
            !labelIds.includes('SPAM') &&
            !labelIds.includes('TRASH') &&
            labelIds.includes(query === inbox ? 'INBOX' : 'UNREAD'),
        )
        .sort((a, b) => Number(b.internalDate) - Number(a.internalDate))
      const ids = [...new Set(matching.map(({ threadId }) => threadId))]
      return Response.json({
        threads: ids.slice(offset, offset + limit).map((id) => ({ id })),
        resultSizeEstimate: ids.length,
        ...(offset + limit < ids.length ? { nextPageToken: String(offset + limit) } : {}),
      })
    }
    if (path === '/calendar/v3/users/me/calendarList') {
      return Response.json({
        items: [{ id: 'primary', summary: 'Personal', primary: true, accessRole: 'owner' }],
      })
    }
    if (path === '/calendar/v3/colors') return Response.json({ calendar: {}, event: {} })
    if (path === calendarEvents) {
      return Response.json({
        items: events.filter(
          ({ start, end }) =>
            start.dateTime < params.get('timeMax')! && end.dateTime > params.get('timeMin')!,
        ),
      })
    }
    throw new Error(`Unexpected Google request: ${path}`)
  }

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input))
    const gmailBase = '/gmail/v1/users/me/'
    const path =
      url.origin === 'https://gmail.googleapis.com' && url.pathname.startsWith(gmailBase)
        ? url.pathname.slice(gmailBase.length - 1)
        : url.origin === 'https://www.googleapis.com' && url.pathname.startsWith('/calendar/v3/')
          ? url.pathname
          : null
    if (!path || (init?.method !== undefined && init.method !== 'GET')) {
      throw new Error(`Unexpected Google request: ${url}`)
    }
    reads.push(path)
    const response = reply(path, url.searchParams)
    const paused = nextPauses.get(path)
    if (paused) {
      nextPauses.delete(path)
      paused.started = true
      await paused.wait
      releases.delete(paused.release)
    }
    return response
  }
  return {
    fetch,
    add,
    label,
    pause,
    reads,
    emailAddress,
    fail: (path: string, status: number) => faults.set(path, status),
    recover: (path: string) => faults.delete(path),
    setEvents: (value: TimedEvent[]) => (events = value),
    release: () => releases.forEach((release) => release()),
  }
}

type Mailbox = ReturnType<typeof mailbox>
const cleanup: (() => Promise<void>)[] = []

afterEach(async () => {
  try {
    await Promise.all(cleanup.splice(0).map((dispose) => dispose()))
  } finally {
    vi.useRealTimers()
  }
})

function rig() {
  vi.useFakeTimers({ now: epoch })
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
  const bindings = new Map<string, { api: GoogleApi; data: ReturnType<typeof createGoogleData> }>()
  const mailboxes: Mailbox[] = []
  const caches: ReturnType<typeof openGoogleCache>[] = []
  const link = (account: string, box: Mailbox) => {
    const api = new GoogleApi({ accessToken: async () => 'offline-test-token', fetch: box.fetch })
    const cache = openGoogleCache(':memory:')
    caches.push(cache)
    bindings.set(account, { api, data: createGoogleData({ api: () => api, cache }) })
  }
  const stop = startGoogleTriggers(ctx, {
    bind: async (account) => {
      const binding = bindings.get(account)
      return binding
        ? { ...binding, isCurrent: async () => bindings.get(account) === binding }
        : null
    },
    overrides: async () => ({}),
    pollMs: 100,
    log: () => {},
  })
  cleanup.push(async () => {
    const stopped = stop()
    mailboxes.forEach((box) => box.release())
    await stopped
    caches.forEach((cache) => cache.close())
  })

  function watch(accounts: string[], calendar: string[] = [], extra: TriggerInterest['mail'] = []) {
    const mail = [...accounts.map((account) => ({ account, query: inbox })), ...extra]
    for (const listener of listeners)
      listener({ type: 'interest', interest: { task: false, calendar, mail } })
  }

  return {
    connect(account = 'a', pageSize?: number) {
      const box = mailbox(account, pageSize)
      mailboxes.push(box)
      link(account, box)
      return box
    },
    link,
    unlink: (account: string) => bindings.delete(account),
    watch,
    flush: () => vi.advanceTimersByTimeAsync(0),
    poll: (cycles = 1) => vi.advanceTimersByTimeAsync(cycles * 100),
    emitted,
    arrivals: () => emitted.filter((event) => event.type === 'happened'),
    controller,
    stop,
  }
}

function arrival(id: string, version = id, account = 'a', query = inbox) {
  return {
    type: 'happened',
    source: 'mail',
    account,
    kind: 'new',
    id,
    version,
    query,
    from: sender,
  }
}

describe('mail arrivals from Gmail history', () => {
  it('baselines existing unreadable mail and fires on a later addition to that thread when readable', async () => {
    const r = rig()
    const box = r.connect()
    box.add('initial', { threadId: 'existing' })
    box.fail('/messages/initial', 404)
    r.watch(['a'])
    await r.flush()
    expect(r.arrivals()).toEqual([])

    box.add('arrival')
    box.add('reply', { threadId: 'existing' })
    box.fail('/messages/reply', 404)
    await r.poll()
    expect(r.arrivals()).toEqual([arrival('arrival')])

    box.recover('/messages/initial')
    box.recover('/messages/reply')
    await r.poll(2)
    expect(r.arrivals()).toEqual([arrival('arrival'), arrival('existing', 'reply')])
  })

  it('retries profile failure without catching up on mail before the first successful baseline', async () => {
    const r = rig()
    const box = r.connect()
    box.add('before-watch')
    box.fail(profile, 503)
    r.watch(['a'])
    await r.flush()
    box.add('before-baseline')
    await r.poll()
    expect(r.arrivals()).toEqual([])

    box.recover(profile)
    await r.poll()
    expect(r.arrivals()).toEqual([])
    box.add('after-baseline')
    await r.poll(2)
    expect(r.arrivals()).toEqual([arrival('after-baseline')])
  })

  it('recovers history and query failures without dropping arrivals or replaying confirmed ones', async () => {
    const r = rig()
    const box = r.connect()
    r.watch(['a'])
    await r.flush()
    box.fail(history, 503)
    box.add('first-inbound')
    box.add('second-inbound')
    await r.poll(2)
    expect(r.arrivals()).toEqual([])

    box.recover(history)
    const pending = box.pause('/messages/second-inbound')
    await r.poll()
    expect(pending.started).toBe(true)
    expect(r.arrivals()).toEqual([arrival('first-inbound')])
    box.fail(threads, 503)
    pending.release()
    await r.flush()
    expect(r.arrivals()).toEqual([arrival('first-inbound')])

    box.recover(threads)
    await r.poll(2)
    expect(r.arrivals()).toEqual([arrival('first-inbound'), arrival('second-inbound')])
  })

  it('keeps quiet when an unchanged thread returns to the first page, then emits its new message once', async () => {
    const r = rig()
    const box = r.connect('a', 2)
    box.add('old', { minute: 10 })
    box.add('top', { minute: 20 })
    r.watch(['a'])
    await r.flush()

    box.add('arrival', { minute: 30 })
    await r.poll()
    expect(r.arrivals()).toEqual([arrival('arrival')])
    box.label('arrival', 'UNREAD')
    await r.poll()
    expect(r.arrivals()).toEqual([arrival('arrival')])

    box.add('reply', { threadId: 'old', minute: 5 })
    await r.poll(2)
    expect(r.arrivals()).toEqual([arrival('arrival'), arrival('old', 'reply')])
    box.add('sent-reply', { threadId: 'old', labels: ['SENT'], from: box.emailAddress })
    await r.poll()
    expect(r.arrivals()).toEqual([arrival('arrival'), arrival('old', 'reply')])
  })

  it('finds additions deeper than the first query page, even after a burst', async () => {
    const r = rig()
    const box = r.connect('a', 2)
    box.add('old-high', { minute: 55 })
    box.add('old-low', { minute: 45 })
    r.watch(['a'])
    await r.flush()

    box.add('buried', { minute: 5 })
    box.add('latest', { minute: 60 })
    box.add('new-reply', { threadId: 'old-low', minute: 50 })
    await r.poll(2)
    expect(r.arrivals()).toEqual([
      arrival('buried'),
      arrival('latest'),
      arrival('old-low', 'new-reply'),
    ])
  })

  it.each([
    ['older than', 5],
    ['equal to', 10],
    ['newer than', 15],
  ] as const)('uses message-added evidence, not a date %s existing mail', async (_age, minute) => {
    const r = rig()
    const box = r.connect('a', 1)
    box.add('baseline', { minute: 10 })
    box.add('old-outside-query', { minute, labels: [] })
    r.watch(['a'])
    await r.flush()

    box.label('old-outside-query', 'INBOX')
    await r.poll()
    expect(r.arrivals()).toEqual([])

    box.add('new-inbound', { minute })
    await r.poll(2)
    expect(r.arrivals()).toEqual([arrival('new-inbound')])
  })

  it('does not deliver an addition outside the query or replay it on label-only reentry', async () => {
    const r = rig()
    const box = r.connect()
    r.watch(['a'])
    await r.flush()

    box.add('outside-inbox', { labels: ['UNREAD'] })
    await r.poll()
    box.label('outside-inbox', 'UNREAD', 'INBOX')
    await r.poll()
    expect(r.arrivals()).toEqual([])

    box.add('matching-reply', { threadId: 'outside-inbox' })
    await r.poll(2)
    expect(r.arrivals()).toEqual([arrival('outside-inbox', 'matching-reply')])
  })
})

describe('watch ownership and lifecycle', () => {
  it('starts fresh baselines when the vault switches accounts and back', async () => {
    const r = rig()
    const a = r.connect('a')
    const b = r.connect('b')
    a.add('old-a')
    r.watch(['a'])
    await r.flush()
    a.add('live-a')
    b.add('while-not-watching-b')
    await r.poll()
    expect(r.arrivals()).toEqual([arrival('live-a')])

    r.watch(['b'])
    await r.flush()
    a.add('while-not-watching-a')
    b.add('live-b')
    await r.poll()
    expect(r.arrivals()).toEqual([arrival('live-a'), arrival('live-b', 'live-b', 'b')])

    r.watch(['a'])
    await r.flush()
    expect(r.arrivals()).toHaveLength(2)
    a.add('after-return')
    await r.poll()
    expect(r.arrivals().slice(2)).toEqual([arrival('after-return')])
  })

  it('keeps same-query watches isolated even when Gmail message and thread IDs coincide', async () => {
    const r = rig()
    const a = r.connect('a')
    const b = r.connect('b')
    a.add('before-a')
    b.add('before-b')
    r.watch(['a', 'b'])
    await r.flush()

    a.add('same-id')
    await r.poll()
    expect(r.arrivals()).toEqual([arrival('same-id')])
    b.add('same-id')
    await r.poll()
    expect(r.arrivals()).toEqual([arrival('same-id'), arrival('same-id', 'same-id', 'b')])
  })

  it('drops a delayed response for a removed and re-added watch and baselines the replacement', async () => {
    const r = rig()
    const box = r.connect()
    r.watch(['a'])
    await r.flush()

    box.add('stale')
    const pending = box.pause(history)
    await r.poll()
    expect(pending.started).toBe(true)
    r.watch([])
    box.add('between-watches')
    r.watch(['a'])
    await r.flush()
    box.add('new-watch-arrival')
    await r.poll()
    expect(r.arrivals()).toEqual([arrival('new-watch-arrival')])

    pending.release()
    await r.poll(2)
    expect(r.arrivals()).toEqual([arrival('new-watch-arrival')])
  })

  it('retires a delayed profile baseline when its account is unlinked', async () => {
    const r = rig()
    const box = r.connect()
    const pending = box.pause(profile)
    r.watch(['a'])
    await r.flush()
    expect(pending.started).toBe(true)
    r.unlink('a')
    box.add('while-unlinked')
    const reads = box.reads.length
    pending.release()
    await r.flush()
    expect(box.reads).toHaveLength(reads)

    r.link('a', box)
    await r.poll()
    expect(r.arrivals()).toEqual([])

    box.add('after-relink')
    await r.poll(2)
    expect(r.arrivals()).toEqual([arrival('after-relink')])
  })

  it('rejects additions from a request made before unlinking, even after relinking', async () => {
    const r = rig()
    const box = r.connect()
    r.watch(['a'])
    await r.flush()

    box.add('before-unlink')
    const pending = box.pause(history)
    await r.poll()
    expect(pending.started).toBe(true)
    r.unlink('a')
    box.add('while-unlinked')
    r.link('a', box)
    pending.release()
    await r.poll()
    expect(r.arrivals()).toEqual([])

    box.add('after-relink')
    await r.poll(2)
    expect(r.arrivals()).toEqual([arrival('after-relink')])
  })

  it('lets B receive mail while A is blocked and never falls back to B for missing A', async () => {
    const r = rig()
    const a = r.connect('a')
    const b = r.connect('b')
    const pending = a.pause(profile)
    r.watch(['a', 'b'])
    await r.flush()
    expect(pending.started).toBe(true)

    b.add('while-a-blocked')
    await r.poll()
    expect(r.arrivals()).toEqual([arrival('while-a-blocked', 'while-a-blocked', 'b')])
    r.unlink('a')
    pending.release()
    await r.flush()
    b.add('after-unlink')
    await r.poll()
    expect(r.arrivals().slice(1)).toEqual([arrival('after-unlink', 'after-unlink', 'b')])

    r.watch(['a'])
    const reads = b.reads.length
    b.add('only-in-b')
    await r.poll(2)
    expect(b.reads).toHaveLength(reads)
    expect(r.arrivals()).toHaveLength(2)
  })

  it('retains the original baseline when a sibling query is added and removed', async () => {
    const r = rig()
    const box = r.connect()
    r.watch(['a'])
    await r.flush()
    box.add('before-sibling', { labels: ['INBOX', 'UNREAD'] })
    r.watch(['a'], [], [{ account: 'a', query: 'is:unread' }])
    await r.poll()
    expect(r.arrivals()).toEqual([arrival('before-sibling')])

    box.add('while-sibling-active', { labels: ['UNREAD'] })
    await r.poll()
    expect(r.arrivals()).toEqual([
      arrival('before-sibling'),
      arrival('while-sibling-active', 'while-sibling-active', 'a', 'is:unread'),
    ])
    r.watch(['a'])
    box.add('after-sibling', { labels: ['INBOX', 'UNREAD'] })
    await r.poll(2)
    expect(r.arrivals().slice(2)).toEqual([arrival('after-sibling')])
  })

  it.each([200, 503])(
    'withdraws calendar moments during mail and discards a late Calendar HTTP %i',
    async (status) => {
      const r = rig()
      const box = r.connect()
      const at = new Date(epoch + 60 * 60_000).toISOString()
      box.setEvents([
        {
          id: 'meeting',
          summary: 'Meeting',
          start: { dateTime: at },
          end: { dateTime: new Date(epoch + 2 * 60 * 60_000).toISOString() },
        },
      ])
      r.watch(['a'], ['a'])
      await r.flush()
      expect(r.emitted).toEqual([
        {
          type: 'upcoming',
          source: 'calendar',
          account: 'a',
          moments: [{ id: 'meeting', kind: 'starts', at, account: 'a' }],
        },
      ])

      if (status !== 200) box.fail(calendarEvents, status)
      const pending = box.pause(calendarEvents)
      await r.poll()
      expect(pending.started).toBe(true)
      r.watch(['a'])
      expect(r.emitted.at(-1)).toEqual({
        type: 'upcoming',
        source: 'calendar',
        account: 'a',
        moments: null,
      })
      box.add('while-calendar-waits')
      await r.poll()
      expect(r.emitted.slice(2)).toEqual([arrival('while-calendar-waits')])

      pending.release()
      await r.poll()
      expect(r.emitted).toHaveLength(3)
    },
  )

  it('revokes on abort and drains all outstanding requests on repeated stops', async () => {
    const r = rig()
    const a = r.connect('a')
    const b = r.connect('b')
    r.watch(['a', 'b'])
    await r.flush()
    a.add('late-a')
    b.add('late-b')
    const pendingA = a.pause(history)
    const pendingB = b.pause('/messages/late-b')
    await r.poll()
    expect([pendingA.started, pendingB.started]).toEqual([true, true])
    r.controller.abort()

    const drained: string[] = []
    const first = Promise.resolve(r.stop()).then(() => drained.push('first'))
    const second = Promise.resolve(r.stop()).then(() => drained.push('second'))
    await r.poll()
    expect(drained).toEqual([])
    pendingA.release()
    await r.poll()
    expect(drained).toEqual([])
    expect(r.emitted).toEqual([])

    pendingB.release()
    await Promise.all([first, second])
    expect(drained).toEqual(expect.arrayContaining(['first', 'second']))
    expect(r.emitted).toEqual([])
  })
})
