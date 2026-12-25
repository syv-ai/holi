import { describe, expect, it, vi } from 'vitest'
import { GoogleApi } from '../main/api'
import { createMailAttention, type MailAttentionSession } from '../main/mail-attention'
import type { MailAttentionSnapshot } from '../shared/types'
import type { Notice } from '../../../main/plugin-api'
import { emptyVaultSnapshot } from '@holi/shared'
import { createCapabilityRegistry } from '../../../main/capabilities/registry'
import { noCoreServices } from '../../../main/capabilities/services'
import { googleCapabilities, GOOGLE_NAMESPACES } from '../main/capabilities'
import type { GoogleAccountsManager } from '../main/accounts'
import type { GoogleData } from '../main/data'
import { setThreadRead } from '../main/gmail'

interface Session extends MailAttentionSession {
  id: string
}

interface HistoryPage {
  status?: number
  historyId?: string
  history?: unknown[]
  nextPageToken?: string
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function gmail() {
  let unread = 0
  let historyId = '10'
  let countStatus = 200
  let writeStatus = 200
  let historyPages: Record<string, HistoryPage> = { '': { historyId } }
  let messages: Record<string, string[]> = {}
  let headers: Record<string, { From?: string; Subject?: string }> = {}
  const messageStatuses = new Map<string, number>()
  const messageGates = new Map<string, ReturnType<typeof deferred<void>>>()
  const messageStarted = new Map<string, ReturnType<typeof deferred<void>>>()
  let historyGate: ReturnType<typeof deferred<void>> | null = null
  let historyStarted: ReturnType<typeof deferred<void>> | null = null
  const seen: string[] = []

  const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    seen.push(url)
    const parsed = new URL(url)
    const path = parsed.pathname
    const ok = (body: unknown, status = 200) => ({
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
      text: async () => JSON.stringify(body),
    })
    if (path.endsWith('/threads/thread/modify') && init?.method === 'POST') {
      if (writeStatus !== 200) return ok({}, writeStatus)
      const body = JSON.parse(String(init.body)) as {
        removeLabelIds?: string[]
        addLabelIds?: string[]
      }
      unread = body.removeLabelIds?.includes('UNREAD') ? 0 : 1
      return ok({ id: 'thread', messages: [] })
    }
    if (path.endsWith('/labels/INBOX')) {
      return countStatus === 200
        ? ok({ threadsUnread: unread, threadsTotal: unread + 20 })
        : ok({}, countStatus)
    }
    if (path.endsWith('/profile')) {
      historyStarted?.resolve()
      await historyGate?.promise
      return ok({ historyId })
    }
    if (path.endsWith('/history')) {
      historyStarted?.resolve()
      await historyGate?.promise
      const token = parsed.searchParams.get('pageToken') ?? ''
      const page = historyPages[token] ?? { historyId }
      return ok(page, page.status ?? 200)
    }
    const id = path.split('/').pop()!
    messageStarted.get(id)?.resolve()
    await messageGates.get(id)?.promise
    const requested = parsed.searchParams.getAll('metadataHeaders')
    const selected = Object.fromEntries(
      requested.flatMap((name) =>
        headers[id]?.[name as 'From' | 'Subject'] === undefined
          ? []
          : [[name, headers[id]![name as 'From' | 'Subject']!]],
      ),
    )
    return ok(
      {
        id,
        labelIds: messages[id] ?? [],
        payload: { headers: Object.entries(selected).map(([name, value]) => ({ name, value })) },
      },
      messageStatuses.get(id) ?? 200,
    )
  }) as unknown as typeof globalThis.fetch

  return {
    api: new GoogleApi({ accessToken: async () => 'token', fetch }),
    seen,
    setUnread(value: number) {
      unread = value
    },
    setWriteStatus(status: number) {
      writeStatus = status
    },
    setCountStatus(status: number) {
      countStatus = status
    },
    setHistory(next: { profile?: string; pages: Record<string, HistoryPage> }) {
      historyPages = next.pages
      if (next.profile !== undefined) historyId = next.profile
    },
    setMessages(next: Record<string, string[]>) {
      messages = next
    },
    setHeaders(next: Record<string, { From?: string; Subject?: string }>) {
      headers = next
    },
    setMessageStatus(id: string, status: number) {
      messageStatuses.set(id, status)
    },
    holdMessage(id: string) {
      const gate = deferred<void>()
      const started = deferred<void>()
      messageGates.set(id, gate)
      messageStarted.set(id, started)
      return {
        started: started.promise,
        release: () => {
          gate.resolve()
          messageGates.delete(id)
          messageStarted.delete(id)
        },
      }
    },
    holdHistory() {
      historyGate = deferred<void>()
      historyStarted = deferred<void>()
      return {
        started: historyStarted.promise,
        release: () => {
          historyGate?.resolve()
          historyGate = null
          historyStarted = null
        },
      }
    },
  }
}

