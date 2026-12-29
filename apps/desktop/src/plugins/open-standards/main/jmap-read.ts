import type { MailAttachment, MailFolder, MailMessage } from '@holi/shared'
import { Parser } from 'htmlparser2'
import type { JmapProvider, MailHandlers } from './jmap'
import { result } from './jmap'
import { historyAdapter } from './jmap-sync'

type Email = {
  id: string
  threadId: string
  mailboxIds: Record<string, boolean>
  keywords?: Record<string, boolean>
  from?: { name?: string; email?: string }[]
  to?: { name?: string; email?: string }[]
  cc?: { name?: string; email?: string }[]
  bcc?: { name?: string; email?: string }[]
  subject?: string
  receivedAt?: string
  sentAt?: string
  textBody?: { partId: string }[]
  htmlBody?: { partId: string }[]
  bodyValues?: Record<string, { value: string }>
  attachments?: {
    blobId: string
    name?: string
    type?: string
    size?: number
    cid?: string
    disposition?: string
    partId?: string
  }[]
}

type Snapshot = { emails: Email[] }
type Mailbox = { id: string; name: string; role?: MailFolder['role'] }
type PageCursor = { query: string; folder: string; position: number }

const contact = (rows: Email['from']) =>
  (rows ?? []).map(({ name, email }) => ({ address: email ?? '', ...(name ? { name } : {}) }))
const scoped = <T extends { id: string }>(provider: JmapProvider, value: T) => ({
  ...provider.scope,
  ...value,
})
const active = (map: Record<string, boolean> | undefined) =>
  Object.keys(map ?? {}).filter((key) => map?.[key])
const plainText = (html: string) => {
  const chunks: string[] = []
  const parser = new Parser({ ontext: (text) => chunks.push(text) })
  parser.write(html)
  parser.end()
  return chunks.join('').replace(/\s+/g, ' ').trim()
}
const decodeCursor = (cursor: string | undefined, query: string, folder: string): number => {
  if (!cursor) return 0
  try {
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString()) as PageCursor
    if (
      value.query !== query ||
      value.folder !== folder ||
      !Number.isSafeInteger(value.position) ||
      value.position < 0
    )
      return 0
    return value.position
  } catch {
    return 0
  }
}
const encodeCursor = (query: string, folder: string, position: number) =>
  Buffer.from(JSON.stringify({ query, folder, position })).toString('base64url')

