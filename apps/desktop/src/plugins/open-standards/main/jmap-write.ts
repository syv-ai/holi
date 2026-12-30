import type { MailDraft } from '@holi/shared'
import { createHash } from 'node:crypto'
import type { JmapProvider, MailHandlers } from './jmap'
import { JmapError, result } from './jmap'
import { submitDraft } from './jmap-submission'

type Email = {
  id: string
  mailboxIds: Record<string, boolean>
  keywords?: Record<string, boolean>
  from?: { name?: string; email?: string }[]
  to?: { name?: string; email?: string }[]
  cc?: { name?: string; email?: string }[]
  bcc?: { name?: string; email?: string }[]
  subject?: string
  textBody?: { partId: string }[]
  bodyValues?: Record<string, { value: string }>
  attachments?: { blobId: string; name?: string; type?: string; size?: number; cid?: string }[]
}
type Mailbox = { id: string; role?: string }
type Identity = { id: string; email?: string; name?: string }
type DraftRecord = Omit<MailDraft, 'id' | 'vault' | 'provider' | 'account'>

const roleNames = {
  inbox: ['inbox'],
  sent: ['sent'],
  drafts: ['drafts'],
  archive: ['archive'],
  trash: ['trash'],
  spam: ['junk'],
} as const

export function writeOperations(provider: JmapProvider): MailHandlers {
  const request = <T>(method: string, args: Record<string, unknown>, signal: AbortSignal) =>
    provider.client.call<T>(method, args, signal)
  const mailboxes = async (signal: AbortSignal) =>
    (await request<{ list: Mailbox[] }>('Mailbox/get', { ids: null }, signal)).list ?? []
  const findMessages = async (threadId: string, signal: AbortSignal) => {
    const response = await request<{ list: { id: string; emailIds: string[] }[] }>(
      'Thread/get',
      { ids: [threadId], properties: ['id', 'emailIds'] },
      signal,
    )
    const ids = response.list?.find((thread) => thread.id === threadId)?.emailIds ?? []
    if (!ids.length) throw new JmapError('notFound', 'not-found')
    for (let attempt = 0; attempt < 5; attempt++) {
      const messages: Email[] = []
      const states = new Set<string>()
      for (let offset = 0; offset < ids.length; offset += provider.client.maxObjectsInGet) {
        const batch = await request<{ list: Email[]; state: string }>(
          'Email/get',
          {
            ids: ids.slice(offset, offset + provider.client.maxObjectsInGet),
            properties: ['id', 'mailboxIds', 'keywords'],
          },
          signal,
        )
        messages.push(...(batch.list ?? []))
        if (batch.state) states.add(batch.state)
      }
      if (states.size === 1 && messages.length === ids.length)
        return { list: messages, state: [...states][0] }
    }
    throw new JmapError('stateMismatch', 'conflict')
  }
  const roleId = async (role: keyof typeof roleNames, signal: AbortSignal) => {
    const available = await mailboxes(signal)
    const mailbox = available.find((item) => item.role === roleNames[role][0])
    if (!mailbox) throw new JmapError('mailboxNotFound', 'not-found')
    return mailbox.id
  }
  const patchThread = async (
    threadId: string,
    build: (email: Email, available: Mailbox[]) => Record<string, unknown>,
    signal: AbortSignal,
  ) => {
    for (let attempt = 0; attempt < 5; attempt++) {
      const current = await findMessages(threadId, signal)
      const available = await mailboxes(signal)
      let state = current.state
      try {
        for (
          let offset = 0;
          offset < current.list.length;
          offset += provider.client.maxObjectsInSet
        ) {
          const batch = current.list.slice(offset, offset + provider.client.maxObjectsInSet)
          const update = Object.fromEntries(
            batch.map((email) => [email.id, build(email, available)]),
          )
          const response = await request<{
            updated?: Record<string, unknown>
            notUpdated?: Record<string, { type: string }>
            newState?: string
          }>('Email/set', { ifInState: state, update }, signal)
          const failure = Object.values(response.notUpdated ?? {})[0]
          if (failure) throw new JmapError(failure.type)
          if (Object.keys(response.updated ?? {}).length !== batch.length)
            throw new JmapError('emailUpdateFailed')
          if (response.newState) state = response.newState
        }
        return
      } catch (error) {
        if (!(error instanceof JmapError) || error.type !== 'stateMismatch') throw error
      }
    }
    throw new JmapError('stateMismatch', 'conflict')
  }
  const identities = async (signal: AbortSignal) =>
    (await request<{ list: Identity[] }>('Identity/get', { ids: null }, signal)).list ?? []
  const reviewedDraft = async (draftId: string, signal: AbortSignal) => {
    const [response, availableIdentities] = await Promise.all([
      request<{ list: Email[] }>(
        'Email/get',
        {
          ids: [draftId],
          properties: [
            'id',
            'keywords',
            'from',
            'to',
            'cc',
            'bcc',
            'subject',
            'textBody',
            'bodyValues',
            'attachments',
          ],
          fetchTextBodyValues: true,
        },
        signal,
      ),
      identities(signal),
    ])
    const draft = response.list?.find((item) => item.id === draftId)
    if (!draft?.keywords?.$draft) throw new JmapError('draftNotFound', 'not-found')
    const sender = draft.from?.length === 1 ? draft.from[0]?.email : undefined
    const resolvedSender =
      sender ?? (availableIdentities.length === 1 ? availableIdentities[0]?.email : undefined)
    if (
      !resolvedSender ||
      (sender && !availableIdentities.some((identity) => identity.email === sender)) ||
      (draft.from && draft.from.length !== 1)
    )
      throw new JmapError('identityNotFound', 'not-found')
    const body = (draft.textBody ?? [])
      .map((part) => draft.bodyValues?.[part.partId]?.value ?? '')
      .join('\n')
    const attachments = (draft.attachments ?? []).map(
      (part) =>
        `${part.name ?? ''} (${part.type ?? 'application/octet-stream'}, ${part.size ?? 0} bytes)`,
    )
    const content = {
      sender: resolvedSender,
      to: (draft.to ?? []).map((item) => item.email ?? ''),
      cc: (draft.cc ?? []).map((item) => item.email ?? ''),
      bcc: (draft.bcc ?? []).map((item) => item.email ?? ''),
      subject: draft.subject ?? '',
      body,
      attachments: (draft.attachments ?? []).map((part) => [
        part.blobId,
        part.name,
        part.type,
        part.size,
        part.cid,
      ]),
    }
    return {
      ...content,
      attachments: attachments,
      fingerprint: createHash('sha256').update(JSON.stringify(content)).digest('hex'),
    }
  }
  const setDraft = async (draft: DraftRecord, signal: AbortSignal) => {
    const draftMailbox = await roleId('drafts', signal)
    const availableIdentities = await identities(signal)
    if (availableIdentities.length !== 1 || !availableIdentities[0]?.email)
      throw new JmapError('identityNotFound', 'not-found')
    const sender = availableIdentities[0]
    const attachments = await resolveAttachments(draft, provider, signal)
    const email: Record<string, unknown> = {
      mailboxIds: { [draftMailbox]: true },
      keywords: { $draft: true },
      from: [{ email: sender.email, ...(sender.name ? { name: sender.name } : {}) }],
      to: draft.to.map(({ address, name }) => ({ email: address, ...(name ? { name } : {}) })),
      cc: draft.cc.map(({ address, name }) => ({ email: address, ...(name ? { name } : {}) })),
      bcc: draft.bcc.map(({ address, name }) => ({ email: address, ...(name ? { name } : {}) })),
      subject: draft.subject,
      textBody: [{ partId: 'body', type: 'text/plain' }],
      bodyValues: { body: { value: draft.bodyText } },
      attachments,
    }
    if (draft.threadId) {
      const threads = await request<{ list: { id: string; emailIds: string[] }[] }>(
        'Thread/get',
        { ids: [draft.threadId] },
        signal,
      )
      const last = threads.list.find((t) => t.id === draft.threadId)?.emailIds.at(-1)
      if (!last) throw new JmapError('notFound', 'not-found')
      const messages = await request<{ list: { messageId?: string[]; references?: string[] }[] }>(
        'Email/get',
        { ids: [last], properties: ['messageId', 'references'] },
        signal,
      )
      const parent = messages.list[0]
      if (parent?.messageId?.length) {
        email.inReplyTo = parent.messageId
        email.references = [...(parent.references ?? []), ...parent.messageId]
      }
    }
    const saved = await request<{
      created?: Record<string, { id: string }>
      notCreated?: Record<string, { type: string }>
    }>('Email/set', { create: { draft: email } }, signal)
    const id = saved.created?.draft?.id
    if (!id) throw new JmapError(saved.notCreated?.draft?.type ?? 'draftCreationFailed')
    return { ...draft, ...provider.scope, id }
  }
  const handlers: MailHandlers = {}
  if (provider.writable) {
    handlers.triage = (input, signal) =>
      result(async () => {
        await patchThread(
          input.threadId,
          (email, available) => {
            const patch: Record<string, unknown> = {}
            const idFor = (role: keyof typeof roleNames) =>
              available.find((item) => item.role === roleNames[role][0])?.id
            const remove = (role: keyof typeof roleNames) => {
              const id = idFor(role)
              if (id) patch[`mailboxIds/${id}`] = null
            }
            const add = (role: keyof typeof roleNames) => {
              const id = idFor(role)
              if (!id) throw new JmapError('mailboxNotFound', 'not-found')
              patch[`mailboxIds/${id}`] = true
            }
            const memberships = Object.keys(email.mailboxIds ?? {}).filter(
              (id) => email.mailboxIds?.[id],
            )
            const addWithinLimit = (role: keyof typeof roleNames, removing: string[]) => {
              const id = idFor(role)
              if (!id) throw new JmapError('mailboxNotFound', 'not-found')
              const limit = provider.maxMailboxesPerEmail
              const resultingCount = memberships.filter(
                (mailboxId) => !removing.includes(mailboxId),
              ).length
              if (!memberships.includes(id) && limit !== undefined && resultingCount >= limit)
                throw new JmapError('maxMailboxesPerEmail', 'conflict')
              patch[`mailboxIds/${id}`] = true
            }
            switch (input.action) {
              case 'archive':
                remove('inbox')
                if (idFor('archive')) addWithinLimit('archive', [idFor('inbox') ?? ''])
                break
              case 'restore':
                add('inbox')
                remove('archive')
                break
              case 'trash': {
                const trash = idFor('trash')
                if (!trash) throw new JmapError('mailboxNotFound', 'not-found')
                for (const id of memberships) if (id !== trash) patch[`mailboxIds/${id}`] = null
                patch[`mailboxIds/${trash}`] = true
                break
              }
              case 'untrash':
                remove('trash')
                addWithinLimit('inbox', [idFor('trash') ?? ''])
                break
              case 'read':
                patch['keywords/$seen'] = true
                break
              case 'unread':
                patch['keywords/$seen'] = null
                break
              case 'star':
                patch['keywords/$flagged'] = true
                break
              case 'unstar':
                patch['keywords/$flagged'] = null
                break
            }
            return patch
          },
          signal,
        )
      })
    if (provider.submission)
      handlers.createDraft = (input, signal) => result(async () => setDraft(input.draft, signal))
    if (provider.submission) {
      handlers.reviewDraft = (input, signal) => result(() => reviewedDraft(input.draftId, signal))
      handlers.send = (input, signal) =>
        result(async () => {
          const id = input.draftId ?? (await setDraft(input.draft, signal)).id
          if (input.draftId && input.expectedFingerprint) {
            const current = await reviewedDraft(id, signal)
            if (current.fingerprint !== input.expectedFingerprint)
              throw new JmapError('draftChanged', 'conflict')
          }
          await submitDraft(provider, id, signal, input.expectedFingerprint)
        })
    }
  }
  return handlers
}

async function resolveAttachments(
  draft: Pick<MailDraft, 'attachments'>,
  provider: JmapProvider,
  signal: AbortSignal,
) {
  const attachments = []
  for (const reference of draft.attachments) {
    const response = await provider.client.call<{
      list: {
        id: string
        attachments?: { blobId: string; partId?: string; name?: string; type?: string }[]
      }[]
    }>('Email/get', { ids: [reference.parentId], properties: ['id', 'attachments'] }, signal)
    const source = response.list?.find((email) => email.id === reference.parentId)
    const part = source?.attachments?.find((item) => (item.partId ?? item.blobId) === reference.id)
    if (!part) throw new JmapError('attachmentNotFound', 'invalid-input')
    attachments.push({
      blobId: part.blobId,
      name: part.name ?? '',
      type: part.type ?? 'application/octet-stream',
    })
  }
  return attachments
}