function rig() {
  const sessions = new Map<string, Session | null>()
  const servers = new Map<Session, ReturnType<typeof gmail>>()
  const notices = new Map<string, Notice[]>()
  const snapshots = new Map<string, MailAttentionSnapshot[]>()
  const preferences = new Map<string, { enabled: boolean; anonymize: boolean }>()
  const notifyAccepted = new Map<string, boolean>()
  const attention = createMailAttention<Session>({
    grantFor: (session) => session,
    sessionFor: async (remote) => sessions.get(remote) ?? null,
    apiFor: (session) => servers.get(session)!.api,
    bindingFor: async (remote, session) =>
      sessions.get(remote) === session
        ? { revision: session.id, isCurrent: () => sessions.get(remote) === session }
        : null,
    schedule: () => () => {},
    now: () => new Date('2026-11-25T08:00:00.000Z'),
    log: () => {},
  })
  const connect = (remote: string, session: Session, server: ReturnType<typeof gmail>) => {
    sessions.set(remote, session)
    servers.set(session, server)
  }
  const subscribe = async (remote: string) => {
    notices.set(remote, [])
    snapshots.set(remote, [])
    preferences.set(remote, { enabled: false, anonymize: false })
    return attention.subscribe({
      remote,
      notifications: async () => preferences.get(remote) ?? { enabled: false, anonymize: false },
      changed: (snapshot) => snapshots.get(remote)!.push(snapshot),
      notify: (notice) => {
        notices.get(remote)!.push(notice)
        return notifyAccepted.get(remote) ?? true
      },
    })
  }
  return {
    attention,
    sessions,
    notices,
    snapshots,
    preferences,
    notifyAccepted,
    connect,
    subscribe,
  }
}