export function readOperations(provider: JmapProvider): MailHandlers {
  const request = async <T>(method: string, args: Record<string, unknown>, signal: AbortSignal) =>
    provider.client.call<T>(method, args, signal)
  const withSync = async (signal: AbortSignal) => {
    const snapshot = (await provider.ctx.refreshProviderSync(
      { kind: 'mail', account: provider.scope.account, bindingId: provider.bindingId },
      historyAdapter(provider),
      signal,
    )) as Snapshot | null
    if (!snapshot) throw new Error('JMAP snapshot refresh failed')
    return snapshot
  }
  return {
    folders: (_input, signal) =>
      result(async () => {
        const response = await request<{ list: Mailbox[] }>('Mailbox/get', { ids: null }, signal)
        return (response.list ?? []).map((mailbox) =>
          scoped(provider, {
            id: mailbox.id,
            name: mailbox.name,
            ...(mailbox.role ? { role: mailbox.role } : {}),
          }),
        )
      }),
    threads: (input, signal) =>
      result(async () => {
        const folderId = input.folderId ?? ''
        const query = input.query ?? ''
        const snapshot = await withSync(signal)
        const position = decodeCursor(input.cursor, query, folderId)
        const limit = Math.max(1, Math.min(input.limit ?? 50, 200))
        const pageLimit = Math.min(limit, provider.client.maxObjectsInGet)
        const response = await request<{ ids: string[]; total?: number }>(
          'Email/query',
          {
            filter: {
              ...(folderId ? { inMailbox: folderId } : {}),
              ...(query ? { text: query } : {}),
            },
            sort: [{ property: 'receivedAt', isAscending: false }],
            position,
            collapseThreads: true,
            calculateTotal: true,
            limit: pageLimit,
          },
          signal,
        )
        const ids = response.ids ?? []
        const metadata: Email[] = []
        for (let offset = 0; offset < ids.length; offset += provider.client.maxObjectsInGet) {
          const batch = await request<{ list: Email[] }>(
            'Email/get',
            {
              ids: ids.slice(offset, offset + provider.client.maxObjectsInGet),
              properties: ['id', 'threadId'],
            },
            signal,
          )
          metadata.push(...(batch.list ?? []))
        }
        const metadataById = new Map(metadata.map((email) => [email.id, email]))
        const missingIds = ids.filter((id) => !metadataById.has(id))
        for (
          let offset = 0;
          offset < missingIds.length;
          offset += provider.client.maxObjectsInGet
        ) {
          const batch = await request<{ list: Email[] }>(
            'Email/get',
            {
              ids: missingIds.slice(offset, offset + provider.client.maxObjectsInGet),
              properties: ['id', 'threadId'],
            },
            signal,
          )
          for (const email of batch.list ?? []) metadataById.set(email.id, email)
        }
        const completeThreadIds = [
          ...new Set(ids.map((id) => metadataById.get(id)?.threadId).filter(Boolean)),
        ] as string[]
        const threadEmails = new Map<string, Email[]>()
        for (const id of completeThreadIds) threadEmails.set(id, [])
        for (const email of snapshot.emails) {
          const group = threadEmails.get(email.threadId)
          if (group) group.push(email)
        }
        const items = completeThreadIds.map((id) => {
          const emails = threadEmails.get(id) ?? []
          const folderIds = [...new Set(emails.flatMap((email) => active(email.mailboxIds)))]
          const labelIds = [...new Set(emails.flatMap((email) => active(email.keywords)))]
          return scoped(provider, {
            id,
            subject: emails[0]?.subject ?? '',
            messageIds: (snapshot?.emails ?? [])
              .filter((email) => email.threadId === id)
              .map((email) => email.id),
            folderIds,
            labelIds,
            unread: emails.some((email) => !email.keywords?.$seen && !email.keywords?.$draft),
          })
        })
        const total = response.total ?? position + ids.length + (ids.length === pageLimit ? 1 : 0)
        const nextPosition = position + ids.length
        return {
          items,
          nextCursor:
            ids.length > 0 && nextPosition < total
              ? encodeCursor(query, folderId, nextPosition)
              : null,
        }
      }),
    messages: (input, signal) =>
      result(async () => {
        await withSync(signal)
        const thread = await request<{ list: { id: string; emailIds: string[] }[] }>(
          'Thread/get',
          { ids: [input.threadId] },
          signal,
        )
        const ids = thread.list?.[0]?.emailIds ?? []
        const emailById = new Map<string, Email>()
        for (let offset = 0; offset < ids.length; offset += provider.client.maxObjectsInGet) {
          const batchIds = ids.slice(offset, offset + provider.client.maxObjectsInGet)
          const response = await request<{ list: Email[] }>(
            'Email/get',
            {
              ids: batchIds,
              properties: [
                'id',
                'threadId',
                'mailboxIds',
                'keywords',
                'from',
                'to',
                'cc',
                'bcc',
                'subject',
                'receivedAt',
                'sentAt',
                'textBody',
                'htmlBody',
                'bodyValues',
                'attachments',
              ],
              fetchTextBodyValues: true,
              fetchHTMLBodyValues: true,
            },
            signal,
          )
          for (const email of response.list ?? []) emailById.set(email.id, email)
        }
        return ids.flatMap((id) => {
          const email = emailById.get(id)
          if (!email) return []
          const bodyText =
            (email.textBody ?? [])
              .map((part) => email.bodyValues?.[part.partId]?.value ?? '')
              .join('\n') ||
            (email.htmlBody ?? [])
              .map((part) => plainText(email.bodyValues?.[part.partId]?.value ?? ''))
              .filter(Boolean)
              .join('\n')
          const attachments: MailAttachment[] = (email.attachments ?? []).map((part) =>
            scoped(provider, {
              id: part.partId ?? part.blobId,
              parentId: email.id,
              filename: part.name ?? '',
              mediaType: part.type ?? 'application/octet-stream',
              ...(part.size === undefined ? {} : { size: part.size }),
              ...(part.cid ? { contentId: part.cid } : {}),
              inline: part.disposition === 'inline',
            }),
          )
          return [
            scoped(provider, {
              id: email.id,
              threadId: email.threadId,
              from: contact(email.from)[0] ?? { address: '' },
              to: contact(email.to),
              cc: contact(email.cc),
              bcc: contact(email.bcc),
              subject: email.subject ?? '',
              ...(email.sentAt ? { sentAt: email.sentAt } : {}),
              ...(email.receivedAt ? { receivedAt: email.receivedAt } : {}),
              bodyText,
              attachments,
              folderIds: active(email.mailboxIds),
              labelIds: active(email.keywords).map((label) => (label === '$junk' ? 'spam' : label)),
            }) satisfies MailMessage,
          ]
        })
      }),
    historyCheckpoint: (_input, signal) =>
      result(async () => {
        await withSync(signal)
        const state = await provider.ctx.providerSyncRead('mail', provider.scope.account)
        if (!state?.cursor) throw new Error('JMAP sync did not retain its checkpoint')
        return state.cursor
      }),
    historyChanges: (input, signal) =>
      result(async () => {
        const before = await provider.ctx.providerSyncRead('mail', provider.scope.account)
        const oldSnapshot = before?.value as Snapshot | undefined
        if (!oldSnapshot || before?.cursor !== input.checkpoint)
          return {
            checkpoint: input.checkpoint,
            changes: [],
            deletedThreadIds: [],
            labelChanges: [],
            nextCursor: null,
            expired: true,
          }
        await withSync(signal)
        const after = await provider.ctx.providerSyncRead('mail', provider.scope.account)
        if (!after) throw new Error('JMAP history refresh failed')
        if (!after?.cursor) throw new Error('JMAP sync did not retain its checkpoint')
        const nextSnapshot = after.value as Snapshot
        const oldById = new Map(oldSnapshot.emails.map((email) => [email.id, email]))
        const nextById = new Map(nextSnapshot.emails.map((email) => [email.id, email]))
        const changed = new Set<string>()
        const deleted = new Set<string>()
        for (const [id, email] of nextById) {
          const previous = oldById.get(id)
          if (!previous || JSON.stringify(previous) !== JSON.stringify(email))
            changed.add(email.threadId)
        }
        for (const [id, email] of oldById) {
          if (!nextById.has(id)) {
            if (nextSnapshot.emails.some((survivor) => survivor.threadId === email.threadId))
              changed.add(email.threadId)
            else deleted.add(email.threadId)
          }
        }
        return {
          checkpoint: after.cursor,
          changes: [...changed].map((threadId) => ({ threadId })),
          deletedThreadIds: [...deleted],
          labelChanges: [],
          nextCursor: null,
          expired: false,
        }
      }),
  } satisfies MailHandlers
}
