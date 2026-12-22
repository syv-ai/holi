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
})
