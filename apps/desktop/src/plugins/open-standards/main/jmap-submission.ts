import { createHash } from 'node:crypto'
import type { JmapProvider } from './jmap'
import { JmapError } from './jmap'
import { jmapMethodResponses } from './jmap-client'

type PendingSend = {
  kind: 'jmap-send'
  id: string
  status: 'dispatching' | 'uncertain' | 'submitted'
  submissionId?: string
}
const queues = new Map<string, Promise<void>>()

export async function submitDraft(
  provider: JmapProvider,
  draftId: string,
  signal: AbortSignal,
  expectedFingerprint?: string,
): Promise<void> {
  const key = `${provider.scope.provider}:${provider.scope.account}`
  const previous = queues.get(key) ?? Promise.resolve()
  let release!: () => void
  const current = new Promise<void>((resolve) => {
    release = resolve
  })
  const tail = previous.then(() => current)
  queues.set(key, tail)
  await previous
  try {
    const pending = await provider.ctx.providerSyncPending('mail', provider.scope.account)
    const existing = pending.find((item) => isPending(item, draftId))
    if (existing) {
      if (existing.status !== 'submitted' || !existing.submissionId)
        throw new JmapError(
          'submissionUncertain',
          'uncertain',
          'Delivery may have completed. Check Sent before sending again.',
        )
      const mailboxes = await getMailboxes(provider, signal)
      await fileSubmittedDraft(provider, draftId, mailboxes.sentId, mailboxes.draftsId, signal)
      await provider.ctx.setProviderSyncPending(
        'mail',
        provider.scope.account,
        pending.filter((item) => !isPending(item, draftId)),
      )
      return
    }

    const identities = await provider.client.call<{ list: { id: string; email?: string }[] }>(
      'Identity/get',
      { ids: null },
      signal,
    )
    const draft = await provider.client.call<{
      list: {
        id: string
        from?: { email: string }[]
        to?: { email?: string }[]
        cc?: { email?: string }[]
        bcc?: { email?: string }[]
        subject?: string
        textBody?: { partId: string }[]
        bodyValues?: Record<string, { value: string }>
        attachments?: {
          blobId: string
          name?: string
          type?: string
          size?: number
          cid?: string
        }[]
        keywords?: Record<string, boolean>
      }[]
    }>(
      'Email/get',
      {
        ids: [draftId],
        properties: [
          'id',
          'from',
          'to',
          'cc',
          'bcc',
          'subject',
          'textBody',
          'bodyValues',
          'attachments',
          'keywords',
        ],
        fetchTextBodyValues: true,
      },
      signal,
    )
    const email = draft.list.find((item) => item.id === draftId)
    if (!email?.keywords?.$draft) throw new JmapError('draftNotFound', 'not-found')
    const sender = email.from?.length === 1 ? email.from[0]?.email : undefined
    const identity = sender
      ? identities.list.find((item) => item.email === sender)
      : identities.list.length === 1
        ? identities.list[0]
        : undefined
    const resolvedSender = sender ?? identity?.email
    if (!identity?.id || (email.from && email.from.length !== 1))
      throw new JmapError('identityNotFound', 'not-found')
    if (expectedFingerprint && !resolvedSender) throw new JmapError('identityNotFound', 'not-found')
    if (expectedFingerprint) {
      const content = {
        sender: resolvedSender,
        to: (email.to ?? []).map((item) => item.email ?? ''),
        cc: (email.cc ?? []).map((item) => item.email ?? ''),
        bcc: (email.bcc ?? []).map((item) => item.email ?? ''),
        subject: email.subject ?? '',
        body: (email.textBody ?? [])
          .map((part) => email.bodyValues?.[part.partId]?.value ?? '')
          .join('\n'),
        attachments: (email.attachments ?? []).map((part) => [
          part.blobId,
          part.name,
          part.type,
          part.size,
          part.cid,
        ]),
      }
      const fingerprint = createHash('sha256').update(JSON.stringify(content)).digest('hex')
      if (fingerprint !== expectedFingerprint) throw new JmapError('draftChanged', 'conflict')
    }
    const mailboxes = await getMailboxes(provider, signal)

    const marker: PendingSend = { kind: 'jmap-send', id: draftId, status: 'dispatching' }
    await provider.ctx.setProviderSyncPending('mail', provider.scope.account, [...pending, marker])
    let response: {
      created?: Record<string, { id: string }>
      notCreated?: Record<string, { type: string }>
      [jmapMethodResponses]?: unknown[]
    }
    try {
      response = await provider.client.call(
        'EmailSubmission/set',
        {
          create: { submission: { emailId: draftId, identityId: identity.id } },
          onSuccessUpdateEmail: {
            '#submission': {
              [`mailboxIds/${mailboxes.sentId}`]: true,
              [`mailboxIds/${mailboxes.draftsId}`]: null,
              'keywords/$draft': null,
            },
          },
        },
        signal,
      )
    } catch (error) {
      if (
        error instanceof JmapError &&
        [
          'revoked',
          'permission-denied',
          'rate-limited',
          'unsupported',
          'not-found',
          'invalid-input',
        ].includes(error.code)
      ) {
        await clearPending(provider, pending, draftId)
        throw error
      }
      await savePending(provider, pending, { ...marker, status: 'uncertain' })
      throw new JmapError(
        'uncertain',
        'uncertain',
        'Delivery is uncertain. Check Sent before sending again.',
      )
    }
    if (!response?.created?.submission?.id) {
      const failure = response?.notCreated?.submission?.type
      if (!failure) {
        await savePending(provider, pending, { ...marker, status: 'uncertain' })
        throw new JmapError(
          'uncertain',
          'uncertain',
          'Delivery is uncertain. Check Sent before sending again.',
        )
      }
      await clearPending(provider, pending, draftId)
      throw new JmapError(failure)
    }
    const submissionId = response.created.submission.id
    const implicit = response[jmapMethodResponses]?.find(
      (item) => Array.isArray(item) && item[0] === 'Email/set' && item[2] === 'holi-0',
    )
    const result = Array.isArray(implicit) && isRecord(implicit[1]) ? implicit[1] : {}
    if (!isRecord(result.updated) || !(draftId in result.updated)) {
      await savePending(provider, pending, {
        ...marker,
        status: 'submitted',
        submissionId,
      })
      throw new JmapError(
        'filingFailed',
        'submitted',
        'Sent, filing incomplete. Do not send again.',
      )
    }
    await clearPending(provider, pending, draftId)
  } finally {
    release()
    if (queues.get(key) === tail) queues.delete(key)
  }
}

