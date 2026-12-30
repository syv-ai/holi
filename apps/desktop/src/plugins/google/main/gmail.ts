import { decodeHTMLStrict } from 'entities'
import { Parser } from 'htmlparser2'
import {
  GoogleApiError,
  GoogleResourceDecodeError,
  GoogleResourceTimeoutError,
  GoogleWriteUncertainError,
  type GoogleApi,
} from './api'
import { cleanMailText } from './mail-text'
import { fetchLabelNames, fetchLabelNamesStrict } from './labels'
import {
  calendarMimeMethod,
  CalendarScanError,
  createMimeWalk,
  headerOf,
  isCalendarPart,
  type RawPart,
} from './gmail-mime'
import {
  normalizeMessageIds,
  parseAddress,
  parseAddresses,
  parseHeaderParameters,
  type MailAddress,
} from './gmail-headers'
import {
  fetchFullThread,
  GMAIL_BASE as BASE,
  isGmailMessageId,
  threadMessages,
  type RawMessage,
  type RawThread,
} from './gmail-thread'
import { mapPooled } from './map-pooled'
import type { MailListResult } from './mail-list-types'
import { buildRfc822, toBase64Url, type MailPart, type OutgoingMail } from './mime'

export type MailCategory = 'primary' | 'social' | 'promotions' | 'updates' | 'forums'

export interface MailThreadSummary {
  id: string
  subject: string
  from: MailAddress
  date: string
  previewDate?: string
  snippet: string
  unread: boolean
  answered: boolean
  messageCount: number
  webUrl: string
  starred: boolean
  important: boolean
  hasDraft: boolean
  category: MailCategory | null
  labels: string[]
  unsubscribeUrl: string | null
  hasInvite: boolean
  replied: boolean
  lastReplyAt: string | null
  addressedAs: 'to' | 'cc' | 'neither' | 'unknown' | null
  automated: boolean
  automationUnknown?: boolean
  detailsPending?: boolean
  needsReply: boolean
}

interface MailAttachment {
  filename: string
  mimeType: string
  size: number
}

interface MailMessage {
  id: string
  from: MailAddress
  to: MailAddress[]
  cc: MailAddress[]
  bcc: MailAddress[]
  date: string
  attachments: MailAttachment[]
  labelIds: string[]
  hasCalendarPayload: boolean
  body: string
  html: string | null
  inlineImages: Record<string, { mimeType: string; data: string }>
}

type AgentMailMessage = Omit<
  MailMessage,
  'html' | 'hasCalendarPayload' | 'inlineImages' | 'labelIds'
>

export interface AgentMailThread {
  id: string
  subject: string
  webUrl: string
  messages: AgentMailMessage[]
}

export interface MailThread {
  id: string
  subject: string
  webUrl: string
  messages: MailMessage[]
}

/** @public */
export function messageUrl(rfc822MessageId: string | null, threadId: string): string {
  if (rfc822MessageId === null || rfc822MessageId === '') {
    return `https://mail.google.com/mail/u/0/#all/${threadId}`
  }
  const bare = rfc822MessageId.replace(/^</, '').replace(/>$/, '')
  return `https://mail.google.com/mail/u/0/#search/${encodeURIComponent(`rfc822msgid:${bare}`)}`
}

