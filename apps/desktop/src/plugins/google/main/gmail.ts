/**
 * Gmail: search, read, triage, compose, and the stable link that goes into a
 * note (docs/features/google.md). The writes live at the foot of
 * this file; read the note above them before adding one.
 *
 * **A message carries both representations, and each consumer gets the one it
 * wants.** `body` is plain text: the sender's own `text/plain` part when there
 * is one, converted from HTML when there is not. `html` is the raw HTML part,
 * untouched, or `null`.
 *
 * - The **UI** reads `html`, and sanitizes it in the renderer
 *   (`renderer/mail-html.ts`, which also blocks remote content by
 *   default).
 * - The **agent** reads `body`, via `textOnly()` below. An LLM wants prose, not
 *   a table layout.
 *
 * Raw message bodies and HTML remain exactly as Google returned them. Only the
 * agent's text projection applies conservative quoted-span cleanup; the UI's
 * HTML sanitizer remains in the renderer, where a DOM is available.
 */
import { Parser } from 'htmlparser2'
import {
  GoogleApiError,
  GoogleResourceDecodeError,
  GoogleResourceTimeoutError,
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

/** Gmail's own inbox tabs. `primary` is what Gmail calls `CATEGORY_PERSONAL`
 *  internally; the two names are not interchangeable in the API. */
export type MailCategory = 'primary' | 'social' | 'promotions' | 'updates' | 'forums'

export interface MailThreadSummary {
  id: string
  subject: string
  /** The sender of the most recent message. */
  from: MailAddress
  /** ISO, from the message's `Date` header. */
  date: string
  snippet: string
  unread: boolean
  /**
   * The last non-draft message in the thread is one the user sent. A trailing
   * unsent draft does not change who last wrote a real message.
   *
   * Deliberately not "a sent message exists somewhere in this thread": in a long
   * back-and-forth that is true forever, which makes it useless for the question
   * a mail list is actually scanned for ("what still needs me?").
   */
  answered: boolean
  messageCount: number
  /** The link written into a task or note. */
  webUrl: string
  starred: boolean
  important: boolean
  /**
   * An unsent draft sits in this thread: you started replying and stopped.
   */
  hasDraft: boolean
  category: MailCategory | null
  /**
   * The labels the user filed this under. Ids at this layer; `listThreads`
   * resolves them to names through `labels.ts` before the summary leaves main.
   * Gmail's own system labels are excluded: INBOX and UNREAD are not filing.
   */
  labels: string[]
  /** From the List-Unsubscribe header: a URL to **open**, never a request Holi
   *  sends. The `mailto:` form is ignored: acting on it would mean sending mail
   *  on the user's behalf. */
  unsubscribeUrl: string | null
  /**
   * Calendar invitation evidence from MIME headers or Gmail's `.ics` index.
   * Neither source requires fetching the message body.
   */
  hasInvite: boolean
  /** Whether a Gmail-SENT message followed an incoming non-SENT message, regardless of later follow-up. */
  replied: boolean
  /** ISO timestamp of the last qualifying account reply, or null when none exists. */
  lastReplyAt: string | null
  /** Latest incoming message recipient match; unknown means account addresses could not be resolved. */
  addressedAs: 'to' | 'cc' | 'neither' | 'unknown' | null
  /** Recognized automation evidence on the latest incoming message only; false means no recognized signal, not that a reply is needed. */
  automated: boolean
  /** MIME evidence could not be fully checked; this is not proof of a human sender. */
  automationUnknown?: boolean
  /** The summary uses metadata only; label names and invitation evidence are pending. */
  detailsPending?: boolean
  /** Whether a real incoming message is later than the latest real sent reply. */
  needsReply: boolean
}

interface MailAttachment {
  filename: string
  mimeType: string
  /** Bytes, from the part's `body.size`. */
  size: number
}

interface MailMessage {
  id: string
  from: MailAddress
  to: MailAddress[]
  /** Who else saw this. A reply-all is a different act from a reply, and this
   *  header is the only thing that says which one is called for. */
  cc: MailAddress[]
  /**
   * Who saw it without the others knowing.
   *
   * **Empty on delivered mail**: the header is stripped on delivery by design
   * and survives only on the account's own copy of a message it sent. Carried
   * so the reader can show it in Sent. It is never fed to reply-all: copying
   * somebody the sender deliberately hid is not a thing a reply decides on its
   * own. See `composeFrom`, which reads `to` and `cc` only.
   */
  bcc: MailAddress[]
  date: string
  /** Every part with a filename, however deep. **No extra request**: the
   *  thread is already fetched at `format=full`, so the parts are in hand. */
  attachments: MailAttachment[]
  /** A calendar part is present in the MIME tree, including filename-less inline parts.
   *  This triggers discovery in the reader; it does not establish an invitation. */
  hasCalendarPayload: boolean
  /** Plain text, for the agent and as the UI's fallback. See the module note. */
  body: string
  /** The raw HTML part, or `null`. **Unsanitized**: the renderer sanitizes it
   *  before it becomes markup, and nothing else may render it. */
  html: string | null
}

/** What the agent sees: the same thread without markup or the reader's lookup hint. */
type AgentMailMessage = Omit<MailMessage, 'html' | 'hasCalendarPayload'>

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

/**
 * The account-portable permalink for a message.
 *
 * **Not `/mail/u/0/#inbox/<id>`.** The `u/N` segment is a *login slot*, not an
 * account: with two Google accounts signed in, `u/0` is whoever logged in
 * first, so a saved link opens the wrong mailbox, or nothing. Searching by
 * RFC-822 message id resolves against whichever account actually holds the
 * message, which is what makes the link survive in a file that outlives the
 * session that wrote it.
 * @public exported for its test
 */
export function messageUrl(rfc822MessageId: string | null, threadId: string): string {
  if (rfc822MessageId === null || rfc822MessageId === '') {
    // No Message-ID header (rare, but legal). The thread id still opens, in
    // whatever account is slot 0: worse, and only used when there is no better.
    return `https://mail.google.com/mail/u/0/#all/${threadId}`
  }
  const bare = rfc822MessageId.replace(/^</, '').replace(/>$/, '')
  return `https://mail.google.com/mail/u/0/#search/${encodeURIComponent(`rfc822msgid:${bare}`)}`
}

/** Gmail encodes body data as base64**url**; plain base64 decoding corrupts any
 *  message containing a `-` or `_` in its payload. */
function decodeBody(data: string | undefined): string {
  if (data === undefined || data === '') return ''
  try {
    return Buffer.from(data, 'base64url').toString('utf8')
  } catch {
    return ''
  }
}

/**
 * Find the best text for a message, walking the MIME tree.
 *
 * Prefers `text/plain`; falls back to converting `text/html`. Attachments are
 * skipped: a part with a filename is a file, not the message.
 * @public exported for its test
 */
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

/** Unsanitized HTML exactly as returned by Gmail. @public exported for its test */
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

/**
 * HTML → readable text.
 *
 * **This is a formatter, not a sanitizer**, and the distinction matters: safety
 * comes from the result being rendered into a text node, never as markup. If
 * this function let something through, nothing would execute it.
 * @public exported for its test
 */
export function htmlToText(html: string): string {
  return (
    html
      // Content that is not prose at all, dropped whole rather than flattened.
      .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, '')
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<br\s*\/?>/gi, '\n')
      // A paragraph-level close is a blank line; a row or list item is a single
      // break. Treating them alike runs prose together into one wall.
      .replace(/<\/(p|div|h[1-6]|blockquote)>/gi, '\n\n')
      .replace(/<\/(tr|li)>/gi, '\n')
      .replace(/<li[^>]*>/gi, '• ')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
      // Collapse the runs of blank lines HTML mail is made of.
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  )
}

