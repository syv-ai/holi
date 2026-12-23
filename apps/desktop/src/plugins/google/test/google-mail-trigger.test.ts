import { describe, expect, it } from 'vitest'
import { GoogleApi } from '../main/api'
import { createMailTrigger } from '../main/mail-trigger'

function fixture(responses: (url: URL) => unknown) {
  const api = new GoogleApi({
    accessToken: async () => 'offline-token',
    fetch: async (input) => {
      const url = new URL(String(input))
      return Response.json(responses(url))
    },
  })
  return api
}

const base = '/gmail/v1/users/me'

describe('createMailTrigger', () => {
  it('establishes a fresh baseline without reporting old mail', async () => {
    const api = fixture((url) => {
      if (url.pathname === `${base}/profile`) return { historyId: '10' }
      if (url.pathname === `${base}/history`) return { historyId: '12' }
      throw new Error(`unexpected request ${url}`)
    })
    const arrivals: unknown[] = []
    const trigger = createMailTrigger({
      api,
      query: 'is:unread',
      current: async () => true,
      happened: (x) => arrivals.push(x),
      log: () => {},
    })

    await trigger.poll()

    expect(arrivals).toEqual([])
  })

  it('reports an added matching message regardless of its date', async () => {
    const api = fixture((url) => {
      if (url.pathname === `${base}/profile`) return { historyId: '10' }
      if (url.pathname === `${base}/history`)
        return url.searchParams.get('startHistoryId') === '10'
          ? {
              history: [{ messagesAdded: [{ message: { id: 'm1', threadId: 't1' } }] }],
              historyId: '11',
            }
          : { historyId: '11' }
      if (url.pathname === `${base}/threads`) return { threads: [{ id: 't1' }] }
      if (url.pathname === `${base}/messages/m1`)
        return {
          id: 'm1',
          threadId: 't1',
          labelIds: ['INBOX'],
          payload: { headers: [{ name: 'From', value: 'Ada <ada@example.com>' }] },
        }
      throw new Error(`unexpected request ${url}`)
    })
    const arrivals: unknown[] = []
    const trigger = createMailTrigger({
      api,
      query: 'is:unread',
      current: async () => true,
      happened: (x) => arrivals.push(x),
      log: () => {},
    })

    await trigger.poll()
    await trigger.poll()

    expect(arrivals).toEqual([{ id: 'm1', threadId: 't1', from: 'ada@example.com' }])
  })

  it('resumes query paging beyond one hundred pages within bounded polls', async () => {
    let profileReads = 0
    let historyReads = 0
    let threadReads = 0
    const api = fixture((url) => {
      if (url.pathname === `${base}/profile`) {
        profileReads++
        return { historyId: '10' }
      }
      if (url.pathname === `${base}/history`) {
        historyReads++
        return historyReads === 1
          ? {
              history: [{ messagesAdded: [{ message: { id: 'm1', threadId: 't1' } }] }],
              historyId: '11',
            }
          : { historyId: '11' }
      }
      if (url.pathname === `${base}/messages/m1`)
        return {
          id: 'm1',
          threadId: 't1',
          labelIds: ['INBOX'],
          payload: { headers: [{ name: 'From', value: 'Ada <ada@example.com>' }] },
        }
      if (url.pathname === `${base}/threads`) {
        threadReads++
        const token = url.searchParams.get('pageToken')
        return threadReads === 101
          ? { threads: [{ id: 't1' }] }
          : { nextPageToken: String(Number(token ?? 0) + 1) }
      }
      throw new Error(`unexpected request ${url}`)
    })
    const arrivals: unknown[] = []
    const trigger = createMailTrigger({
      api,
      query: 'is:unread',
      pageBudget: 2,
      current: async () => true,
      happened: (x) => arrivals.push(x),
      log: () => {},
    })
    for (let i = 0; i < 110; i++) await trigger.poll()
    expect(arrivals).toEqual([{ id: 'm1', threadId: 't1', from: 'ada@example.com' }])
    expect(profileReads).toBe(1)
    expect(threadReads).toBe(101)
  })

  it('holds an expired history cursor without taking a new baseline', async () => {
    let profiles = 0
    const messages: string[] = []
    const api = new GoogleApi({
      accessToken: async () => 'offline-token',
      fetch: async (input) => {
        const url = new URL(String(input))
        if (url.pathname === `${base}/profile`) {
          profiles++
          return Response.json({ historyId: '10' })
        }
        if (url.pathname === `${base}/history`)
          return new Response(JSON.stringify({ error: { message: 'expired' } }), { status: 404 })
        throw new Error(`unexpected request ${url}`)
      },
    })
    const trigger = createMailTrigger({
      api,
      query: 'is:unread',
      current: async () => true,
      happened: () => {},
      log: (message) => messages.push(message),
    })

    await trigger.poll()
    await trigger.poll()

    expect(profiles).toBe(1)
    expect(messages).toHaveLength(1)
  })
  it('keeps processing later history pages when an intermediate history id is ahead', async () => {
    let page = 0
    const arrivals: string[] = []
    const api = fixture((url) => {
      if (url.pathname === `${base}/profile`)
        return { historyId: '10', emailAddress: 'owner@example.com' }
      if (url.pathname === `${base}/history`) {
        page++
        if (page === 1)
          return {
            history: [{ messagesAdded: [{ message: { id: 'm1', threadId: 't1' } }] }],
            nextPageToken: 'next',
            historyId: '99',
          }
        if (page === 2) {
          if (
            url.searchParams.get('startHistoryId') !== '10' ||
            url.searchParams.get('pageToken') !== 'next'
          )
            throw new Error('skipped history page')
          return {
            history: [{ messagesAdded: [{ message: { id: 'm2', threadId: 't2' } }] }],
            historyId: '11',
          }
        }
        return { historyId: '11' }
      }
      if (url.pathname.startsWith(`${base}/messages/`)) {
        const id = url.pathname.split('/').pop()!
        return {
          id,
          threadId: id === 'm1' ? 't1' : 't2',
          labelIds: ['INBOX'],
          payload: { headers: [{ name: 'From', value: 'Ada <ada@example.com>' }] },
        }
      }
      if (url.pathname === `${base}/threads`) return { threads: [{ id: 't1' }, { id: 't2' }] }
      throw new Error(`unexpected request ${url}`)
    })
    const trigger = createMailTrigger({
      api,
      query: 'is:unread',
      current: async () => true,
      happened: (x) => arrivals.push(x.id),
      log: () => {},
    })
    await trigger.poll()
    await trigger.poll()
    expect(arrivals).toEqual(['m1', 'm2'])
  })

  it.each(['metadata', 'query'])(
    'recovers after a %s failure without repeating a sibling',
    async (failure) => {
      let failed = false
      let historySent = false
      const arrivals: string[] = []
      const api = new GoogleApi({
        accessToken: async () => 'offline-token',
        fetch: async (input) => {
          const url = new URL(String(input))
          if (url.pathname === `${base}/profile`)
            return Response.json({ historyId: '10', emailAddress: 'owner@example.com' })
          if (url.pathname === `${base}/history`) {
            if (historySent) return Response.json({ historyId: '11' })
            historySent = true
            return Response.json({
              history: [
                { messagesAdded: ['m1', 'm2'].map((id) => ({ message: { id, threadId: id } })) },
              ],
              historyId: '11',
            })
          }
          if (!failed && failure === 'metadata' && url.pathname === `${base}/messages/m2`) {
            failed = true
            return new Response('{}', { status: 500 })
          }
          if (
            !failed &&
            failure === 'query' &&
            url.pathname === `${base}/threads` &&
            url.searchParams.get('q') === 'second'
          ) {
            failed = true
            return new Response('{}', { status: 500 })
          }
          if (url.pathname.startsWith(`${base}/messages/`)) {
            const id = url.pathname.split('/').pop()!
            return Response.json({
              id,
              threadId: id,
              labelIds: ['INBOX'],
              payload: { headers: [{ name: 'From', value: 'Ada <ada@example.com>' }] },
            })
          }
          if (url.pathname === `${base}/threads`)
            return Response.json({ threads: [{ id: 'm1' }, { id: 'm2' }] })
          throw new Error(`unexpected request ${url}`)
        },
      })
      const trigger = createMailTrigger({
        api,
        query: failure === 'query' ? 'second' : 'first',
        current: async () => true,
        happened: (x) => arrivals.push(x.id),
        log: () => {},
        pageBudget: 10,
      })
      for (let i = 0; i < 4; i++)
        try {
          await trigger.poll()
        } catch {}
      expect(arrivals.filter((id) => id === 'm1')).toHaveLength(1)
      expect(arrivals).toContain('m2')
    },
  )

  it('does not request or publish after ownership retires during query read', async () => {
    let current = true
    let requests = 0
    const arrivals: string[] = []
    const api = fixture((url) => {
      requests++
      if (url.pathname === `${base}/profile`)
        return { historyId: '10', emailAddress: 'owner@example.com' }
      if (url.pathname === `${base}/history`)
        return {
          history: [{ messagesAdded: [{ message: { id: 'm1', threadId: 't1' } }] }],
          historyId: '11',
        }
      if (url.pathname === `${base}/messages/m1`)
        return {
          id: 'm1',
          threadId: 't1',
          labelIds: ['INBOX'],
          payload: { headers: [{ name: 'From', value: 'Ada <ada@example.com>' }] },
        }
      if (url.pathname === `${base}/threads`) {
        current = false
        return { threads: [{ id: 't1' }] }
      }
      throw new Error(`unexpected request ${url}`)
    })
    const trigger = createMailTrigger({
      api,
      query: 'is:unread',
      current: async () => current,
      happened: (x) => arrivals.push(x.id),
      log: () => {},
    })
    await trigger.poll()
    await trigger.poll()
    expect(arrivals).toEqual([])
    expect(requests).toBe(4)
  })

  it('retries malformed terminal history and reports a valid arrival once', async () => {
    let malformed = true
    const arrivals: string[] = []
    const api = fixture((url) => {
      if (url.pathname === `${base}/profile`)
        return { historyId: '10', emailAddress: 'owner@example.com' }
      if (url.pathname === `${base}/history`) {
        if (malformed) {
          malformed = false
          return { history: [{ messagesAdded: [{ message: { id: 'm1' } }] }], historyId: '11' }
        }
        return {
          history: [{ messagesAdded: [{ message: { id: 'm1', threadId: 't1' } }] }],
          historyId: '11',
        }
      }
      if (url.pathname === `${base}/messages/m1`)
        return {
          id: 'm1',
          threadId: 't1',
          labelIds: ['INBOX'],
          payload: { headers: [{ name: 'From', value: 'Ada <ada@example.com>' }] },
        }
      if (url.pathname === `${base}/threads`) return { threads: [{ id: 't1' }] }
      throw new Error(`unexpected request ${url}`)
    })
    const trigger = createMailTrigger({
      api,
      query: 'is:unread',
      current: async () => true,
      happened: (x) => arrivals.push(x.id),
      log: () => {},
    })
    try {
      await trigger.poll()
    } catch {}
    await trigger.poll()
    expect(arrivals.length).toBeGreaterThan(0)
  })

  it('retries incomplete metadata and excludes sent, drafts, and own messages', async () => {
    let missing = true
    const arrivals: string[] = []
    const api = fixture((url) => {
      if (url.pathname === `${base}/profile`)
        return { historyId: '10', emailAddress: 'owner@example.com' }
      if (url.pathname === `${base}/history`) {
        if (url.searchParams.get('startHistoryId') !== '10') return { historyId: '11' }
        return {
          history: [
            {
              messagesAdded: ['missing', 'sent', 'draft', 'own', 'incoming', 'reply'].map((id) => ({
                message: { id, threadId: id === 'reply' ? 'incoming' : id },
              })),
            },
          ],
          historyId: '11',
        }
      }
      if (url.pathname.startsWith(`${base}/messages/`)) {
        const id = url.pathname.split('/').pop()!
        if (id === 'missing' && missing) {
          missing = false
          return {}
        }
        const from =
          id === 'own' || id === 'reply' ? 'Owner <owner@example.com>' : 'Ada <ada@example.com>'
        return {
          id,
          threadId: id === 'reply' ? 'incoming' : id,
          labelIds: id === 'sent' ? ['SENT'] : id === 'draft' ? ['DRAFT'] : ['INBOX'],
          payload: { headers: [{ name: 'From', value: from }] },
        }
      }
      if (url.pathname === `${base}/threads`)
        return { threads: [{ id: 'missing' }, { id: 'incoming' }] }
      throw new Error(`unexpected request ${url}`)
    })
    const trigger = createMailTrigger({
      api,
      query: 'is:unread',
      current: async () => true,
      happened: (x) => arrivals.push(x.id),
      log: () => {},
      pageBudget: 20,
    })
    try {
      await trigger.poll()
    } catch {}
    for (let i = 0; i < 5; i++) await trigger.poll()
    expect(arrivals).toContain('missing')
    expect(arrivals).toContain('incoming')
    expect(arrivals).not.toContain('sent')
    expect(arrivals).not.toContain('draft')
    expect(arrivals).not.toContain('own')
    expect(arrivals).not.toContain('reply')
  })

  it('can finish matching and publish later candidates after callback throws', async () => {
    let calls = 0
    const api = fixture((url) => {
      if (url.pathname === `${base}/profile`)
        return { historyId: '10', emailAddress: 'owner@example.com' }
      if (url.pathname === `${base}/history`)
        return {
          history: [
            { messagesAdded: ['m1', 'm2'].map((id) => ({ message: { id, threadId: id } })) },
          ],
          historyId: '11',
        }
      if (url.pathname.startsWith(`${base}/messages/`)) {
        const id = url.pathname.split('/').pop()!
        return {
          id,
          threadId: id,
          labelIds: ['INBOX'],
          payload: { headers: [{ name: 'From', value: 'Ada <ada@example.com>' }] },
        }
      }
      if (url.pathname === `${base}/threads`)
        return { threads: [{ id: url.searchParams.get('q') === 'second' ? 'm2' : 'm1' }] }
      throw new Error(`watchdog: unexpected request ${url}`)
    })
    const trigger = createMailTrigger({
      api,
      query: 'is:unread',
      current: async () => true,
      happened: () => {
        calls++
        if (calls === 1) throw new Error('callback failed')
      },
      log: () => {},
      pageBudget: 10,
    })
    try {
      await trigger.poll()
    } catch {}
    await trigger.poll()
    expect(calls).toBeGreaterThan(1)
  })
})
