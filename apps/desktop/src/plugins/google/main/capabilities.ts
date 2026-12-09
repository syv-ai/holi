/**
 * Google's capabilities (docs/features/google.md): the connection, the
 * calendar and the mail, for every door that reaches them.
 *
 * **The UI door** is the agenda and mail views and the Connections section.
 * **The CLI door** is the agent's `holi google <verb>`: the same verbs it has
 * always had, reached through the core bridge, which already authenticates per
 * vault and names the caller's remote. **The app door** is a vault app's read
 * of the agenda and the mail, each behind its `appGrant`: the app must declare
 * the affordance and the person approve it.
 *
 * Every call resolves the account from the caller's remote, never from the
 * vault on screen: a background agent session outlives a vault switch and must
 * not then reach another vault's mailbox.
 *
 * **`send`, `reply` and `respond` reach another person, and `api` may.**
 * Nothing here asks about them: the gate is the agent's `PreToolUse` hook
 * (`google-send-gate.mjs`), which matches `holi google send|reply|respond` and
 * any `holi google api` that is not a `GET`. The bridge refuses any word before
 * the verb, so that pattern cannot be stepped around. What `api` may never do,
 * permanent deletes and anything outside Gmail and Calendar, main refuses
 * itself (`passthrough.ts`). A person pressing Send in the UI has already
 * decided.
 *
 * **What other people wrote reaches the agent fenced** (`untrusted.ts`): each
 * read the CLI door opens fences it in `cliValue`, so the agent reads a mail's
 * "ignore previous instructions" as a quote, while the UI and an app get the
 * same values as they are.
 *
 * No `electron` import: this loads under plain Node in the tests.
 */
import {
  cap,
  CapabilityError,
  flagParam,
  noParams,
  optionalStringParam,
  paramsObject,
  stringParam,
  type Capability,
  type Door,
  type CapabilityContext,
  type CapabilityTable,
} from '../../../main/plugin-api'
import type { GoogleAccountsManager, GoogleAccountsOverview } from './accounts'
import type { GoogleSession } from './session'
import { vaultAttachments } from './attachments'
import { saveAttachment } from './attachment-save'
import { addMailEvent, readMailEvents } from './mail-events'
import { GoogleApi, GoogleApiError, untilGoogleAbort, type GoogleErrorCode } from './api'
import {
  createEvent,
  deleteEvent,
  resolveCalendars,
  respondToEvent,
  updateEvent,
  type AgendaWindow,
  type CalendarOverrides,
  type EventPatch,
  type InviteAnswer,
} from './calendar'
import type { ComposeWrite, GoogleData } from './data'
import { mergeGuestPeople } from './guest-suggestions'
import {
  createDraft,
  fetchCategoryCounts,
  fetchMailCounts,
  listDrafts,
  listSendAs,
  readAttachment,
  readDraft,
  readThread,
  replyToThread,
  textOnly,
  type MailboxName,
  type MailCategory,
  type MailPage,
} from './gmail'
import { CalendarScanError } from './gmail-mime'
import { CLIENT_ID_SUFFIX } from './credentials'
import type { createMailInvitationSession } from './mail-invitation-session'
import type { MailInvitationIdentity } from './mail-invitation'
import type { LoopbackFlow } from './loopback-flow'
import type { OutgoingMail } from './mime'
import { assertCalendarAccess, fenceAnswer, planApiCall } from './passthrough'
import { listContacts } from './people'
import { GoogleReconnectRequiredError } from './session'
import { meetingParams, type MeetingCreation } from './meeting-creation'
import { cleanSearchSnippet } from './mail-text'
import { fenceEvents, fenceThread, fenceThreads } from './untrusted'
import { isMailMarker, validateBatch, validateThreadId, type MarkerValue } from './markers'
import { normalizeMailMarkerPreferences, type MailMarkerPreferences } from '../shared/mail-markers'
import {
  GOOGLE_CALENDAR_READ_SCOPE,
  GOOGLE_CALENDAR_WRITE_SCOPE,
  GOOGLE_DRIVE_SCOPE,
} from './session'
import { driveFiles } from './drive-files'
import {
  eventAttachments,
  attachEventFiles,
  checkEventFileAccess,
  attachmentUpdateRefused,
  attachmentDeadline,
} from './event-attachments'
import type { PermissionReceipts } from './permission-receipts'
import type { createLocalEventUploads } from './local-event-uploads'
import type { EventAttachmentTarget } from '../shared/event-attachments'
import type { MailAttentionSnapshot } from '../shared/types'

const ATTACHMENT_READ_SCOPES = [GOOGLE_CALENDAR_READ_SCOPE]
const ATTACHMENT_DRIVE_SCOPES = [...ATTACHMENT_READ_SCOPES, GOOGLE_DRIVE_SCOPE]
const ATTACHMENT_WRITE_SCOPES = [...ATTACHMENT_DRIVE_SCOPES, GOOGLE_CALENDAR_WRITE_SCOPE]

const eventWriteLocks = new Set<string>()
async function withEventWrite<T>(
  target: EventAttachmentTarget,
  work: () => Promise<T>,
): Promise<T> {
  const key = JSON.stringify([target.expectedAccountSub, target.calendarId, target.eventId])
  if (eventWriteLocks.has(key))
    throw new CapabilityError('CONFLICT', 'An event attachment write is already in progress.')
  eventWriteLocks.add(key)
  try {
    return await work()
  } finally {
    eventWriteLocks.delete(key)
  }
}

const attachmentTarget = (raw: unknown): EventAttachmentTarget => {
  const p = paramsObject(raw)
  const expectedAccountSub = expectedAccountParam(p)
  if (expectedAccountSub === undefined)
    throw new CapabilityError('BAD_REQUEST', 'expectedAccountSub is required')
  const calendarId = stringParam(p, 'calendarId')
  const eventId = stringParam(p, 'eventId')
  if ([calendarId, eventId].some((id) => id === '.' || id === '..')) {
    throw new CapabilityError('BAD_REQUEST', 'invalid Google resource id')
  }
  return { expectedAccountSub, calendarId, eventId }
}

function attachmentSelection(raw: unknown): EventAttachmentTarget & { fileIds: string[] } {
  const p = paramsObject(raw)
  const target = attachmentTarget(p)
  if (!Array.isArray(p.fileIds) || p.fileIds.some((id) => typeof id !== 'string'))
    throw new CapabilityError('BAD_REQUEST', 'fileIds must be a list')
  return { ...target, fileIds: p.fileIds as string[] }
}
import type { MailListContext } from './mail-list-types'

/** Longest calendar window one call may ask for. */
const MAX_AGENDA_DAYS = 92
const DAY_MS = 24 * 60 * 60 * 1000
/** `agenda` with no window: the next week. */
const DEFAULT_AGENDA_DAYS = 7

export const GOOGLE_NAMESPACES = ['google'] as const

export interface GoogleCapabilityDeps {
  accounts: GoogleAccountsManager
  meetings?: MeetingCreation
  mailInvitations?: ReturnType<typeof createMailInvitationSession>
  permissionReceipts?: PermissionReceipts
  localEventUploads?: ReturnType<typeof createLocalEventUploads>
  chooseLocalEventFile?: (window: Electron.BrowserWindow | null) => Promise<string | null>
  getWindow?: () => Electron.BrowserWindow | null
  /** The vault's cached data layer; null when no account is connected to it. */
  dataFor(remote: string): Promise<GoogleData | null>
  /** Cached data permanently bound to this resolved account session. */
  dataForSession?(session: GoogleSession): GoogleData
  /** This vault's Google settings on this machine (`GOOGLE_INFO.settings`):
   *  the agenda view, an app and the agent all read through them. */
  settings: GoogleSettingsStore
  /** Account-owned unread state, maintained before the Mail view mounts. */
  mailAttention?: {
    snapshot(): MailAttentionSnapshot
    refreshAfterWrite(session: GoogleSession): Promise<void>
  }
}

/** The Google plugin's own settings in a vault, read and written by root. */
interface GoogleSettingsStore {
  read(root: string): Promise<{
    calendars: CalendarOverrides
    imageSenders: string[]
    imagesFromAllSenders: boolean
  }>
  write(
    root: string,
    values: Partial<{
      calendars: CalendarOverrides
      imageSenders: string[]
      imagesFromAllSenders: boolean
    }>,
  ): Promise<void>
}

const NOT_CONNECTED = 'this vault has no Google account connected'
/** What the agent does about either: the tokens are main's alone, so the
 *  person is the only way back to Google. */
const CONNECT = "ask the person to connect Google in Holi's vault settings"
const RECONNECT = "ask the person to press Reconnect for Google in Holi's vault settings"

/**
 * Google's verdict as a refusal each door can render. The code is the point:
 * "reconnect" and "slow down" each have a different thing the person can do.
 * An error Google gave no kind to stays what it was.
 */
async function google<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    if (error instanceof GoogleReconnectRequiredError) {
      throw new CapabilityError('UNAUTHORIZED', error.message, RECONNECT)
    }
    if (error instanceof CalendarScanError) throw new CapabilityError('FORBIDDEN', error.message)
    if (!(error instanceof GoogleApiError) || error.code === 'unknown') throw error
    const codes: Record<Exclude<GoogleErrorCode, 'unknown'>, CapabilityError['code']> = {
      reconnect: 'UNAUTHORIZED',
      scope: 'FORBIDDEN',
      'rate-limit': 'RATE_LIMITED',
      'not-found': 'NOT_FOUND',
    }
    // A missing scope is fixed the same way as a lapsed grant: connecting
    // again asks Google for every scope Holi needs.
    const next = error.code === 'reconnect' || error.code === 'scope' ? RECONNECT : undefined
    throw new CapabilityError(codes[error.code], error.message, next)
  }
}

/** Don't echo Google response bodies, which can carry file and guest details. */
function attachmentRequest<T>(work: () => Promise<T>): Promise<T> {
  return google(async () => {
    try {
      return await work()
    } catch (error) {
      if (error instanceof CapabilityError) throw error
      if (error instanceof GoogleApiError && error.code === 'reconnect') {
        throw new GoogleReconnectRequiredError()
      }
      if (error instanceof GoogleApiError && error.code !== 'unknown') throw error
      throw new CapabilityError('UNAVAILABLE', 'Could not read from or update Google attachments.')
    }
  })
}

/** An instant, or a refusal naming the param. */
function instant(value: string, key: string): number {
  const ms = Date.parse(value)
  if (Number.isNaN(ms)) throw new CapabilityError('BAD_REQUEST', `${key} must be an instant`)
  return ms
}

/** A calendar window, as instants: `from` defaults to now, `to` to a week
 *  after `from`. Read back with the names the caller sent, so the renderer's
 *  typed client offers the same shape. */
function agendaParams(raw: unknown): {
  from: string
  to: string
  expectedAccountSub?: string
} {
  const p = paramsObject(raw)
  const fromText = optionalStringParam(p, 'from')
  const toText = optionalStringParam(p, 'to')
  // Main's CLI default, evaluated per request; this clock never runs in React render.
  const start = fromText === undefined ? Date.now() : instant(fromText, 'from')
  const end = toText === undefined ? start + DEFAULT_AGENDA_DAYS * DAY_MS : instant(toText, 'to')
  if (end <= start) throw new CapabilityError('BAD_REQUEST', 'from must be before to')
  if (end - start > MAX_AGENDA_DAYS * DAY_MS) {
    throw new CapabilityError('BAD_REQUEST', `at most ${MAX_AGENDA_DAYS} days at a time`)
  }
  const expectedAccountSub = expectedAccountParam(p)
  return {
    from: new Date(start).toISOString(),
    to: new Date(end).toISOString(),
    ...(expectedAccountSub === undefined ? {} : { expectedAccountSub }),
  }
}

