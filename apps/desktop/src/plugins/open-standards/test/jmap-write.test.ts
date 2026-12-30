import { expect, it, vi } from 'vitest'
import { JmapError, type JmapProvider } from '../main/jmap'
import { writeOperations } from '../main/jmap-write'

it('resolves a thread through Thread/get and batches its messages', async () => {
  const calls: { method: string; args: Record<string, unknown> }[] = []
  const provider = fakeProvider(
    async (method, args) => {
      calls.push({ method, args })
      if (method === 'Thread/get') return { list: [{ id: 'thread', emailIds: ['one', 'two'] }] }
      if (method === 'Email/get') {
        const messages = [
          { id: 'one', mailboxIds: { inbox: true, custom: true }, keywords: {} },
          { id: 'two', mailboxIds: { inbox: true }, keywords: {} },
        ]
        const ids = args.ids as string[]
        return { list: messages.filter((email) => ids.includes(email.id)), state: 's1' }
      }
      if (method === 'Mailbox/get')
        return {
          list: [
            { id: 'inbox', role: 'inbox' },
            { id: 'archive', role: 'archive' },
          ],
        }
      if (method === 'Email/set') {
        const update = args.update as Record<string, unknown>
        return {
          oldState: 's1',
          newState: 's2',
          updated: Object.fromEntries(Object.keys(update).map((id) => [id, null])),
        }
      }
      return {}
    },
    [],
    1,
  )

  const response = await writeOperations(provider).triage!(
    { threadId: 'thread', action: 'archive' },
    new AbortController().signal,
  )

  expect(response).toEqual({ ok: true })
  expect(calls.filter((call) => call.method === 'Email/get')).toHaveLength(1)
  expect(calls.filter((call) => call.method === 'Email/set')).toEqual([
    {
      method: 'Email/set',
      args: {
        ifInState: 's1',
        update: { one: { 'mailboxIds/inbox': null, 'mailboxIds/archive': true } },
      },
    },
    {
      method: 'Email/set',
      args: {
        ifInState: 's2',
        update: { two: { 'mailboxIds/inbox': null, 'mailboxIds/archive': true } },
      },
    },
  ])
})

it('trashes an archived message on a single-mailbox server', async () => {
  const calls: { method: string; args: Record<string, unknown> }[] = []
  const provider = fakeProvider(async (method, args) => {
    calls.push({ method, args })
    if (method === 'Thread/get') return { list: [{ id: 'thread', emailIds: ['message'] }] }
    if (method === 'Email/get')
      return { list: [{ id: 'message', mailboxIds: { archive: true }, keywords: {} }], state: 's1' }
    if (method === 'Mailbox/get')
      return {
        list: [
          { id: 'archive', role: 'archive' },
          { id: 'trash', role: 'trash' },
        ],
      }
    if (method === 'Email/set') return { updated: { message: null }, newState: 's2' }
    return {}
  })
  provider.maxMailboxesPerEmail = 1

  const response = await writeOperations(provider).triage!(
    { threadId: 'thread', action: 'trash' },
    new AbortController().signal,
  )

  expect(response).toEqual({ ok: true })
  expect(calls.find((call) => call.method === 'Email/set')?.args).toEqual({
    ifInState: 's1',
    update: { message: { 'mailboxIds/archive': null, 'mailboxIds/trash': true } },
  })
})

it('resolves forwarded attachments by part id when blobs are shared', async () => {
  const calls: { method: string; args: Record<string, unknown> }[] = []
  const provider = fakeProvider(async (method, args) => {
    calls.push({ method, args })
    if (method === 'Mailbox/get') return { list: [{ id: 'drafts', role: 'drafts' }] }
    if (method === 'Identity/get') return { list: [{ id: 'identity', email: 'me@example.com' }] }
    if (method === 'Email/get')
      return {
        list: [
          {
            id: 'source',
            attachments: [
              { blobId: 'same-blob', partId: 'part-a', name: 'first.txt' },
              { blobId: 'same-blob', partId: 'part-b', name: 'second.txt' },
            ],
          },
        ],
      }
    if (method === 'Email/set') return { created: { draft: { id: 'created' } } }
    return {}
  })

  const response = await writeOperations(provider).createDraft!(
    {
      draft: {
        to: [],
        cc: [],
        bcc: [],
        subject: '',
        bodyText: '',
        attachments: [{ id: 'part-b', parentId: 'source', name: 'second.txt' }],
      },
    } as never,
    new AbortController().signal,
  )

  expect(response.ok).toBe(true)
  const create = calls.find((call) => call.method === 'Email/set')?.args
  expect(
    (create?.create as Record<string, { attachments: unknown[] }> | undefined)?.draft?.attachments,
  ).toEqual([{ blobId: 'same-blob', name: 'second.txt', type: 'application/octet-stream' }])
})

it('includes HTML, Reply-To and sender identity in the reviewed draft snapshot', async () => {
  let draft = {
    id: 'draft-id',
    from: [{ email: 'me@example.com' }],
    replyTo: [{ email: 'reply@example.com' }],
    keywords: { $draft: true },
    to: [{ email: 'you@example.com' }],
    subject: 'hello',
    htmlBody: [{ partId: 'html' }],
    bodyValues: { html: { value: '<p>approved HTML</p>' } },
    attachments: [],
  }
  const provider = fakeProvider(async (method) => {
    if (method === 'Email/get') return { list: [draft] }
    if (method === 'Identity/get') return { list: [{ id: 'identity', email: 'me@example.com' }] }
    return {}
  })
  const handlers = writeOperations(provider)
  const reviewed = await handlers.reviewDraft!(
    { draftId: 'draft-id' },
    new AbortController().signal,
  )
  expect(reviewed.ok && reviewed.value.body).toContain('approved HTML')
  const fingerprint = reviewed.ok ? reviewed.value.fingerprint : ''
  draft = { ...draft, replyTo: [{ email: 'changed@example.com' }] }
  const changed = await handlers.send!(
    { draftId: 'draft-id', expectedFingerprint: fingerprint },
    new AbortController().signal,
  )
  expect(changed.ok).toBe(false)
})