export interface ListThreadsOptions {
  /** Gmail's own search grammar, passed through verbatim (`from:x is:unread`).
   *  Empty means the inbox. */
  query?: string
  limit?: number
  /** From a previous page's `nextPageToken`. */
  pageToken?: string
  /**
   * Composed into the Gmail query as `category:<name>`.
   *
   * A **query**, not a client-side filter, so there is one way to narrow a
   * list instead of two that can disagree.
   */
  category?: MailCategory
  /**
   * Only threads with something unread in them, as `is:unread`.
   *
   * Composed the same way `category` is. At the UI a category is a *place*, so
   * a search leaves it; unread is a *state*, so a search keeps it. That choice
   * belongs to the caller; this just ANDs what it is given.
   */
  unread?: boolean
  /**
   * Which mailbox this list is of. `inbox` when absent.
   *
   * A **query term**, like `category` and `unread`, rather than a second
   * listing path. It is the base term, so an explicit query replaces it
   * entirely: a search escapes the mailbox exactly as it escapes the tabs.
   * Mail sync also uses the mailbox label to identify possible departures.
   */
  mailbox?: MailboxName
  /** Filter each fetched page to incoming threads without a later real reply. */
  needsReply?: boolean
  /** Include messages addressed to the account only through Cc. */
  includeCc?: boolean
  /** Include messages with positive automation evidence. */
  includeAutomated?: boolean
}

/** The mailboxes the list can be of. Not every Gmail label: only the two that
 *  are places the user navigates to. */
export type MailboxName = 'inbox' | 'sent'

export interface MailPage {
  uiList?: MailListResult
  /** No list was published: the caller must explicitly request a new baseline. */
  historyRecoveryRequired?: true
  threads: MailThreadSummary[]
  /** Unresolved metadata failures, including known failures outside this page on cached reads. */
  unreadableThreadIds?: string[]
  /** Thread metadata 404s observed during this read, including off-page retries. */
  notFoundThreadIds?: string[]
  /** `null` when there is nothing more to load. */
  nextPageToken: string | null
  /** When these threads were actually obtained from Google, ISO. The footer
   *  shows it, and a served-from-cache page carries the *cache's* time rather
   *  than now: the point is to say how old what you are reading is. */
  syncedAt: string
}

/**
 * How much mail there is, from Gmail's own bookkeeping.
 *
 * **Exact, not an estimate.** `labels.get` returns counts Gmail maintains for
 * the label, not `resultSizeEstimate`. One request, and it answers for the
 * whole mailbox rather than the page in hand.
 */
export interface MailCounts {
  /** Threads in the inbox with something unread in them. */
  unread: number
  /** Threads in the inbox, read or not. */
  total: number
}

const INBOX_URL = `${BASE}/labels/INBOX`

/** A failure returns `null`, never throws: the count is a footer decoration,
 *  and losing it must cost the number rather than the mail it sits under. */
export async function fetchMailCounts(api: GoogleApi): Promise<MailCounts | null> {
  try {
    const label = await api.get<{ threadsTotal?: number; threadsUnread?: number }>(INBOX_URL)
    return { unread: label.threadsUnread ?? 0, total: label.threadsTotal ?? 0 }
  } catch {
    return null
  }
}