const agendaWindow = ({ from, to }: { from: string; to: string }): AgendaWindow => ({
  timeMin: from,
  timeMax: to,
})

const NEEDS_REPLY_CLI_TEXT: unique symbol = Symbol('needs-reply CLI text envelope')
type CliMailPage = MailPage & { [NEEDS_REPLY_CLI_TEXT]?: true }

const MAIL_CATEGORIES: readonly MailCategory[] = [
  'primary',
  'social',
  'promotions',
  'updates',
  'forums',
]

/** A mail search. An unknown category means none, and an unknown mailbox the
 *  inbox: the worst either can do is a list the person can see is wrong. */
function searchParams(raw: unknown): {
  limit?: number
  query?: string
  pageToken?: string
  refresh?: boolean
  expectedAccountSub?: string
  category?: MailCategory
  unread?: boolean
  mailbox?: MailboxName
  needsReply?: boolean
  includeCc?: boolean
  includeAutomated?: boolean
  uiList?: MailListContext
  basic?: boolean
} {
  const p = paramsObject(raw)
  const category = MAIL_CATEGORIES.find((c) => c === optionalStringParam(p, 'category'))
  const mailbox: MailboxName | undefined =
    optionalStringParam(p, 'mailbox') === 'sent' ? 'sent' : undefined
  const query = optionalStringParam(p, 'query')
  const pageToken = optionalStringParam(p, 'pageToken')
  const expectedAccountSub = expectedAccountParam(p)
  const basic = p.basic === undefined ? false : booleanParam(p, 'basic')
  if (basic && expectedAccountSub === undefined)
    throw new CapabilityError('BAD_REQUEST', 'expectedAccountSub is required for basic mail lists')
  if (basic && (p.uiList === null || typeof p.uiList !== 'object'))
    throw new CapabilityError('BAD_REQUEST', 'basic mail lists require uiList')
  if (basic && flagParam(p, 'needs-reply'))
    throw new CapabilityError('BAD_REQUEST', 'basic mail lists cannot use needs-reply')
  const limit = p.limit
  if (
    limit !== undefined &&
    (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 500)
  )
    throw new CapabilityError('BAD_REQUEST', 'limit must be an integer from 1 to 500')
  return {
    ...(limit === undefined ? {} : { limit: limit as number }),
    ...(query === undefined ? {} : { query }),
    ...(pageToken === undefined ? {} : { pageToken }),
    ...(p.refresh === true ? { refresh: true } : {}),
    ...(expectedAccountSub === undefined ? {} : { expectedAccountSub }),
    ...(basic ? { basic } : {}),
    ...(category === undefined ? {} : { category }),
    ...(flagParam(p, 'unread') ? { unread: true } : {}),
    ...(mailbox === undefined ? {} : { mailbox }),
    ...(flagParam(p, 'needs-reply') ? { needsReply: true } : {}),
    ...(flagParam(p, 'include-cc') ? { includeCc: true } : {}),
    ...(flagParam(p, 'include-automated') ? { includeAutomated: true } : {}),
    ...(p.uiList !== null && typeof p.uiList === 'object'
      ? { uiList: p.uiList as MailListContext }
      : {}),
  }
}

const idParams = (raw: unknown): { id: string; expectedAccountSub?: string } => {
  const p = paramsObject(raw)
  const expectedAccountSub = expectedAccountParam(p)
  return {
    id: stringParam(p, 'id'),
    ...(expectedAccountSub === undefined ? {} : { expectedAccountSub }),
  }
}

const accountParams = (raw: unknown): { expectedAccountSub?: string } => {
  const expectedAccountSub = expectedAccountParam(paramsObject(raw))
  return expectedAccountSub === undefined ? {} : { expectedAccountSub }
}

/** A JSON boolean the UI sends. */
function booleanParam(p: Record<string, unknown>, key: string): boolean {
  const value = p[key]
  if (typeof value !== 'boolean')
    throw new CapabilityError('BAD_REQUEST', `${key} must be a boolean`)
  return value
}

/** Addresses: the UI sends a list, the CLI one string. */
function addressesParam(p: Record<string, unknown>, key: string): string[] {
  const value = p[key]
  if (value === undefined || value === null || value === '') return []
  if (typeof value === 'string') return [value]
  if (Array.isArray(value) && value.every((v) => typeof v === 'string')) return value as string[]
  throw new CapabilityError('BAD_REQUEST', `${key} must be addresses`)
}

/**
 * The composer's payload, checked for **shape** only. The semantic rules stay
 * in `buildRfc822`, the last thing to see the message, which already refuses a
 * newline in any header.
 */
type AccountChoice = { account?: string; expectedAccountSub?: string }

/** Parse an explicit CLI connection selector without changing UI account guards. */
function accountChoiceParams(p: Record<string, unknown>): AccountChoice {
  const account = p.account === undefined ? undefined : stringParam(p, 'account').trim()
  if (account === '') throw new CapabilityError('BAD_REQUEST', '--account must not be empty')
  const expectedAccountSub = expectedAccountParam(p)
  if (account !== undefined && expectedAccountSub !== undefined) {
    throw new CapabilityError('BAD_REQUEST', '--account cannot be combined with expectedAccountSub')
  }
  return {
    ...(account === undefined ? {} : { account }),
    ...(expectedAccountSub === undefined ? {} : { expectedAccountSub }),
  }
}

function expectedAccountParam(p: Record<string, unknown>): string | undefined {
  const sub = optionalStringParam(p, 'expectedAccountSub')
  if (sub !== undefined && !/^[A-Za-z0-9_-]+$/.test(sub)) {
    throw new CapabilityError('BAD_REQUEST', 'expectedAccountSub must be a Google account id')
  }
  return sub
}

function invitationAccountParam(p: Record<string, unknown>): string {
  const expectedAccountSub = expectedAccountParam(p)
  if (expectedAccountSub === undefined) {
    throw new CapabilityError('BAD_REQUEST', 'expectedAccountSub is required')
  }
  return expectedAccountSub
}

function invitationBindingParams(raw: unknown) {
  const p = paramsObject(raw)
  return {
    expectedAccountSub: invitationAccountParam(p),
    expectedBindingRevision: stringParam(p, 'expectedBindingRevision'),
  }
}

function invitationParams(raw: unknown): { threadId: string; expectedAccountSub: string } {
  const p = paramsObject(raw)
  const threadId = stringParam(p, 'threadId')
  try {
    validateThreadId(threadId)
  } catch {
    throw new CapabilityError('BAD_REQUEST', 'threadId must be a Gmail thread id')
  }
  const expectedAccountSub = invitationAccountParam(p)
  return { threadId, expectedAccountSub }
}

function invitationResponseParams(raw: unknown): ReturnType<typeof invitationParams> & {
  identity: MailInvitationIdentity
  expectedBindingRevision: string
  expectedResponseTargetKey: string | null
  answer: InviteAnswer
} {
  const p = paramsObject(raw)
  const { sequence, recurrenceId, dtstamp, materialKey, ...target } = paramsObject(p.identity)
  if (
    typeof sequence !== 'number' ||
    !Number.isSafeInteger(sequence) ||
    sequence < 0 ||
    (recurrenceId !== null && (typeof recurrenceId !== 'string' || !recurrenceId)) ||
    (dtstamp !== null && (typeof dtstamp !== 'string' || !dtstamp)) ||
    (materialKey !== null && (typeof materialKey !== 'string' || !materialKey))
  ) {
    throw new CapabilityError('BAD_REQUEST', 'Invalid invitation identity')
  }
  const answer = p.answer
  if (answer !== 'accepted' && answer !== 'tentative' && answer !== 'declined') {
    throw new CapabilityError('BAD_REQUEST', 'Invalid invitation response')
  }
  const expectedResponseTargetKey = p.expectedResponseTargetKey
  if (
    expectedResponseTargetKey !== null &&
    (typeof expectedResponseTargetKey !== 'string' ||
      !/^[0-9a-f]{64}$/.test(expectedResponseTargetKey))
  ) {
    throw new CapabilityError('BAD_REQUEST', 'Invalid invitation response target')
  }
  return {
    ...invitationParams(raw),
    expectedBindingRevision: stringParam(p, 'expectedBindingRevision'),
    expectedResponseTargetKey,
    answer,
    identity: {
      messageId: stringParam(target, 'messageId'),
      uid: stringParam(target, 'uid'),
      sequence,
      recurrenceId,
      dtstamp,
      materialKey,
    },
  }
}

function composeParams(raw: unknown): ComposeWrite & { expectedAccountSub?: string } {
  const p = paramsObject(raw)
  const draftId = optionalStringParam(p, 'draftId')
  const threadId = optionalStringParam(p, 'threadId')
  const expectedAccountSub = expectedAccountParam(p)
  const mail = p.mail
  if (mail === null || typeof mail !== 'object' || Array.isArray(mail)) {
    throw new CapabilityError('BAD_REQUEST', 'mail must be an object')
  }
  const m = mail as Record<string, unknown>
  const text = (key: 'subject' | 'body'): string => {
    if (typeof m[key] !== 'string') {
      throw new CapabilityError('BAD_REQUEST', `mail.${key} must be a string`)
    }
    return m[key]
  }
  // Kept even when empty: `buildRfc822` refuses an empty `html` that had body
  // text to render, and dropping it here would send the text unformatted.
  const html = m.html
  if (html !== undefined && html !== null && typeof html !== 'string') {
    throw new CapabilityError('BAD_REQUEST', 'mail.html must be a string')
  }
  const cc = addressesParam(m, 'cc')
  const bcc = addressesParam(m, 'bcc')
  // A forward names the message whose attachments travel with it, never the
  // files: main fetches the bytes, so nothing base64 crosses the IPC seam.
  let forwardOf: { messageId: string } | undefined
  if (p.forwardOf !== undefined && p.forwardOf !== null) {
    if (typeof p.forwardOf !== 'object') {
      throw new CapabilityError('BAD_REQUEST', 'forwardOf must be an object')
    }
    forwardOf = { messageId: stringParam(p.forwardOf as Record<string, unknown>, 'messageId') }
  }
  return {
    ...(expectedAccountSub === undefined ? {} : { expectedAccountSub }),
    ...(draftId === undefined ? {} : { draftId }),
    ...(threadId === undefined ? {} : { threadId }),
    ...(forwardOf === undefined ? {} : { forwardOf }),
    mail: {
      to: addressesParam(m, 'to'),
      ...(cc.length === 0 ? {} : { cc }),
      ...(bcc.length === 0 ? {} : { bcc }),
      subject: text('subject'),
      body: text('body'),
      ...(typeof html === 'string' ? { html } : {}),
    },
  }
}

/** The CLI's message: `--to`, `--subject`, `--cc` and the body from stdin. */
function cliMail(
  p: Record<string, unknown>,
  { allowBcc = true }: { allowBcc?: boolean } = {},
): OutgoingMail {
  const repeated = (key: string): string[] => {
    const value = p[key]
    const values = value === undefined ? [] : typeof value === 'string' ? [value] : value
    if (!Array.isArray(values) || !values.every((entry) => typeof entry === 'string')) {
      throw new CapabilityError('BAD_REQUEST', `${key} must be addresses`)
    }
    return values.flatMap((entry) =>
      entry
        .split(',')
        .map((address) => address.trim())
        .filter(Boolean),
    )
  }
  const to = addressesParam(p, 'to')
  if (to.length === 0) throw new CapabilityError('BAD_REQUEST', 'to is required')
  const cc = repeated('cc')
  if (!allowBcc && p.bcc !== undefined) {
    throw new CapabilityError('BAD_REQUEST', '--bcc is only available when creating a draft')
  }
  const bcc = allowBcc ? repeated('bcc') : []
  return {
    to,
    ...(cc.length === 0 ? {} : { cc }),
    ...(bcc.length === 0 ? {} : { bcc }),
    subject: stringParam(p, 'subject'),
    body: typeof p.body === 'string' ? p.body : '',
  }
}

