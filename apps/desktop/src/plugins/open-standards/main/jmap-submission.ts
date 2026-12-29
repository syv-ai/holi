import type { JmapProvider } from './jmap'
import { JmapError } from './jmap'

type PendingSend = { kind: 'jmap-send'; id: string; status: 'dispatching' | 'uncertain' }
const queues = new Map<string, Promise<void>>()

export async function submitDraft(
  provider: JmapProvider,
  draftId: string,
  signal: AbortSignal,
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
    if (pending.some((item) => isPending(item, draftId)))
      throw new JmapError('submissionUncertain', 'conflict')
    const marker: PendingSend = { kind: 'jmap-send', id: draftId, status: 'dispatching' }
    await provider.ctx.setProviderSyncPending('mail', provider.scope.account, [...pending, marker])
    let uncertain = false
    try {
      const identities = await provider.client.call<{ list: { id: string; email?: string }[] }>(
        'Identity/get',
        { ids: null },
        signal,
      )
      const draft = await provider.client.call<{
        list: { id: string; from?: { email: string }[]; keywords?: Record<string, boolean> }[]
      }>('Email/get', { ids: [draftId], properties: ['id', 'from', 'keywords'] }, signal)
      const email = draft.list.find((item) => item.id === draftId)
      if (!email?.keywords?.$draft) throw new JmapError('draftNotFound', 'not-found')
      const sender = email.from?.[0]?.email
      const identity = sender
        ? identities.list.find((item) => item.email === sender)
        : identities.list[0]
      if (!identity?.id) throw new JmapError('identityNotFound', 'not-found')
      const { list } = await provider.client.call<{ list: { id: string; role?: string }[] }>(
        'Mailbox/get',
        { ids: null },
        signal,
      )
      const sentId = list.find((m) => m.role === 'sent')?.id
      const draftsId = list.find((m) => m.role === 'drafts')?.id
      if (!sentId || !draftsId) throw new JmapError('mailboxNotFound', 'not-found')
      uncertain = true
      const response = await provider.client.call<{
        created?: Record<string, { id: string }>
        notCreated?: Record<string, { type: string }>
      }>(
        'EmailSubmission/set',
        {
          create: { submission: { emailId: draftId, identityId: identity.id } },
          onSuccessUpdateEmail: {
            '#submission': {
              [`mailboxIds/${sentId}`]: true,
              [`mailboxIds/${draftsId}`]: null,
              'keywords/$draft': null,
            },
          },
        },
        signal,
      )
      if (!response.created?.submission?.id) {
        const failure = response.notCreated?.submission?.type
        if (!failure) throw new JmapError('submissionResponseUncertain')
        uncertain = false
        throw new JmapError(failure)
      }
      await provider.ctx.setProviderSyncPending(
        'mail',
        provider.scope.account,
        pending.filter((item) => !isPending(item, draftId)),
      )
    } catch (error) {
      await provider.ctx.setProviderSyncPending('mail', provider.scope.account, [
        ...pending.filter((item) => !isPending(item, draftId)),
        ...(!uncertain ? [] : [{ ...marker, status: 'uncertain' as const }]),
      ])
      if (uncertain)
        throw new JmapError(
          'uncertain',
          'conflict',
          'Delivery is uncertain. Check Sent before sending again.',
        )
      throw error
    }
  } finally {
    release()
    if (queues.get(key) === tail) queues.delete(key)
  }
}

function isPending(value: unknown, id: string): value is PendingSend {
  return (
    !!value &&
    typeof value === 'object' &&
    (value as PendingSend).kind === 'jmap-send' &&
    (value as PendingSend).id === id
  )
}