async function getMailboxes(provider: JmapProvider, signal: AbortSignal) {
  const { list } = await provider.client.call<{ list: { id: string; role?: string }[] }>(
    'Mailbox/get',
    { ids: null },
    signal,
  )
  const sentId = list.find((mailbox) => mailbox.role === 'sent')?.id
  const draftsId = list.find((mailbox) => mailbox.role === 'drafts')?.id
  if (!sentId || !draftsId) throw new JmapError('mailboxNotFound', 'not-found')
  return { sentId, draftsId }
}

async function fileSubmittedDraft(
  provider: JmapProvider,
  draftId: string,
  sentId: string,
  draftsId: string,
  signal: AbortSignal,
) {
  const result = await provider.client.call<{
    updated?: Record<string, unknown>
    notUpdated?: Record<string, { type?: string }>
  }>(
    'Email/set',
    {
      update: {
        [draftId]: {
          [`mailboxIds/${sentId}`]: true,
          [`mailboxIds/${draftsId}`]: null,
          'keywords/$draft': null,
        },
      },
    },
    signal,
  )
  if (!result.updated || !(draftId in result.updated))
    throw new JmapError(result.notUpdated?.[draftId]?.type ?? 'filingFailed', 'conflict')
}

async function clearPending(provider: JmapProvider, pending: unknown[], draftId: string) {
  await provider.ctx.setProviderSyncPending(
    'mail',
    provider.scope.account,
    pending.filter((item) => !isPending(item, draftId)),
  )
}

async function savePending(provider: JmapProvider, pending: unknown[], marker: PendingSend) {
  await provider.ctx.setProviderSyncPending('mail', provider.scope.account, [
    ...pending.filter((item) => !isPending(item, marker.id)),
    marker,
  ])
}

function isPending(value: unknown, id: string): value is PendingSend {
  return (
    !!value &&
    typeof value === 'object' &&
    (value as PendingSend).kind === 'jmap-send' &&
    (value as PendingSend).id === id
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
