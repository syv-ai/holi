import type { MailDraft } from '@holi/shared'
import type { ProviderRegistration } from '../../../main/plugin-api'
import { fetchLabelNamesStrict } from './labels'
import { createDraft, listThreads, readThread, sendDraft, sendMessage } from './gmail'
import type { GoogleProvider } from './provider'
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
): ProviderRegistration<'mail'>['operations'] {
  const scoped = <T extends { id: string }>(resource: T) => ({ ...provider.scope, ...resource })
  const fromMail = (draft: Pick<MailDraft, 'to' | 'cc' | 'bcc' | 'subject' | 'bodyText'>) => ({
    to: draft.to.map(({ address }) => address),
    cc: draft.cc.map(({ address }) => address),
    bcc: draft.bcc.map(({ address }) => address),
    subject: draft.subject,
    body: draft.bodyText,
  })
  return {
    folders: googleOperation(provider, async () => folders.map((folder) => scoped(folder))),
    labels: googleOperation(provider, async (api) => {
      const names = await fetchLabelNamesStrict(api)
      return [...names].map(([id, name]) => scoped({ id, name }))
    }),
    threads: googleOperation(provider, async (api, request) => {
      const page = await listThreads(api, {
        mailbox: request.folderId === 'SENT' ? 'sent' : 'inbox',
        query: request.query,
        pageToken: request.cursor,
        limit: request.limit,
      })
      const names = await fetchLabelNamesStrict(api)
      const idsByName = new Map([...names].map(([id, name]) => [name, id]))
      return {
        items: page.threads.map((thread) => {
          const labelIds = thread.labels.flatMap((name) => {
            const id = idsByName.get(name)
            return id ? [id] : []
          })
          return scoped({
            id: thread.id,
            subject: thread.subject,
            messageIds: thread.messageIds ?? [],
            folderIds: labelIds.filter((id) => folders.some((folder) => folder.id === id)),
            labelIds: labelIds.filter((id) => names.has(id)),
            unread: thread.unread,
          })
        }),
        nextCursor: page.nextPageToken,
      }
    }),
    messages: googleOperation(provider, async (api, request) => {
      const thread = await readThread(api, request.threadId)
      const names = await fetchLabelNamesStrict(api)
      return thread.messages.map((message) =>
        scoped({
          id: message.id,
          threadId: thread.id,
          from: {
            address: message.from.email,
            ...(message.from.name ? { name: message.from.name } : {}),
          },
          to: message.to.map(({ email, name }) => ({ address: email, ...(name ? { name } : {}) })),
          cc: message.cc.map(({ email, name }) => ({ address: email, ...(name ? { name } : {}) })),
          bcc: message.bcc.map(({ email, name }) => ({
            address: email,
            ...(name ? { name } : {}),
          })),
          subject: thread.subject,
          sentAt: message.date,
          bodyText: message.body,
          attachments: message.attachments.map(({ filename, mimeType, size }) => ({
            ...provider.scope,
            id: filename,
            parentId: message.id,
            filename,
            mediaType: mimeType,
            size,
          })),
          folderIds: message.labelIds.filter((id) => folders.some((folder) => folder.id === id)),
          labelIds: message.labelIds.filter((id) => names.has(id)),
        }),
      )
    }),
    createDraft: googleOperation(provider, async (api, request) => {
      const saved = await createDraft(api, fromMail(request.draft))
      if (!saved.id) throw new Error('Google did not return a draft ID')
      return scoped({ ...request.draft, id: saved.id })
    }),
    send: googleOperation(provider, async (api, request) => {
      if (typeof request.draftId === 'string') await sendDraft(api, request.draftId)
      else await sendMessage(api, fromMail(request.draft))
    }),
    historyCheckpoint: googleOperation(provider, async (api) => {
      const profile = await api.get<{ historyId?: string }>(`${BASE}/profile`)
      if (!profile.historyId) throw new Error('Google did not return a mail history checkpoint')
      return profile.historyId
    }),
    historyChanges: googleOperation(provider, async (api, request) => {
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
        const deleted = new Set<string>()
        const labels: { threadId: string; added: string[]; removed: string[] }[] = []
        for (const record of page.history ?? []) {
          for (const entry of record.messagesAdded ?? []) {
            if (entry.message?.threadId) changed.add(entry.message.threadId)
          }
          for (const entry of record.messagesDeleted ?? []) {
            if (entry.message?.threadId) deleted.add(entry.message.threadId)
          }
          for (const [entries, side] of [
            [record.labelsAdded ?? [], 'added'],
            [record.labelsRemoved ?? [], 'removed'],
          ] as const) {
            for (const entry of entries) {
              if (!entry.message?.threadId) continue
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
          deletedThreadIds: [...deleted],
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
}
