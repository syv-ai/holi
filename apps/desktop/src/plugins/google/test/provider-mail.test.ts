import { describe, expect, it } from 'vitest'
import { GoogleApi } from '../main/api'
import { mailOperations } from '../main/provider-mail'

const scope = { vault: 'vault', provider: 'google', account: 'account' }

describe('Google mail provider', () => {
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