function decodeURIComponentSafe(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function decodeBody(data: string | undefined): string {
  if (data === undefined || data === '') return ''
  try {
    return Buffer.from(data, 'base64url').toString('utf8')
  } catch {
    return ''
  }
}

/** @public */
export function bodyTextOf(payload: RawPart | undefined, { trim = true } = {}): string {
  const { plain, html, fallback } = bodyParts(payload)
  return projectText(plain, html, fallback, trim)
}

function projectText(
  plain: RawPart | null,
  html: RawPart | null,
  payload: RawPart | undefined,
  trim = true,
): string {
  if (!plain && html) return htmlToText(decodeBody(html.body?.data))
  const text = decodeBody((plain ?? payload)?.body?.data)
  return trim ? text.trim() : text
}

/** @public */
export function bodyHtmlOf(payload: RawPart | undefined): string | null {
  return decodeBody(bodyParts(payload).html?.body?.data) || null
}

type PreferredBody = { plain: RawPart | null; html: RawPart | null; fallback?: RawPart }

function considerBody(preferred: PreferredBody, part: RawPart, root: boolean, forwarded: boolean) {
  if (forwarded || part.filename || part.body?.data === undefined) return
  if (root) preferred.fallback = part
  if (part.mimeType === 'text/plain') preferred.plain ??= part
  if (part.mimeType === 'text/html') preferred.html ??= part
}

function bodyParts(payload: RawPart | undefined): PreferredBody {
  const preferred: PreferredBody = { plain: null, html: null }
  createMimeWalk()(payload, (part, location, forwarded) =>
    considerBody(preferred, part, location.path === '0', forwarded),
  )
  return preferred
}

function withoutHiddenBlocks(html: string): string {
  const opening = /<(script|style|head)/gi
  const unclosed = new Set<string>()
  let kept = ''
  let from = 0
  for (let open = opening.exec(html); open !== null; open = opening.exec(html)) {
    const name = open[1]!.toLowerCase()
    if (unclosed.has(name)) continue
    const closing = new RegExp(`</${name}>`, 'gi')
    closing.lastIndex = opening.lastIndex
    if (!closing.test(html)) {
      unclosed.add(name)
      continue
    }
    kept += html.slice(from, open.index)
    from = opening.lastIndex = closing.lastIndex
  }
  return kept + html.slice(from)
}

const replaceClosed =
  (replacement: string) =>
  (match: string, close: string): string =>
    close === '' ? match : replacement

/** @public */
export function htmlToText(html: string): string {
  const text = withoutHiddenBlocks(html)
    .replace(/<!--[\s\S]*?(-->|$)/g, replaceClosed(''))
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|blockquote)>/gi, '\n\n')
    .replace(/<\/(tr|li)>/gi, '\n')
    .replace(/<li[^>]*(>|$)/gi, replaceClosed('• '))
    .replace(/<[^>]+(>|$)/g, replaceClosed(''))
  return decodeHTMLStrict(text)
    .replace(/\u00a0/g, ' ')
    .replace(/(?<![ \t])[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export interface ListThreadsOptions {
  query?: string
  limit?: number
  pageToken?: string
  category?: MailCategory
  unread?: boolean
  mailbox?: MailboxName
  labelIds?: string[]
  needsReply?: boolean
  includeCc?: boolean
  includeAutomated?: boolean
}

export type MailboxName = 'inbox' | 'sent'

export interface MailPage {
  uiList?: MailListResult
  historyRecoveryRequired?: true
  threads: MailThreadSummary[]
  unreadableThreadIds?: string[]
  notFoundThreadIds?: string[]
  nextPageToken: string | null
  syncedAt: string
}

export interface MailCounts {
  unread: number
  total: number
}

const INBOX_URL = `${BASE}/labels/INBOX`

export async function fetchMailCounts(api: GoogleApi): Promise<MailCounts | null> {
  try {
    const label = await api.get<{ threadsTotal?: number; threadsUnread?: number }>(INBOX_URL)
    return { unread: label.threadsUnread ?? 0, total: label.threadsTotal ?? 0 }
  } catch {
    return null
  }
}

interface CategoryCount {
  count: number
  more: boolean
}

const COUNT_PAGE_SIZE = '500'

/** @public */
export async function fetchCategoryUnread(
  api: GoogleApi,
  category: MailCategory,
): Promise<CategoryCount | null> {
  try {
    const page = await api.get<{ threads?: unknown[]; nextPageToken?: string }>(`${BASE}/threads`, {
      q: `${categoryQuery(category)} is:unread`,
      labelIds: ['INBOX'],
      maxResults: COUNT_PAGE_SIZE,
    })
    return { count: (page.threads ?? []).length, more: page.nextPageToken !== undefined }
  } catch {
    return null
  }
}

export type CategoryCounts = Partial<Record<MailCategory, CategoryCount | null>>

export async function fetchCategoryCounts(api: GoogleApi): Promise<CategoryCounts> {
  const categories: MailCategory[] = ['primary', 'social', 'promotions', 'updates', 'forums']
  const counts = await Promise.all(categories.map((c) => fetchCategoryUnread(api, c)))
  return Object.fromEntries(categories.map((c, index) => [c, counts[index]!]))
}

export async function listThreadIds(
  api: GoogleApi,
  options: ListThreadsOptions = {},
): Promise<{ ids: string[]; nextPageToken: string | null }> {
  const description = describeThreadList(options)
  const page = await api.get<{ threads?: { id?: string }[]; nextPageToken?: string }>(
    `${BASE}/threads`,
    {
      q: description.listQuery,
      includeSpamTrash: options.labelIds?.some((id) => id === 'TRASH' || id === 'SPAM')
        ? 'true'
        : undefined,
      labelIds:
        options.labelIds ?? (description.mailboxLabel ? [description.mailboxLabel] : undefined),
      maxResults: String(options.limit ?? 25),
      pageToken: options.pageToken,
    },
  )

  return {
    ids: (page.threads ?? [])
      .map((thread) => thread.id)
      .filter((id): id is string => id !== undefined),
    nextPageToken: page.nextPageToken ?? null,
  }
}

export async function listThreads(
  api: GoogleApi,
  options: ListThreadsOptions = {},
  knownAddresses?: string[],
): Promise<MailPage> {
  const { page, outcomes } = await fetchThreadPage(api, options, knownAddresses)
  return { ...page, ...threadMetadataFailures(outcomes) }
}

export async function fetchThreadPage(
  api: GoogleApi,
  options: ListThreadsOptions,
  knownAddresses?: string[],
) {
  const { ids, nextPageToken } = await listThreadIds(api, options)
  const [metadata, names] = await Promise.all([
    fetchThreadMetadata(api, ids),
    ids.length ? fetchLabelNames(api) : new Map<string, string>(),
  ])
  const threads = await projectThreadRows(
    api,
    metadata.filter((row) => row.kind === 'readable'),
    names,
    knownAddresses,
    describeThreadList(options).mailboxLabel,
  )
  return {
    page: { threads, nextPageToken, syncedAt: new Date().toISOString() },
    outcomes: metadata.map(({ id, kind }) => ({ id, kind })),
  }
}

export type ThreadMetadataOutcome = {
  id: string
  kind: 'readable' | 'not-found' | 'unreadable'
}

export function threadMetadataFailures(
  outcomes: readonly ThreadMetadataOutcome[],
): Pick<MailPage, 'notFoundThreadIds' | 'unreadableThreadIds'> {
  const notFound = new Set<string>()
  const unreadable = new Set<string>()
  for (const { id, kind } of outcomes) {
    if (kind === 'not-found') notFound.add(id)
    if (kind === 'unreadable') unreadable.add(id)
  }
  return {
    ...(notFound.size ? { notFoundThreadIds: [...notFound] } : {}),
    ...(unreadable.size ? { unreadableThreadIds: [...unreadable] } : {}),
  }
}

function verifyThreadMetadata(thread: RawThread, id: string): RawMessage[] {
  const messages = threadMessages(thread, id, 'metadata')
  const walk = createMimeWalk(MIME_EVIDENCE_DEPTH)
  for (const { payload } of messages) walk(payload, () => {})
  return messages
}

export type ThreadMetadata =
  | { id: string; kind: 'readable'; messages: RawMessage[] }
  | { id: string; kind: 'not-found' | 'unreadable' }
type ReadableThreadMetadata = Extract<ThreadMetadata, { kind: 'readable' }>

export function fetchThreadMetadata(
  api: GoogleApi,
  ids: Iterable<string>,
  requireLabelsFor?: ReadonlySet<string>,
  options: { failOnTransient?: boolean } = {},
): Promise<ThreadMetadata[]> {
  return mapPooled([...ids], 5, async (id) => {
    if (!isGmailMessageId(id)) return { kind: 'unreadable', id } as const
    try {
      const thread = await api.get<RawThread>(`${BASE}/threads/${encodeURIComponent(id)}`, {
        format: 'metadata',
        metadataHeaders: [
          'Subject',
          'From',
          'Date',
          'Message-ID',
          'To',
          'Cc',
          'Reply-To',
          'List-Unsubscribe',
          'Auto-Submitted',
          'List-Id',
          'Content-Type',
        ],
      })
      const messages = verifyThreadMetadata(thread, id)
      if (
        requireLabelsFor?.has(id) &&
        messages.some(({ labelIds }) => labelIds === undefined || labelIds.some((id) => id === ''))
      )
        return { kind: 'unreadable', id } as const
      return { kind: 'readable', id, messages } as const
    } catch (error) {
      if (error instanceof GoogleApiError && error.status === 404)
        return { kind: 'not-found', id } as const
      if (
        error instanceof CalendarScanError ||
        error instanceof GoogleResourceDecodeError ||
        error instanceof GoogleResourceTimeoutError ||
        (error instanceof GoogleApiError &&
          error.code === 'unknown' &&
          (error.status === 408 || error.status >= 500))
      ) {
        if (options.failOnTransient) throw error
        return { kind: 'unreadable', id } as const
      }
      throw error
    }
  })
}

export async function summarizeThreadMetadata(
  api: GoogleApi,
  rows: ThreadMetadata[],
  knownAddresses?: string[],
  options: { strictLabels?: boolean; basic?: boolean; mailboxLabel?: string | null } = {},
): Promise<MailThreadSummary[]> {
  const readable = rows.filter((row) => row.kind === 'readable')
  if (readable.length === 0) return []
  const mailboxLabel = options.mailboxLabel ?? null
  if (options.basic)
    return readable.map((thread) => ({
      ...summarize(thread, new Map(), undefined, mailboxLabel),
      automationUnknown: true,
      detailsPending: true,
      hasInvite: false,
    }))
  const names = options.strictLabels ? await fetchLabelNamesStrict(api) : await fetchLabelNames(api)
  return projectThreadRows(api, readable, names, knownAddresses, mailboxLabel)
}

async function projectThreadRows(
  api: GoogleApi,
  threads: ReadableThreadMetadata[],
  names: Map<string, string>,
  knownAddresses: string[] | undefined,
  mailboxLabel: string | null,
): Promise<MailThreadSummary[]> {
  const summaries = threads.map((thread) => summarize(thread, names, knownAddresses, mailboxLabel))

  const [{ invitationIds, unknownIds }, invites] = await Promise.all([
    fetchLatestIncomingInvitations(api, threads),
    fetchInviteIds(api, summaries),
  ])
  return summaries.map((summary) => ({
    ...summary,
    automated: summary.automated || invitationIds.has(summary.id),
    automationUnknown: unknownIds.has(summary.id),
    hasInvite: invitationIds.has(summary.id) || invites.has(summary.id),
  }))
}

const MIME_EVIDENCE_DEPTH = 8

function mimeEvidenceFields(depth: number): string {
  const headers = 'mimeType,headers(name,value)'
  return depth === 0
    ? `${headers},parts(mimeType)`
    : `${headers},parts(${mimeEvidenceFields(depth - 1)})`
}

async function fetchLatestIncomingInvitations(
  api: GoogleApi,
  threads: RawThread[],
): Promise<{ invitationIds: Set<string>; unknownIds: Set<string> }> {
  const unknownIds = new Set<string>()
  const invitationIds = new Set<string>()
  const ids = threads.flatMap((thread) => {
    if (thread.id === undefined) return []
    const messages = thread.messages ?? []
    const latestIncoming = latestIncomingOf(messages)
    const payload = latestIncoming?.payload
    if (latestIncoming?.id === undefined || payload === undefined) {
      unknownIds.add(thread.id)
      return []
    }

    const { invitation, incomplete } = inspectInvitationMime(payload)
    if (incomplete) return [{ threadId: thread.id, messageId: latestIncoming.id }]
    if (invitation) invitationIds.add(thread.id)
    return []
  })

  const results = await mapPooled(ids, 5, async ({ threadId, messageId }) => {
    try {
      const message = await api.get<RawMessage>(
        `${BASE}/messages/${encodeURIComponent(messageId)}`,
        {
          format: 'full',
          fields: `id,threadId,payload(${mimeEvidenceFields(MIME_EVIDENCE_DEPTH)})`,
        },
      )
      if (message?.id !== messageId || message.threadId !== threadId || !message.payload)
        return { threadId, invitation: false, unknown: true }
      const { invitation, incomplete } = inspectInvitationMime(message.payload)
      return { threadId, invitation: !incomplete && invitation, unknown: incomplete }
    } catch (error) {
      if (
        error instanceof CalendarScanError ||
        (error instanceof GoogleApiError && error.status === 404)
      ) {
        return { threadId, invitation: false, unknown: true }
      }
      throw error
    }
  })
  const found = results.filter((result): result is NonNullable<typeof result> => result !== null)
  return {
    invitationIds: new Set([
      ...invitationIds,
      ...found.filter((result) => result.invitation).map((result) => result.threadId),
    ]),
    unknownIds: new Set([
      ...unknownIds,
      ...found.filter((result) => result.unknown).map((result) => result.threadId),
    ]),
  }
}

function inspectInvitationMime(payload: RawPart) {
  let invitation = false
  let incomplete = false
  createMimeWalk(MIME_EVIDENCE_DEPTH)(payload, (part, _location, forwarded, unexpanded) => {
    if (unexpanded) incomplete = true
    if (!forwarded && isCalendarPart(part)) {
      const method = calendarMimeMethod(part)
      if (method && ['REQUEST', 'REPLY', 'CANCEL'].includes(method)) invitation = true
    }
  })
  return { invitation, incomplete }
}

async function fetchInviteIds(
  api: GoogleApi,
  summaries: Omit<MailThreadSummary, 'hasInvite'>[],
): Promise<Set<string>> {
  if (summaries.length === 0) return new Set()

  const stamps = summaries.map((s) => Date.parse(s.date)).filter((ms) => !Number.isNaN(ms))
  if (stamps.length === 0) return new Set()
  const DAY = 86400
  const after = Math.floor(Math.min(...stamps) / 1000) - DAY
  const before = Math.ceil(Math.max(...stamps) / 1000) + DAY

  const page = await api.get<{ threads?: { id?: string }[] }>(`${BASE}/threads`, {
    q: `has:attachment filename:ics after:${after} before:${before}`,
    maxResults: '500',
  })

  const ids = new Set((page.threads ?? []).map((t) => t.id))
  return new Set(summaries.map((s) => s.id).filter((id) => ids.has(id)))
}

export function describeThreadList(options: ListThreadsOptions) {
  const explicit = options.query !== undefined && options.query !== ''
  const home = options.mailbox === 'sent' ? 'SENT' : 'INBOX'
  const parts = [explicit ? options.query : `in:${home.toLowerCase()}`]
  const requiredLabels: string[] = [home]
  if (options.category !== undefined) {
    parts.push(categoryQuery(options.category))
    const categoryLabel = Object.keys(CATEGORY_BY_LABEL).find(
      (id) => CATEGORY_BY_LABEL[id] === options.category,
    )
    if (categoryLabel !== undefined) requiredLabels.push(categoryLabel)
  }
  if (options.unread === true) {
    parts.push('is:unread')
    requiredLabels.push('UNREAD')
  }
  return {
    q: parts.join(' '),
    listQuery: explicit ? parts.join(' ') : parts.slice(1).join(' '),
    mailboxLabel: explicit ? null : home,
    excludes({ messages }: ReadableThreadMetadata): boolean {
      if (explicit || messages.some(({ labelIds }) => labelIds === undefined)) return false
      const labels = new Set(messages.flatMap(({ labelIds }) => labelIds ?? []))
      return (
        requiredLabels.some((id) => !labels.has(id)) ||
        messages.every(({ labelIds }) => labelIds!.includes('SPAM') || labelIds!.includes('TRASH'))
      )
    },
  }
}

const SYSTEM_LABELS = new Set([
  'INBOX',
  'SENT',
  'DRAFT',
  'DRAFTS',
  'SPAM',
  'TRASH',
  'UNREAD',
  'STARRED',
  'IMPORTANT',
  'CHAT',
  'SCHEDULED',
])

const CATEGORY_BY_LABEL: Record<string, MailCategory> = {
  CATEGORY_PERSONAL: 'primary',
  CATEGORY_SOCIAL: 'social',
  CATEGORY_PROMOTIONS: 'promotions',
  CATEGORY_UPDATES: 'updates',
  CATEGORY_FORUMS: 'forums',
}

function categoryQuery(category: MailCategory): string {
  return `category:${category}`
}

function isSystemLabel(id: string): boolean {
  return SYSTEM_LABELS.has(id) || id.startsWith('CATEGORY_')
}

function unsubscribeUrlOf(header: string | null): string | null {
  if (header === null) return null
  const closed = header.slice(0, header.lastIndexOf('>') + 1)
  for (const match of closed.matchAll(/<([^>]+)>/g)) {
    const url = match[1]!.trim()
    if (/^https?:\/\//i.test(url)) return url
  }
  return null
}

function validUnsubscribeUri(candidate: string): string | null {
  if (!candidate || /[\s<>\\]/.test(candidate)) return null
  try {
    const url = new URL(candidate)
    if (url.protocol === 'http:' || url.protocol === 'https:') {
      return url.hostname ? candidate : null
    }
    if (
      url.protocol === 'mailto:' &&
      /^[^@\s,<>]+@[^@\s,<>][^@\s,<>.]*\.[^@\s,<>]+$/.test(url.pathname)
    ) {
      return candidate
    }
  } catch {
    return null
  }
  return null
}

function validListId(value: string | null): boolean {
  if (value === null) return false
  const id = value.indexOf('<')
  if (id === -1 || /[>\r\n]/.test(value.slice(0, id).trim())) return false
  return /^<[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+>\s*$/.test(
    value.slice(id),
  )
}

function hasAutomationHeaderEvidence(payload: RawPart | undefined): boolean {
  const autoSubmitted = headerOf(payload, 'Auto-Submitted')
  const listUnsubscribe = headerOf(payload, 'List-Unsubscribe')
  return (
    (autoSubmitted !== null &&
      ['auto-generated', 'auto-replied'].includes(
        parseHeaderParameters(autoSubmitted)?.main.toLowerCase() ?? '',
      )) ||
    validListId(headerOf(payload, 'List-Id')) ||
    (listUnsubscribe !== null &&
      [...listUnsubscribe.matchAll(/<([^<>]*)>/g)].some(
        (match) => validUnsubscribeUri(match[1]!) !== null,
      ))
  )
}

function latestIncomingOf(messages: RawMessage[]): RawMessage | undefined {
  return [...messages]
    .reverse()
    .find((message) => !message.labelIds?.includes('SENT') && !message.labelIds?.includes('DRAFT'))
}

function summarize(
  thread: { id: string; messages: RawMessage[] },
  labelNames: Map<string, string>,
  knownAddresses: string[] | undefined,
  mailboxLabel: string | null,
): Omit<MailThreadSummary, 'hasInvite'> {
  const { messages } = thread
  const first = messages[0]!
  const last = messages.at(-1)!
  const shown =
    (mailboxLabel === 'SENT'
      ? [...messages].reverse().find((message) => message.labelIds?.includes('SENT') === true)
      : undefined) ?? last

  const allLabels = messages.flatMap((m) => m.labelIds ?? [])
  const category = last.labelIds?.map((id) => CATEGORY_BY_LABEL[id]).find((c) => c !== undefined)
  const latestIncoming = latestIncomingOf(messages)
  let seenIncoming = false
  const replies = messages.filter((message) => {
    if (!message.labelIds?.includes('SENT') && !message.labelIds?.includes('DRAFT')) {
      seenIncoming = true
      return false
    }
    return message.labelIds?.includes('SENT') === true && seenIncoming
  })
  const incomingTo =
    latestIncoming === undefined ? [] : parseAddresses(headerOf(latestIncoming.payload, 'To'))
  const incomingCc =
    latestIncoming === undefined ? [] : parseAddresses(headerOf(latestIncoming.payload, 'Cc'))
  const own =
    knownAddresses === undefined || knownAddresses.length === 0
      ? null
      : new Set(knownAddresses.map((address) => address.trim().toLowerCase()))
  const matches = (addresses: MailAddress[]) =>
    own !== null && addresses.some((address) => own.has(address.email))
  const listEvidence =
    latestIncoming !== undefined && hasAutomationHeaderEvidence(latestIncoming.payload)

  return {
    id: thread.id,
    subject: headerOf(first.payload, 'Subject')?.trim() || '(no subject)',
    from: parseAddress(headerOf(shown.payload, 'From')),
    date: isoDate(last),
    ...(shown === last ? {} : { previewDate: isoDate(shown) }),
    snippet: shown.snippet ?? '',
    unread: messages.some((m) => m.labelIds?.includes('UNREAD') === true),
    answered:
      [...messages]
        .reverse()
        .find((message) => !message.labelIds?.includes('DRAFT'))
        ?.labelIds?.includes('SENT') === true,
    messageCount: messages.length,
    webUrl: messageUrl(headerOf(first.payload, 'Message-ID'), thread.id),
    starred: allLabels.includes('STARRED'),
    important: allLabels.includes('IMPORTANT'),
    hasDraft: allLabels.includes('DRAFT'),
    category: category ?? null,
    labels: [...new Set(allLabels)]
      .filter((id) => !isSystemLabel(id))
      .map((id) => labelNames.get(id))
      .filter((name): name is string => name !== undefined),
    unsubscribeUrl: unsubscribeUrlOf(headerOf(last.payload, 'List-Unsubscribe')),
    replied: replies.length > 0,
    lastReplyAt: replies.length === 0 ? null : isoDate(replies[replies.length - 1]!),
    addressedAs:
      latestIncoming === undefined
        ? null
        : own === null
          ? 'unknown'
          : matches(incomingTo)
            ? 'to'
            : matches(incomingCc)
              ? 'cc'
              : 'neither',
    automated: listEvidence,
    needsReply:
      latestIncoming !== undefined &&
      messages.indexOf(latestIncoming) >
        messages.reduce(
          (lastSent, message, index) =>
            message.labelIds?.includes('SENT') === true ? index : lastSent,
          -1,
        ),
  }
}

function isoDate(message: RawMessage): string {
  const internal = Number(message.internalDate)
  if (Number.isFinite(internal) && internal > 0 && internal <= 8_640_000_000_000_000)
    return new Date(internal).toISOString()
  const header = headerOf(message.payload, 'Date')
  const parsed = header === null ? NaN : Date.parse(header)
  return Number.isNaN(parsed) ? '' : new Date(parsed).toISOString()
}

const isAttachmentPart = (part: RawPart): part is RawPart & { filename: string } =>
  Boolean(part.filename)

export async function readThread(
  api: GoogleApi,
  threadId: string,
  { includeInlineImages = true }: { includeInlineImages?: boolean } = {},
): Promise<MailThread> {
  const messages = await fetchFullThread(api, threadId)
  const walk = createMimeWalk()
  let bodyBudget = 16 * 1024 * 1024
  let inlineImageBudget = 5 * 1024 * 1024
  let inlineAttempts = 0
  const projected: MailMessage[] = []
  for (const message of messages) {
    const preferred: PreferredBody = { plain: null, html: null }
    let hasCalendarPayload = false
    const attachments: MailAttachment[] = []
    const inlineParts = new Map<string, { part: RawPart; path: string }[]>()
    const partPaths = new Map<RawPart, string>()
    const mimeTypes = new Map<string, string>()
    walk(message.payload, (part, location, forwarded) => {
      const type = part.mimeType?.split(';', 1)[0]?.toLowerCase() ?? ''
      mimeTypes.set(location.path, type)
      partPaths.set(part, location.path)
      const contentId = headerOf(part, 'Content-ID')?.trim().replace(/^<|>$/g, '')
      if (contentId && /^[\w.+@-]{1,256}$/.test(contentId)) {
        const parts = inlineParts.get(contentId) ?? []
        parts.push({ part, path: location.path })
        inlineParts.set(contentId, parts)
      }
      if (isAttachmentPart(part)) {
        attachments.push({
          filename: part.filename,
          mimeType: part.mimeType ?? 'application/octet-stream',
          size: part.body?.size ?? 0,
        })
      }
      if (!forwarded && isCalendarPart(part)) hasCalendarPayload = true
      considerBody(preferred, part, location.path === '0', forwarded)
    })
    const { plain, html, fallback } = preferred
    for (const part of new Set([plain ?? html ?? fallback, html])) {
      const data = part?.body?.data
      if (data === undefined) continue
      if (typeof data !== 'string' || (bodyBudget -= Buffer.byteLength(data)) < 0)
        throw new CalendarScanError('Gmail MIME data exceeds the reader limits')
    }
    const htmlText = decodeBody(html?.body?.data)
    const requestedIds = new Set<string>()
    if (
      includeInlineImages &&
      inlineParts.size > 0 &&
      htmlText.length <= MAX_OPTIONAL_HTML_PARSE_SIZE
    ) {
      const parser = new Parser({
        onopentag(_name, attributes) {
          const src = attributes.src
          const match = typeof src === 'string' ? /^cid:(.+)$/i.exec(src) : null
          if (match) requestedIds.add(decodeURIComponentSafe(match[1]!))
        },
      })
      parser.end(htmlText)
    }
    const inlineImages: MailMessage['inlineImages'] = {}
    const htmlPath = html === null ? null : (partPaths.get(html) ?? null)
    const relatedPath =
      htmlPath === null
        ? null
        : (() => {
            const ancestors = htmlPath
              .split('.')
              .map((_, index, parts) => parts.slice(0, index + 1).join('.'))
            return (
              ancestors.reverse().find((path) => mimeTypes.get(path) === 'multipart/related') ??
              null
            )
          })()
    for (const id of includeInlineImages ? requestedIds : []) {
      const matches = (inlineParts.get(id) ?? []).filter(({ path }) => {
        if (relatedPath === null || !(path === relatedPath || path.startsWith(`${relatedPath}.`)))
          return false
        const htmlSegments = htmlPath?.split('.') ?? []
        const partSegments = path.split('.')
        return !htmlSegments.slice(0, -1).some((_, index) => {
          const groupSegments = htmlSegments.slice(0, index + 1)
          const group = groupSegments.join('.')
          if (mimeTypes.get(group) !== 'multipart/alternative') return false
          const insideAlternative = partSegments
            .slice(0, groupSegments.length)
            .every((segment, partIndex) => segment === groupSegments[partIndex])
          return (
            insideAlternative &&
            partSegments[groupSegments.length] !== htmlSegments[groupSegments.length]
          )
        })
      })
      if (matches.length !== 1) continue
      if (inlineAttempts >= 64) break
      inlineAttempts += 1
      const part = matches[0]!.part
      const mimeType = part.mimeType?.split(';', 1)[0]?.toLowerCase()
      const attachmentId = part.body?.attachmentId
      if (!mimeType || !/^image\/(?:png|jpeg|gif|webp)$/.test(mimeType)) continue
      const declaredSize = part.body?.size
      if (declaredSize !== undefined && declaredSize > inlineImageBudget) continue
      let encoded = part.body?.data ?? ''
      let reservedBytes = 0
      if (attachmentId !== undefined) {
        reservedBytes = declaredSize ?? inlineImageBudget
        if (reservedBytes > inlineImageBudget) continue
        inlineImageBudget -= reservedBytes
        try {
          encoded =
            (
              await api.get<{ data?: string }>(
                `${BASE}/messages/${encodeURIComponent(message.id)}/attachments/${encodeURIComponent(attachmentId)}`,
              )
            ).data ?? ''
        } catch (error) {
          if (error instanceof GoogleApiError && error.code === 'not-found') {
            inlineImageBudget += reservedBytes
            continue
          }
          throw error
        }
      }
      if (!/^[A-Za-z0-9_-]*={0,2}$/.test(encoded)) continue
      const bytes = Buffer.from(encoded, 'base64url')
      const normalized = bytes.toString('base64url')
      if (normalized !== encoded.replace(/=+$/, '')) continue
      if (attachmentId === undefined) {
        if (bytes.length > inlineImageBudget) continue
        inlineImageBudget -= bytes.length
      } else {
        inlineImageBudget += reservedBytes - bytes.length
        if (bytes.length > (declaredSize ?? reservedBytes) || inlineImageBudget < 0) continue
      }
      inlineImages[id] = { mimeType, data: bytes.toString('base64url') }
    }
    projected.push({
      id: message.id,
      from: parseAddress(headerOf(message.payload, 'From')),
      to: parseAddresses(headerOf(message.payload, 'To')),
      cc: parseAddresses(headerOf(message.payload, 'Cc')),
      bcc: parseAddresses(headerOf(message.payload, 'Bcc')),
      date: isoDate(message),
      body: projectText(plain, html, fallback),
      html: htmlText || null,
      inlineImages,
      attachments,
      labelIds: message.labelIds ?? [],
      hasCalendarPayload: !message.labelIds?.includes('DRAFT') && hasCalendarPayload,
    })
  }
  const first = messages[0]
  return {
    id: threadId,
    subject: headerOf(first?.payload, 'Subject')?.trim() || '(no subject)',
    webUrl: messageUrl(headerOf(first?.payload, 'Message-ID'), threadId),
    messages: projected,
  }
}

const MAX_OPTIONAL_HTML_PARSE_SIZE = 128_000

function quotedHtmlText(html: string): string {
  const spans: { start: number; end: number }[] = []
  let depth = 0
  let start = 0
  const parser = new Parser({
    onopentag(name) {
      if (name === 'blockquote' && depth++ === 0) start = parser.startIndex
    },
    onclosetag(name, implied) {
      if (name !== 'blockquote' || depth === 0) return
      if (--depth === 0 && !implied) spans.push({ start, end: parser.endIndex + 1 })
    },
  })
  parser.end(html)
  let marked = ''
  let from = 0
  for (const { start, end } of spans) {
    const quote = htmlToText(html.slice(start, end))
      .split('\n')
      .map((line) => `> ${line}`)
      .join('\n')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/\n/g, '<br>')
    marked += `${html.slice(from, start)}<p>${quote}</p>`
    from = end
  }
  return htmlToText(marked + html.slice(from))
}

export function textOnly(
  thread: MailThread,
  { full = false }: { full?: boolean } = {},
): AgentMailThread {
  return {
    id: thread.id,
    subject: thread.subject,
    webUrl: thread.webUrl,
    messages: thread.messages.map(
      ({
        html: _html,
        hasCalendarPayload: _calendar,
        inlineImages: _images,
        labelIds: _labels,
        ...message
      }) => ({
        ...message,
        body: full
          ? message.body
          : cleanMailText(
              typeof _html === 'string' &&
                _html.length <= MAX_OPTIONAL_HTML_PARSE_SIZE &&
                message.body === htmlToText(_html)
                ? quotedHtmlText(_html)
                : message.body,
            ),
      }),
    ),
  }
}

type MailFlag = {
  [K in keyof MailThreadSummary]: MailThreadSummary[K] extends boolean ? K : never
}[keyof MailThreadSummary]

const LABEL_FLAGS = {
  UNREAD: 'unread',
  STARRED: 'starred',
  IMPORTANT: 'important',
  DRAFT: 'hasDraft',
} as const satisfies Record<string, MailFlag>

export const PATCHABLE_LABELS: ReadonlySet<string> = new Set(Object.keys(LABEL_FLAGS))

export function applyLabelDelta(
  thread: MailThreadSummary,
  change: { added: ReadonlySet<string>; removed: ReadonlySet<string> },
): MailThreadSummary {
  const patched = { ...thread }
  for (const label of Object.keys(LABEL_FLAGS) as (keyof typeof LABEL_FLAGS)[]) {
    const flag = LABEL_FLAGS[label]
    if (change.added.has(label)) patched[flag] = true
    else if (change.removed.has(label)) patched[flag] = false
  }
  return patched
}

export async function setThreadRead(api: GoogleApi, id: string, read: boolean): Promise<void> {
  await modifyThread(api, id, read ? { remove: ['UNREAD'] } : { add: ['UNREAD'] })
}

export async function setThreadStarred(
  api: GoogleApi,
  id: string,
  starred: boolean,
  validate?: () => Promise<void>,
): Promise<void> {
  await api.request(
    'POST',
    `${BASE}/threads/${encodeURIComponent(id)}/modify`,
    starred ? { addLabelIds: ['STARRED'] } : { removeLabelIds: ['STARRED'] },
    validate,
  )
}

export async function threadHasStarredMessage(api: GoogleApi, id: string): Promise<boolean> {
  const thread = (await api.request(
    'GET',
    `${BASE}/threads/${encodeURIComponent(id)}?format=minimal`,
  )) as { messages?: Array<{ labelIds?: string[] }> } | null
  return (
    thread?.messages?.some((message) => message.labelIds?.includes('STARRED') === true) ?? false
  )
}

export async function archiveThread(api: GoogleApi, id: string): Promise<void> {
  await modifyThread(api, id, { remove: ['INBOX'] })
}

export async function trashThread(api: GoogleApi, id: string): Promise<void> {
  await api.post(`${BASE}/threads/${encodeURIComponent(id)}/trash`, {})
}

export async function unarchiveThread(api: GoogleApi, id: string): Promise<void> {
  await modifyThread(api, id, { add: ['INBOX'] })
}

export async function untrashThread(api: GoogleApi, id: string): Promise<void> {
  await api.post(`${BASE}/threads/${encodeURIComponent(id)}/untrash`, {})
}

async function modifyThread(
  api: GoogleApi,
  id: string,
  labels: { add?: string[]; remove?: string[] },
): Promise<void> {
  await api.post(`${BASE}/threads/${encodeURIComponent(id)}/modify`, {
    ...(labels.add === undefined ? {} : { addLabelIds: labels.add }),
    ...(labels.remove === undefined ? {} : { removeLabelIds: labels.remove }),
  })
}

export async function sendMessage(
  api: GoogleApi,
  mail: OutgoingMail,
): Promise<{ id: string | null }> {
  const sent = await api.postJson<{ id?: string }>(`${BASE}/messages/send`, {
    raw: toBase64Url(buildRfc822(mail)),
  })
  return { id: requireSentMessageId(sent?.id) }
}

export async function createDraft(
  api: GoogleApi,
  mail: OutgoingMail | Partial<OutgoingMail>,
  threadId?: string,
  updateId?: string,
  preserveExisting = false,
): Promise<{ id: string | null }> {
  if (updateId !== undefined && (!updateId.trim() || /[\r\n]/.test(updateId))) {
    throw new Error('invalid draft id')
  }
  let current: RawMessage | undefined
  let existingAttachments: MailPart[] = []
  if (
    updateId !== undefined &&
    (preserveExisting || mail.to === undefined || mail.subject === undefined)
  ) {
    current = (
      await api.get<{ message?: RawMessage }>(`${BASE}/drafts/${encodeURIComponent(updateId)}`, {
        format: 'full',
      })
    ).message
    if (!current?.payload) throw new GoogleApiError('not-found', 404, 'Draft not found')
    existingAttachments = await draftAttachments(api, updateId, current, true)
  }
  const payload = current?.payload
  const unfold = (value: string | null) => {
    if (value === null) return null
    if (/(?<!\r)\n|\r(?!\n)|\r\n(?![\t ])/.test(value)) {
      throw new Error('draft contains an invalid header newline')
    }
    return value.replace(/\r\n[\t ]+/g, ' ')
  }
  const unfoldedReferences = unfold(headerOf(payload, 'References'))
  const normalizedReferences =
    unfoldedReferences === null ? null : normalizeMessageIds(unfoldedReferences)
  if (unfoldedReferences !== null && normalizedReferences === null) {
    throw new Error('draft contains an invalid References header')
  }
  const existing: OutgoingMail = {
    to: parseAddresses(unfold(headerOf(payload, 'To'))).map(({ email }) => email),
    cc: parseAddresses(unfold(headerOf(payload, 'Cc'))).map(({ email }) => email),
    bcc: parseAddresses(unfold(headerOf(payload, 'Bcc'))).map(({ email }) => email),
    subject: unfold(headerOf(payload, 'Subject')) ?? '',
    body: bodyTextOf(payload, { trim: false }),
    ...(unfold(headerOf(payload, 'In-Reply-To')) === null
      ? {}
      : { inReplyTo: unfold(headerOf(payload, 'In-Reply-To'))! }),
    ...(normalizedReferences === null ? {} : { references: normalizedReferences }),
    attachments: existingAttachments,
  }
  const merged = { ...existing, ...mail }
  const currentThread = threadIdOf(current)
  const threading =
    threadId === undefined || (updateId !== undefined && threadId === currentThread)
      ? {}
      : await replyHeaders(api, threadId)
  const message = {
    raw: toBase64Url(buildRfc822({ ...merged, ...threading })),
    ...(threadId === undefined ? (currentThread ? { threadId: currentThread } : {}) : { threadId }),
  }
  const draft =
    updateId === undefined
      ? await api.postJson<{ id?: string }>(`${BASE}/drafts`, { message })
      : await api.putJson<{ id?: string }>(`${BASE}/drafts/${encodeURIComponent(updateId)}`, {
          id: updateId,
          message,
        })
  if (updateId !== undefined && draft?.id !== undefined && draft.id !== updateId) {
    throw new Error('Gmail returned a different draft id while updating')
  }
  return { id: draft?.id ?? updateId ?? null }
}

async function replyHeaders(
  api: GoogleApi,
  threadId: string,
): Promise<Pick<OutgoingMail, 'inReplyTo' | 'references'>> {
  if (!threadId.trim() || /[\r\n]/.test(threadId)) throw new Error('invalid thread id')
  const messages = await fetchFullThread(api, threadId)
  const parent = [...messages].reverse().find((message) => !message.labelIds?.includes('DRAFT'))
  createMimeWalk()(parent?.payload, () => {})
  const messageId = headerOf(parent?.payload, 'Message-ID')
  const ids = messageId === null ? null : normalizeMessageIds(messageId)
  if (ids?.length !== 1) throw new Error('thread has no valid Message-ID to reply to')
  const normalizedReferences = normalizeMessageIds(headerOf(parent?.payload, 'References') ?? '')
  if (normalizedReferences === null) throw new Error('thread has an invalid References header')
  const validMessageId = ids[0]!
  const references = normalizedReferences
  return {
    inReplyTo: validMessageId,
    references: references.at(-1) === validMessageId ? references : [...references, validMessageId],
  }
}

export type ReplyTarget = {
  to: string[]
  cc: string[]
  subject: string
  inReplyTo?: string
  references: string[]
}

export async function replyTarget(
  api: GoogleApi,
  threadId: string,
  all = false,
): Promise<ReplyTarget> {
  const thread = await api.get<RawThread>(`${BASE}/threads/${encodeURIComponent(threadId)}`, {
    format: 'metadata',
    metadataHeaders: ['Message-ID', 'Subject', 'From', 'To', 'Cc'],
  })
  const messages = thread.messages ?? []
  if (messages.length === 0) {
    throw new Error(`thread ${threadId} has no message to reply to`)
  }

  const inbound = [...messages].reverse().find((m) => m.labelIds?.includes('SENT') !== true)
  const target = inbound ?? messages[messages.length - 1]!

  const to = parseAddresses(headerOf(target.payload, 'From'))
    .map((address) => address.email)
    .filter((email) => email !== '')
  const cc = all
    ? parseAddresses(headerOf(target.payload, 'Cc'))
        .map((address) => address.email)
        .filter((email) => email !== '')
    : []
  const subject = headerOf(target.payload, 'Subject')?.trim() ?? ''
  return {
    to,
    cc,
    subject: /^re:/i.test(subject) ? subject : `Re: ${subject}`,
    ...(headerOf(target.payload, 'Message-ID') === null
      ? {}
      : { inReplyTo: headerOf(target.payload, 'Message-ID')! }),
    references: messages
      .map((message) => headerOf(message.payload, 'Message-ID'))
      .filter((id): id is string => id !== null && id !== ''),
  }
}

export async function replyToThread(
  api: GoogleApi,
  threadId: string,
  body: string,
  options: {
    all?: boolean
    attachments?: MailPart[]
    checkTarget?: (target: ReplyTarget) => void
  } = {},
): Promise<{ id: string | null }> {
  const resolved = await replyTarget(api, threadId, options.all)
  options.checkTarget?.(resolved)
  const sent = await api.postJson<{ id?: string }>(`${BASE}/messages/send`, {
    raw: toBase64Url(
      buildRfc822({
        to: resolved.to,
        cc: resolved.cc,
        subject: resolved.subject,
        body,
        ...(resolved.inReplyTo === undefined ? {} : { inReplyTo: resolved.inReplyTo }),
        references: resolved.references,
        ...(options.attachments === undefined ? {} : { attachments: options.attachments }),
      }),
    ),
    threadId,
  })
  return { id: sent?.id ?? null }
}

export interface DraftSummary {
  draftId: string
  threadId: string | null
  to: MailAddress[]
  subject: string
  snippet: string
  date: string
}

export interface DraftBody {
  draftId: string
  threadId: string | null
  from: string | null
  replyTo: string | null
  to: MailAddress[]
  cc: MailAddress[]
  bcc: MailAddress[]
  subject: string
  markdown: string | null
  html: string | null
  text: string
  foreign: boolean
  attachments: MailPart[]
}

const SOURCE_HEADER_NAME = 'X-Holi-Source'

async function threadingHeaders(
  api: GoogleApi,
  threadId: string,
): Promise<{ inReplyTo?: string; references: string[] }> {
  const thread = await api.get<RawThread>(`${BASE}/threads/${encodeURIComponent(threadId)}`, {
    format: 'metadata',
    metadataHeaders: ['Message-ID'],
  })
  const messages = thread.messages ?? []
  const references = messages
    .map((message) => headerOf(message.payload, 'Message-ID'))
    .filter((id): id is string => id !== null && id !== '')
  const last = references[references.length - 1]
  return { references, ...(last === undefined ? {} : { inReplyTo: last }) }
}

export async function sendInThread(
  api: GoogleApi,
  threadId: string,
  mail: OutgoingMail,
): Promise<{ id: string | null }> {
  const threading = await threadingHeaders(api, threadId)
  const sent = await api.postJson<{ id?: string }>(`${BASE}/messages/send`, {
    raw: toBase64Url(buildRfc822({ ...mail, ...threading })),
    threadId,
  })
  return { id: requireSentMessageId(sent?.id) }
}

export async function saveDraft(
  api: GoogleApi,
  mail: OutgoingMail,
  opts: { draftId?: string; threadId?: string; replaceAttachments?: boolean } = {},
): Promise<{ id: string | null }> {
  const threading = opts.threadId === undefined ? {} : await threadingHeaders(api, opts.threadId)
  const attachments =
    opts.draftId === undefined || opts.replaceAttachments
      ? (mail.attachments ?? [])
      : await draftAttachments(api, opts.draftId)
  const message = {
    raw: toBase64Url(buildRfc822({ ...mail, attachments, ...threading })),
    ...(opts.threadId === undefined ? {} : { threadId: opts.threadId }),
  }

  if (opts.draftId === undefined) {
    const draft = await api.postJson<{ id?: string }>(`${BASE}/drafts`, { message })
    return { id: draft?.id ?? null }
  }

  const draft = await api.putJson<{ id?: string }>(
    `${BASE}/drafts/${encodeURIComponent(opts.draftId)}`,
    { id: opts.draftId, message },
  )
  return { id: draft?.id ?? opts.draftId }
}

export async function sendDraft(api: GoogleApi, draftId: string): Promise<{ id: string | null }> {
  const sent = await api.postJson<{ id?: string }>(`${BASE}/drafts/send`, { id: draftId })
  return { id: requireSentMessageId(sent?.id) }
}

function requireSentMessageId(id: string | undefined): string {
  if (id === undefined || id === '')
    throw new GoogleWriteUncertainError(new Error('Google did not confirm the sent message'))
  return id
}

export async function deleteDraft(api: GoogleApi, draftId: string): Promise<void> {
  await api.del(`${BASE}/drafts/${encodeURIComponent(draftId)}`)
}

const DRAFT_LIST_PAGE_SIZE = 50
const DRAFT_METADATA_CONCURRENCY = 50

export async function listDrafts(api: GoogleApi): Promise<DraftSummary[]> {
  const ids: string[] = []
  let pageToken: string | undefined
  const seenPageTokens = new Set<string>()

  do {
    const page = await api.get<{
      drafts?: { id?: string }[]
      nextPageToken?: string
    }>(`${BASE}/drafts`, {
      maxResults: String(DRAFT_LIST_PAGE_SIZE),
      ...(pageToken === undefined ? {} : { pageToken }),
    })
    ids.push(
      ...(page.drafts ?? [])
        .map((draft) => draft.id)
        .filter((id): id is string => id !== undefined),
    )
    pageToken = page.nextPageToken
    if (pageToken !== undefined && seenPageTokens.has(pageToken))
      throw new Error('Gmail returned a repeated draft page token.')
    if (pageToken !== undefined) seenPageTokens.add(pageToken)
  } while (pageToken !== undefined)

  const summaries: DraftSummary[] = []
  for (let offset = 0; offset < ids.length; offset += DRAFT_METADATA_CONCURRENCY) {
    summaries.push(
      ...(await Promise.all(
        ids.slice(offset, offset + DRAFT_METADATA_CONCURRENCY).map(async (id) => {
          const draft = await api.get<{ id?: string; message?: RawMessage }>(
            `${BASE}/drafts/${encodeURIComponent(id)}`,
            { format: 'metadata', metadataHeaders: ['To', 'Subject'] },
          )
          const message = draft.message
          return {
            draftId: id,
            threadId: threadIdOf(message),
            to: parseAddresses(headerOf(message?.payload, 'To')),
            subject: headerOf(message?.payload, 'Subject') ?? '',
            snippet: message?.snippet ?? '',
            date: message === undefined ? '' : isoDate(message),
          }
        }),
      )),
    )
  }
  return summaries
}

export async function readDraft(
  api: GoogleApi,
  draftId: string,
  { includeAttachmentBytes = true }: { includeAttachmentBytes?: boolean } = {},
): Promise<DraftBody> {
  const draft = await api.get<{ id?: string; message?: RawMessage }>(
    `${BASE}/drafts/${encodeURIComponent(draftId)}`,
    { format: 'full' },
  )
  const message = draft.message
  const payload = message?.payload
  const foreign = headerOf(payload, SOURCE_HEADER_NAME) === null

  return {
    draftId,
    threadId: threadIdOf(message),
    from: headerOf(payload, 'From'),
    replyTo: headerOf(payload, 'Reply-To'),
    to: parseAddresses(headerOf(payload, 'To')),
    cc: parseAddresses(headerOf(payload, 'Cc')),
    bcc: parseAddresses(headerOf(payload, 'Bcc')),
    subject: headerOf(payload, 'Subject') ?? '',
    markdown: foreign ? null : bodyTextOf(payload, { trim: false }),
    html: bodyHtmlOf(payload),
    text: bodyTextOf(payload, { trim: false }),
    foreign,
    attachments: includeAttachmentBytes
      ? await draftAttachments(api, draftId, message, true)
      : attachmentRefsOf(payload).map((part) => ({
          filename: part.filename,
          mimeType: part.mimeType,
          data: '',
          ...(part.disposition === undefined ? {} : { disposition: part.disposition }),
          ...(part.contentId === undefined ? {} : { contentId: part.contentId }),
        })),
  }
}

export async function listSendAs(api: GoogleApi): Promise<string[]> {
  const settings = await api.get<{ sendAs?: { sendAsEmail?: string }[] }>(`${BASE}/settings/sendAs`)
  return (settings.sendAs ?? [])
    .map((entry) => entry.sendAsEmail)
    .filter((email): email is string => email !== undefined && email !== '')
    .map((email) => email.toLowerCase())
}

/** @public */
export async function fetchAttachment(
  api: GoogleApi,
  messageId: string,
  attachmentId: string,
  part: { filename: string; mimeType: string },
): Promise<MailPart> {
  const message = encodeURIComponent(messageId)
  const attachment = encodeURIComponent(attachmentId)
  const body = await api.get<{ data?: string }>(
    `${BASE}/messages/${message}/attachments/${attachment}`,
  )
  return {
    filename: part.filename,
    mimeType: part.mimeType,
    data: Buffer.from(body.data ?? '', 'base64url').toString('base64'),
  }
}

export async function readAttachment(
  api: GoogleApi,
  messageId: string,
  index: number,
  filename: string,
): Promise<{ filename: string; mimeType: string; bytes: Buffer }> {
  if (!isGmailMessageId(messageId)) throw new Error('Not a Gmail message id')
  const message = await api.get<RawMessage>(`${BASE}/messages/${encodeURIComponent(messageId)}`, {
    format: 'full',
  })
  const parts: RawPart[] = []
  createMimeWalk()(message.payload, (part) => {
    if (isAttachmentPart(part)) parts.push(part)
  })
  const part = parts[index]
  if (part === undefined || part.filename !== filename) {
    throw new GoogleApiError('not-found', 404, 'That attachment is no longer on this message')
  }
  const mimeType = part.mimeType ?? 'application/octet-stream'
  const attachmentId = part.body?.attachmentId
  const data =
    attachmentId === undefined
      ? (part.body?.data ?? '')
      : ((
          await api.get<{ data?: string }>(
            `${BASE}/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`,
          )
        ).data ?? '')
  return { filename, mimeType, bytes: Buffer.from(data, 'base64url') }
}

function threadIdOf(message: RawMessage | undefined): string | null {
  const threadId = message?.threadId
  return threadId === undefined || threadId === '' ? null : threadId
}

interface AttachmentRef {
  path: string
  filename: string
  mimeType: string
  attachmentId?: string
  data?: string
  disposition?: 'attachment' | 'inline'
  contentId?: string
}

function attachmentRefsOf(part: RawPart | undefined): AttachmentRef[] {
  const refs: AttachmentRef[] = []
  createMimeWalk()(part, (part, location) => {
    const body = part.body
    const disposition = headerOf(part, 'Content-Disposition')
    const contentId = headerOf(part, 'Content-ID')
    const retainedPart =
      (part.filename !== undefined && part.filename !== '') ||
      body?.attachmentId !== undefined ||
      disposition?.toLowerCase().startsWith('attachment') === true ||
      disposition?.toLowerCase().startsWith('inline') === true ||
      contentId !== null
    if (
      retainedPart &&
      body !== undefined &&
      (body.attachmentId !== undefined || body.data !== undefined || body.size === 0)
    )
      refs.push({
        path: location.path,
        filename: part.filename ?? '',
        mimeType: part.mimeType ?? 'application/octet-stream',
        ...(body.attachmentId === undefined ? {} : { attachmentId: body.attachmentId }),
        ...(body.data === undefined ? (body.size === 0 ? { data: '' } : {}) : { data: body.data }),
        ...(disposition?.toLowerCase().startsWith('inline')
          ? { disposition: 'inline' as const }
          : {}),
        ...(contentId === null ? {} : { contentId }),
      })
  })
  return refs
}

async function draftAttachments(
  api: GoogleApi,
  draftId: string,
  existingMessage?: RawMessage,
  alreadyRead = false,
): Promise<MailPart[]> {
  const message = alreadyRead
    ? existingMessage
    : (
        await api.get<{ message?: RawMessage }>(`${BASE}/drafts/${encodeURIComponent(draftId)}`, {
          format: 'full',
        })
      ).message
  const refs = attachmentRefsOf(message?.payload)
  return await Promise.all(
    refs.map(async (ref) => {
      if (ref.data !== undefined) {
        return {
          filename: ref.filename,
          mimeType: ref.mimeType,
          data: Buffer.from(ref.data, 'base64url').toString('base64'),
          ...(ref.disposition === undefined ? {} : { disposition: ref.disposition }),
          ...(ref.contentId === undefined ? {} : { contentId: ref.contentId }),
        }
      }
      if (message?.id === undefined || ref.attachmentId === undefined) {
        throw new Error('Gmail draft attachment is missing its content')
      }
      return {
        ...(await fetchAttachment(api, message.id, ref.attachmentId, {
          filename: ref.filename,
          mimeType: ref.mimeType,
        })),
        ...(ref.disposition === undefined ? {} : { disposition: ref.disposition }),
        ...(ref.contentId === undefined ? {} : { contentId: ref.contentId }),
      }
    }),
  )
}

export async function fetchMessageAttachments(
  api: GoogleApi,
  messageId: string,
): Promise<MailPart[]> {
  const message = await api.get<RawMessage>(`${BASE}/messages/${encodeURIComponent(messageId)}`, {
    format: 'full',
  })
  const refs = attachmentRefsOf(message.payload)
  return await Promise.all(
    refs.map(async (ref) => {
      if (ref.data !== undefined) {
        return {
          attachmentId: ref.attachmentId ?? `${messageId}:part:${ref.path}`,
          filename: ref.filename,
          mimeType: ref.mimeType,
          data: Buffer.from(ref.data, 'base64url').toString('base64'),
          ...(ref.disposition === undefined ? {} : { disposition: ref.disposition }),
          ...(ref.contentId === undefined ? {} : { contentId: ref.contentId }),
        }
      }
      if (ref.attachmentId === undefined) {
        throw new Error('Gmail message attachment is missing its content')
      }
      return {
        attachmentId: ref.attachmentId,
        ...(await fetchAttachment(api, messageId, ref.attachmentId, {
          filename: ref.filename,
          mimeType: ref.mimeType,
        })),
        ...(ref.disposition === undefined ? {} : { disposition: ref.disposition }),
        ...(ref.contentId === undefined ? {} : { contentId: ref.contentId }),
      }
    }),
  )
}
