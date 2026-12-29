import { describe, expect, it } from 'vitest'
import { GoogleApi } from '../main/api'
import { mailOperations } from '../main/provider-mail'

const scope = { vault: 'vault', provider: 'google', account: 'account' }

describe('Google mail provider', () => {
  it('archives and restores a conversation without deleting it', async () => {
    const writes: unknown[] = []
    const api = new GoogleApi({
      accessToken: async () => 'token',
      fetch: async (_, init) => {
        writes.push(JSON.parse(String(init?.body)))
        return Response.json({})
      },
    })
    const operations = mailOperations({ scope, api: () => api })
    for (const action of ['archive', 'restore'] as const)
      expect(
        await operations.triage!({ threadId: 't1', action }, new AbortController().signal),
      ).toMatchObject({ ok: true })
    expect(writes).toEqual([{ removeLabelIds: ['INBOX'] }, { addLabelIds: ['INBOX'] }])
  })
  it('creates and sends drafts through Gmail', async () => {
    const requests: string[] = []
    const api = new GoogleApi({
      accessToken: async () => 'opaque-token',
      fetch: async (input) => {
        requests.push(String(input))
        return Response.json({ id: 'draft-1' })
      },
    })
    const operations = mailOperations({ scope, api: () => api })
    const draft = {
      to: [{ address: 'ada@example.test' }],
      cc: [],
      bcc: [],
      subject: 'Hello',
      bodyText: 'A message',
      attachments: [],
    }
    expect(await operations.createDraft!({ draft }, new AbortController().signal)).toMatchObject({
      ok: true,
      value: { ...scope, id: 'draft-1', subject: 'Hello', bodyText: 'A message' },
    })
    expect(await operations.send!({ draftId: 'draft-1' }, new AbortController().signal)).toEqual({
      ok: true,
      value: undefined,
    })
    expect(requests.map((request) => new URL(request).pathname)).toEqual([
      '/gmail/v1/users/me/drafts',
      '/gmail/v1/users/me/drafts/send',
    ])
  })

  it('uses the selected Gmail folder and does not infer a deleted thread from a deleted message', async () => {
    const requests: URL[] = []
    const api = new GoogleApi({
      accessToken: async () => 'opaque-token',
      fetch: async (input) => {
        const url = new URL(String(input))
        requests.push(url)
        if (url.pathname.endsWith('/threads'))
          return Response.json({ threads: [{ id: 't1' }], nextPageToken: 'next' })
        if (url.pathname.endsWith('/threads/t1'))
          return Response.json({
            id: 't1',
            messages: [
              {
                id: 'm1',
                threadId: 't1',
                labelIds: ['SENT', 'Label_7'],
                payload: { headers: [{ name: 'Subject', value: 'Example' }] },
              },
            ],
          })
        if (url.pathname.endsWith('/labels'))
          return Response.json({ labels: [{ id: 'Label_7', name: 'Projects', type: 'user' }] })
        return Response.json({})
      },
    })
    const operations = mailOperations({ scope, api: () => api })
    expect(
      await operations.threads!({ folderId: 'Label_7', limit: 10 }, new AbortController().signal),
    ).toMatchObject({
      ok: true,
      value: {
        items: [{ messageIds: ['m1'], folderIds: ['SENT'], labelIds: ['Label_7'] }],
        nextCursor: 'next',
      },
    })
    const list = requests.find((url) => url.pathname.endsWith('/threads'))!
    expect(list.searchParams.getAll('labelIds')).toEqual(['Label_7'])

    const historyApi = new GoogleApi({
      accessToken: async () => 'opaque-token',
      fetch: async () =>
        Response.json({
          historyId: '9',
          history: [{ messagesDeleted: [{ message: { threadId: 't1' } }] }],
        }),
    })
    const history = mailOperations({ scope, api: () => historyApi })
    expect(
      await history.historyChanges!({ checkpoint: '8' }, new AbortController().signal),
    ).toMatchObject({
      ok: true,
      value: { changes: [{ threadId: 't1' }], deletedThreadIds: [] },
    })
  })

  it('returns incremental Gmail history and reports expired checkpoints', async () => {
    let expire = false
    const api = new GoogleApi({
      accessToken: async () => 'opaque-token',
      fetch: async (input) => {
        const url = new URL(String(input))
        if (url.pathname.endsWith('/profile')) return Response.json({ historyId: '42' })
        if (expire) return Response.json({ error: { message: 'history expired' } }, { status: 404 })
        return Response.json({
          historyId: '43',
          nextPageToken: 'more',
          history: [
            { messagesAdded: [{ message: { threadId: 'thread-1' } }] },
            { labelsAdded: [{ message: { threadId: 'thread-1' }, labelIds: ['STARRED'] }] },
          ],
        })
      },
    })
    const operations = mailOperations({ scope, api: () => api })
    expect(await operations.historyCheckpoint!({}, new AbortController().signal)).toEqual({
      ok: true,
      value: '42',
    })
    expect(
      await operations.historyChanges!({ checkpoint: '42' }, new AbortController().signal),
    ).toEqual({
      ok: true,
      value: {
        checkpoint: '42',
        changes: [{ threadId: 'thread-1' }],
        deletedThreadIds: [],
        labelChanges: [{ threadId: 'thread-1', added: ['STARRED'], removed: [] }],
        nextCursor: 'more',
        expired: false,
      },
    })
    expire = true
    expect(
      await operations.historyChanges!({ checkpoint: '42' }, new AbortController().signal),
    ).toMatchObject({
      ok: true,
      value: { expired: true, checkpoint: '42' },
    })
  })
})
