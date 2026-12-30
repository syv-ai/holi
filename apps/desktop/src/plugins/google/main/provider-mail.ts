import { headerOf } from './gmail-mime'
import { GoogleWriteUncertainError } from './api'
import type { GoogleApi } from './api'
import type { MailDraft } from '@holi/shared'
import type { ProviderRegistration } from '../../../main/plugin-api'
import { fetchLabelNamesStrict } from './labels'
import {
  archiveThread,
  unarchiveThread,
  trashThread,
  untrashThread,
  setThreadRead,
  setThreadStarred,
  fetchThreadMetadata,
  fetchMessageAttachments,
  listThreadIds,
  readThread,
  saveDraft,
  sendDraft,
  readDraft,
  sendInThread,
  sendMessage,
} from './gmail'
import type { GoogleProvider } from './provider'
import { draftFingerprint, type ScheduledSends } from './scheduled-send'
import { googleOperation } from './provider'

const BASE = 'https://gmail.googleapis.com/gmail/v1/users/me'
const folders = [
  { id: 'INBOX', name: 'Inbox', role: 'inbox' },
  { id: 'SENT', name: 'Sent', role: 'sent' },
  { id: 'DRAFT', name: 'Drafts', role: 'drafts' },
  { id: 'TRASH', name: 'Trash', role: 'trash' },
  { id: 'SPAM', name: 'Spam', role: 'spam' },
] as const