/**
 * How many unread threads sit in one tab.
 *
 * **Counted, not estimated, and not read off the label.** Three ways to get
 * this number and only one of them is right:
 *
 * - `resultSizeEstimate` is an estimate: a number people trust and that is
 *   wrong is worse than no number.
 * - `labels.get` on `CATEGORY_PROMOTIONS` is exact but counts the **whole
 *   mailbox**, archived mail included.
 * - `threads.list` scoped to the inbox returns the actual ids. Counting them is
 *   exact and scoped to what the tab holds. Ids only, so a page of 500 is a
 *   small response.
 *
 * Past the page, the answer becomes "500+" rather than a number that quietly
 * means "at least".
 */
interface CategoryCount {
  count: number
  /** There is at least one more page — render `500+`, not `500`. */
  more: boolean
}

/** Gmail's maximum for `threads.list`. */
const COUNT_PAGE_SIZE = '500'

/** @public exported for its test */
export async function fetchCategoryUnread(
  api: GoogleApi,
  category: MailCategory,
): Promise<CategoryCount | null> {
  try {
    const page = await api.get<{ threads?: unknown[]; nextPageToken?: string }>(`${BASE}/threads`, {
      q: `in:inbox ${categoryQuery(category)} is:unread`,
      maxResults: COUNT_PAGE_SIZE,
    })
    return { count: (page.threads ?? []).length, more: page.nextPageToken !== undefined }
  } catch {
    // One tab's number, not the picker. A failure here must leave the other
    // four counts and the tabs themselves working.
    return null
  }
}

export type CategoryCounts = Partial<Record<MailCategory, CategoryCount | null>>

/** Every tab's unread count, concurrently: five requests, and only when the
 *  category picker is actually opened (`mail/mail-list.tsx`). */
export async function fetchCategoryCounts(api: GoogleApi): Promise<CategoryCounts> {
  const categories: MailCategory[] = ['primary', 'social', 'promotions', 'updates', 'forums']
  const counts = await Promise.all(categories.map((c) => fetchCategoryUnread(api, c)))
  return Object.fromEntries(categories.map((c, index) => [c, counts[index]!]))
}

/**
 * Threads matching a query, newest first.
 *
 * Gmail's list endpoint returns **ids and a snippet, nothing else** (no
 * subject, no sender), so each thread is fetched at `metadata` detail to fill
 * the row. That is the N+1 this pools; asking for `full` here would download
 * every body to render a list.
 */
export async function listThreadIds(
  api: GoogleApi,
  options: ListThreadsOptions = {},
): Promise<{ ids: string[]; nextPageToken: string | null }> {
  const page = await api.get<{ threads?: { id?: string }[]; nextPageToken?: string }>(
    `${BASE}/threads`,
    {
      q: describeThreadList(options).q,
      maxResults: String(options.limit ?? 25),
      pageToken: options.pageToken,
    },
  )

  return {
    ids: (page.threads ?? [])
      .map((thread) => thread.id)
      .filter((id): id is string => id !== undefined),
    // `undefined` means "no further page" on the wire; `null` says it on the
    // type, so a caller cannot mistake "not asked" for "nothing left".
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
  )
  return {
    page: { threads, nextPageToken, syncedAt: new Date().toISOString() },
    outcomes: metadata.map(({ id, kind }) => ({ id, kind })),
  }
}

/** Per requested ID; only an actual HTTP 404 proves absence. */
export type ThreadMetadataOutcome = {
  id: string
  kind: 'readable' | 'not-found' | 'unreadable'
}

/** Keep evidence from metadata reads separate from the list's visible rows. */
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

// This applies to the unmasked threads.get metadata response, not a partial
// projection that may intentionally omit a Thread or Message identifier.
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

/** Exact reads for rows and probes share one pool. Membership checks require
 * an explicit label array on every message, unlike a previously listed row. */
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
        // An ARRAY, so `GoogleApi.get` emits one `metadataHeaders=` per name.
        // Comma-joined, Gmail reads the whole string as one header name, matches
        // nothing, and returns 200 with no headers.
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
      // A transient refusal of this metadata resource is not absence. Let
      // auth, scope and account quota errors fail the page instead.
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

/** Only admitted rows need label names or invitation evidence. Reuse the
 * exact reads that were already made to check membership. */
export async function summarizeThreadMetadata(
  api: GoogleApi,
  rows: ThreadMetadata[],
  knownAddresses?: string[],
  options: { strictLabels?: boolean; basic?: boolean } = {},
): Promise<MailThreadSummary[]> {
  const readable = rows.filter((row) => row.kind === 'readable')
  if (readable.length === 0) return []
  if (options.basic)
    return readable.map((thread) => ({
      ...summarize(thread, new Map(), undefined),
      automationUnknown: true,
      detailsPending: true,
      hasInvite: false,
    }))
  const names = options.strictLabels ? await fetchLabelNamesStrict(api) : await fetchLabelNames(api)
  return projectThreadRows(api, readable, names, knownAddresses)
}

