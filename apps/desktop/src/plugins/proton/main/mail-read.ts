import { ProviderSyncError, type ProviderRegistration } from '../../../main/plugin-api'
import type { MailFolder, ResourceScope } from '@holi/shared'
import { DomUtils, parseDocument } from 'htmlparser2'
import { mailId } from './cli'

const builtInFolders: [string, string, NonNullable<MailFolder['role']>][] = [
  ['0', 'Inbox', 'inbox'],
  ['8', 'Drafts', 'drafts'],
  ['7', 'Sent', 'sent'],
  ['6', 'Archive', 'archive'],
  ['3', 'Trash', 'trash'],
  ['4', 'Spam', 'spam'],
]

interface LabelRow {
  id: string
  name: string
  color?: string
  path?: string
}

interface ConversationRow {
  id: string
  subject: string
  num_messages: number
  num_unread: number
  labels: string[]
}

export interface FullMessage {
  id?: string
  conversation_id?: string
  subject: string
  mime_type?: string
  from: Record<string, unknown>
  to: Record<string, unknown>[] | null
  cc: Record<string, unknown>[] | null
  bcc: Record<string, unknown>[] | null
  time?: number
  body: string
  attachments:
    | {
        id: string
        name: string
        size: number
        mime_type: string
        disposition: string
      }[]
    | null
}

function record(value: unknown): Record<string, unknown> {
  if (value !== null && typeof value === 'object' && !Array.isArray(value))
    return value as Record<string, unknown>
  throw new Error('Proton returned invalid JSON.')
}

function rows<T>(value: unknown, noun: string): T[] {
  const found = record(value)[noun]
  if (!Array.isArray(found) || record(value).skipped)
    throw new Error('Incomplete Proton mail list.')
  return found as T[]
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

export function address(value: Record<string, unknown>) {
  const email = text(value.Address) ?? text(value.address) ?? ''
  const name = text(value.Name) ?? text(value.name)
  return name ? { address: email, name } : { address: email }
}

function cursor(
  query: string | undefined,
  folderId: string | undefined,
  limit: number,
  page: number,
  total: number,
) {
  return Buffer.from(
    JSON.stringify({ query: query ?? '', folderId: folderId ?? '', limit, page, total }),
  ).toString('base64url')
}

function readCursor(
  value: string,
  query: string | undefined,
  folderId: string | undefined,
  limit: number,
) {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'))
    const item = record(parsed)
    if (
      item.query !== (query ?? '') ||
      item.folderId !== (folderId ?? '') ||
      item.limit !== limit ||
      !Number.isSafeInteger(item.page) ||
      (item.page as number) < 1
    )
      throw new Error()
    if (!Number.isSafeInteger(item.total) || (item.total as number) < 0) throw new Error()
    return { page: item.page as number, total: item.total as number }
  } catch {
    throw new ProviderSyncError({ code: 'invalid-input', message: 'Invalid mail page cursor.' })
  }
}

export async function result<T>(work: () => Promise<T>) {
  try {
    return { ok: true as const, value: await work() }
  } catch (error) {
    const failure =
      error instanceof ProviderSyncError
        ? error.error
        : { code: 'unavailable' as const, message: 'Proton mail could not be read.' }
    return { ok: false as const, error: failure }
  }
}

export function mailReads(
  scope: ResourceScope,
  run: (args: string[], signal: AbortSignal) => Promise<unknown>,
): Pick<
  Required<ProviderRegistration<'mail'>['operations']>,
  'folders' | 'labels' | 'threads' | 'messages'