describe('mail attention', () => {
  it('updates the shared sidebar count after read and unread writes without a timer poll', async () => {
    const r = rig()
    const server = gmail()
    const session = { id: 'one', accountSub: 'sub-one' }
    server.setUnread(1)
    r.connect('vault/a', session, server)
    r.connect('vault/b', session, server)
    const lease = await r.subscribe('vault/a')
    const shared = await r.subscribe('vault/b')
    const registry = createCapabilityRegistry()
    const data = {
      setRead: (id: string, read: boolean) => setThreadRead(server.api, id, read),
    } as GoogleData
    registry.register(
      GOOGLE_NAMESPACES,
      googleCapabilities({
        sendQuestion: async () => {},
        accounts: { sessionFor: async () => session } as unknown as GoogleAccountsManager,
        dataFor: async () => data,
        dataForSession: () => data,
        mailAttention: lease,
        settings: {
          read: async () => ({ calendars: {}, imageSenders: [], imagesFromAllSenders: false }),
          write: async () => {},
        },
      }),
    )
    const mark = (unread: boolean) =>
      registry.run(
        'google.mark-read',
        'ui',
        {
          remote: 'vault/a',
          root: 'vault/a',
          bundle: null,
          snapshot: async () => emptyVaultSnapshot(),
          claims: async () => [],
          core: noCoreServices(),
        },
        { id: 'thread', unread, expectedAccountSub: session.accountSub },
      )
    try {
      await r.attention.refresh()
      expect(lease.snapshot().unreadThreads).toBe(1)
      await mark(false)
      await vi.waitFor(() => expect(lease.snapshot().unreadThreads).toBe(0))
      expect(shared.snapshot().unreadThreads).toBe(0)
      await mark(true)
      await vi.waitFor(() => expect(lease.snapshot().unreadThreads).toBe(1))
      server.setWriteStatus(403)
      await expect(mark(false)).rejects.toThrow()
      expect(lease.snapshot().unreadThreads).toBe(1)
    } finally {
      await lease.stop()
      await shared.stop()
    }
  })

  it('refreshes after an older in-flight count instead of leaving its stale result', async () => {
    const r = rig()
    const server = gmail()
    const session = { id: 'one', accountSub: 'sub-one' }
    server.setUnread(1)
    r.connect('vault/a', session, server)
    const lease = await r.subscribe('vault/a')
    await r.attention.refresh()
    const gate = server.holdHistory()
    const oldPoll = r.attention.refresh()
    await gate.started
    server.setUnread(0)
    const refreshed = lease.refreshAfterWrite(session)
    gate.release()
    await oldPoll
    await refreshed
    expect(lease.snapshot()).toMatchObject({ status: 'fresh', unreadThreads: 0 })
    await lease.stop()
  })

  it('ignores a write from a replaced session and a stopped lease', async () => {
    const r = rig()
    const first = { id: 'first', accountSub: 'sub-one' }
    const second = { id: 'second', accountSub: 'sub-two' }
    const server = gmail()
    const replacement = gmail()
    server.setUnread(3)
    replacement.setUnread(9)
    r.connect('vault/a', first, server)
    const lease = await r.subscribe('vault/a')
    await r.attention.refresh()
    r.connect('vault/a', second, replacement)
    await r.attention.refresh()
    const before = lease.snapshot()
    replacement.setUnread(8)
    await lease.refreshAfterWrite(first)
    expect(lease.snapshot()).toEqual(before)
    await lease.stop()
    await lease.refreshAfterWrite(second)
    expect(lease.snapshot()).toEqual(before)
  })

  it('returns an unknown subscription while the initial poll remains teardown-owned', async () => {
    const r = rig()
    const server = gmail()
    const session = { id: 'one', accountSub: 'sub-one' }
    r.connect('vault/a', session, server)
    const gate = server.holdHistory()

    const lease = await r.subscribe('vault/a')
    await gate.started

    expect(lease.snapshot()).toMatchObject({
      accountSub: 'sub-one',
      unreadThreads: null,
      status: 'unknown',
    })
    expect(r.snapshots.get('vault/a')).toEqual([
      expect.objectContaining({ accountSub: 'sub-one', status: 'unknown' }),
    ])

    let stopped = false
    const stopping = lease.stop().then(() => {
      stopped = true
    })
    await Promise.resolve()
    expect(stopped).toBe(false)

    gate.release()
    await stopping
    expect(stopped).toBe(true)
  })

  it('baselines the exact unread thread count without notifying old mail', async () => {
    const r = rig()
    const server = gmail()
    const session = { id: 'one', accountSub: 'sub-one' }
    server.setUnread(7)
    server.setHistory({
      pages: {
        '': {
          historyId: '10',
          history: [{ messagesAdded: [{ message: { id: 'backlog' } }] }],
        },
      },
    })
    r.connect('vault/b', session, server)
    r.preferences.set('vault/b', { enabled: true, anonymize: false })

    const lease = await r.subscribe('vault/b')
    await r.attention.refresh()

    expect(lease.snapshot()).toMatchObject({
      accountSub: 'sub-one',
      unreadThreads: 7,
      status: 'fresh',
    })
    expect(r.notices.get('vault/b')).toEqual([])
    expect(server.seen.some((url) => new URL(url).pathname.endsWith('/profile'))).toBe(true)
    await lease.stop()
  })

  it('accumulates separate arrivals while an aggregate notification is pending', async () => {
    const r = rig()
    const server = gmail()
    const session = { id: 'one', accountSub: 'sub-one' }
    r.connect('vault/a', session, server)
    const lease = await r.subscribe('vault/a')
    await r.attention.refresh()
    r.preferences.set('vault/a', { enabled: true, anonymize: false })
    server.setMessages({ first: ['INBOX', 'UNREAD'], second: ['INBOX', 'UNREAD'] })
    server.setHistory({
      pages: {
        '': { historyId: '11', history: [{ messagesAdded: [{ message: { id: 'first' } }] }] },
      },
    })
    await r.attention.refresh()
    server.setHistory({
      pages: {
        '': { historyId: '12', history: [{ messagesAdded: [{ message: { id: 'second' } }] }] },
      },
    })
    await r.attention.refresh()
    expect(r.notices.get('vault/a')?.at(-1)?.body).toBe('2 unread messages arrived.')
    await lease.stop()
  })

  it('replaces retired aggregate notices without carrying their count forward', async () => {
    const r = rig()
    const server = gmail()
    const session = { id: 'one', accountSub: 'sub-one' }
    r.connect('vault/a', session, server)
    const lease = await r.subscribe('vault/a')
    await r.attention.refresh()
    r.preferences.set('vault/a', { enabled: true, anonymize: false })
    server.setMessages({ first: ['INBOX', 'UNREAD'], second: ['INBOX', 'UNREAD'] })
    server.setHeaders({
      first: { From: 'Ada Holm <ada@example.com>', Subject: 'First message' },
      second: { From: 'Grace Hopper <grace@example.com>', Subject: 'Second message' },
    })
    server.setHistory({
      pages: {
        '': { historyId: '11', history: [{ messagesAdded: [{ message: { id: 'first' } }] }] },
      },
    })
    await r.attention.refresh()
    const first = r.notices.get('vault/a')![0]!
    expect(first.body).toBe('Ada Holm — First message')

    server.setHistory({
      pages: {
        '': { historyId: '12', history: [{ messagesAdded: [{ message: { id: 'second' } }] }] },
      },
    })
    await r.attention.refresh()
    const second = r.notices.get('vault/a')![1]!
    expect(second.replaceKey).toBe(first.replaceKey)
    expect(second.body).toBe('2 unread messages arrived.')

    first.onRetire?.()
    second.onRetire?.()
    server.setHistory({
      pages: {
        '': { historyId: '13', history: [{ messagesAdded: [{ message: { id: 'third' } }] }] },
      },
    })
    server.setMessages({
      first: ['INBOX', 'UNREAD'],
      second: ['INBOX', 'UNREAD'],
      third: ['INBOX', 'UNREAD'],
    })
    server.setHeaders({
      third: { From: 'Katherine Johnson <kj@example.com>', Subject: 'Third message' },
    })
    await r.attention.refresh()
    expect(r.notices.get('vault/a')![2]?.body).toBe('Katherine Johnson — Third message')
    await lease.stop()
  })

  it('keeps a pending notice group across subscription recreation for the same grant', async () => {
    const r = rig()
    const server = gmail()
    const session = { id: 'one', accountSub: 'sub-one' }
    r.connect('vault/a', session, server)
    let lease = await r.subscribe('vault/a')
    await r.attention.refresh()
    r.preferences.set('vault/a', { enabled: true, anonymize: false })
    server.setMessages({ first: ['INBOX', 'UNREAD'], second: ['INBOX', 'UNREAD'] })
    server.setHistory({
      pages: {
        '': { historyId: '11', history: [{ messagesAdded: [{ message: { id: 'first' } }] }] },
      },
    })
    await r.attention.refresh()
    const original = r.notices.get('vault/a')![0]!
    const key = original.replaceKey
    await lease.stop()

    server.setHistory({ profile: '11', pages: { '': { historyId: '11' } } })
    lease = await r.subscribe('vault/a')
    r.preferences.set('vault/a', { enabled: true, anonymize: false })
    await r.attention.refresh()
    expect(r.notices.get('vault/a')).toEqual([])

    server.setHistory({
      pages: {
        '': { historyId: '12', history: [{ messagesAdded: [{ message: { id: 'second' } }] }] },
      },
    })
    await r.attention.refresh()
    const replacement = r.notices.get('vault/a')![0]!
    expect(replacement.body).toBe('2 unread messages arrived.')
    expect(replacement.replaceKey).toBe(key)

    original.onRetire?.()
    server.setMessages({
      first: ['INBOX', 'UNREAD'],
      second: ['INBOX', 'UNREAD'],
      third: ['INBOX', 'UNREAD'],
    })
    server.setHistory({
      pages: {
        '': { historyId: '13', history: [{ messagesAdded: [{ message: { id: 'third' } }] }] },
      },
    })
    await r.attention.refresh()
    expect(r.notices.get('vault/a')![1]?.body).toBe('3 unread messages arrived.')

    r.notices.get('vault/a')![1]!.onRetire?.()
    server.setMessages({
      first: ['INBOX', 'UNREAD'],
      second: ['INBOX', 'UNREAD'],
      third: ['INBOX', 'UNREAD'],
      fourth: ['INBOX', 'UNREAD'],
    })
    server.setHistory({
      pages: {
        '': { historyId: '14', history: [{ messagesAdded: [{ message: { id: 'fourth' } }] }] },
      },
    })
    await r.attention.refresh()
    expect(r.notices.get('vault/a')![2]?.body).toBe('Unknown sender — (no subject)')
    await lease.stop()
  })

  it('does not count a refused notification in later arrivals', async () => {
    const r = rig()
    const server = gmail()
    const session = { id: 'one', accountSub: 'sub-one' }
    r.connect('vault/a', session, server)
    const lease = await r.subscribe('vault/a')
    await r.attention.refresh()
    r.preferences.set('vault/a', { enabled: true, anonymize: false })
    r.notifyAccepted.set('vault/a', false)
    server.setMessages({ refused: ['INBOX', 'UNREAD'] })
    server.setHistory({
      pages: {
        '': { historyId: '11', history: [{ messagesAdded: [{ message: { id: 'refused' } }] }] },
      },
    })
    await r.attention.refresh()
    expect(r.notices.get('vault/a')).toHaveLength(1)

    r.notifyAccepted.set('vault/a', true)
    server.setMessages({ accepted: ['INBOX', 'UNREAD'] })
    server.setHeaders({ accepted: { From: 'Ada Holm <ada@example.com>', Subject: 'Accepted' } })
    server.setHistory({
      pages: {
        '': { historyId: '12', history: [{ messagesAdded: [{ message: { id: 'accepted' } }] }] },
      },
    })
    await r.attention.refresh()
    expect(r.notices.get('vault/a')![1]?.body).toBe('Ada Holm — Accepted')
    await lease.stop()
  })

  it('guards navigation by the current session and activation', async () => {
    const r = rig()
    const server = gmail()
    const session = { id: 'one', accountSub: 'sub-one' }
    r.connect('vault/a', session, server)
    const lease = await r.subscribe('vault/a')
    await r.attention.refresh()
    r.preferences.set('vault/a', { enabled: true, anonymize: false })
    server.setMessages({ message: ['INBOX', 'UNREAD'] })
    server.setHistory({
      pages: {
        '': { historyId: '11', history: [{ messagesAdded: [{ message: { id: 'message' } }] }] },
      },
    })
    await r.attention.refresh()
    const guard = r.notices.get('vault/a')![0]!.navigate!.guard!
    expect(await guard()).toBe(true)

    r.sessions.set('vault/a', { id: 'replacement', accountSub: 'sub-one' })
    expect(await guard()).toBe(false)
    await lease.stop()
    expect(await guard()).toBe(false)
  })

  it('notifies one aggregate for delivered unread mail including a reply', async () => {
    const r = rig()
    const server = gmail()
    const session = { id: 'one', accountSub: 'sub-one' }
    r.connect('vault/a', session, server)
    const lease = await r.subscribe('vault/a')
    await r.attention.refresh()
    r.preferences.set('vault/a', { enabled: true, anonymize: false })
    server.setUnread(2)
    server.setMessages({
      new: ['INBOX', 'UNREAD'],
      reply: ['INBOX', 'UNREAD'],
      read: ['INBOX'],
    })
    server.setHistory({
      pages: {
        '': {
          historyId: '11',
          history: [
            {
              id: 'h1',
              messagesAdded: [
                { message: { id: 'new', threadId: 'new-thread' } },
                { message: { id: 'reply', threadId: 'existing-thread' } },
                { message: { id: 'new', threadId: 'new-thread' } },
                { message: { id: 'read', threadId: 'read-thread' } },
              ],
              labelsAdded: [{ message: { id: 'old' }, labelIds: ['UNREAD', 'INBOX'] }],
            },
            { id: 'h1', messagesAdded: [{ message: { id: 'new' } }] },
          ],
        },
      },
    })

    await r.attention.refresh()

    expect(lease.snapshot()).toMatchObject({ unreadThreads: 2, status: 'fresh' })
    expect(r.notices.get('vault/a')).toHaveLength(1)
    expect(r.notices.get('vault/a')?.[0]).toMatchObject({
      title: 'New mail',
      body: '2 unread messages arrived.',
      navigate: {
        name: 'open-mail',
        payload: {
          mailbox: 'inbox',
          expectedAccountSub: 'sub-one',
          expectedBindingRevision: 'one',
        },
      },
    })

    server.setHistory({
      pages: {
        '': {
          historyId: '12',
          history: [
            { labelsAdded: [{ message: { id: 'restored' }, labelIds: ['INBOX'] }] },
            { labelsAdded: [{ message: { id: 'old' }, labelIds: ['UNREAD'] }] },
          ],
        },
      },
    })
    await r.attention.refresh()
    expect(r.notices.get('vault/a')).toHaveLength(1)
    await lease.stop()
  })

  it('shows sender and subject for one new unread message and hides them when anonymized', async () => {
    const r = rig()
    const server = gmail()
    const session = { id: 'one', accountSub: 'sub-one' }
    r.connect('vault/a', session, server)
    const lease = await r.subscribe('vault/a')
    await r.attention.refresh()
    r.preferences.set('vault/a', { enabled: true, anonymize: false })
    server.setMessages({ new: ['INBOX', 'UNREAD'] })
    server.setHeaders({
      new: { From: 'Ada Holm <ada@example.com>', Subject: 'Plain text subject' },
    })
    server.setHistory({
      pages: {
        '': { historyId: '11', history: [{ messagesAdded: [{ message: { id: 'new' } }] }] },
      },
    })
    await r.attention.refresh()
    expect(r.notices.get('vault/a')?.at(-1)?.body).toBe('Ada Holm — Plain text subject')
    r.notices.get('vault/a')?.at(-1)?.onRetire?.()

    server.setHeaders({ missingSubject: { From: 'Ada Holm <ada@example.com>' } })
    server.setMessages({ missingSubject: ['INBOX', 'UNREAD'] })
    server.setHistory({
      pages: {
        '': {
          historyId: '12',
          history: [{ messagesAdded: [{ message: { id: 'missingSubject' } }] }],
        },
      },
    })
    await r.attention.refresh()
    expect(r.notices.get('vault/a')?.at(-1)?.body).toBe('Ada Holm — (no subject)')
    r.notices.get('vault/a')?.at(-1)?.onRetire?.()

    server.setMessages({ missingBoth: ['INBOX', 'UNREAD'] })
    server.setHistory({
      pages: {
        '': { historyId: '13', history: [{ messagesAdded: [{ message: { id: 'missingBoth' } }] }] },
      },
    })
    await r.attention.refresh()
    expect(r.notices.get('vault/a')?.at(-1)?.body).toBe('Unknown sender — (no subject)')

    server.setHistory({
      pages: {
        '': { historyId: '14', history: [{ messagesAdded: [{ message: { id: 'private' } }] }] },
      },
    })
    r.preferences.set('vault/a', { enabled: true, anonymize: true })
    r.notices.get('vault/a')?.at(-1)?.onRetire?.()
    server.setHistory({
      pages: {
        '': { historyId: '12', history: [{ messagesAdded: [{ message: { id: 'private' } }] }] },
      },
    })
    server.setMessages({ new: ['INBOX', 'UNREAD'], private: ['INBOX', 'UNREAD'] })
    await r.attention.refresh()
    expect(r.notices.get('vault/a')?.at(-1)?.body).toBe('1 unread message arrived.')
    await lease.stop()
  })

  it('keeps stale counts and silently recovers expired or overflowing history', async () => {
    const r = rig()
    const server = gmail()
    const session = { id: 'one', accountSub: 'sub-one' }
    server.setUnread(4)
    r.connect('vault/a', session, server)
    const lease = await r.subscribe('vault/a')
    await r.attention.refresh()
    r.preferences.set('vault/a', { enabled: true, anonymize: false })

    server.setCountStatus(503)
    server.setHistory({ pages: { '': { status: 503 } } })
    await r.attention.refresh()
    expect(lease.snapshot()).toMatchObject({ unreadThreads: 4, status: 'stale' })

    server.setCountStatus(200)
    server.setUnread(6)
    server.setHistory({
      profile: '20',
      pages: {
        '': {
          status: 404,
          history: [{ messagesAdded: [{ message: { id: 'expired-backlog' } }] }],
        },
      },
    })
    await r.attention.refresh()
    expect(lease.snapshot()).toMatchObject({ unreadThreads: 6, status: 'fresh' })
    expect(r.notices.get('vault/a')).toEqual([])

    const pages: Record<string, HistoryPage> = {}
    for (let page = 0; page < 5; page += 1) {
      pages[page === 0 ? '' : `p${page}`] = {
        historyId: String(21 + page),
        history: [{ messagesAdded: [{ message: { id: `overflow-${page}` } }] }],
        nextPageToken: `p${page + 1}`,
      }
    }
    server.setHistory({ profile: '30', pages })
    await r.attention.refresh()
    expect(r.notices.get('vault/a')).toEqual([])
    await lease.stop()
  })

  it('shares one account poll and chooses one deterministic opted-in vault', async () => {
    const r = rig()
    const shared = gmail()
    const other = gmail()
    const sharedSession = { id: 'shared', accountSub: 'sub-shared' }
    const otherSession = { id: 'other', accountSub: 'sub-other' }
    r.connect('vault/b', sharedSession, shared)
    r.connect('vault/a', sharedSession, shared)
    r.connect('vault/c', otherSession, other)
    const [b, a, c] = await Promise.all([
      r.subscribe('vault/b'),
      r.subscribe('vault/a'),
      r.subscribe('vault/c'),
    ])
    await r.attention.refresh()
    r.preferences.set('vault/a', { enabled: true, anonymize: false })
    r.preferences.set('vault/b', { enabled: true, anonymize: false })
    r.preferences.set('vault/c', { enabled: true, anonymize: false })
    shared.setMessages({ shared: ['INBOX', 'UNREAD'] })
    shared.setHistory({
      pages: {
        '': { historyId: '11', history: [{ messagesAdded: [{ message: { id: 'shared' } }] }] },
      },
    })
    other.setMessages({ other: ['INBOX', 'UNREAD'] })
    other.setHistory({
      pages: {
        '': { historyId: '11', history: [{ messagesAdded: [{ message: { id: 'other' } }] }] },
      },
    })

    await r.attention.refresh()

    expect(r.notices.get('vault/a')).toHaveLength(1)
    expect(r.notices.get('vault/b')).toEqual([])
    expect(r.notices.get('vault/c')).toHaveLength(1)
    const sharedHistoryRequests = shared.seen.filter((url) =>
      new URL(url).pathname.endsWith('/history'),
    )
    expect(sharedHistoryRequests).toHaveLength(1)
    await Promise.all([a.stop(), b.stop(), c.stop()])
  })

  it('keeps teardown owned until every admitted metadata lookup settles', async () => {
    const r = rig()
    const server = gmail()
    const session = { id: 'one', accountSub: 'sub-one' }
    r.connect('vault/a', session, server)
    const lease = await r.subscribe('vault/a')
    await r.attention.refresh()
    r.preferences.set('vault/a', { enabled: true, anonymize: false })
    const snapshotsBefore = [...r.snapshots.get('vault/a')!]

    server.setUnread(9)
    server.setMessages({ failed: ['INBOX', 'UNREAD'], pending: ['INBOX', 'UNREAD'] })
    server.setMessageStatus('failed', 500)
    const pending = server.holdMessage('pending')
    server.setHistory({
      pages: {
        '': {
          historyId: '11',
          history: [
            {
              messagesAdded: [{ message: { id: 'failed' } }, { message: { id: 'pending' } }],
            },
          ],
        },
      },
    })

    const refresh = r.attention.refresh()
    await pending.started
    let stopped = false
    const stopping = lease.stop().then(() => {
      stopped = true
    })
    await new Promise<void>((resolve) => setImmediate(resolve))

    expect(stopped).toBe(false)
    expect(r.snapshots.get('vault/a')).toEqual(snapshotsBefore)
    expect(r.notices.get('vault/a')).toEqual([])

    pending.release()
    await Promise.all([refresh, stopping])

    expect(stopped).toBe(true)
    expect(r.snapshots.get('vault/a')).toEqual(snapshotsBefore)
    expect(r.notices.get('vault/a')).toEqual([])
  })

  it('suppresses pending work after stop, unlink, reconnect, or preference changes', async () => {
    const r = rig()
    const first = gmail()
    const second = gmail()
    const firstSession = { id: 'first', accountSub: 'sub-first' }
    const secondSession = { id: 'second', accountSub: 'sub-second' }
    r.connect('vault/a', firstSession, first)
    const lease = await r.subscribe('vault/a')
    await r.attention.refresh()
    r.preferences.set('vault/a', { enabled: true, anonymize: false })
    first.setMessages({ pending: ['INBOX', 'UNREAD'] })
    first.setHistory({
      pages: {
        '': { historyId: '11', history: [{ messagesAdded: [{ message: { id: 'pending' } }] }] },
      },
    })

    let gate = first.holdHistory()
    let refresh = r.attention.refresh()
    await gate.started
    r.preferences.set('vault/a', { enabled: false, anonymize: false })
    gate.release()
    await refresh
    expect(r.notices.get('vault/a')).toEqual([])

    r.preferences.set('vault/a', { enabled: true, anonymize: false })
    first.setHistory({
      pages: {
        '': {
          historyId: '12',
          history: [{ messagesAdded: [{ message: { id: 'reconnected' } }] }],
        },
      },
    })
    first.setMessages({ reconnected: ['INBOX', 'UNREAD'] })
    gate = first.holdHistory()
    refresh = r.attention.refresh()
    await gate.started
    r.connect('vault/a', secondSession, second)
    gate.release()
    await refresh
    await r.attention.refresh()
    expect(lease.snapshot()).toMatchObject({ accountSub: 'sub-second' })
    expect(r.notices.get('vault/a')).toEqual([])

    second.setHistory({
      pages: {
        '': { historyId: '11', history: [{ messagesAdded: [{ message: { id: 'unlinked' } }] }] },
      },
    })
    second.setMessages({ unlinked: ['INBOX', 'UNREAD'] })
    gate = second.holdHistory()
    refresh = r.attention.refresh()
    await gate.started
    r.sessions.set('vault/a', null)
    gate.release()
    await refresh
    expect(lease.snapshot()).toMatchObject({ accountSub: null, status: 'disconnected' })
    expect(r.notices.get('vault/a')).toEqual([])

    r.connect('vault/a', secondSession, second)
    await r.attention.refresh()
    second.setMessages({ stopped: ['INBOX', 'UNREAD'] })
    second.setHistory({
      pages: {
        '': { historyId: '11', history: [{ messagesAdded: [{ message: { id: 'stopped' } }] }] },
      },
    })
    gate = second.holdHistory()
    refresh = r.attention.refresh()
    await gate.started
    const stopping = lease.stop()
    gate.release()
    await Promise.all([refresh, stopping])
    expect(r.notices.get('vault/a')).toEqual([])
  })
})
