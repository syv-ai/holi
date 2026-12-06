import { describe, expect, it } from 'vitest'
import { GoogleApi } from '../main/api'
import { openGoogleCache } from '../main/cache'
import { createGoogleData } from '../main/data'
import { fetchCategoryUnread, listThreads, type ListThreadsOptions } from '../main/gmail'

/** Replays #946's observed Gmail discrepancy: label membership sees an old
 * conversation's new reply while the equivalent mailbox search misses it.
 * Other query terms and pagination are applied by the provider, not the client. */
function mailbox() {
  const rows = [
    { id: 'reply', labels: ['INBOX', 'UNREAD', 'CATEGORY_PERSONAL'], date: '3000' },
    { id: 'promotion', labels: ['INBOX', 'CATEGORY_PROMOTIONS'], date: '2000' },
    { id: 'archived', labels: ['CATEGORY_PERSONAL'], date: '1000' },
    { id: 'sent', labels: ['SENT'], date: '500' },
  ]
  const fetch: typeof globalThis.fetch = async (input) => {
    const url = new URL(String(input))
    const endpoint = url.pathname.replace('/gmail/v1/users/me/', '')
    if (endpoint === 'profile' || endpoint === 'history') return Response.json({ historyId: '100' })
    if (endpoint === 'labels') return Response.json({ labels: [] })
    if (endpoint === 'settings/sendAs') return Response.json({ sendAs: [] })
    if (endpoint === 'threads') {
      const query = url.searchParams.get('q') ?? ''
      if (/^has:attachment filename:ics after:-?\d+ before:-?\d+$/.test(query))
        return Response.json({ threads: [] })
      const labels = url.searchParams.getAll('labelIds')
      let matches = rows.filter((row) => labels.every((label) => row.labels.includes(label)))
      for (const term of query.split(/\s+/).filter(Boolean)) {
        if (term === 'in:inbox') matches = matches.filter((row) => row.id === 'promotion')
        else if (term === 'in:sent') matches = matches.filter((row) => row.id === 'sent')
        else if (term === 'is:unread')
          matches = matches.filter((row) => row.labels.includes('UNREAD'))
        else if (term === 'category:primary')
          matches = matches.filter((row) => row.labels.includes('CATEGORY_PERSONAL'))
        else if (term === 'from:archived@example.com')
          matches = matches.filter((row) => row.id === 'archived')
        else if (term === 'has:attachment') matches = []
        else throw new Error('Unsupported fixture search: ' + query)
      }
      const offset = Number(url.searchParams.get('pageToken') ?? 0)
      const limit = Number(url.searchParams.get('maxResults') ?? 25)
      const page = matches.slice(offset, offset + limit)
      return Response.json({
        threads: page.map(({ id }) => ({ id })),
        ...(offset + limit < matches.length ? { nextPageToken: String(offset + limit) } : {}),
      })
    }
    const row = rows.find(({ id }) => endpoint === 'threads/' + id)
    if (row)
      return Response.json({
        id: row.id,
        messages: [
          {
            id: row.id + '-message',
            threadId: row.id,
            internalDate: row.date,
            labelIds: row.labels,
            payload: {
              mimeType: 'text/plain',
              headers: [
                { name: 'Subject', value: row.id },
                { name: 'From', value: row.id + '@example.com' },
                { name: 'Content-Type', value: 'text/plain' },
              ],
            },
          },
        ],
      })
    throw new Error('Unexpected Gmail endpoint: ' + endpoint)
  }
  return new GoogleApi({ accessToken: async () => 'synthetic-token', fetch })
}

describe('structural mailbox membership', () => {
  it('includes a new reply on initial load, Refresh and the next page without admitting archived mail', async () => {
    const api = mailbox()
    const cache = openGoogleCache(':memory:')
    try {
      const data = createGoogleData({ api: () => api, cache })
      const first = await data.threads({ limit: 1 })
      expect(first.threads.map(({ id }) => id)).toEqual(['reply'])
      expect(first.nextPageToken).toBe('1')
      expect(
        (await data.threads({ limit: 1 }, { refresh: true })).threads.map(({ id }) => id),
      ).toEqual(['reply'])
      expect(
        (await data.threads({ limit: 1, pageToken: first.nextPageToken! })).threads.map(
          ({ id }) => id,
        ),
      ).toEqual(['promotion'])
    } finally {
      cache.close()
    }
  })

  it.each<[ListThreadsOptions, string[]]>([
    [{ category: 'primary', unread: true }, ['reply']],
    [{ mailbox: 'sent' }, ['sent']],
    [{ mailbox: 'inbox', query: 'from:archived@example.com' }, ['archived']],
    [{ mailbox: 'sent', query: 'in:inbox' }, ['promotion']],
  ])(
    'preserves provider filters and explicit search replacement (%j)',
    async (options, expected) => {
      expect((await listThreads(mailbox(), options)).threads.map(({ id }) => id)).toEqual(expected)
    },
  )

  it('counts unread category replies using the same mailbox membership', async () => {
    expect(await fetchCategoryUnread(mailbox(), 'primary')).toEqual({ count: 1, more: false })
  })
})
