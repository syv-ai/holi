import { describe, expect, it } from 'vitest'
import { GoogleApi } from '../main/api'
import { mailOperations } from '../main/provider-mail'
import { draftFingerprint } from '../main/scheduled-send'

const scope = { vault: 'vault', provider: 'google', account: 'account' }
const emptyDraftFingerprint = draftFingerprint({
  draftId: 'draft',
  threadId: null,
  from: null,
  replyTo: null,
  to: [],
  cc: [],
  bcc: [],
  subject: '',
  markdown: null,
  html: null,
  text: '',
  foreign: true,
  attachments: [],
})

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
      vault: 'untrusted-vault',
      provider: 'untrusted-provider',
      account: 'untrusted-account',
      to: [{ address: 'ada@example.test' }],
      cc: [],
      bcc: [],
      subject: 'Hello',
      bodyText: 'A message',
      attachments: [],
    }
    expect(await operations.createDraft!({ draft }, new AbortController().signal)).toMatchObject({
      ok: true,
      value: { ...draft, id: 'draft-1', ...scope },
    })
    expect(
      await operations.send!(
        { draftId: 'draft-1', expectedFingerprint: emptyDraftFingerprint },
        new AbortController().signal,
      ),
    ).toEqual({
      ok: true,
      value: undefined,
    })
    expect(requests.map((request) => new URL(request).pathname)).toEqual([
      '/gmail/v1/users/me/drafts',
      '/gmail/v1/users/me/drafts/draft-1',
      '/gmail/v1/users/me/drafts/send',
    ])
  })

  it('refuses to send a draft whose reviewed fingerprint no longer matches', async () => {
    const requests: string[] = []
    const api = new GoogleApi({
      accessToken: async () => 'opaque-token',
      fetch: async (input) => {
        requests.push(String(input))
        if (String(input).includes('/drafts/draft-1'))
          return Response.json({
            id: 'draft-1',
            message: {
              id: 'message-1',
              threadId: 'thread-1',
              payload: {
                mimeType: 'text/plain',
                headers: [
                  { name: 'From', value: 'ada@example.test' },
                  { name: 'To', value: 'bo@example.test' },
                  { name: 'Subject', value: 'Changed' },
                ],
                body: { data: 'Q2VyaWZpZWQgYm9keQ==' },
              },
            },
          })
        return Response.json({ id: 'sent-1' })
      },
    })
    const operations = mailOperations({ scope, api: () => api })

    const result = await operations.send!(
      { draftId: 'draft-1', expectedFingerprint: 'reviewed-before-change' },
      new AbortController().signal,
    )

    expect(result).toMatchObject({ ok: false })
    expect(requests.some((request) => request.endsWith('/drafts/send'))).toBe(false)
  })

  it('surfaces a missing Gmail send acknowledgement as an uncertain failure', async () => {
    const api = new GoogleApi({
      accessToken: async () => 'opaque-token',
      fetch: async () => Response.json({}),
    })
    const operations = mailOperations({ scope, api: () => api })

    expect(
      await operations.send!(
        { draftId: 'draft-unknown', expectedFingerprint: emptyDraftFingerprint },
        new AbortController().signal,
      ),
    ).toMatchObject({
      ok: false,
      error: { code: 'uncertain' },
    })
  })

  it('routes provider draft sends through the scheduled-send leave guard', async () => {
    const requests: string[] = []
    const api = new GoogleApi({
      accessToken: async () => 'opaque-token',
      fetch: async (input) => {
        requests.push(String(input))
        return Response.json({ id: 'sent-3' })
      },
    })
    const leaving: { account: string; draft: string; how: string; mayHaveGone: boolean }[] = []
    const scheduledSends = {
      leaving: async (
        account: string,
        draft: string,
        how: string,
        work: () => Promise<unknown>,
        options: { mayHaveGone?: boolean },
      ) => {
        leaving.push({ account, draft, how, mayHaveGone: options.mayHaveGone === true })
        return work()
      },
    }
    const operations = mailOperations(
      { scope, api: () => api },
      { scheduledSends: scheduledSends as never, accountSub: 'google-sub' },
    )

    expect(
      await operations.send!(
        { draftId: 'draft-3', expectedFingerprint: emptyDraftFingerprint },
        new AbortController().signal,
      ),
    ).toEqual({
      ok: true,
      value: undefined,
    })
    expect(leaving).toEqual([
      { account: 'google-sub', draft: 'draft-3', how: 'send', mayHaveGone: false },
    ])
    expect(requests.map((request) => new URL(request).pathname)).toEqual([
      '/gmail/v1/users/me/drafts/draft-3',
      '/gmail/v1/users/me/drafts/send',
    ])
  })

  it('keeps inline attachment references usable when creating a provider draft', async () => {
    const api = new GoogleApi({
      accessToken: async () => 'opaque-token',
      fetch: async (input, init) => {
        const url = new URL(String(input))
        if (url.pathname.endsWith('/threads/t1'))
          return Response.json({
            id: 't1',
            messages: [
              {
                id: 'm1',
                threadId: 't1',
                labelIds: [],
                payload: {
                  mimeType: 'multipart/mixed',
                  parts: [
                    {
                      mimeType: 'application/octet-stream',
                      filename: 'file.bin',
                      body: { data: 'AQID', size: 3 },
                    },
                  ],
                },
              },
            ],
          })
        if (url.pathname.endsWith('/messages/m1'))
          return Response.json({
            id: 'm1',
            threadId: 't1',
            payload: {
              mimeType: 'multipart/mixed',
              parts: [
                {
                  mimeType: 'application/octet-stream',
                  filename: 'file.bin',
                  body: { data: 'AQID', size: 3 },
                },
              ],
            },
          })
        if (url.pathname.endsWith('/drafts') && init?.method === 'POST')
          return Response.json({ id: 'draft-2' })
        return Response.json({})
      },
    })
    const operations = mailOperations({ scope, api: () => api })
    const messages = await operations.messages!({ threadId: 't1' }, new AbortController().signal)
    expect(messages).toMatchObject({
      ok: true,
      value: [{ attachments: [{ id: 'm1:part:0.0', parentId: 'm1', size: 3 }] }],
    })
    const attachment = (
      messages as { ok: true; value: { attachments: { id: string; parentId: string }[] }[] }
    ).value[0]!.attachments[0]!
    const created = await operations.createDraft!(
      {
        draft: {
          to: [],
          cc: [],
          bcc: [],
          subject: 'Attached',
          bodyText: '',
          attachments: [{ id: attachment.id, parentId: attachment.parentId }],
        },
      },
      new AbortController().signal,
    )
    expect(created).toMatchObject({ ok: true, value: { id: 'draft-2', ...scope } })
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