export function mailOperations(
  provider: GoogleProvider,
  scheduled?: { scheduledSends: ScheduledSends; accountSub: string | null },
): ProviderRegistration<'mail'>['operations'] {
  const scoped = <T extends { id: string }>(resource: T) => ({ ...provider.scope, ...resource })
  const fromMail = (draft: Pick<MailDraft, 'to' | 'cc' | 'bcc' | 'subject' | 'bodyText'>) => ({
    to: draft.to.map(({ address }) => address),
    cc: draft.cc.map(({ address }) => address),
    bcc: draft.bcc.map(({ address }) => address),
    subject: draft.subject,
    body: draft.bodyText,
  })
  const attachmentsFor = async (
    api: GoogleApi,
    draft: { attachments: readonly Pick<MailDraft['attachments'][number], 'id' | 'parentId'>[] },
  ) =>
    Promise.all(
      draft.attachments.map(async (reference) => {
        const parts = await fetchMessageAttachments(api, reference.parentId)
        const match = parts.find((part) => part.attachmentId === reference.id)
        if (!match) throw new Error('Google draft attachment reference is unavailable')
        return match
      }),
    )
  const operations = {
    folders: googleOperation<'mail', 'folders'>(provider, async () =>
      folders.map((folder) => scoped(folder)),
    ),
    labels: googleOperation<'mail', 'labels'>(provider, async (api) => {
      const names = await fetchLabelNamesStrict(api)
      return [...names].map(([id, name]) => scoped({ id, name }))
    }),
    threads: googleOperation<'mail', 'threads'>(provider, async (api, request) => {
      const page = await listThreadIds(api, {
        labelIds: request.folderId ? [request.folderId] : undefined,
        query: request.query,
        pageToken: request.cursor,
        limit: request.limit,
      })
      const names = await fetchLabelNamesStrict(api)
      const threads = await fetchThreadMetadata(api, page.ids, new Set(page.ids), {
        failOnTransient: true,
      })
      return {
        items: threads.flatMap((thread) => {
          if (thread.kind === 'not-found') return []
          if (thread.kind !== 'readable') throw new Error('Unreadable thread metadata')
          const labelIds = [...new Set(thread.messages.flatMap((m) => m.labelIds ?? []))]
          return [
            scoped({
              id: thread.id,
              subject: headerOf(thread.messages[0]?.payload, 'Subject') ?? '',
              messageIds: thread.messages.flatMap((m) => (m.id ? [m.id] : [])),
              folderIds: labelIds.filter((id) => folders.some((f) => f.id === id)),
              labelIds: labelIds.filter((id) => names.has(id)),
              unread: labelIds.includes('UNREAD'),
            }),
          ]
        }),
        nextCursor: page.nextPageToken,
      }
    }),
    messages: googleOperation<'mail', 'messages'>(provider, async (api, request) => {
      const thread = await readThread(api, request.threadId)
      const names = await fetchLabelNamesStrict(api)
      return Promise.all(
        thread.messages.map(async (message) => {
          const attachmentParts = message.attachments.length
            ? await fetchMessageAttachments(api, message.id)
            : []
          return scoped({
            id: message.id,
            threadId: thread.id,
            from: {
              address: message.from.email,
              ...(message.from.name ? { name: message.from.name } : {}),
            },
            to: message.to.map(({ email, name }) => ({
              address: email,
              ...(name ? { name } : {}),
            })),
            cc: message.cc.map(({ email, name }) => ({
              address: email,
              ...(name ? { name } : {}),
            })),
            bcc: message.bcc.map(({ email, name }) => ({
              address: email,
              ...(name ? { name } : {}),
            })),
            subject: thread.subject,
            sentAt: message.date,
            bodyText: message.body,
            attachments: attachmentParts.map(({ attachmentId, filename, mimeType, data }) => ({
              ...provider.scope,
              id: attachmentId!,
              parentId: message.id,
              filename,
              mediaType: mimeType,
              size: Buffer.byteLength(data, 'base64'),
            })),
            folderIds: message.labelIds.filter((id) => folders.some((folder) => folder.id === id)),
            labelIds: message.labelIds.filter((id) => names.has(id)),
          })
        }),
      )
    }),
    createDraft: googleOperation<'mail', 'createDraft'>(provider, async (api, request) => {
      const mail = fromMail(request.draft)
      const attachments = await attachmentsFor(api, request.draft)
      const saved = await saveDraft(
        api,
        { ...mail, attachments },
        {
          ...(request.draft.threadId ? { threadId: request.draft.threadId } : {}),
        },
      )
      if (!saved.id)
        throw new GoogleWriteUncertainError(new Error('Google did not return a draft ID'))
      return { ...request.draft, id: saved.id, ...provider.scope }
    }),
    reviewDraft: googleOperation<'mail', 'reviewDraft'>(provider, async (api, request) => {
      const draft = await readDraft(api, request.draftId)
      return {
        fingerprint: draftFingerprint(draft),
        sender: draft.from ?? '',
        to: draft.to.map(({ email }) => email),
        cc: draft.cc.map(({ email }) => email),
        bcc: draft.bcc.map(({ email }) => email),
        subject: draft.subject,
        body: draft.text,
        attachments: draft.attachments.map(({ filename }) => filename),
      }
    }),
    send: googleOperation<'mail', 'send'>(provider, async (api, request) => {
      if (typeof request.draftId === 'string') {
        const draftId = request.draftId
        const { expectedFingerprint } = request
        const work = async () => {
          if (
            expectedFingerprint !== undefined &&
            draftFingerprint(await readDraft(api, draftId)) !== expectedFingerprint
          )
            throw new Error('The Gmail draft changed after review; review it again before sending')
          const sent = await sendDraft(api, draftId)
          if (!sent.id)
            throw new GoogleWriteUncertainError(
              new Error('Google did not confirm the sent message'),
            )
        }
        if (scheduled?.accountSub) {
          await scheduled.scheduledSends.leaving(scheduled.accountSub, draftId, 'send', work, {
            mayHaveGone: false,
          })
        } else await work()
      } else {
        const mail = fromMail(request.draft)
        const attachments = await attachmentsFor(api, request.draft)
        const outgoing = { ...mail, attachments }
        const sent = request.draft.threadId
          ? await sendInThread(api, request.draft.threadId, outgoing)
          : await sendMessage(api, outgoing)
        if (!sent.id)
          throw new GoogleWriteUncertainError(new Error('Google did not confirm the sent message'))
      }
    }),
    triage: googleOperation<'mail', 'triage'>(provider, async (api, { action, threadId }) => {
      switch (action) {
        case 'archive':
          return archiveThread(api, threadId)
        case 'restore':
          return unarchiveThread(api, threadId)
        case 'trash':
          return trashThread(api, threadId)
        case 'untrash':
          return untrashThread(api, threadId)
        case 'read':
        case 'unread':
          return setThreadRead(api, threadId, action === 'read')
        case 'star':
        case 'unstar':
          return setThreadStarred(api, threadId, action === 'star')
      }
    }),
    historyCheckpoint: googleOperation<'mail', 'historyCheckpoint'>(provider, async (api) => {
      const profile = await api.get<{ historyId?: string }>(`${BASE}/profile`)
      if (!profile.historyId) throw new Error('Google did not return a mail history checkpoint')
      return profile.historyId
    }),
    historyChanges: googleOperation<'mail', 'historyChanges'>(provider, async (api, request) => {
      try {
        const page = await api.get<{
          history?: {
            messagesAdded?: { message?: { threadId?: string } }[]
            messagesDeleted?: { message?: { threadId?: string } }[]
            labelsAdded?: { message?: { threadId?: string }; labelIds?: string[] }[]
            labelsRemoved?: { message?: { threadId?: string }; labelIds?: string[] }[]
          }[]
          historyId?: string
          nextPageToken?: string
        }>(`${BASE}/history`, { startHistoryId: request.checkpoint, pageToken: request.cursor })
        const changed = new Set<string>()
        const labels: { threadId: string; added: string[]; removed: string[] }[] = []
        for (const record of page.history ?? []) {
          for (const entry of record.messagesAdded ?? []) {
            if (entry.message?.threadId) changed.add(entry.message.threadId)
          }
          for (const entry of record.messagesDeleted ?? []) {
            if (entry.message?.threadId) changed.add(entry.message.threadId)
          }
          for (const [entries, side] of [
            [record.labelsAdded ?? [], 'added'],
            [record.labelsRemoved ?? [], 'removed'],
          ] as const) {
            for (const entry of entries) {
              if (!entry.message?.threadId) continue
              changed.add(entry.message.threadId)
              const row = labels.find((item) => item.threadId === entry.message!.threadId) ?? {
                threadId: entry.message.threadId,
                added: [],
                removed: [],
              }
              if (!labels.includes(row)) labels.push(row)
              row[side].push(...(entry.labelIds ?? []))
            }
          }
        }
        return {
          checkpoint: page.nextPageToken
            ? request.checkpoint
            : (page.historyId ?? request.checkpoint),
          changes: [...changed].map((threadId) => ({ threadId })),
          deletedThreadIds: [],
          labelChanges: labels,
          nextCursor: page.nextPageToken ?? null,
          expired: false,
        }
      } catch (error) {
        if (error instanceof Error && 'status' in error && error.status === 404)
          return {
            checkpoint: request.checkpoint,
            changes: [],
            deletedThreadIds: [],
            labelChanges: [],
            nextCursor: null,
            expired: true,
          }
        throw error
      }
    }),
  }
  return operations as ProviderRegistration<'mail'>['operations']
}