async function projectThreadRows(
  api: GoogleApi,
  threads: ReadableThreadMetadata[],
  names: Map<string, string>,
  knownAddresses?: string[],
): Promise<MailThreadSummary[]> {
  const summaries = threads.map((thread) => summarize(thread, names, knownAddresses))

  // Metadata omits MIME children. Inspect only multipart MIME structure and
  // headers of the latest incoming; never request body bytes.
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

/**
 * Invitation evidence is a headers-only projection, never a full message: the
 * partial response selects MIME type, headers and parts only. Eight nested
 * levels are examined. Children beyond that bound set automationUnknown; a
 * 404 omits invitation evidence for that message, while other Google failures
 * still fail the page rather than being mistaken for negative evidence.
 */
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
      // A message can disappear after its thread metadata was fetched. Omit that
      // thread's invitation evidence; do not turn a lookup failure into proof.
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

/** Use the walker's validated routing for both descent and probe admission. */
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

/**
 * Which of these threads carry a calendar invite. Gmail's attachment search
 * avoids fetching full message bodies merely to draw one icon. Its result is
 * intersected with the page, using a date window with a day of slack either
 * side because Gmail interprets `after:`/`before:` in the account's timezone.
 * No mailbox term is needed: the ids may come from inbox, Sent or a search.
 */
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
    // Gmail's ceiling, and ids are all that comes back: a list costs the same
    // quota whether it answers one or five hundred. Deliberately far above any
    // real window rather than a cap that would silently lose badges.
    maxResults: '500',
  })

  const ids = new Set((page.threads ?? []).map((t) => t.id))
  return new Set(summaries.map((s) => s.id).filter((id) => ids.has(id)))
}

/** Build the actual Gmail query and the negative evidence available for a
 * structural list. An explicit query replaces the mailbox, and may change
 * how any appended term binds. Leave that grammar entirely to Gmail. */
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
    mailboxLabel: explicit ? null : home,
    excludes({ messages }: ReadableThreadMetadata): boolean {
      if (explicit || messages.some(({ labelIds }) => labelIds === undefined)) return false
      // A history entry is about one message, not its whole conversation.
      // Use the union only for negative proof; Gmail decides positive matches.
      const labels = new Set(messages.flatMap(({ labelIds }) => labelIds ?? []))
      return (
        requiredLabels.some((id) => !labels.has(id)) ||
        // threads.list doesn't opt into Spam or Trash for structural lists.
        messages.every(({ labelIds }) => labelIds!.includes('SPAM') || labelIds!.includes('TRASH'))
      )
    },
  }
}

/**
 * Gmail's own labels, which are not the user's.
 *
 * Everything else on a message is something the user filed it under, and only
 * those belong on a row as chips. `CATEGORY_*` is handled by prefix because the
 * set has grown before.
 */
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

/** Gmail's label name for each tab. `CATEGORY_PERSONAL` is the Primary tab:
 *  the one mapping that is silently wrong if it is guessed. */
const CATEGORY_BY_LABEL: Record<string, MailCategory> = {
  CATEGORY_PERSONAL: 'primary',
  CATEGORY_SOCIAL: 'social',
  CATEGORY_PROMOTIONS: 'promotions',
  CATEGORY_UPDATES: 'updates',
  CATEGORY_FORUMS: 'forums',
}

/** Gmail's query grammar uses the tab's short name, not its label id. */
function categoryQuery(category: MailCategory): string {
  return `category:${category}`
}

function isSystemLabel(id: string): boolean {
  return SYSTEM_LABELS.has(id) || id.startsWith('CATEGORY_')
}

/**
 * The unsubscribe link a newsletter advertises, if it offers a web one.
 *
 * The header may hold both forms (`<mailto:…>, <https://…>`), and only the
 * https one is something to hand the browser. A `mailto:` would mean sending
 * mail on the user's behalf, which a one-click affordance should never do
 * silently.
 */
function unsubscribeUrlOf(header: string | null): string | null {
  if (header === null) return null
  for (const match of header.matchAll(/<([^>]+)>/g)) {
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
    if (url.protocol === 'mailto:' && /^[^@\s,<>]+@[^@\s,<>]+\.[^@\s,<>]+$/.test(url.pathname)) {
      return candidate
    }
  } catch {
    return null
  }
  return null
}

