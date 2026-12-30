import { expect, it, vi } from 'vitest'
import { providerRecovery } from '@holi/shared'
import type { JmapProvider } from '../main/jmap'
import { submitDraft } from '../main/jmap-submission'
import { JmapError } from '../main/jmap'
import { jmapMethodResponses } from '../main/jmap-client'

function harness(responses: Record<string, unknown> = {}) {
  let pending: unknown[] = (responses.pending as unknown[]) ?? []
  const calls: string[] = []
  const provider = {
    scope: { provider: 'open-standards', account: 'mail' },
    ctx: {
      providerSyncPending: async () => pending,
      setProviderSyncPending: async (_kind: string, _account: string, next: unknown[]) => {
        pending = next
      },
    },
    client: {
      maxObjectsInGet: 10,
      maxObjectsInSet: 10,
      call: vi.fn(async (method: string) => {
        calls.push(method)
        if (method === 'Identity/get') return { list: [{ id: 'identity', email: 'a@test' }] }
        if (method === 'Email/get')
          return {
            list: [{ id: 'draft', from: [{ email: 'a@test' }], keywords: { $draft: true } }],
          }
        if (method === 'Mailbox/get')
          return {
            list: [
              { id: 'sent', role: 'sent' },
              { id: 'drafts', role: 'drafts' },
            ],
          }
        if (method === 'EmailSubmission/set') {
          if (responses.submission instanceof Error) throw responses.submission
          return responses.submission
        }
        if (method === 'Email/set') return responses.filing ?? { updated: { draft: null } }
        throw new Error(`Unexpected ${method}`)
      }),
    },
    writable: true,
    submission: true,
  } as unknown as JmapProvider
  return { provider, calls, pending: () => pending }
}

const created = { created: { submission: { id: 'submission' } } }

it('preflights before claiming and preserves successful submission when filing fails', async () => {
  const app = harness({
    submission: {
      ...created,
      [jmapMethodResponses]: [
        ['EmailSubmission/set', { ...created }, 'holi-0'],
        ['Email/set', { notUpdated: { draft: { type: 'stateMismatch' } } }, 'holi-0'],
      ],
    },
    filing: { notUpdated: { draft: { type: 'stateMismatch' } } },
  })
  await expect(
    submitDraft(app.provider, 'draft', new AbortController().signal),
  ).rejects.toMatchObject({
    type: 'filingFailed',
    code: 'submitted',
  })
  expect(app.calls).toEqual(['Identity/get', 'Email/get', 'Mailbox/get', 'EmailSubmission/set'])
  expect(app.pending()).toMatchObject([
    { kind: 'jmap-send', id: 'draft', status: 'submitted', submissionId: 'submission' },
  ])
  expect(providerRecovery({ code: 'submitted', message: 'detail' }, 'send')).toMatchObject({
    message: 'Sent, filing incomplete. Do not send again.',
    action: 'verify',
    next: 'Reconcile filing only; do not submit the message again.',
  })
})

it('reconciles a confirmed submission before trying to read its vanished draft', async () => {
  const app = harness({
    pending: [{ kind: 'jmap-send', id: 'draft', status: 'submitted', submissionId: 'sent' }],
    filing: { updated: { draft: null } },
  })
  await expect(
    submitDraft(app.provider, 'draft', new AbortController().signal),
  ).resolves.toBeUndefined()
  expect(app.calls).toEqual(['Mailbox/get', 'Email/set'])
  expect(app.pending()).toEqual([])
})

it('retries filing only after a confirmed submission', async () => {
  const app = harness({
    submission: {
      ...created,
      [jmapMethodResponses]: [
        ['EmailSubmission/set', { ...created }, 'holi-0'],
        ['Email/set', { notUpdated: { draft: { type: 'stateMismatch' } } }, 'holi-0'],
      ],
    },
    filing: { updated: { draft: null } },
  })
  await expect(
    submitDraft(app.provider, 'draft', new AbortController().signal),
  ).rejects.toBeDefined()
  app.calls.length = 0
  await expect(
    submitDraft(app.provider, 'draft', new AbortController().signal),
  ).resolves.toBeUndefined()
  expect(app.calls).toEqual(['Mailbox/get', 'Email/set'])
  expect(app.pending()).toEqual([])
})

it('preserves a classified refusal without marking delivery uncertain', async () => {
  const failure = new JmapError('rate-limited', 'rate-limited', 'Wait before retrying.', 5000)
  const app = harness({ submission: failure })
  await expect(submitDraft(app.provider, 'draft', new AbortController().signal)).rejects.toBe(
    failure,
  )
  expect(app.pending()).toEqual([])
})

it('keeps a confirmed submission filing-only when the implicit result is missing', async () => {
  const app = harness({ submission: created })
  await expect(
    submitDraft(app.provider, 'draft', new AbortController().signal),
  ).rejects.toMatchObject({
    type: 'filingFailed',
    code: 'submitted',
  })
  expect(app.pending()).toMatchObject([{ kind: 'jmap-send', id: 'draft', status: 'submitted' }])
  app.calls.length = 0
  await submitDraft(app.provider, 'draft', new AbortController().signal)
  expect(app.calls).toEqual(['Mailbox/get', 'Email/set'])
})

it('does not claim a draft when preflight is cancelled', async () => {
  const app = harness()
  const controller = new AbortController()
  app.provider.client.call = vi.fn(async (method: string) => {
    if (method === 'Identity/get') controller.abort()
    throw new Error('cancelled')
  })
  await expect(submitDraft(app.provider, 'draft', controller.signal)).rejects.toBeDefined()
  expect(app.pending()).toEqual([])
})

it('accepts a confirmed submission and filing with the same method call id', async () => {
  const app = harness({
    submission: {
      ...created,
      [jmapMethodResponses]: [
        ['EmailSubmission/set', created, 'holi-0'],
        ['Email/set', { updated: { draft: null } }, 'holi-0'],
      ],
    },
  })
  await expect(
    submitDraft(app.provider, 'draft', new AbortController().signal),
  ).resolves.toBeUndefined()
  expect(app.pending()).toEqual([])
})
