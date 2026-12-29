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