function validListId(value: string | null): boolean {
  if (value === null) return false
  const match =
    /^\s*(?:[^<>\r\n]*?\s*)?<([A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+)>\s*$/.exec(
      value,
    )
  return match !== null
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

/** Everything derivable from the metadata fetch: everything except
 *  `hasInvite`. */
function summarize(
  thread: { id: string; messages: RawMessage[] },
  labelNames: Map<string, string>,
  knownAddresses?: string[],
): Omit<MailThreadSummary, 'hasInvite'> {
  const { messages } = thread
  const first = messages[0]!
  const last = messages.at(-1)!

  // A label anywhere in the thread applies to the thread, as in Gmail's own list.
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
    // The subject comes from the FIRST message: replies carry "Re:" prefixes
    // and a thread renamed mid-conversation would otherwise change identity.
    subject: headerOf(first.payload, 'Subject')?.trim() || '(no subject)',
    // The sender comes from the LAST: "who wrote most recently" is what a list
    // is scanned for.
    from: parseAddress(headerOf(last.payload, 'From')),
    date: isoDate(last),
    snippet: last.snippet ?? '',
    // Unread if ANY message in the thread is: that is what Gmail's own bolding
    // means, and the thread is the unit the user acts on.
    unread: messages.some((m) => m.labelIds?.includes('UNREAD') === true),
    // `SENT` is Gmail's own label for "this account sent this", so it needs no
    // comparison against the connected address, which would be wrong anyway
    // for aliases and send-as addresses.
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
    // From the LAST message: Gmail re-categorises a thread as it grows, and the
    // tab it sits in now is the one the user would look in for it.
    category: category ?? null,
    // An id with no name is dropped, not shown: `Label_12` on a row is worse
    // than no chip at all, and it is what a failed lookup would render.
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
    // Conservative evidence only; unknown MIME depth is reported separately.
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

/** `internalDate` is epoch ms as a string, and is the reliable one: the `Date`
 *  header is written by the sender and is routinely wrong or absent. */
function isoDate(message: RawMessage): string {
  const internal = Number(message.internalDate)
  if (Number.isFinite(internal) && internal > 0 && internal <= 8_640_000_000_000_000)
    return new Date(internal).toISOString()
  const header = headerOf(message.payload, 'Date')
  const parsed = header === null ? NaN : Date.parse(header)
  return Number.isNaN(parsed) ? '' : new Date(parsed).toISOString()
}

/** A part the reader lists as an attachment: one with a filename, however
 *  deep. `readThread` and `readAttachment` both ask this, so a message's
 *  attachments are numbered the same way in each. */
const isAttachmentPart = (part: RawPart): part is RawPart & { filename: string } =>
  Boolean(part.filename)

/** One thread, with every message in both representations (see the module note). */
export async function readThread(api: GoogleApi, threadId: string): Promise<MailThread> {
  const messages = await fetchFullThread(api, threadId)
  const walk = createMimeWalk()
  let bodyBudget = 16 * 1024 * 1024
  const projected = messages.map((message): MailMessage => {
    const preferred: PreferredBody = { plain: null, html: null }
    let hasCalendarPayload = false
    const attachments: MailAttachment[] = []
    walk(message.payload, (part, location, forwarded) => {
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
    // Charge only data that will actually be decoded, including the root fallback.
    for (const part of new Set([plain ?? html ?? fallback, html])) {
      const data = part?.body?.data
      if (data === undefined) continue
      if (typeof data !== 'string' || (bodyBudget -= data.length) < 0)
        throw new CalendarScanError('Gmail MIME data exceeds the reader limits')
    }
    return {
      id: message.id,
      from: parseAddress(headerOf(message.payload, 'From')),
      to: parseAddresses(headerOf(message.payload, 'To')),
      cc: parseAddresses(headerOf(message.payload, 'Cc')),
      bcc: parseAddresses(headerOf(message.payload, 'Bcc')),
      date: isoDate(message),
      body: projectText(plain, html, fallback),
      html: decodeBody(html?.body?.data) || null,
      attachments,
      hasCalendarPayload: !message.labelIds?.includes('DRAFT') && hasCalendarPayload,
    }
  })
  const first = messages[0]
  return {
    id: threadId,
    subject: headerOf(first?.payload, 'Subject')?.trim() || '(no subject)',
    webUrl: messageUrl(headerOf(first?.payload, 'Message-ID'), threadId),
    messages: projected,
  }
}

/** Preserve each HTML quote's extent only for the CLI's HTML-only fallback.
 * The reader and --full retain the original htmlToText projection. */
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
  let marked = html
  for (const { start, end } of spans.reverse()) {
    const quote = htmlToText(html.slice(start, end))
      .split('\n')
      .map((line) => `> ${line}`)
      .join('\n')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/\n/g, '<br>')
    marked = `${marked.slice(0, start)}<p>${quote}</p>${marked.slice(end)}`
  }
  return htmlToText(marked)
}

/**
 * The thread as the agent should see it: text bodies, no markup.
 *
 * Applied at the CLI door (`google.read`) rather than left to the agent to
 * ignore: an HTML body is many times the size of its text twin, and
 * unsanitized markup should reach exactly one consumer, the renderer that
 * sanitizes it.
 */
export function textOnly(
  thread: MailThread,
  { full = false }: { full?: boolean } = {},
): AgentMailThread {
  return {
    id: thread.id,
    subject: thread.subject,
    webUrl: thread.webUrl,
    messages: thread.messages.map(({ html: _html, hasCalendarPayload: _calendar, ...message }) => ({
      ...message,
      body: full
        ? message.body
        : cleanMailText(
            typeof _html === 'string' && message.body === htmlToText(_html)
              ? quotedHtmlText(_html)
              : message.body,
          ),
    })),
  }
}

/** The boolean columns of a summary, named by the type rather than by hand, so
 *  a flag that is renamed or stops being a boolean fails to compile here. */
type MailFlag = {
  [K in keyof MailThreadSummary]: MailThreadSummary[K] extends boolean ? K : never
}[keyof MailThreadSummary]

/**
 * Which system label sets which flag: **one table, read from both ends.**
 * `PATCHABLE_LABELS` is derived from its keys, so the set and the mapping
 * cannot drift apart.
 *
 * A *user* label is deliberately absent: the cache holds label NAMES, and
 * `Label_12` cannot become one without a lookup, so that case refetches.
 * `INBOX`, `TRASH` and `SPAM` are absent because they decide whether the row is
 * in the list at all, and `mail-sync` handles them as departures.
 *
 * Two callers: `mail-sync` applying what `history.list` reports, and `cache`
 * applying a write this app just made.
 */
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

/**
 * The writes: thread labels, then sending and drafts.
 *
 * `gmail.modify` permits everything here, including `messages.send`; the scope
 * is not what bounds the agent's sends (see `GOOGLE_SCOPES`). Adding a write is
 * a decision, not a refactor.
 *
 * None of these touch the cache. The ordering that keeps the two honest (Google
 * first, cache only on success) belongs to `data.ts`, which owns the cache.
 */

/**
 * Read is a **two-way** label, exactly like starred.
 *
 * Removing `UNREAD` clears it from every message, which is what Gmail itself
 * does when a thread is opened. `unread` is derived from any message carrying
 * the label (see `summarize`), so a partial removal would leave it set.
 *
 * The other direction exists for the agent: "leave this one for me" is a real
 * triage move.
 */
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

/** Gmail STARRED belongs to messages, so a thread stays starred while any message has it. */
export async function threadHasStarredMessage(api: GoogleApi, id: string): Promise<boolean> {
  const thread = (await api.request(
    'GET',
    `${BASE}/threads/${encodeURIComponent(id)}?format=minimal`,
  )) as { messages?: Array<{ labelIds?: string[] }> } | null
  return (
    thread?.messages?.some((message) => message.labelIds?.includes('STARRED') === true) ?? false
  )
}

/** Archive is the *absence* of `INBOX`, not the presence of anything. The
 *  thread is untouched otherwise: still searchable, still in All Mail. */
export async function archiveThread(api: GoogleApi, id: string): Promise<void> {
  await modifyThread(api, id, { remove: ['INBOX'] })
}

/**
 * Trash: **its own endpoint, not a label change.**
 *
 * `modify` with `addLabelIds: ['TRASH']` is the intuitive version and it does
 * not work: Gmail answers 200 and leaves the thread where it was. There is no
 * error to notice, only mail that reappears on the next refresh.
 *
 * Recoverable by design. Permanent deletion needs `https://mail.google.com/`,
 * which Holi does not request and will not.
 */
export async function trashThread(api: GoogleApi, id: string): Promise<void> {
  await api.post(`${BASE}/threads/${encodeURIComponent(id)}/trash`, {})
}

/** Undo for archive: `INBOX` back on. The view's Undo, nothing else. */
export async function unarchiveThread(api: GoogleApi, id: string): Promise<void> {
  await modifyThread(api, id, { add: ['INBOX'] })
}

/** Undo for trash, through `/untrash` for the same reason trash has its own
 *  endpoint: a label change on `TRASH` is answered 200 and ignored. */
export async function untrashThread(api: GoogleApi, id: string): Promise<void> {
  await api.post(`${BASE}/threads/${encodeURIComponent(id)}/untrash`, {})
}

/** The one shape every label write shares, so the URL and the body exist once.
 *  Empty arrays are omitted rather than sent. */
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

/**
 * Send a message.
 *
 * `id: null` is a **success**: `postJson` returns `null` when Google accepted
 * the request and the response body could not be read. The field is named `id`
 * rather than the result being `string | null` so that no caller can mistake
 * the absence of an id for the absence of a sent mail.
 */
export async function sendMessage(
  api: GoogleApi,
  mail: OutgoingMail,
): Promise<{ id: string | null }> {
  const sent = await api.postJson<{ id?: string }>(`${BASE}/messages/send`, {
    raw: toBase64Url(buildRfc822(mail)),
  })
  return { id: sent?.id ?? null }
}

/**
 * Create a draft: the outbound operation that reaches nobody, and the one the
 * skill teaches as the default.
 *
 * `threadId` is what files it in the conversation. Without it Gmail creates a
 * loose draft that looks correct in the drafts list and is not attached to
 * anything.
 */
export async function createDraft(
  api: GoogleApi,
  mail: OutgoingMail,
  threadId?: string,
  updateId?: string,
): Promise<{ id: string | null }> {
  if (updateId !== undefined && (!updateId.trim() || /[\r\n]/.test(updateId))) {
    throw new Error('invalid draft id')
  }
  const threading = threadId === undefined ? {} : await replyHeaders(api, threadId)
  const message = {
    raw: toBase64Url(buildRfc822({ ...mail, ...threading })),
    ...(threadId === undefined ? {} : { threadId }),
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

/**
 * Reply to a thread, threaded correctly and addressed correctly.
 *
 * Both of those are derived here rather than asked of the caller, because both
 * are things an LLM would get plausibly wrong: replying to the thread's *first*
 * sender rather than its last, or to the user's own last message; and building
 * `References` from the message being answered instead of the whole chain.
 *
 * Reads the raw thread rather than going through `readThread`, which drops the
 * two things this needs: the RFC-822 `Message-ID` of each message, and the
 * `SENT` label that says which ones are the user's own.
 */
export async function replyToThread(
  api: GoogleApi,
  threadId: string,
  body: string,
  options: { all?: boolean; attachments?: MailPart[] } = {},
): Promise<{ id: string | null }> {
  const thread = await api.get<RawThread>(`${BASE}/threads/${encodeURIComponent(threadId)}`, {
    format: 'metadata',
    metadataHeaders: ['Message-ID', 'Subject', 'From', 'To', 'Cc'],
  })
  const messages = thread.messages ?? []
  if (messages.length === 0) {
    throw new Error(`thread ${threadId} has no message to reply to`)
  }

  // The last message the user did NOT send. `SENT` is Gmail's own label, so it
  // needs no comparison against the connected address, which would be wrong
  // for aliases and send-as addresses anyway (see `summarize`). Falling back to
  // the last message covers a thread the user started and nobody answered.
  const inbound = [...messages].reverse().find((m) => m.labelIds?.includes('SENT') !== true)
  const target = inbound ?? messages[messages.length - 1]!

  const to = parseAddresses(headerOf(target.payload, 'From'))
    .map((address) => address.email)
    .filter((email) => email !== '')
  /**
   * **Reply, not reply-all, by default.** The user approving the confirmation
   * cannot check the audience: a reply's recipients are *derived from the
   * thread*, so they never appear in the command being approved. Reply-all
   * stays available, but has to be asked for.
   */
  const cc =
    options.all === true
      ? parseAddresses(headerOf(target.payload, 'Cc'))
          .map((address) => address.email)
          .filter((email) => email !== '')
      : []

  const subject = headerOf(target.payload, 'Subject')?.trim() ?? ''
  // `Re: Re: Re:` is what a naive prefix produces on a long thread.
  const replySubject = /^re:/i.test(subject) ? subject : `Re: ${subject}`

  // The WHOLE chain, in order, not just the message being answered. Gmail
  // threads on References; In-Reply-To alone sends fine and starts a new thread.
  const references = messages
    .map((message) => headerOf(message.payload, 'Message-ID'))
    .filter((id): id is string => id !== null && id !== '')
  const inReplyTo = headerOf(target.payload, 'Message-ID') ?? undefined

  const sent = await api.postJson<{ id?: string }>(`${BASE}/messages/send`, {
    raw: toBase64Url(
      buildRfc822({
        to,
        cc,
        subject: replySubject,
        body,
        ...(inReplyTo === undefined ? {} : { inReplyTo }),
        references,
        ...(options.attachments === undefined ? {} : { attachments: options.attachments }),
      }),
    ),
    // Belt and braces with the headers: the id files it in the thread even if a
    // Message-ID was missing, which is rare but legal.
    threadId,
  })
  return { id: sent?.id ?? null }
}

/**
 * The composer's Gmail surface.
 *
 * Separate from the agent's functions above: `createDraft` and `replyToThread`
 * derive their own recipients, which is right for an LLM working from an
 * instruction and wrong for a UI where the user has already been shown chips
 * they may have edited.
 */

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
  to: MailAddress[]
  cc: MailAddress[]
  bcc: MailAddress[]
  subject: string
  /**
   * The markdown source, byte-exact, when `X-Holi-Source` says this draft came
   * from Holi. `null` means the renderer must convert `html` itself: main
   * cannot, because `turndown` needs a DOM and main has none.
   */
  markdown: string | null
  html: string | null
  /**
   * The `text/plain` part, always. The fallback for a foreign draft with no
   * `text/html` at all (e.g. from a plain-text client). Without it the
   * composer opens blank over a real message.
   */
  text: string
  /** No `X-Holi-Source`. Not a gate: a foreign draft opens for editing after a
   *  conversion, and there is no read-only state anywhere in this feature. */
  foreign: boolean
}

/** The header `buildRfc822` writes on everything it builds. */
const SOURCE_HEADER_NAME = 'X-Holi-Source'

/**
 * The `In-Reply-To` and `References` for a reply into `threadId`.
 *
 * Resolved from a fresh `format=metadata` read every time, per send *and* per
 * save. Never held in the renderer and never baked at mount: `drafts.update`
 * replaces the whole draft, so a save that omits these strips them, and a draft
 * later sent from a phone starts a new conversation.
 *
 * The cost is one cheap metadata read per autosave.
 */
async function threadingHeaders(
  api: GoogleApi,
  threadId: string,
): Promise<{ inReplyTo?: string; references: string[] }> {
  const thread = await api.get<RawThread>(`${BASE}/threads/${encodeURIComponent(threadId)}`, {
    format: 'metadata',
    metadataHeaders: ['Message-ID'],
  })
  const messages = thread.messages ?? []
  // The WHOLE chain, oldest first. Gmail threads on References; In-Reply-To
  // alone sends fine and lands as a brand new thread.
  const references = messages
    .map((message) => headerOf(message.payload, 'Message-ID'))
    .filter((id): id is string => id !== null && id !== '')
  const last = references[references.length - 1]
  return { references, ...(last === undefined ? {} : { inReplyTo: last }) }
}

/**
 * Send into an existing thread, with the recipients the caller supplies.
 *
 * **Not `replyToThread`.** That one derives its own `to` and `cc` from the
 * thread, which is the right default for the agent and the wrong one here: the
 * composer has already shown the user chips they may have edited, and deriving
 * would silently discard the edit. This derives *only* the threading headers.
 */
export async function sendInThread(
  api: GoogleApi,
  threadId: string,
  mail: OutgoingMail,
): Promise<{ id: string | null }> {
  const threading = await threadingHeaders(api, threadId)
  const sent = await api.postJson<{ id?: string }>(`${BASE}/messages/send`, {
    raw: toBase64Url(buildRfc822({ ...mail, ...threading })),
    // Belt and braces with the headers: the id files it in the thread even if a
    // Message-ID was missing, which is rare but legal.
    threadId,
  })
  return { id: sent?.id ?? null }
}

/**
 * Create or replace the composer's draft: the one call the autosave loop wants.
 *
 * Separate from the agent's `createDraft` because an autosave has to be able to
 * *update*. A create on every save makes a second draft.
 */
export async function saveDraft(
  api: GoogleApi,
  mail: OutgoingMail,
  opts: { draftId?: string; threadId?: string } = {},
): Promise<{ id: string | null }> {
  const threading = opts.threadId === undefined ? {} : await threadingHeaders(api, opts.threadId)
  const attachments =
    opts.draftId === undefined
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

  // PUT, not PATCH: Gmail replaces the whole draft, which is why the threading
  // headers above are rebuilt on every save rather than assumed to survive.
  const draft = await api.putJson<{ id?: string }>(
    `${BASE}/drafts/${encodeURIComponent(opts.draftId)}`,
    { id: opts.draftId, message },
  )
  return { id: draft?.id ?? opts.draftId }
}

/**
 * Send a draft.
 *
 * `drafts.send`, **not** `messages.send` followed by `drafts.delete`. Gmail
 * removes the draft atomically; the two-call version leaves an orphan draft
 * whenever the second call fails.
 */
export async function sendDraft(api: GoogleApi, draftId: string): Promise<{ id: string | null }> {
  const sent = await api.postJson<{ id?: string }>(`${BASE}/drafts/send`, { id: draftId })
  return { id: sent?.id ?? null }
}

export async function deleteDraft(api: GoogleApi, draftId: string): Promise<void> {
  await api.del(`${BASE}/drafts/${encodeURIComponent(draftId)}`)
}

/** `drafts.list` carries no headers at all, so each draft costs a metadata
 *  read. Capped: a Drafts view is a list a human reads. */
const DRAFT_LIST_CAP = 50

export async function listDrafts(api: GoogleApi): Promise<DraftSummary[]> {
  const page = await api.get<{ drafts?: { id?: string }[] }>(`${BASE}/drafts`, {
    maxResults: String(DRAFT_LIST_CAP),
  })
  const ids = (page.drafts ?? [])
    .map((draft) => draft.id)
    .filter((id): id is string => id !== undefined)

  const summaries = await Promise.all(
    ids.map(async (id) => {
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
  )
  return summaries
}

export async function readDraft(api: GoogleApi, draftId: string): Promise<DraftBody> {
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
    to: parseAddresses(headerOf(payload, 'To')),
    cc: parseAddresses(headerOf(payload, 'Cc')),
    bcc: parseAddresses(headerOf(payload, 'Bcc')),
    subject: headerOf(payload, 'Subject') ?? '',
    // The marker means the text/plain part IS the markdown that produced this
    // draft, so it round-trips byte-exact. Without it there is nothing here to
    // trust, and the renderer converts the html instead.
    // Untrimmed, unlike everywhere else this is read: `replyBody` starts a reply
    // with two blank lines so the cursor sits above the quote, and trimming
    // would delete exactly that on reopen.
    markdown: foreign ? null : bodyTextOf(payload, { trim: false }),
    html: bodyHtmlOf(payload),
    text: bodyTextOf(payload, { trim: false }),
    foreign,
  }
}

/**
 * Every address this account may send from: the connected one plus its aliases.
 *
 * Needed so reply-all can exclude *all* of them. `gmail.modify` already permits
 * `settings.sendAs.list`.
 */
export async function listSendAs(api: GoogleApi): Promise<string[]> {
  const settings = await api.get<{ sendAs?: { sendAsEmail?: string }[] }>(`${BASE}/settings/sendAs`)
  return (
    (settings.sendAs ?? [])
      .map((entry) => entry.sendAsEmail)
      .filter((email): email is string => email !== undefined && email !== '')
      // Lowercased because these are compared against header addresses.
      .map((email) => email.toLowerCase())
  )
}

/**
 * Fetch one attachment's bytes, ready for `buildRfc822`.
 *
 * **The conversion is the point.** `attachments.get` answers base64**url**;
 * MIME needs standard base64. The mistake produces a file that opens as
 * garbage, visible only to the recipient. The filename and type come from the
 * caller because the wire answer carries neither.
 * @public exported for its test
 */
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

/**
 * One attachment's bytes, for saving into the vault: the `index`th of its
 * message's attachments, in the order `readThread` lists them.
 *
 * The renderer names an attachment by its place rather than Gmail's
 * `attachmentId`, which a small part does not have (its bytes come inline)
 * and which the reader's shapes and cache do not carry. `filename` must
 * still match, so a message whose parts read differently now is refused
 * rather than another file saved under its name.
 */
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
  // `attachments.get` and an inline body both answer base64url.
  return { filename, mimeType, bytes: Buffer.from(data, 'base64url') }
}

/** Gmail omits `threadId` on a loose draft; `null` is "belongs to no thread". */
function threadIdOf(message: RawMessage | undefined): string | null {
  const threadId = message?.threadId
  return threadId === undefined || threadId === '' ? null : threadId
}

/**
 * An attachment as it appears in a message payload, with the id needed to
 * fetch it. The reader shows only names and sizes and never downloads anything.
 */
interface AttachmentRef {
  filename: string
  mimeType: string
  attachmentId?: string
  data?: string
  disposition?: 'attachment' | 'inline'
  contentId?: string
}

function attachmentRefsOf(part: RawPart | undefined): AttachmentRef[] {
  const refs: AttachmentRef[] = []
  createMimeWalk()(part, (part) => {
    const body = part.body
    if (
      part.filename !== undefined &&
      part.filename !== '' &&
      body !== undefined &&
      (body.attachmentId !== undefined || body.data !== undefined || body.size === 0)
    )
      refs.push({
        filename: part.filename,
        mimeType: part.mimeType ?? 'application/octet-stream',
        ...(body.attachmentId === undefined ? {} : { attachmentId: body.attachmentId }),
        ...(body.data === undefined ? (body.size === 0 ? { data: '' } : {}) : { data: body.data }),
        ...(headerOf(part, 'Content-Disposition')?.toLowerCase().startsWith('inline')
          ? { disposition: 'inline' as const }
          : {}),
        ...(headerOf(part, 'Content-ID') === null
          ? {}
          : { contentId: headerOf(part, 'Content-ID')! }),
      })
  })
  return refs
}

async function draftAttachments(api: GoogleApi, draftId: string): Promise<MailPart[]> {
  const draft = await api.get<{ message?: RawMessage }>(
    `${BASE}/drafts/${encodeURIComponent(draftId)}`,
    { format: 'full' },
  )
  const message = draft.message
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

/**
 * Every attachment on a message, as MIME parts ready for `buildRfc822`.
 *
 * The renderer names a message; main fetches the bytes and hands them straight
 * to the assembler. Nothing base64 ever crosses the IPC seam.
 */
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