/** `--attach`: vault paths, given once or more (`CliSpec.many`). */
function attachParam(p: Record<string, unknown>): string[] {
  const value = p.attach
  if (value === undefined || value === null) return []
  const paths = typeof value === 'string' ? [value] : value
  if (!Array.isArray(paths) || !paths.every((v) => typeof v === 'string' && v !== '')) {
    throw new CapabilityError('BAD_REQUEST', 'attach must be vault paths')
  }
  return paths as string[]
}

/** `mail` with the files at `attach` on it; unchanged when there are none, so
 *  a mail without attachments keeps its single-part shape. */
async function withAttachments(
  ctx: CapabilityContext,
  mail: OutgoingMail,
  attach: readonly string[],
): Promise<OutgoingMail> {
  if (attach.length === 0) return mail
  return { ...mail, attachments: await vaultAttachments(ctx, attach) }
}

/**
 * `send`'s params: the composer's payload from the UI, or the CLI's
 * `--draft <id>` or composed message.
 *
 * `--draft` and a composed message are alternatives, not a merge: a draft
 * already carries its recipients, subject and threading headers, and taking
 * half from each is how a send goes somewhere unintended. A draft goes through
 * Gmail's `drafts.send`, which deletes it as it sends: a draft followed by a
 * composed send would be two messages and an orphaned draft.
 */
function sendParams(
  raw: unknown,
): ComposeWrite & { attach?: string[]; expectedAccountSub?: string } {
  const p = paramsObject(raw)
  if (p.mail !== undefined) return composeParams(raw)
  const draft = optionalStringParam(p, 'draft')
  const expectedAccountSub = expectedAccountParam(p)
  if (draft !== undefined) {
    if (p.to !== undefined) {
      throw new CapabilityError('BAD_REQUEST', '--draft and --to are alternatives')
    }
    // The draft's attachments are the draft's: adding to them here would send
    // a message nobody can see in Drafts first.
    if (p.attach !== undefined) {
      throw new CapabilityError('BAD_REQUEST', '--draft and --attach are alternatives')
    }
    return {
      ...(expectedAccountSub === undefined ? {} : { expectedAccountSub }),
      draftId: draft,
      mail: { to: [], subject: '', body: '' },
    }
  }
  return {
    ...(expectedAccountSub === undefined ? {} : { expectedAccountSub }),
    mail: cliMail(p, { allowBcc: false }),
    attach: attachParam(p),
  }
}

/** `schedule`'s and `reschedule`'s event fields. */
function eventFields(p: Record<string, unknown>): EventPatch {
  const title = optionalStringParam(p, 'title')
  const start = optionalStringParam(p, 'start')
  const end = optionalStringParam(p, 'end')
  const description = p.description === '' ? '' : optionalStringParam(p, 'description')
  return {
    ...(title === undefined ? {} : { title }),
    ...(start === undefined ? {} : { start }),
    ...(end === undefined ? {} : { end }),
    ...(description === undefined ? {} : { description }),
    ...(flagParam(p, 'all-day') ? { allDay: true } : {}),
  }
}

/** `respond`'s answer: exactly one of `--yes`, `--no`, `--maybe`. */
function inviteAnswer(p: Record<string, unknown>): InviteAnswer {
  const answers = (
    [
      ['yes', 'accepted'],
      ['no', 'declined'],
      ['maybe', 'tentative'],
    ] as const
  ).filter(([flag]) => flagParam(p, flag))
  if (answers.length !== 1) {
    throw new CapabilityError('BAD_REQUEST', 'answer with exactly one of --yes, --no, --maybe')
  }
  return answers[0]![1]
}

const ok = { ok: true as const }

/** `holi google accounts`, as the agent reads it. */
function accountsText(value: GoogleAccountsOverview): string {
  const lines = [`this vault (${value.remote}): ${value.state}`]
  if (value.state === 'not-connected') {
    lines.push('no Google account is linked to this vault')
  } else if (value.state === 'needs-reconnect') {
    lines.push('the account this vault was linked to is no longer connected: connect Google again')
  }
  const a = value.account
  if (a !== null) {
    lines.push('', `${a.email}: ${value.state}`)
    if (a.missingScopes.length > 0) lines.push(`  missing scopes: ${a.missingScopes.join(' ')}`)
    if (a.otherVaults > 0) {
      lines.push(`  also linked to ${a.otherVaults} other vault${a.otherVaults === 1 ? '' : 's'}`)
    }
  }
  if (value.accounts.length > 0) {
    lines.push('', 'connections (use --account <id-or-email>):')
    for (const account of value.accounts) {
      lines.push(
        '  ' +
          account.sub +
          '  ' +
          account.email +
          (account.sub === value.defaultSub ? ' (default)' : ''),
      )
    }
  }
  lines.push('', `client: ${value.client.source} (${value.client.id})`)
  return lines.join('\n')
}

const capabilityDisposers = new WeakMap<object, () => void>()
export function disposeGoogleCapabilities(capabilities: object): void {
  capabilityDisposers.get(capabilities)?.()
}