it('refuses a reviewed draft when its content changes before submission', async () => {
  let body = 'approved body'
  let submissions = 0
  const provider = fakeProvider(async (method) => {
    if (method === 'Email/get')
      return {
        list: [
          {
            id: 'draft-id',
            from: [{ email: 'me@example.com' }],
            keywords: { $draft: true },
            to: [{ email: 'you@example.com' }],
            subject: 'hello',
            textBody: [{ partId: 'text' }],
            bodyValues: { text: { value: body } },
            attachments: [],
          },
        ],
      }
    if (method === 'Identity/get') return { list: [{ id: 'identity', email: 'me@example.com' }] }
    if (method === 'EmailSubmission/set') {
      submissions++
      return {
        created: { submission: { id: 'sent' } },
        methodResponses: [['Email/set', { updated: { 'draft-id': null } }, 'holi-0']],
      }
    }
    if (method === 'Mailbox/get')
      return {
        list: [
          { id: 'sent', role: 'sent' },
          { id: 'drafts', role: 'drafts' },
        ],
      }
    return {}
  })
  const handlers = writeOperations(provider)
  const reviewed = await handlers.reviewDraft!(
    { draftId: 'draft-id' },
    new AbortController().signal,
  )
  expect(reviewed.ok).toBe(true)
  body = 'changed body'
  const sent = await handlers.send!(
    { draftId: 'draft-id', expectedFingerprint: reviewed.ok ? reviewed.value.fingerprint : '' },
    new AbortController().signal,
  )
  expect(sent.ok).toBe(false)
  expect(submissions).toBe(0)
})

it('keeps an uncertain result after restart even if the reviewed draft disappeared', async () => {
  const provider = fakeProvider(
    async () => ({ list: [] }),
    [{ kind: 'jmap-send', id: 'missing', status: 'uncertain' }],
  )
  expect(
    await writeOperations(provider).send!(
      { draftId: 'missing', expectedFingerprint: 'reviewed' },
      new AbortController().signal,
    ),
  ).toMatchObject({ ok: false, error: { code: 'uncertain' } })
})

it('preserves an uncertain dispatch marker and blocks another submission', async () => {
  const pending: unknown[] = []
  let submissions = 0
  const provider = fakeProvider(async (method) => {
    if (method === 'Email/get')
      return {
        list: [
          {
            id: 'draft-id',
            keywords: { $draft: true },
            to: [],
            cc: [],
            bcc: [],
            subject: '',
            bodyValues: {},
          },
        ],
      }
    if (method === 'Identity/get') return { list: [{ id: 'identity' }] }
    if (method === 'Mailbox/get')
      return {
        list: [
          { id: 'sent', role: 'sent' },
          { id: 'drafts', role: 'drafts' },
        ],
      }
    if (method === 'EmailSubmission/set') {
      submissions++
      throw new JmapError('unreachable')
    }
    return {}
  }, pending)
  const send = writeOperations(provider).send!
  const request = { draftId: 'draft-id' }
  expect((await send(request, new AbortController().signal)).ok).toBe(false)
  expect(pending).toContainEqual({ kind: 'jmap-send', id: 'draft-id', status: 'uncertain' })
  expect((await send(request, new AbortController().signal)).ok).toBe(false)
  expect(submissions).toBe(1)
})

it('treats a successful HTTP response with notCreated as a failed submission', async () => {
  const pending: unknown[] = []
  let submitted = false
  const provider = fakeProvider(async (method) => {
    if (method === 'Mailbox/get')
      return {
        list: [
          { id: 'sent', role: 'sent' },
          { id: 'drafts', role: 'drafts' },
        ],
      }
    if (method === 'Email/get') return { list: [{ id: 'draft-id', keywords: { $draft: true } }] }
    if (method === 'Identity/get') return { list: [{ id: 'identity' }] }
    if (method === 'EmailSubmission/set') {
      submitted = true
      return { notCreated: { submission: { type: 'invalidEmail' } } }
    }
    return {}
  }, pending)

  const response = await writeOperations(provider).send!(
    { draftId: 'draft-id' },
    new AbortController().signal,
  )

  expect(submitted).toBe(true)
  expect(response.ok).toBe(false)
  expect(pending).toEqual([])
})

function fakeProvider(
  call: (method: string, args: Record<string, unknown>) => Promise<unknown>,
  pending: unknown[] = [],
  maxObjectsInSet = 50,
): JmapProvider {
  return {
    scope: { vault: 'vault', provider: 'open-standards', account: 'account' },
    bindingId: 'binding',
    writable: true,
    submission: true,
    client: { maxObjectsInGet: 50, maxObjectsInSet, call },
    ctx: {
      providerSyncPending: vi.fn(async () => pending),
      setProviderSyncPending: vi.fn(async (_kind, _account, next) => {
        pending.splice(0, pending.length, ...next)
      }),
    },
  } as unknown as JmapProvider
}