> {
  const folders = (signal: AbortSignal) =>
    run(['settings', 'folders', 'list', '--limit=0'], signal).then((value) =>
      rows<LabelRow>(value, 'folders'),
    )

  return {
    folders: async (_request, signal) =>
      result(async () => [
        ...builtInFolders.map(([id, name, role]) => ({ ...scope, id, name, role })),
        ...(await folders(signal)).map((folder) => ({
          ...scope,
          id: folder.id,
          name: folder.path || folder.name,
          role: 'custom' as const,
        })),
      ]),
    labels: async (_request, signal) =>
      result(async () =>
        rows<LabelRow>(
          await run(['settings', 'labels', 'list', '--limit=0'], signal),
          'labels',
        ).map((label) => ({
          ...scope,
          id: label.id,
          name: label.name,
          ...(label.color ? { color: label.color } : {}),
        })),
      ),
    threads: async (request, signal) =>
      result(async () => {
        const limit = Math.max(1, Math.min(150, request.limit ?? 50))
        const continuation = request.cursor
          ? readCursor(request.cursor, request.query, request.folderId, limit)
          : undefined
        const page = continuation?.page ?? 0
        const args = ['conversations', 'list', '--page', String(page), '--limit', String(limit)]
        const folder = request.folderId
        const builtIn = builtInFolders.find(([id]) => id === folder)
        args.push('--folder=' + (builtIn?.[2] ?? folder ?? (request.query ? 'all' : 'inbox')))
        if (request.query) args.push('--keyword=' + request.query)
        const listed = await run(args, signal)
        const metadata = record(listed)
        const conversations = rows<ConversationRow>(listed, 'conversations')
        if (
          metadata.page !== page ||
          metadata.page_size !== limit ||
          !Number.isSafeInteger(metadata.total) ||
          (metadata.total as number) < 0 ||
          typeof metadata.has_more !== 'boolean' ||
          metadata.count !== conversations.length ||
          conversations.length !==
            Math.max(0, Math.min(limit, (metadata.total as number) - page * limit)) ||
          metadata.has_more !== (page + 1) * limit < (metadata.total as number)
        )
          throw new Error('Proton returned invalid mail page metadata.')
        if (continuation && continuation.total !== metadata.total)
          throw new Error('Proton mail list changed while paging.')
        const ids = conversations.map((item) => item.id)
        if (ids.some((id) => typeof id !== 'string' || !id) || new Set(ids).size !== ids.length)
          throw new Error('Proton returned duplicate or invalid conversations.')
        const folderIds = new Set([
          ...builtInFolders.map(([id]) => id),
          ...(await folders(signal)).map(({ id }) => id),
        ])
        const value = conversations.map((item) => ({
          ...scope,
          id: item.id,
          subject: item.subject,
          messageIds: [],
          folderIds: item.labels.filter((id) => folderIds.has(id)),
          labelIds: item.labels.filter(
            (id) => !folderIds.has(id) && /^[A-Za-z0-9_-]{86}==$/.test(id),
          ),
          unread: item.num_unread > 0,
        }))
        return {
          items: value,
          nextCursor:
            record(listed).has_more === true
              ? cursor(request.query, request.folderId, limit, page + 1, metadata.total as number)
              : null,
        }
      }),
    messages: async (request, signal) =>
      result(async () => {
        const output = await run(
          ['conversations', 'get', '--dry-run', '--', mailId(request.threadId)],
          signal,
        )
        const object = record(output)
        const messages = rows<FullMessage>(object, 'messages')
        return messages.map((message) => ({
          ...scope,
          id: mailId(message.id),
          parentId: request.threadId,
          threadId: message.conversation_id ?? request.threadId,
          from: address(message.from),
          to: (message.to ?? []).map(address),
          ...(message.cc?.length ? { cc: message.cc.map(address) } : {}),
          ...(message.bcc?.length ? { bcc: message.bcc.map(address) } : {}),
          subject: message.subject,
          ...(message.time === undefined
            ? {}
            : { sentAt: new Date(message.time * 1000).toISOString() }),
          bodyText: message.mime_type?.startsWith('text/html')
            ? DomUtils.innerText(parseDocument(message.body))
            : message.body,
          attachments: (message.attachments ?? []).map((attachment) => ({
            ...scope,
            id: attachment.id,
            parentId: mailId(message.id),
            filename: attachment.name,
            mediaType: attachment.mime_type,
            size: attachment.size,
            inline: attachment.disposition === 'inline',
          })),
          folderIds: [],
          labelIds: [],
        }))
      }),
  }
}
