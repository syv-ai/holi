import type { MailAttachment, MailFolder, MailMessage } from '@holi/shared'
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
  bodyValues?: Record<string, { value: string }>
  attachments?: {
    blobId: string
    name?: string
    type?: string
    size?: number
    cid?: string
    disposition?: string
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
  const withSync = async (signal: AbortSignal) =>
    provider.ctx.refreshProviderSync(
      { kind: 'mail', account: provider.scope.account, bindingId: provider.bindingId },
      historyAdapter(provider),
      signal,
    ) as Promise<Snapshot | null>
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
        const threadIds = [...new Set(metadata.map((email) => email.threadId))]
        const threadEmails = new Map<string, Email[]>()
        for (const id of threadIds) threadEmails.set(id, [])
        for (const email of snapshot?.emails ?? []) {
          const group = threadEmails.get(email.threadId)
          if (group) group.push(email)
        }
        const items = threadIds.map((id) => {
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
            unread: emails.some((email) => !email.keywords?.$seen),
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
        const snapshot = await withSync(signal)
        const thread = await request<{ list: { id: string; emailIds: string[] }[] }>(
          'Thread/get',
          { ids: [input.threadId] },
          signal,
        )
        const ids = thread.list?.[0]?.emailIds ?? []
        const emails = snapshot?.emails.filter((email) => ids.includes(email.id)) ?? []
        const response = await request<{ list: Email[] }>(
          'Email/get',
          {
            ids,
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
              'bodyValues',
              'attachments',
            ],
            fetchTextBodyValues: true,
          },
          signal,
        )
        return (response.list ?? emails).map((email) => {
          const bodyText = (email.textBody ?? [])
            .map((part) => email.bodyValues?.[part.partId]?.value ?? '')
            .join('\n')
          const attachments: MailAttachment[] = (email.attachments ?? []).map((part) =>
            scoped(provider, {
              id: part.blobId,
              parentId: email.id,
              filename: part.name ?? '',
              mediaType: part.type ?? 'application/octet-stream',
              ...(part.size === undefined ? {} : { size: part.size }),
              ...(part.cid ? { contentId: part.cid } : {}),
              inline: part.disposition === 'inline',
            }),
          )
          return scoped(provider, {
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
            labelIds: active(email.keywords),
          }) satisfies MailMessage
        })
      }),
    historyCheckpoint: (_input, signal) =>
      result(async () => {
        const response = await request<{ state: string }>(
          'Email/get',
          { ids: [], properties: ['id'] },
          signal,
        )
        return response.state
      }),
    historyChanges: (input, signal) =>
      result(async () => {
        const changed = new Set<string>()
        const deleted = new Set<string>()
        const initial = input.cursor
          ? (JSON.parse(Buffer.from(input.cursor, 'base64url').toString()) as {
              state: string
              changed: string[]
              deleted: string[]
            })
          : { state: input.checkpoint, changed: [], deleted: [] }
        let state = initial.state
        let changedIds = [...initial.changed]
        let deletedIds = [...initial.deleted]
        let more = true
        while (more) {
          let page: {
            oldState: string
            newState: string
            hasMoreChanges: boolean
            created: string[]
            updated: string[]
            destroyed: string[]
          }
          try {
            page = await request(
              'Email/changes',
              { sinceState: state, maxChanges: provider.client.maxObjectsInGet },
              signal,
            )
          } catch (error) {
            if (
              error instanceof Error &&
              'type' in error &&
              (error as { type: string }).type === 'cannotCalculateChanges'
            )
              return {
                checkpoint: input.checkpoint,
                changes: [],
                deletedThreadIds: [],
                labelChanges: [],
                nextCursor: null,
                expired: true,
              }
            throw error
          }
          if (page.oldState !== state)
            throw new Error('JMAP Email/changes returned an unexpected oldState')
          if (page.oldState !== state)
            throw new Error('JMAP Email/changes returned an unexpected oldState')
          changedIds.push(...page.created, ...page.updated)
          deletedIds.push(...page.destroyed)
          if (page.hasMoreChanges && page.newState === state)
            throw new Error('JMAP Email/changes did not advance')
          state = page.newState
          more = page.hasMoreChanges
        }
        const ids = [...new Set([...changedIds, ...deletedIds])]
        const emails = ids.length
          ? (
              await request<{ list: { id: string; threadId: string }[] }>(
                'Email/get',
                { ids: [...new Set(changedIds)], properties: ['id', 'threadId'] },
                signal,
              )
            ).list
          : []
        emails?.forEach((email) => changed.add(email.threadId))
        if (deletedIds.length) {
          const old = await provider.ctx.providerSyncRead('mail', provider.scope.account)
          const snapshot = old?.value as Snapshot | undefined
          for (const id of deletedIds) {
            const previous = snapshot?.emails.find((email) => email.id === id)
            if (previous) {
              const destroyed = new Set(deletedIds)
              const survivors = snapshot?.emails.some(
                (email) =>
                  !destroyed.has(email.id) &&
                  email.id !== id &&
                  email.threadId === previous.threadId,
              )
              if (!survivors) deleted.add(previous.threadId)
              else changed.add(previous.threadId)
            }
          }
        }
        return {
          checkpoint: state,
          changes: [...changed].map((threadId) => ({ threadId })),
          deletedThreadIds: [...deleted],
          labelChanges: [],
          nextCursor: null,
          expired: false,
        }
      }),
  } satisfies MailHandlers
}
