import { expect, it, vi } from 'vitest'
import type { JmapProvider } from '../main/jmap'
import { readOperations } from '../main/jmap-read'
import { ProviderSyncError } from '../../../main/plugin-api'

it('maps queried emails to threads and scopes page cursors to their query', async () => {
  const calls: { method: string; args: Record<string, unknown> }[] = []
  const client = {
    maxObjectsInGet: 50,
    maxObjectsInSet: 50,
    call: vi.fn(async (method: string, args: Record<string, unknown>) => {
      calls.push({ method, args })
      if (method === 'Email/query')
        return {
          ids: ['a-message', 'b-message', 'c-message'].slice(
            Number(args.position),
            Number(args.position) + Number(args.limit),
          ),
          total: 3,
        }
      if (method === 'Email/get')
        return {
          list: (args.ids as string[]).map((id) => ({
            id,
            subject: 'New arrival',
            mailboxIds: { work: true },
            keywords: {},
            threadId: id[0] === 'a' ? 'thread-a' : id[0] === 'b' ? 'thread-b' : 'thread-c',
          })),
        }
      return { list: [] }
    }),
  }
  const ctx = {
    refreshProviderSync: vi.fn(async (_binding, _adapter, _signal) => ({
      emails: [
        {
          id: 'a-message',
          threadId: 'thread-a',
          mailboxIds: { inbox: true, work: true },
          keywords: { $seen: true },
          subject: 'A',
        },
        {
          id: 'b-message',
          threadId: 'thread-b',
          mailboxIds: { inbox: true },
          keywords: {},
          subject: 'B',
        },
      ],
    })),
    providerSyncRead: vi.fn(async () => null),
  }
  const provider = {
    scope: { vault: 'vault', provider: 'open-standards', account: 'account' },
    bindingId: 'binding',
    ctx,
    client,
    writable: true,
    submission: false,
  } as unknown as JmapProvider
  const operations = readOperations(provider)
  const first = await operations.threads!(
    { folderId: 'inbox', query: 'hello', limit: 2 },
    new AbortController().signal,
  )
  expect(first).toMatchObject({
    ok: true,
    value: {
      items: [
        { id: 'thread-a', folderIds: ['inbox', 'work'], unread: false },
        { id: 'thread-b', folderIds: ['inbox'], unread: true },
      ],
    },
  })
  if (!first.ok) throw new Error('thread query failed')
  const cursor = first.value.nextCursor
  expect(cursor).toBeTruthy()
  await operations.threads!(
    { folderId: 'work', query: 'hello', cursor: cursor ?? undefined, limit: 2 },
    new AbortController().signal,
  )
  expect(
    calls.filter(({ method }) => method === 'Email/query').map(({ args }) => args.position),
  ).toEqual([0, 0])
  expect(ctx.refreshProviderSync).toHaveBeenCalledTimes(2)
  const next = await operations.threads!(
    { folderId: 'inbox', query: 'hello', cursor: cursor ?? undefined, limit: 2 },
    new AbortController().signal,
  )
  expect(next).toMatchObject({
    ok: true,
    value: {
      items: [
        { id: 'thread-c', subject: 'New arrival', messageIds: ['c-message'], folderIds: ['work'] },
      ],
    },
  })
})

it('batches thread reads, preserves thread order, and exposes readable HTML and distinct attachment parts', async () => {
  const requests: string[][] = []
  const provider = {
    scope: { vault: 'vault', provider: 'open-standards', account: 'account' },
    bindingId: 'binding',
    ctx: {
      refreshProviderSync: vi.fn(async () => ({ emails: [] })),
      providerSyncRead: vi.fn(async () => null),
    },
    client: {
      maxObjectsInGet: 1,
      maxObjectsInSet: 1,
      call: vi.fn(async (method: string, args: Record<string, unknown>) => {
        if (method === 'Thread/get')
          return { list: [{ id: 'thread', emailIds: ['first', 'second'] }] }
        requests.push(args.ids as string[])
        const id = (args.ids as string[])[0]
        return {
          list: [
            {
              id,
              threadId: 'thread',
              mailboxIds: { inbox: true },
              from: [{ email: id === 'first' ? 'first@example.com' : 'second@example.com' }],
              htmlBody: [{ partId: 'html' }],
              bodyValues: { html: { value: '<p>Hello <b>world</b></p>' } },
              attachments: [{ blobId: 'same-blob', partId: `${id}-part`, name: `${id}.txt` }],
            },
          ],
        }
      }),
    },
    writable: true,
    submission: false,
  } as unknown as JmapProvider
  const messages = await readOperations(provider).messages!(
    { threadId: 'thread' },
    new AbortController().signal,
  )
  expect(requests).toEqual([['first'], ['second']])
  expect(messages).toMatchObject({
    ok: true,
    value: [
      {
        id: 'first',
        from: { address: 'first@example.com' },
        bodyText: 'Hello world',
        attachments: [{ id: 'first-part' }],
      },
      {
        id: 'second',
        from: { address: 'second@example.com' },
        attachments: [{ id: 'second-part' }],
      },
    ],
  })
})

it('preserves host sync errors as provider operation failures', async () => {
  const provider = {
    scope: { vault: 'vault', provider: 'open-standards', account: 'account' },
    bindingId: 'binding',
    ctx: {
      refreshProviderSync: vi.fn(async () => {
        throw new ProviderSyncError({
          code: 'rate-limited',
          message: 'Provider is throttling requests',
          retryAfterMs: 4000,
        })
      }),
      providerSyncRead: vi.fn(async () => null),
    },
    client: { maxObjectsInGet: 2, maxObjectsInSet: 2, call: vi.fn() },
    writable: true,
    submission: false,
  } as unknown as JmapProvider
  const result = await readOperations(provider).threads!({}, new AbortController().signal)
  expect(result).toMatchObject({
    ok: false,
    error: { code: 'rate-limited', retryAfterMs: 4000 },
  })
})

it('rejects listing and history when the host cannot refresh its JMAP snapshot', async () => {
  const provider = {
    scope: { vault: 'vault', provider: 'open-standards', account: 'account' },
    bindingId: 'binding',
    ctx: {
      refreshProviderSync: vi.fn(async () => null),
      providerSyncRead: vi.fn(async () => ({ value: { emails: [] }, cursor: 'old-state' })),
    },
    client: { maxObjectsInGet: 2, maxObjectsInSet: 2, call: vi.fn() },
    writable: true,
    submission: false,
  } as unknown as JmapProvider
  const operations = readOperations(provider)
  const signal = new AbortController().signal
  const listing = await operations.threads!({}, signal)
  expect(listing).toMatchObject({ ok: false })
  const history = await operations.historyChanges!({ checkpoint: 'old-state' }, signal)
  expect(history).toMatchObject({ ok: false })
})