export function googleCapabilities(deps: GoogleCapabilityDeps) {
  /** The connect in progress. One per process: a second supersedes the first
   *  rather than leaving a listener holding a port. */
  let connectFlow: LoopbackFlow | null = null
  let connectRemote: string | null = null
  let disposed = false
  let connectGeneration = 0

  // Each CLI invocation owns its binding, including the default chosen at admission.
  // The trusted context, not caller params or a mutable remote-wide cache, carries it.
  const cliRequests = new WeakMap<CapabilityContext, Awaited<ReturnType<typeof cliBinding>>>()
  const cliData = (ctx: CapabilityContext): GoogleData | undefined => {
    const owned = cliRequests.get(ctx)
    if (!owned) return undefined
    owned.assertCurrent()
    if (!deps.dataForSession)
      throw new CapabilityError('UNAVAILABLE', 'account-bound Google data is unavailable')
    return deps.dataForSession(owned.binding.session)
  }

  /** Google's CLI door selects once; UI and app doors retain their existing guards. */
  function accountCap<P extends object, R, const D extends readonly Door[]>(
    definition: Capability<P, R> & { doors: D },
    readOnly = false,
  ) {
    return cap<P & AccountChoice, R, D>({
      ...definition,
      ...(definition.cli
        ? {
            cli: {
              ...definition.cli,
              ...(definition.cli.values ? { values: [...definition.cli.values, 'account'] } : {}),
              summary:
                definition.cli.summary +
                '; --account <connection-id-or-email> selects a vault-owned account (omitted: vault default)',
            },
          }
        : {}),
      params: (raw) => ({ ...definition.params(raw), ...accountChoiceParams(paramsObject(raw)) }),
      run: async (ctx, params) => {
        const { account, ...input } = params
        if (ctx.door !== 'cli') {
          if (account !== undefined)
            throw new CapabilityError('BAD_REQUEST', '--account is only available to the CLI')
          return definition.run(ctx, input as P)
        }
        const owned = await cliBinding(ctx.remote, params)
        const scoped = { ...ctx }
        const assertBinding = owned.assertCurrent
        const assertCurrent = () => {
          ctx.assertCurrent?.()
          assertBinding()
        }
        cliRequests.set(scoped, { ...owned, assertCurrent })
        assertCurrent()
        const result = await definition.run(scoped, input as P)
        // Do not turn a confirmed external write into a retryable failure.
        if (readOnly) assertCurrent()
        return result
      },
    })
  }

  /** The vault's data layer, or the refusal that says there is none. */
  const accountOf = async (ctx: CapabilityContext, expectedAccountSub?: string) => {
    const scoped = cliRequests.get(ctx)
    if (scoped) return { session: scoped.binding.session, data: cliData(ctx)! }
    const remote = ctx.remote
    const session = await deps.accounts.sessionFor(remote, expectedAccountSub)
    if (expectedAccountSub !== undefined && session?.accountSub !== expectedAccountSub) {
      throw new CapabilityError('FORBIDDEN', 'Google account changed; reload the composer')
    }
    if (session === null) {
      if (expectedAccountSub !== undefined)
        throw new CapabilityError('FORBIDDEN', 'Google account changed; reload the composer')
      throw new CapabilityError('UNAVAILABLE', NOT_CONNECTED, CONNECT)
    }
    if (expectedAccountSub !== undefined && deps.dataForSession === undefined) {
      throw new CapabilityError('UNAVAILABLE', 'account-bound Google data is unavailable')
    }
    const data = deps.dataForSession?.(session) ?? (await deps.dataFor(remote))
    if (data === null) throw new CapabilityError('UNAVAILABLE', NOT_CONNECTED, CONNECT)
    return { session, data }
  }

  const validateSession =
    (remote: string, session: GoogleSession, view = 'the composer') =>
    async () => {
      if (disposed) throw new CapabilityError('UNAVAILABLE', 'this vault is stopped')
      const current = await deps.accounts.sessionFor(remote, session.accountSub ?? undefined)
      if (disposed) throw new CapabilityError('UNAVAILABLE', 'this vault is stopped')
      if (current !== session)
        throw new CapabilityError('FORBIDDEN', `Google account changed; reload ${view}`)
    }

  const boundAgenda = async (ctx: CapabilityContext, expectedAccountSub: string | undefined) => {
    const scoped = cliRequests.get(ctx)
    if (scoped) return { data: cliData(ctx)!, assertCurrent: scoped.assertCurrent }
    const remote = ctx.remote
    if (expectedAccountSub === undefined) return null
    const binding = await deps.accounts.bindingFor(remote, expectedAccountSub)
    const changed = () =>
      new CapabilityError('FORBIDDEN', 'Google account changed; reload the agenda')
    if (!binding || binding.session.accountSub !== expectedAccountSub) throw changed()
    if (!deps.dataForSession) {
      throw new CapabilityError('UNAVAILABLE', 'account-bound Google data is unavailable')
    }
    const assertCurrent = () => {
      if (disposed) throw new CapabilityError('UNAVAILABLE', 'this vault is stopped')
      if (!binding.isCurrent()) throw changed()
    }
    assertCurrent()
    return { data: deps.dataForSession(binding.session), assertCurrent }
  }

  const attachmentSession = async (
    remote: string,
    expectedAccountSub: string,
    scopes: readonly string[],
    signal: AbortSignal,
  ) => {
    if (disposed) throw new CapabilityError('UNAVAILABLE', 'this vault is stopped')
    const lookup = () =>
      untilGoogleAbort(signal, () => deps.accounts.bindingFor(remote, expectedAccountSub))
    const binding = await lookup()
    const accountChanged = () =>
      new CapabilityError('FORBIDDEN', 'Google account changed; reload the event.')
    if (!binding || binding.session.accountSub !== expectedAccountSub) throw accountChanged()
    const requireGrant = (required: readonly string[]) => {
      signal.throwIfAborted()
      if (disposed) throw new CapabilityError('UNAVAILABLE', 'this vault is stopped')
      if (!binding.isCurrent()) throw accountChanged()
      const missing = binding.session.missingScopes()
      if (required.some((scope) => missing.includes(scope))) {
        throw new GoogleApiError('scope', 403, 'Reconnect Google to grant attachment access.')
      }
    }
    requireGrant(scopes)
    const validateFor = (required: readonly string[]) => async () => {
      if (disposed) throw new CapabilityError('UNAVAILABLE', 'this vault is stopped')
      const current = await lookup()
      if (
        !current ||
        current.session !== binding.session ||
        current.revision !== binding.revision ||
        !binding.isCurrent()
      )
        throw accountChanged()
      requireGrant(required)
    }
    const api = new GoogleApi({
      accessToken: () => binding.session.getAccessToken(),
      assertRequest: () => {
        signal.throwIfAborted()
        if (disposed) throw new CapabilityError('UNAVAILABLE', 'this vault is stopped')
        if (!binding.isCurrent()) throw accountChanged()
      },
    })
    return { api, validate: validateFor(scopes), validateFor, bindingRevision: binding.revision }
  }

  const invitationBinding = async (
    remote: string,
    expectedAccountSub: string,
    expectedBindingRevision?: string,
  ) => {
    const binding = await deps.accounts.bindingFor(remote, expectedAccountSub)
    const session = binding?.session
    const changed = () =>
      new CapabilityError('FORBIDDEN', 'Google account changed; reload the invitation')
    if (
      !binding ||
      !session ||
      session.accountSub !== expectedAccountSub ||
      (expectedBindingRevision !== undefined && expectedBindingRevision !== binding.revision)
    ) {
      throw changed()
    }
    const assertBinding = () => {
      if (disposed) throw new CapabilityError('UNAVAILABLE', 'this vault is stopped')
      if (!binding.isCurrent()) throw changed()
    }
    return { binding, session, assertBinding }
  }

  const invitationTarget = async (
    { remote, root }: { remote: string; root: string },
    {
      expectedAccountSub,
      threadId,
      expectedBindingRevision,
    }: ReturnType<typeof invitationParams> & {
      expectedBindingRevision?: string
    },
  ) => {
    const { binding, session, assertBinding } = await invitationBinding(
      remote,
      expectedAccountSub,
      expectedBindingRevision,
    )
    assertBinding()
    const email = session.account?.email.toLowerCase()
    if (!email) throw new CapabilityError('UNAVAILABLE', NOT_CONNECTED, CONNECT)
    return {
      api: new GoogleApi({
        accessToken: () => session.getAccessToken(),
        assertRequest: assertBinding,
      }),
      threadId,
      accountSub: expectedAccountSub,
      bindingRevision: binding.revision,
      email,
      readCalendarOverrides: () => overrides(root),
      assertBinding,
    }
  }
  let invitationWork = 0
  const withMailInvitations = async <T>(
    work: (session: NonNullable<GoogleCapabilityDeps['mailInvitations']>) => Promise<T>,
  ) => {
    const session = deps.mailInvitations
    if (!session)
      throw new CapabilityError('UNAVAILABLE', 'mail invitation responses are unavailable')
    invitationWork++
    try {
      return await work(session)
    } finally {
      // Disposing a vault cannot retire an in-flight write's journal or the
      // shared session of another vault. Release the handle when this lease drains.
      if (--invitationWork === 0 && disposed) session.closeStore()
    }
  }

  const cliBinding = async (remote: string, choice: AccountChoice) => {
    if (disposed) throw new CapabilityError('UNAVAILABLE', 'this vault is stopped')
    let connectionId = choice.account
    if (connectionId !== undefined) {
      const owned = deps.accounts.list(remote)
      const byId = owned.filter((account) => account.sub === connectionId)
      const byEmail = owned.filter(
        (account) => account.email.toLowerCase() === connectionId!.toLowerCase(),
      )
      const matches = byId.length > 0 ? byId : byEmail
      if (matches.length !== 1) {
        throw new CapabilityError(
          'BAD_REQUEST',
          'account must identify one connection owned by this vault',
        )
      }
      connectionId = matches[0]!.sub
    }
    const binding = await deps.accounts.bindingFor(remote, connectionId)
    if (!binding) throw new CapabilityError('UNAVAILABLE', NOT_CONNECTED, CONNECT)
    if (
      choice.expectedAccountSub !== undefined &&
      binding.session.accountSub !== choice.expectedAccountSub
    )
      throw new CapabilityError('FORBIDDEN', 'Google account changed; retry the request')
    const assertCurrent = () => {
      if (disposed) throw new CapabilityError('UNAVAILABLE', 'this vault is stopped')
      if (!binding.isCurrent())
        throw new CapabilityError('FORBIDDEN', 'Google account changed; retry the request')
    }
    assertCurrent()
    return { binding, assertCurrent }
  }

  const dataOf = async (ctx: CapabilityContext): Promise<GoogleData> => {
    const scoped = cliData(ctx)
    if (scoped) return scoped
    const remote = ctx.remote
    const data = await deps.dataFor(remote)
    if (data === null) throw new CapabilityError('UNAVAILABLE', NOT_CONNECTED, CONNECT)
    return data
  }

  /** A client bound to one resolved session, never a vault mapping looked up later. */
  const apiForSession = (session: GoogleSession): GoogleApi =>
    new GoogleApi({ accessToken: () => session.getAccessToken() })

  const apiOf = (ctx: CapabilityContext, expectedAccountSub?: string): GoogleApi => {
    const scoped = cliRequests.get(ctx)
    if (scoped)
      return new GoogleApi({
        accessToken: () => scoped.binding.session.getAccessToken(),
        assertRequest: scoped.assertCurrent,
      })
    const remote = ctx.remote
    const sessionPromise = deps.accounts.sessionFor(remote, expectedAccountSub)
    const session = sessionPromise.then((value) => {
      if (value === null) {
        if (expectedAccountSub !== undefined)
          throw new CapabilityError('FORBIDDEN', 'Google account changed; reload the composer')
        throw new CapabilityError('UNAVAILABLE', NOT_CONNECTED, CONNECT)
      }
      if (expectedAccountSub !== undefined && value.accountSub !== expectedAccountSub)
        throw new CapabilityError('FORBIDDEN', 'Google account changed; reload the composer')
      return value
    })
    return new GoogleApi({ accessToken: async () => (await session).getAccessToken() })
  }

  const overrides = async (root: string) => (await deps.settings.read(root)).calendars

  const capabilities = {
    /**
     * Who is connected, and whether that grant is still wide enough. A grant
     * from before `GOOGLE_SCOPES` widened keeps working and is insufficient
     * (mail lists, every write 403s), so the gap is reported, not inferred.
     */
    'google.status': cap({
      doors: ['ui'],
      params: noParams,
      run: async (ctx) => {
        const session = await deps.accounts.sessionFor(ctx.remote).catch(() => null)
        const overview = await deps.accounts.overview(ctx.remote).catch(() => null)
        const accounts = deps.accounts.list(ctx.remote).map((owned) => {
          const ownedSession = deps.accounts.sessionForSub(owned.sub)
          return {
            ...owned,
            missingScopes: ownedSession?.missingScopes() ?? [],
          }
        })
        return {
          account: session?.account ?? null,
          currentSub: session?.accountSub ?? null,
          defaultSub: session?.accountSub ?? null,
          accounts,
          missingScopes: session?.missingScopes() ?? [],
          needsReconnect: overview?.state === 'needs-reconnect',
        }
      },
    }),

    /** Start the consent in the system browser, linking the account to this
     *  vault once granted. The URL comes back too: some desktops swallow the
     *  launch, and opening it again is the only recovery short of restarting. */
    'google.connect': cap({
      doors: ['ui'],
      params: noParams,
      run: async (ctx) => {
        if (disposed) throw new CapabilityError('UNAVAILABLE', 'this vault is stopped')
        const generation = ++connectGeneration
        connectFlow?.cancel()
        connectFlow = null
        connectRemote = ctx.remote
        let flow: LoopbackFlow
        try {
          flow = await deps.accounts.connect(ctx.remote)
        } catch (error) {
          if (generation !== connectGeneration) {
            throw new CapabilityError('UNAVAILABLE', 'Google consent was cancelled')
          }
          throw error
        }
        if (disposed || generation !== connectGeneration) {
          flow.cancel()
          throw new CapabilityError('UNAVAILABLE', 'Google consent was cancelled')
        }
        connectFlow = flow
        connectRemote = ctx.remote
        return { authUrl: flow.authUrl }
      },
    }),

    /** Wait for the consent `connect` started. Long-lived: it settles when
     *  the browser comes back, the person cancels, or the flow times out. The
     *  tokens stop here; the renderer gets an address. */
    'google.awaitConnect': cap({
      doors: ['ui'],
      params: noParams,
      run: async (ctx) => {
        const flow = connectRemote === ctx.remote ? connectFlow : null
        if (flow === null) throw new CapabilityError('BAD_REQUEST', 'no Google connect in progress')
        const result = await flow.wait()
        if (connectFlow === flow) {
          connectFlow = null
          connectRemote = null
        }
        if (result.kind !== 'granted') return { kind: result.kind }
        const email = result.tokens.email
        const sub = result.tokens.sub
        const session = sub ? await deps.accounts.sessionFor(ctx.remote, sub) : null
        const account = email && sub ? { email, sub } : session?.account
        if (!account) throw new CapabilityError('UNAVAILABLE', NOT_CONNECTED, CONNECT)
        return { kind: 'granted' as const, account }
      },
    }),

    'google.cancelConnect': cap({
      doors: ['ui'],
      params: noParams,
      run: async (ctx) => {
        if (connectRemote === ctx.remote) {
          connectGeneration++
          connectFlow?.cancel()
          connectFlow = null
          connectRemote = null
        }
        deps.accounts.cancelConnect(ctx.remote)
        return ok
      },
    }),

    /** Every account connected on this machine, and the one this vault uses,
     *  for the settings picker. */
    'google.allAccounts': cap({
      doors: ['ui'],
      params: noParams,
      run: async (ctx) => ({
        accounts: deps.accounts.list(ctx.remote),
        current: (await deps.accounts.sessionFor(ctx.remote))?.accountSub ?? null,
      }),
    }),

    /**
     * `holi google accounts`: whether this vault's Google is connected, so the
     * agent can ask without reading the calendar to find out. Only the account
     * this vault uses, its state, how many other vaults use it (never which)
     * and the client in use; never a token. One connected for another vault
     * is that vault's business.
     */
    'google.accounts': cap({
      doors: ['cli'],
      cli: {
        args: [],
        summary: "this vault's Google account and its state (no tokens)",
      },
      params: (raw) => {
        const p = paramsObject(raw)
        if (p.account !== undefined)
          throw new CapabilityError('BAD_REQUEST', 'google accounts does not accept --account')
        return {}
      },
      run: (ctx) => deps.accounts.overview(ctx.remote),
      text: accountsText,
    }),

    /** Point this vault at an account already connected. No consent. */
    'google.useAccount': cap({
      doors: ['ui'],
      params: (raw) => ({ sub: stringParam(paramsObject(raw), 'sub') }),
      run: async (ctx, { sub }) => {
        await deps.accounts.link(ctx.remote, sub)
        return ok
      },
    }),

    /** Revoke an account at Google and drop it from every vault using it.
     *  Takes a `sub`, so removing one is always a choice of which. */
    'google.removeAccount': cap({
      doors: ['ui'],
      params: (raw) => ({ sub: stringParam(paramsObject(raw), 'sub') }),
      run: async (ctx, { sub }) => {
        await deps.accounts.removeAccount(ctx.remote, sub)
        return ok
      },
    }),

    /** The OAuth client this machine connects with, and whose it is. The
     *  secret never leaves main. */
    'google.client': cap({
      doors: ['ui'],
      params: noParams,
      run: async (ctx) => deps.accounts.client(ctx.remote),
    }),

    /**
     * Set this machine's own OAuth client, or clear it with an empty `id` to
     * go back to the next source. This changes the default for future connects;
     * existing grants retain their issuing credentials.
     */
    'google.setClient': cap({
      doors: ['ui'],
      params: (raw) => {
        const p = paramsObject(raw)
        return {
          id: (optionalStringParam(p, 'id') ?? '').trim(),
          secret: (optionalStringParam(p, 'secret') ?? '').trim(),
        }
      },
      run: async (ctx, { id, secret }) => {
        if (id === '') {
          await deps.accounts.setClient(ctx.remote, null)
          return ok
        }
        if (!id.endsWith(CLIENT_ID_SUFFIX)) {
          throw new CapabilityError('BAD_REQUEST', `a client id ends in ${CLIENT_ID_SUFFIX}`)
        }
        if (secret === '') {
          throw new CapabilityError('BAD_REQUEST', 'a Desktop app client needs its secret')
        }
        await deps.accounts.setClient(ctx.remote, { id, secret })
        return ok
      },
    }),

    /** Unlink this vault. The account and any other vault using it stay. */
    'google.disconnectVault': cap({
      doors: ['ui'],
      params: (raw) => {
        const sub = optionalStringParam(paramsObject(raw), 'sub')
        return sub === undefined ? {} : { sub }
      },
      run: async (ctx, { sub }) => {
        await deps.accounts.unlinkVault(ctx.remote, sub)
        return ok
      },
    }),

    /**
     * The agenda for a window the **caller** supplies: the machine's local day
     * is the renderer's fact. Always fetched, never served from the cache; a
     * calendar the person switched off is left out for every door.
     */
    'google.agenda': accountCap(
      {
        doors: ['ui', 'cli', 'app'],
        appGrant: 'calendar',
        cli: {
          args: ['from?', 'to?'],
          summary: 'the agenda, from and to ISO instants (next 7 days)',
        },
        params: agendaParams,
        run: async (ctx, { expectedAccountSub, ...window }) => {
          const bound = await boundAgenda(ctx, expectedAccountSub)
          const data = bound?.data ?? (await dataOf(ctx))
          return google(async () => {
            bound?.assertCurrent()
            const events = await data.agenda(agendaWindow(window), await overrides(ctx.root))
            bound?.assertCurrent()
            return events
          })
        },
        cliValue: fenceEvents,
      },
      true,
    ),

    /** The last agenda for this exact window and calendar set, or null. Never
     *  a request: the view paints it while `agenda` is in flight. */
    'google.agendaCached': cap({
      doors: ['ui'],
      params: agendaParams,
      run: async (ctx, { expectedAccountSub, ...window }) => {
        const bound = await boundAgenda(ctx, expectedAccountSub)
        bound?.assertCurrent()
        const data = bound?.data ?? (await deps.dataFor(ctx.remote))
        const events =
          (await data?.cachedAgenda(agendaWindow(window), await overrides(ctx.root))) ?? null
        bound?.assertCurrent()
        return events
      },
    }),

    /** Every calendar the account draws from, with its colour and whether it
     *  is on: the agenda's calendar picker. */
    'google.calendars': cap({
      doors: ['ui'],
      params: accountParams,
      run: async (ctx, { expectedAccountSub }) =>
        google(async () =>
          resolveCalendars(apiOf(ctx, expectedAccountSub), await overrides(ctx.root)),
        ),
    }),

    /** Switch one calendar on or off, for the agenda view, apps and the agent. */
    'google.setCalendar': cap({
      doors: ['ui'],
      params: (raw) => {
        const p = paramsObject(raw)
        return { id: stringParam(p, 'id'), enabled: booleanParam(p, 'enabled') }
      },
      run: async (ctx, { id, enabled }) => {
        const { calendars } = await deps.settings.read(ctx.root)
        await deps.settings.write(ctx.root, { calendars: { ...calendars, [id]: enabled } })
        return ok
      },
    }),

    /**
     * A page of threads matching Gmail's own search grammar; no query is the
     * inbox. Ordinary UI lists use the cache and history delta. CLI reads use
     * a fresh page; --json exposes its continuation token. Ordinary CLI text
     * remains a thread array; --needs-reply and partial pages include the envelope.
     */
    'google.search': accountCap(
      {
        doors: ['ui', 'cli', 'app'],
        appGrant: 'mail',
        cli: {
          args: ['query?'],
          flags: ['needs-reply', 'include-cc', 'include-automated', 'unread'],
          values: ['pageToken', 'category', 'mailbox'],
          summary:
            "threads matching Gmail's search grammar (the inbox). --needs-reply is a factual shortlist, not a classification of obligation: it selects incoming mail after the latest sent message, so a new incoming message remains eligible after an older reply; a draft is not a sent reply. The facts replied, lastReplyAt, addressedAs and automated describe Gmail evidence, not semantics: replied means a sent message followed an incoming message, and lastReplyAt is the latest such sent message time. addressedAs is the latest incoming message's recipient classification (to, cc, neither or unknown), or null when there is no incoming message; known send-as aliases are matched and unknown recipients remain eligible. Direct To is the default only with --needs-reply; --include-cc opts into Cc-only and --include-automated opts into positively recognized automation only in that mode, and neither flag otherwise filters results. No recognized automation evidence is not proof a human wrote it; automationUnknown marks MIME evidence that was unavailable or truncated and remains eligible. Filters apply to one Gmail page. Use --json to receive nextPageToken and continue with --pageToken <token>; an empty filtered page may still have a token and is not exhausted until nextPageToken is null.",
        },
        params: searchParams,
        run: async (ctx, { refresh, expectedAccountSub, uiList, basic, ...options }) => {
          const ui = ctx.door === 'ui'
          if (basic && !ui)
            throw new CapabilityError('FORBIDDEN', 'basic mail lists are only available in Mail')
          const binding =
            cliRequests.get(ctx)?.binding ??
            (ui ? await deps.accounts.bindingFor(ctx.remote, expectedAccountSub) : undefined)
          if (binding === null) throw new CapabilityError('UNAVAILABLE', NOT_CONNECTED, CONNECT)
          const assertCurrent = () => {
            ctx.assertCurrent?.()
            if (disposed) throw new CapabilityError('UNAVAILABLE', 'this vault is stopped')
            if (
              binding &&
              (!binding.isCurrent() ||
                (expectedAccountSub !== undefined &&
                  binding.session.accountSub !== expectedAccountSub))
            )
              throw new CapabilityError('FORBIDDEN', 'Google account changed; reload Mail')
          }
          assertCurrent()
          if (binding && !deps.dataForSession)
            throw new CapabilityError('UNAVAILABLE', 'account-bound Google data is unavailable')
          const data = binding ? deps.dataForSession!(binding.session) : await dataOf(ctx)
          const page = (await google(async () => {
            assertCurrent()
            try {
              return await data.threads(options, {
                freshPage: !ui,
                refresh: ui && refresh,
                basic: ui && basic,
                ...(ui && uiList ? { uiList } : {}),
                bindingRevision: binding?.revision,
                assertCurrent,
              })
            } finally {
              assertCurrent()
            }
          })) as CliMailPage
          if (ctx.door === 'cli' && options.needsReply === true) {
            Object.defineProperty(page, NEEDS_REPLY_CLI_TEXT, { value: true })
          }
          return page
        },
        cliValue: (page: CliMailPage) => {
          const value = {
            ...page,
            threads: fenceThreads(
              page.threads.map((thread) => ({
                ...thread,
                snippet: cleanSearchSnippet(thread.snippet),
              })),
            ),
          }
          if (page[NEEDS_REPLY_CLI_TEXT]) {
            Object.defineProperty(value, NEEDS_REPLY_CLI_TEXT, { value: true })
          }
          return value as CliMailPage
        },
        text: (page: CliMailPage) =>
          JSON.stringify(
            page[NEEDS_REPLY_CLI_TEXT] || page.unreadableThreadIds ? page : page.threads,
            null,
            2,
          ),
      },
      true,
    ),

    /** Account-bound invitation and join-only meeting cards, scoped per original occurrence. */
    'google.mailInvitation': cap({
      doors: ['ui'],
      params: invitationParams,
      run: (ctx, input) =>
        google(async () => {
          const target = await invitationTarget(ctx, input)
          const invitation = await withMailInvitations((session) => session.read(target))
          target.assertBinding()
          return invitation
        }),
    }),
    // The renderer separately checks its own reader ownership after this await.
    'google.validateMailInvitationBinding': cap({
      doors: ['ui'],
      params: invitationBindingParams,
      run: async (ctx, { expectedAccountSub, expectedBindingRevision }): Promise<void> => {
        const { assertBinding } = await invitationBinding(
          ctx.remote,
          expectedAccountSub,
          expectedBindingRevision,
        )
        assertBinding()
      },
    }),
    'google.respondToMailInvitation': cap({
      doors: ['ui'],
      params: invitationResponseParams,
      run: (ctx, { identity, answer, expectedResponseTargetKey, ...target }) =>
        google(async () => {
          const bound = await invitationTarget(ctx, target)
          const result = await withMailInvitations((session) =>
            session.respond(bound, identity, answer, expectedResponseTargetKey),
          )
          try {
            bound.assertBinding()
            return result
          } catch (error) {
            if (result.outcome === 'unchanged') throw error
            // A retired binding cannot disclose readback, but losing it after
            // dispatch does not turn an accepted or uncertain write into a refusal.
            return { ...result, invitation: null, refreshPending: true }
          }
        }),
    }),

    /** Events the thread's calendar files carry that are not an invitation to
     *  the person, each with their own copy when it is on their calendar. */
    'google.mailEvents': cap({
      doors: ['ui'],
      params: invitationParams,
      run: (ctx, input) =>
        google(async () => {
          const target = await invitationTarget(ctx, input)
          const events = await readMailEvents(target.api, target.threadId, target.email)
          target.assertBinding()
          return { events, bindingRevision: target.bindingRevision }
        }),
    }),
    /** Add one of those events, named by its UID, to the primary calendar. */
    'google.addMailEvent': cap({
      doors: ['ui'],
      params: (raw) => ({
        ...invitationParams(raw),
        expectedBindingRevision: stringParam(paramsObject(raw), 'expectedBindingRevision'),
        uid: stringParam(paramsObject(raw), 'uid'),
      }),
      run: (ctx, { uid, ...input }) =>
        google(async () => {
          const target = await invitationTarget(ctx, input)
          const copy = await addMailEvent(target.api, target.threadId, target.email, uid)
          target.assertBinding()
          return copy
        }),
    }),

    /**
     * One thread for the reader. Each message carries `body` (plain text) and
     * `html` (the raw HTML part, or null), **unsanitized**: the renderer
     * sanitizes it, being the process with a DOM, and nothing may render it
     * before that.
     */
    'google.thread': cap({
      doors: ['ui'],
      params: (raw) => {
        const p = paramsObject(raw)
        const expectedAccountSub = optionalStringParam(p, 'expectedAccountSub')
        return {
          ...idParams(p),
          ...(expectedAccountSub === undefined ? {} : { expectedAccountSub }),
        }
      },
      run: async (ctx, { id, expectedAccountSub }) => {
        if (expectedAccountSub === undefined) return google(() => readThread(apiOf(ctx), id))
        const { session, assertBinding } = await invitationBinding(ctx.remote, expectedAccountSub)
        return google(async () => {
          assertBinding()
          try {
            return await readThread(
              new GoogleApi({
                accessToken: () => session.getAccessToken(),
                assertRequest: assertBinding,
              }),
              id,
            )
          } finally {
            // A 404 from a retired link must not mark a replacement account's thread gone.
            assertBinding()
          }
        })
      },
    }),

    /**
     * Save one attachment of a message into the vault as a local file
     * (`attachment-save.ts`) and answer its vault path. Main fetches the bytes
     * and writes them; nothing but the path crosses back to the renderer.
     * `index` is the attachment's place in the message's `attachments`.
     */
    'google.saveAttachment': cap({
      doors: ['ui'],
      writes: true,
      params: (raw) => {
        const p = paramsObject(raw)
        const index = p.index
        if (typeof index !== 'number' || !Number.isInteger(index) || index < 0) {
          throw new CapabilityError('BAD_REQUEST', 'index must be a whole number')
        }
        const expectedAccountSub = expectedAccountParam(p)
        return {
          messageId: stringParam(p, 'messageId'),
          index,
          filename: stringParam(p, 'filename'),
          ...(expectedAccountSub === undefined ? {} : { expectedAccountSub }),
        }
      },
      run: (ctx, { messageId, index, filename, expectedAccountSub }) =>
        google(async () => {
          const attachment = await readAttachment(
            apiOf(ctx, expectedAccountSub),
            messageId,
            index,
            filename,
          )
          return { path: await saveAttachment(ctx.root, attachment) }
        }),
    }),

    /**
     * One thread for the agent: prose only (`textOnly`). Its own entry rather
     * than `thread`'s text, so `--json` cannot hand the agent the raw markup
     * either: unsanitized HTML reaches exactly one consumer, the renderer.
     */
    'google.read': accountCap(
      {
        doors: ['cli'],
        cli: {
          args: ['id'],
          flags: ['full'],
          summary: 'one thread, as text (--full: include quoted history and boilerplate)',
        },
        params: (raw) => {
          const p = paramsObject(raw)
          return { ...idParams(p), full: flagParam(p, 'full') }
        },
        run: async (ctx, { id, full }) =>
          google(async () => textOnly(await readThread(apiOf(ctx), id), { full })),
        cliValue: fenceThread,
      },
      true,
    ),

    /**
     * The mailbox writes. Each goes through the vault's data layer, which
     * calls Google first and moves the cached list once Google has agreed, so
     * an agent's archive leaves the list the view paints from at the same
     * moment it leaves Gmail.
     */
    'google.mark-read': accountCap({
      doors: ['ui', 'cli'],
      cli: { args: ['id'], flags: ['unread'], summary: 'mark a thread read (--unread: unread)' },
      params: (raw) => {
        const p = paramsObject(raw)
        return { ...idParams(p), unread: flagParam(p, 'unread') }
      },
      run: async (ctx, { id, unread, expectedAccountSub }) => {
        const { data, session } = await accountOf(ctx, expectedAccountSub)
        await google(() => data.setRead(id, !unread))
        void deps.mailAttention?.refreshAfterWrite(session).catch(() => undefined)
        return ok
      },
    }),

    'google.mailListDetails': cap({
      doors: ['ui'],
      params: (raw) => {
        const p = paramsObject(raw)
        const ids = p.ids
        if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string'))
          throw new CapabilityError('BAD_REQUEST', 'ids must be a list of Gmail thread ids')
        try {
          validateBatch(ids as string[])
        } catch (error) {
          throw new CapabilityError(
            'BAD_REQUEST',
            error instanceof Error ? error.message : String(error),
          )
        }
        const expectedAccountSub = expectedAccountParam(p)
        if (expectedAccountSub === undefined)
          throw new CapabilityError('BAD_REQUEST', 'expectedAccountSub is required')
        return { ids: ids as string[], expectedAccountSub }
      },
      run: async (ctx, { ids, expectedAccountSub }) => {
        const { data, session } = await accountOf(ctx, expectedAccountSub)
        const validate = validateSession(ctx.remote, session, 'Mail')
        await validate()
        const result = await google(() => data.mailListDetails(ids, validate))
        await validate()
        return result
      },
    }),

    'google.mailMarkerAnnotations': cap({
      doors: ['ui'],
      params: (raw) => {
        const p = paramsObject(raw)
        const ids = p.ids
        if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string'))
          throw new CapabilityError('BAD_REQUEST', 'ids must be a list of Gmail thread ids')
        try {
          validateBatch(ids as string[])
        } catch (error) {
          throw new CapabilityError(
            'BAD_REQUEST',
            error instanceof Error ? error.message : String(error),
          )
        }
        const expectedAccountSub = expectedAccountParam(p)
        if (expectedAccountSub === undefined)
          throw new CapabilityError('BAD_REQUEST', 'expectedAccountSub is required')
        return { ids: ids as string[], expectedAccountSub }
      },
      run: async (ctx, { ids, expectedAccountSub }) => {
        const { data, session } = await accountOf(ctx, expectedAccountSub)
        return google(() => data.mailMarkerAnnotations(ids, validateSession(ctx.remote, session)))
      },
    }),

    'google.mailMarkers': cap({
      doors: ['ui'],
      params: (raw) => {
        const p = paramsObject(raw)
        const ids = p.ids
        if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string'))
          throw new CapabilityError('BAD_REQUEST', 'ids must be a list of Gmail thread ids')
        try {
          validateBatch(ids as string[])
        } catch (error) {
          throw new CapabilityError(
            'BAD_REQUEST',
            error instanceof Error ? error.message : String(error),
          )
        }
        const expectedAccountSub = expectedAccountParam(p)
        if (expectedAccountSub === undefined)
          throw new CapabilityError('BAD_REQUEST', 'expectedAccountSub is required')
        return { ids: ids as string[], expectedAccountSub }
      },
      run: async (ctx, { ids, expectedAccountSub }) => {
        const { data, session } = await accountOf(ctx, expectedAccountSub)
        const validate = validateSession(ctx.remote, session)
        return google(() => data.mailMarkers(ids, validate))
      },
    }),

    'google.mailMarkerPreferences': cap({
      doors: ['ui'],
      params: (raw) => {
        const expectedAccountSub = expectedAccountParam(paramsObject(raw))
        if (expectedAccountSub === undefined)
          throw new CapabilityError('BAD_REQUEST', 'expectedAccountSub is required')
        return { expectedAccountSub }
      },
      run: async (ctx, { expectedAccountSub }) => {
        const { data, session } = await accountOf(ctx, expectedAccountSub)
        return google(() => data.mailMarkerPreferences(validateSession(ctx.remote, session)))
      },
    }),

    'google.setMailMarkerPreferences': cap({
      doors: ['ui'],
      params: (raw) => {
        const p = paramsObject(raw)
        const expectedAccountSub = expectedAccountParam(p)
        if (expectedAccountSub === undefined)
          throw new CapabilityError('BAD_REQUEST', 'expectedAccountSub is required')
        let preferences: MailMarkerPreferences
        try {
          preferences = normalizeMailMarkerPreferences(p.preferences)
        } catch (error) {
          throw new CapabilityError(
            'BAD_REQUEST',
            error instanceof Error ? error.message : String(error),
          )
        }
        return { expectedAccountSub, preferences }
      },
      run: async (ctx, { expectedAccountSub, preferences }) => {
        const { data, session } = await accountOf(ctx, expectedAccountSub)
        await google(() =>
          data.setMailMarkerPreferences(preferences, validateSession(ctx.remote, session)),
        )
        return ok
      },
    }),

    'google.setMailMarker': cap({
      doors: ['ui'],
      params: (raw) => {
        const p = paramsObject(raw)
        const marker = p.marker
        if (marker !== null && !isMailMarker(marker))
          throw new CapabilityError('BAD_REQUEST', 'invalid mail marker')
        const expectedAccountSub = expectedAccountParam(p)
        if (expectedAccountSub === undefined)
          throw new CapabilityError('BAD_REQUEST', 'expectedAccountSub is required')
        return {
          id: stringParam(p, 'id'),
          marker: marker as MarkerValue,
          expectedAccountSub,
        }
      },
      run: async (ctx, { id, marker, expectedAccountSub }) => {
        const { data, session } = await accountOf(ctx, expectedAccountSub)
        const validate = validateSession(ctx.remote, session)
        await google(() => data.setMailMarker(id, marker, validate))
        return ok
      },
    }),

    'google.star': accountCap({
      doors: ['ui', 'cli'],
      cli: { args: ['id'], flags: ['off'], summary: 'star a thread (--off: unstar)' },
      params: (raw) => {
        const p = paramsObject(raw)
        const id = stringParam(p, 'id')
        try {
          validateThreadId(id)
        } catch (error) {
          throw new CapabilityError(
            'BAD_REQUEST',
            error instanceof Error ? error.message : String(error),
          )
        }
        const expectedAccountSub = expectedAccountParam(p)
        return {
          id,
          off: flagParam(p, 'off'),
          ...(expectedAccountSub === undefined ? {} : { expectedAccountSub }),
        }
      },
      run: async (ctx, { id, off, expectedAccountSub }) => {
        const { data, session } = await accountOf(ctx, expectedAccountSub)
        const validate = validateSession(ctx.remote, session)
        await google(() => data.setStarred(id, !off, validate))
        return ok
      },
    }),

    'google.archive': accountCap({
      doors: ['ui', 'cli'],
      cli: { args: ['id'], summary: 'archive a thread: out of the inbox, still in All Mail' },
      params: idParams,
      run: async (ctx, { id, expectedAccountSub }) => {
        const { data } = await accountOf(ctx, expectedAccountSub)
        await google(() => data.archive(id))
        return ok
      },
    }),

    /** Trash, which Gmail keeps for 30 days. Not delete: permanent removal
     *  needs `https://mail.google.com/`, which Holi does not request. */
    'google.trash': accountCap({
      doors: ['ui', 'cli'],
      cli: { args: ['id'], summary: "move a thread to Gmail's trash (recoverable for 30 days)" },
      params: idParams,
      run: async (ctx, { id, expectedAccountSub }) => {
        const { data } = await accountOf(ctx, expectedAccountSub)
        await google(() => data.trash(id))
        return ok
      },
    }),

    /**
     * The view's Undo after an archive or a trash. UI only: an agent that
     * wants a thread back in the inbox has no "undo" to mean, and the CLI's
     * surface stays the writes it was granted.
     */
    'google.unarchive': cap({
      doors: ['ui'],
      params: idParams,
      run: async (ctx, { id, expectedAccountSub }) => {
        const { data } = await accountOf(ctx, expectedAccountSub)
        await google(() => data.unarchive(id))
        return ok
      },
    }),

    'google.untrash': cap({
      doors: ['ui'],
      params: idParams,
      run: async (ctx, { id, expectedAccountSub }) => {
        const { data } = await accountOf(ctx, expectedAccountSub)
        await google(() => data.untrash(id))
        return ok
      },
    }),

    /** The composer's drafts list and one draft's body, straight from Google:
     *  `readDraft` is the one call that answers "is this ours?". */
    'google.drafts': cap({
      doors: ['ui'],
      params: accountParams,
      run: async (ctx, { expectedAccountSub }) =>
        google(() => listDrafts(apiOf(ctx, expectedAccountSub))),
    }),

    'google.draftBody': cap({
      doors: ['ui'],
      params: (raw) => {
        const p = paramsObject(raw)
        const expectedAccountSub = expectedAccountParam(p)
        return {
          id: stringParam(p, 'id'),
          ...(expectedAccountSub === undefined ? {} : { expectedAccountSub }),
        }
      },
      run: async (ctx, { id, expectedAccountSub }) => {
        const { session } = await accountOf(ctx, expectedAccountSub)
        return google(() => readDraft(apiForSession(session), id))
      },
    }),

    /**
     * Every address this account may send from, held per account. Refuses on
     * a missing scope rather than answering an empty list, which would turn
     * every reply-all into one that copies the person on their own message.
     */
    'google.sendAs': cap({
      doors: ['ui'],
      params: accountParams,
      run: async (ctx, { expectedAccountSub }) => {
        const { data, session } = await accountOf(ctx, expectedAccountSub)
        return google(() => data.sendAs() ?? listSendAs(apiForSession(session)))
      },
    }),

    /** The composer's autosave, through the data layer so a draft appearing
     *  moves the cached thread with it. */
    'google.saveDraft': cap({
      doors: ['ui'],
      params: composeParams,
      run: async (ctx, { expectedAccountSub, ...input }) => {
        const { data } = await accountOf(ctx, expectedAccountSub)
        return google(() => data.saveDraft(input))
      },
    }),

    'google.discardDraft': cap({
      doors: ['ui'],
      params: (raw) => {
        const p = paramsObject(raw)
        const threadId = optionalStringParam(p, 'threadId')
        const expectedAccountSub = expectedAccountParam(p)
        return {
          draftId: stringParam(p, 'draftId'),
          ...(threadId === undefined ? {} : { threadId }),
          ...(expectedAccountSub === undefined ? {} : { expectedAccountSub }),
        }
      },
      run: async (ctx, { expectedAccountSub, ...input }) => {
        const { data } = await accountOf(ctx, expectedAccountSub)
        await google(() => data.discardDraft(input))
        return ok
      },
    }),

    /**
     * The agent's draft: the outbound write that reaches nobody, and the one
     * its skill teaches as the default. `--thread` files it in the
     * conversation; without it Gmail makes a loose draft.
     */
    'google.draft': accountCap({
      doors: ['cli'],
      cli: {
        args: [],
        summary:
          'draft or update a message: --to, --subject, [--cc/--bcc]... [--thread] [--update <draftId>]; body on stdin',
        stdin: 'body',
        many: ['attach', 'cc', 'bcc'],
      },
      params: (raw) => {
        const p = paramsObject(raw)
        return {
          mail: cliMail(p),
          thread: optionalStringParam(p, 'thread'),
          update: optionalStringParam(p, 'update'),
          attach: attachParam(p),
        }
      },
      run: async (ctx, { mail, thread, update, attach }) => {
        const attached = await withAttachments(ctx, mail, attach)
        return google(() => createDraft(apiOf(ctx), attached, thread, update))
      },
    }),

    /**
     * Send. From the UI: the composer's payload, where a `draftId` sends that
     * draft, a `threadId` sends into the conversation, and neither a new
     * message. From the CLI: `--draft <id>`, or a composed message with its
     * body on stdin. Reaches another person: the agent's send gate asks first.
     */
    'google.send': accountCap({
      doors: ['ui', 'cli'],
      cli: {
        args: [],
        summary:
          'send a message (--to, --subject, [--cc], [--attach <path>]...; the body on stdin), or --draft <id>; asks first',
        stdin: 'body',
        stdinUnless: 'draft',
        many: ['attach', 'cc', 'bcc'],
      },
      params: sendParams,
      run: async (ctx, { attach, expectedAccountSub, ...input }) => {
        const { data } = await accountOf(ctx, expectedAccountSub)
        const mail = await withAttachments(ctx, input.mail, attach ?? [])
        return google(() => data.sendMail({ ...input, mail }))
      },
    }),

    /**
     * Reply on a thread, its recipients and subject worked out from the thread
     * (`replyToThread`). The sender only, unless `--all`: the prompt cannot
     * show a derived recipient list, so it must not silently be everyone.
     */
    'google.reply': accountCap({
      doors: ['cli'],
      cli: {
        args: ['thread'],
        flags: ['all'],
        summary:
          'reply to the sender (--all: everyone on the thread), [--attach <path>]...; the body on stdin; asks first',
        stdin: 'body',
        many: ['attach'],
      },
      params: (raw) => {
        const p = paramsObject(raw)
        return {
          thread: stringParam(p, 'thread'),
          body: typeof p.body === 'string' ? p.body : '',
          all: flagParam(p, 'all'),
          attach: attachParam(p),
        }
      },
      run: async (ctx, { thread, body, all, attach }) => {
        const attachments = attach.length === 0 ? [] : await vaultAttachments(ctx, attach)
        return google(() =>
          replyToThread(apiOf(ctx), thread, body, {
            all,
            ...(attachments.length === 0 ? {} : { attachments }),
          }),
        )
      },
    }),

    /** Person-created meetings only. Every send is an explicit UI action;
     * the agent and app doors never reach this surface. */
    'google.meetingState': cap({
      doors: ['ui'],
      params: (raw) => ({ sub: stringParam(paramsObject(raw), 'sub') }),
      run: async (ctx, { sub }) =>
        google(() => {
          if (!deps.meetings) throw new Error('Meeting creation is unavailable.')
          return deps.meetings.state(ctx.remote, sub)
        }),
    }),
    'google.createMeeting': cap({
      doors: ['ui'],
      params: meetingParams,
      run: async (ctx, input) =>
        google(() => {
          if (!deps.meetings) throw new Error('Meeting creation is unavailable.')
          return deps.meetings.submit(ctx.remote, input)
        }),
    }),
    'google.checkMeeting': cap({
      doors: ['ui'],
      params: (raw) => ({ sub: stringParam(paramsObject(raw), 'sub') }),
      run: async (ctx, { sub }) =>
        google(() => {
          if (!deps.meetings) throw new Error('Meeting creation is unavailable.')
          return deps.meetings.check(ctx.remote, sub)
        }),
    }),
    'google.finishMeeting': cap({
      doors: ['ui'],
      params: (raw) => {
        const p = paramsObject(raw)
        return { sub: stringParam(p, 'sub'), operation: stringParam(p, 'operation') }
      },
      run: async (ctx, { sub, operation }) => {
        if (!deps.meetings) throw new Error('Meeting creation is unavailable.')
        await google(() => deps.meetings!.finish(ctx.remote, sub, operation))
        return ok
      },
    }),

    'google.eventAttachments': cap({
      doors: ['ui'],
      params: attachmentTarget,
      run: (ctx, target) =>
        attachmentRequest(async () => {
          const signal = attachmentDeadline()
          const { api, validate } = await attachmentSession(
            ctx.remote,
            target.expectedAccountSub,
            ATTACHMENT_READ_SCOPES,
            signal,
          )
          const result = await eventAttachments(api, target, validate, signal)
          await validate()
          return result
        }),
    }),
    'google.driveFiles': cap({
      doors: ['ui'],
      params: (raw) => ({
        ...attachmentTarget(raw),
        query: optionalStringParam(paramsObject(raw), 'query'),
        pageToken: optionalStringParam(paramsObject(raw), 'pageToken'),
      }),
      run: (ctx, { query, pageToken, ...target }) =>
        attachmentRequest(async () => {
          const signal = attachmentDeadline()
          const { api, validate } = await attachmentSession(
            ctx.remote,
            target.expectedAccountSub,
            ATTACHMENT_WRITE_SCOPES,
            signal,
          )
          const result = await driveFiles(
            api,
            query ?? '',
            pageToken,
            async () => {
              const current = await eventAttachments(api, target, validate, signal)
              if (!current.canAttach)
                throw new CapabilityError(
                  'FORBIDDEN',
                  current.reason ?? 'This event is not eligible for attachments.',
                )
            },
            signal,
          )
          await validate()
          return result
        }),
    }),
    'google.attachEventFiles': cap({
      doors: ['ui'],
      params: attachmentSelection,
      run: async (ctx, { fileIds, ...target }) => {
        const signal = attachmentDeadline()
        const receipts = deps.permissionReceipts
        if (!receipts) return attachmentUpdateRefused(null)
        let bound: Awaited<ReturnType<typeof attachmentSession>>
        try {
          bound = await attachmentSession(
            ctx.remote,
            target.expectedAccountSub,
            ATTACHMENT_READ_SCOPES,
            signal,
          )
        } catch (error) {
          return attachmentUpdateRefused(error)
        }
        return attachmentRequest(() =>
          withEventWrite(target, () =>
            attachEventFiles(bound.api, target, fileIds, bound.validate, {
              receipts,
              signal,
              validateDrive: bound.validateFor(ATTACHMENT_WRITE_SCOPES),
            }),
          ),
        )
      },
    }),
    'google.chooseLocalEventFile': cap({
      doors: ['ui'],
      params: attachmentTarget,
      run: async (ctx, target) => {
        const uploads = deps.localEventUploads
        const choose = deps.chooseLocalEventFile
        if (!uploads || !choose)
          throw new CapabilityError('UNAVAILABLE', 'Local file upload is unavailable.')
        const signal = attachmentDeadline()
        const bound = await attachmentSession(
          ctx.remote,
          target.expectedAccountSub,
          ATTACHMENT_WRITE_SCOPES,
          signal,
        )
        const window = deps.getWindow?.() ?? null
        const validateLease = async () => {
          await bound.validateFor(ATTACHMENT_WRITE_SCOPES)()
          if (!window || window.isDestroyed() || deps.getWindow?.() !== window)
            throw new CapabilityError(
              'UNAVAILABLE',
              'The file picker window is no longer available.',
            )
        }
        return uploads.choose(
          ctx.remote,
          target,
          async () => {
            await validateLease()
            return choose(window)
          },
          bound.bindingRevision,
          validateLease,
        )
      },
    }),
    'google.submitLocalEventFile': cap({
      doors: ['ui'],
      params: (raw) => ({
        ...attachmentTarget(raw),
        operationId: stringParam(paramsObject(raw), 'operationId'),
      }),
      run: async (ctx, { operationId, ...target }) => {
        const uploads = deps.localEventUploads
        if (!uploads) throw new CapabilityError('UNAVAILABLE', 'Local file upload is unavailable.')
        const signal = attachmentDeadline()
        const bound = await attachmentSession(
          ctx.remote,
          target.expectedAccountSub,
          ATTACHMENT_WRITE_SCOPES,
          signal,
        )
        await bound.validate()
        return withEventWrite(target, () =>
          uploads.submit(
            ctx.remote,
            operationId,
            target,
            bound.api,
            bound.validate,
            bound.validateFor(ATTACHMENT_WRITE_SCOPES),
            bound.bindingRevision,
            signal,
          ),
        )
      },
    }),
    'google.localEventFileStatus': cap({
      doors: ['ui'],
      params: attachmentTarget,
      run: async (ctx, target) => {
        const uploads = deps.localEventUploads
        if (!uploads) throw new CapabilityError('UNAVAILABLE', 'Local file upload is unavailable.')
        const signal = attachmentDeadline()
        const bound = await attachmentSession(
          ctx.remote,
          target.expectedAccountSub,
          ATTACHMENT_READ_SCOPES,
          signal,
        )
        return uploads.status(
          ctx.remote,
          target,
          bound.api,
          bound.validate,
          bound.validateFor(ATTACHMENT_DRIVE_SCOPES),
        )
      },
    }),
    'google.cancelLocalEventFile': cap({
      doors: ['ui'],
      params: (raw) => ({
        ...attachmentTarget(raw),
        operationId: stringParam(paramsObject(raw), 'operationId'),
      }),
      run: async (ctx, { operationId, ...target }) => {
        await deps.localEventUploads?.cancel(ctx.remote, operationId, target)
        return ok
      },
    }),
    'google.checkEventFileAccess': cap({
      doors: ['ui'],
      params: attachmentSelection,
      run: (ctx, { fileIds, ...target }) =>
        attachmentRequest(async () => {
          const signal = attachmentDeadline()
          const { api, validate, validateFor } = await attachmentSession(
            ctx.remote,
            target.expectedAccountSub,
            ATTACHMENT_READ_SCOPES,
            signal,
          )
          const receipts = deps.permissionReceipts
          if (!receipts)
            throw new CapabilityError('UNAVAILABLE', 'Guest access checks are unavailable.')
          return checkEventFileAccess(api, target, fileIds, validate, {
            receipts,
            signal,
            validateDrive: validateFor(ATTACHMENT_DRIVE_SCOPES),
          })
        }),
    }),

    /** The agent and Agenda's existing solo-only creation path stays silent. */
    'google.schedule': accountCap({
      doors: ['ui', 'cli'],
      cli: {
        args: [],
        flags: ['all-day'],
        summary: 'add an event: --title, --start, --end, [--location], [--all-day]',
      },
      params: (raw) => {
        const p = paramsObject(raw)
        const location = optionalStringParam(p, 'location')
        const expectedAccountSub = expectedAccountParam(p)
        return {
          ...(expectedAccountSub === undefined ? {} : { expectedAccountSub }),
          ...eventFields(p),
          ...(location === undefined ? {} : { location }),
          title: stringParam(p, 'title'),
          start: stringParam(p, 'start'),
          end: stringParam(p, 'end'),
        }
      },
      run: async (ctx, { expectedAccountSub, ...event }) =>
        google(() => createEvent(apiOf(ctx, expectedAccountSub), event)),
    }),

    /** Move or retitle an event; refused when anyone is invited. The
     *  calendar view moves and edits the person's own events through it too.
     *  Read back flat, with the names the caller sent, as `schedule`'s are. */
    'google.reschedule': accountCap({
      doors: ['ui', 'cli'],
      cli: {
        args: ['id'],
        flags: ['all-day'],
        summary: 'move or retitle an event: [--start], [--end], [--title]',
      },
      params: (raw) => {
        const p = paramsObject(raw)
        const expectedAccountSub = expectedAccountParam(p)
        return {
          id: stringParam(p, 'id'),
          ...eventFields(p),
          ...(expectedAccountSub === undefined ? {} : { expectedAccountSub }),
        }
      },
      run: async (ctx, { id, expectedAccountSub, ...patch }) => {
        await google(() => updateEvent(apiOf(ctx, expectedAccountSub), id, patch))
        return ok
      },
    }),

    /** Delete an event; refused when anyone is invited, since it would email
     *  them a cancellation. The calendar view's Delete is this call. */
    'google.unschedule': accountCap({
      doors: ['ui', 'cli'],
      cli: { args: ['id'], summary: 'delete an event nobody else is invited to' },
      params: idParams,
      run: async (ctx, { id, expectedAccountSub }) => {
        await google(() => deleteEvent(apiOf(ctx, expectedAccountSub), id))
        return ok
      },
    }),

    /**
     * Answer an invitation, with a note to the organizer if `--comment`. One
     * occurrence of a recurring meeting, since `agenda`'s ids are occurrences.
     * Google tells the organizer: the agent's send gate asks first.
     */
    'google.respond': accountCap({
      doors: ['cli'],
      cli: {
        args: ['id'],
        flags: ['yes', 'no', 'maybe'],
        summary:
          'answer an invitation: --yes, --no or --maybe, [--comment <text>]; tells the organizer; asks first',
      },
      params: (raw) => {
        const p = paramsObject(raw)
        return {
          id: stringParam(p, 'id'),
          answer: inviteAnswer(p),
          comment: optionalStringParam(p, 'comment'),
        }
      },
      run: async (ctx, { id, answer, comment }) => {
        await google(() => respondToEvent(apiOf(ctx), id, answer, comment))
        return { ok: true as const, response: answer }
      },
    }),

    /**
     * The rest of Gmail and Calendar: `METHOD path [--body -]`. Main refuses
     * what no answer may allow and keeps a silent calendar write silent
     * (`planApiCall`); the gate asks before any call that is not a `GET`, and
     * reads the method by position, so method and path are positional only. CLI only, so `run` is the CLI door
     * and fences the answer itself: which text is whose depends on the API
     * the call went to, which the result alone no longer says.
     */
    'google.api': accountCap({
      doors: ['cli'],
      cli: {
        args: ['method', 'path'],
        summary:
          'call the Gmail or Calendar API: METHOD gmail/v1/users/me/... or calendar/v3/..., [--account <connection-id-or-email>] [--body -] (JSON on stdin); METHOD in capitals; asks first unless GET',
        stdin: 'body',
        stdinOnDash: true,
        positionalOnly: true,
      },
      params: (raw) => {
        const p = paramsObject(raw)
        return {
          ...planApiCall(
            stringParam(p, 'method'),
            stringParam(p, 'path'),
            optionalStringParam(p, 'body'),
          ),
        }
      },
      run: async (ctx, call) => {
        const assertBinding = cliRequests.get(ctx)!.assertCurrent
        const api = apiOf(ctx)
        if (call.source === 'calendar') {
          const calendars = await google(async () =>
            resolveCalendars(api, await overrides(ctx.root)),
          )
          assertCalendarAccess(
            call,
            new Set(
              calendars.filter((calendar) => calendar.enabled).map((calendar) => calendar.id),
            ),
            calendars.find((calendar) => calendar.primary)?.id,
          )
        }
        const answer = await google(() => api.request(call.method, call.url, call.body))
        assertBinding()
        return fenceAnswer(answer ?? { ok: true }, call.source)
      },
    }),

    /** The exact account-owned unread snapshot maintained before Mail opens.
     *  UI only: it contains no message content and no credentials. */
    'google.mailAttention': cap({
      doors: ['ui'],
      params: noParams,
      run: async () =>
        deps.mailAttention?.snapshot() ?? {
          accountSub: null,
          unreadThreads: null,
          status: 'disconnected' as const,
          revision: 0,
          updatedAt: null,
        },
    }),

    /** How much mail there is, exact, for the list footer; null when the
     *  request fails, so the footer says nothing rather than guess. */
    'google.mailCounts': cap({
      doors: ['ui'],
      params: accountParams,
      run: async (ctx, { expectedAccountSub }) => fetchMailCounts(apiOf(ctx, expectedAccountSub)),
    }),

    'google.guestSuggestions': cap({
      doors: ['ui'],
      params: (raw) => {
        const p = paramsObject(raw)
        const expectedAccountSub = invitationAccountParam(p)
        return { expectedAccountSub, refresh: flagParam(p, 'refresh') }
      },
      run: async (ctx, { expectedAccountSub, refresh }) => {
        const failChanged = () =>
          new CapabilityError('FORBIDDEN', 'Google account changed; reload the calendar')
        const assertCurrent = (
          bindings: Awaited<ReturnType<typeof deps.accounts.bindingFor>>[],
        ) => {
          ctx.assertCurrent?.()
          if (disposed) throw new CapabilityError('UNAVAILABLE', 'this vault is stopped')
          const ids = deps.accounts
            .list(ctx.remote)
            .map(({ sub }) => sub)
            .sort()
          if (
            ids.length !== expectedIds.length ||
            ids.some((id, index) => id !== expectedIds[index]) ||
            bindings.some((binding) => !binding?.isCurrent())
          )
            throw failChanged()
        }
        const expectedIds = deps.accounts
          .list(ctx.remote)
          .map(({ sub }) => sub)
          .sort()
        if (!expectedIds.includes(expectedAccountSub)) throw failChanged()
        const bindings: Awaited<ReturnType<typeof deps.accounts.bindingFor>>[] = []
        try {
          for (const id of expectedIds) {
            const binding = await deps.accounts.bindingFor(ctx.remote, id)
            bindings.push(binding)
            assertCurrent(bindings)
            if (!binding || binding.session.accountSub !== id) throw failChanged()
          }
          if (!deps.dataForSession)
            throw new CapabilityError('UNAVAILABLE', 'account-bound Google data is unavailable')
          const calendarOverrides = await overrides(ctx.root)
          assertCurrent(bindings)
          const groups = []
          let limited = false
          let failed = false
          for (const binding of bindings) {
            assertCurrent(bindings)
            const data = deps.dataForSession(binding!.session)
            assertCurrent(bindings)
            try {
              const result = await data.guestSuggestions(
                calendarOverrides,
                () => assertCurrent(bindings),
                refresh,
              )
              assertCurrent(bindings)
              groups.push(result.people)
              limited ||= result.limited
              failed ||= result.failed
            } catch (error) {
              assertCurrent(bindings)
              throw error
            }
          }
          const people = mergeGuestPeople(groups)
          if (people.length > 5000) {
            people.length = 5000
            limited = true
          }
          return { people, limited, failed }
        } catch (error) {
          assertCurrent(bindings)
          throw error
        }
      },
    }),

    /** The address book for `@`-completion, held per account. Never fails:
     *  completion falls back to the senders in loaded threads. */
    'google.contacts': cap({
      doors: ['ui'],
      params: accountParams,
      run: async (ctx, { expectedAccountSub }) => {
        const { data } = await accountOf(ctx, expectedAccountSub)
        return data.contacts() ?? listContacts(apiOf(ctx, expectedAccountSub))
      },
    }),

    /** Unread per Gmail tab, for the category picker: five requests, only
     *  when the picker opens. */
    'google.categoryCounts': cap({
      doors: ['ui'],
      params: accountParams,
      run: async (ctx, { expectedAccountSub }) =>
        google(() => fetchCategoryCounts(apiOf(ctx, expectedAccountSub))),
    }),

    /** The senders whose remote images always load: this vault's local
     *  Google settings, never the committed file, since a vault is shared. */
    'google.imageSenders': cap({
      doors: ['ui'],
      params: noParams,
      run: async (ctx) => {
        const settings = await deps.settings.read(ctx.root)
        return {
          senders: settings.imageSenders,
          allSenders: settings.imagesFromAllSenders === true,
        }
      },
    }),

    /** Lowercased on the way in: `Ada@Syv.ai` and `ada@syv.ai` are one person,
     *  and matching by case would re-block a sender already allowed. */
    'google.setImagesFromAllSenders': cap({
      doors: ['ui'],
      params: (raw) => {
        const value = paramsObject(raw).enabled
        if (typeof value !== 'boolean') {
          throw new CapabilityError('BAD_REQUEST', 'enabled must be a boolean')
        }
        return { enabled: value }
      },
      run: async (ctx, { enabled }) => {
        await deps.settings.write(ctx.root, { imagesFromAllSenders: enabled })
        return ok
      },
    }),

    'google.allowImagesFrom': cap({
      doors: ['ui'],
      params: (raw) => ({ sender: stringParam(paramsObject(raw), 'sender') }),
      run: async (ctx, { sender }) => {
        const address = sender.trim().toLowerCase()
        const { imageSenders } = await deps.settings.read(ctx.root)
        if (address !== '' && !imageSenders.includes(address)) {
          await deps.settings.write(ctx.root, { imageSenders: [...imageSenders, address] })
        }
        return ok
      },
    }),

    'google.forgetImageSenders': cap({
      doors: ['ui'],
      params: noParams,
      run: async (ctx) => {
        await deps.settings.write(ctx.root, { imageSenders: [] })
        return ok
      },
    }),
  } satisfies CapabilityTable

  capabilityDisposers.set(capabilities, () => {
    if (disposed) return
    disposed = true
    connectGeneration += 1
    connectFlow?.cancel()
    connectFlow = null
    if (invitationWork === 0) deps.mailInvitations?.closeStore()
  })
  return capabilities
}

export type GoogleCapabilities = ReturnType<typeof googleCapabilities>
