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
import { readMailFiles } from './mail-local-attachments'
import { saveAttachment } from './attachment-save'
import { addMailEvent, readMailEvents } from './mail-events'
import {
  GoogleApi,
  GoogleApiError,
  GoogleResourceTimeoutError,
  GoogleWriteUncertainError,
  untilGoogleAbort,
  type GoogleErrorCode,
} from './api'
import {
  createEvent,
  deleteEvent,
  readInvite,
  resolveCalendars,
  respondToEvent,
  updateEvent,
  type AgendaWindow,
  type CalendarOverrides,
  type EventPatch,
  type InviteAnswer,
} from './calendar'
import type { ComposeWrite, GoogleData } from './data'
import { createHash } from 'node:crypto'
import { mergeGuestPeople } from './guest-suggestions'
import {
  createDraft,
  fetchCategoryCounts,
  fetchMailCounts,
  listDrafts,
  listSendAs,
  readAttachment,
  readDraft,
  fetchMessageAttachments,
  readThread,
  replyTarget,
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
import type { MailPart, OutgoingMail } from './mime'
import { assertCalendarAccess, fenceAnswer, planApiCall } from './passthrough'
import { listContacts } from './people'
import { GoogleReconnectRequiredError } from './session'
import { meetingParams, type MeetingCreation } from './meeting-creation'
import { draftFingerprint, type AgentConfirmation, type ScheduledSends } from './scheduled-send'
import type { Outgoing, SendQuestion } from '../../../main/plugin-api'
import type { HeldScheduledNotice, ScheduledSend } from '../shared/scheduled-send'
import { cleanSearchSnippet } from './mail-text'
import { fenceEvents, fenceThread, fenceThreads } from './untrusted'
import { isMailMarker, validateBatch, validateThreadId, type MarkerValue } from './markers'
import { fenceUntrusted } from '@holi/shared'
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
import { createMailLabelCapabilities, type MailLabelCoordinator } from './mail-label-capabilities'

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

const MAX_AGENDA_DAYS = 92
const DAY_MS = 24 * 60 * 60 * 1000
const DEFAULT_AGENDA_DAYS = 7

export const GOOGLE_NAMESPACES = ['google'] as const

export interface GoogleCapabilityDeps {
  accounts: GoogleAccountsManager
  mailLabels?: MailLabelCoordinator
  meetings?: MeetingCreation
  mailInvitations?: ReturnType<typeof createMailInvitationSession>
  permissionReceipts?: PermissionReceipts
  localEventUploads?: ReturnType<typeof createLocalEventUploads>
  chooseLocalEventFile?: (window: Electron.BrowserWindow | null) => Promise<string | null>
  chooseLocalMailFiles?: (window: Electron.BrowserWindow | null) => Promise<string[] | null>
  presentationLease?: () => () => boolean
  getWindow?: () => Electron.BrowserWindow | null
  dataFor(remote: string): Promise<GoogleData | null>
  dataForSession?(session: GoogleSession): GoogleData
  scheduledSends?: ScheduledSends
  prepareOutgoing?: (kind: 'mail' | 'calendar', account: string) => Promise<() => Promise<void>>
  sendQuestion: SendQuestion
  settings: GoogleSettingsStore
  mailAttention?: {
    snapshot(): MailAttentionSnapshot
    refreshAfterWrite(session: GoogleSession): Promise<void>
  }
}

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
const CONNECT = "ask the person to connect Google in Holi's vault settings"
const RECONNECT = "ask the person to press Reconnect for Google in Holi's vault settings"

async function google<T>(
  work: () => Promise<T>,
  uncertainMessage = 'Google may have completed this write. Verify its result before retrying.',
): Promise<T> {
  try {
    return await work()
  } catch (error) {
    if (error instanceof GoogleWriteUncertainError)
      throw new CapabilityError('UNAVAILABLE', uncertainMessage)
    if (
      error instanceof GoogleResourceTimeoutError ||
      (error instanceof GoogleApiError &&
        error.code === 'unknown' &&
        (error.status === 0 || error.status === 408 || error.status >= 500))
    )
      throw new CapabilityError(
        'UNAVAILABLE',
        'Google is temporarily unavailable. Retry when online.',
      )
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
    const next = error.code === 'reconnect' || error.code === 'scope' ? RECONNECT : undefined
    throw new CapabilityError(codes[error.code], error.message, next)
  }
}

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

function instant(value: string, key: string): number {
  const ms = Date.parse(value)
  if (Number.isNaN(ms)) throw new CapabilityError('BAD_REQUEST', `${key} must be an instant`)
  return ms
}

function agendaParams(raw: unknown): {
  from: string
  to: string
  expectedAccountSub?: string
  expectedBindingRevision?: string
} {
  const p = paramsObject(raw)
  const fromText = optionalStringParam(p, 'from')
  const toText = optionalStringParam(p, 'to')
  const start = fromText === undefined ? Date.now() : instant(fromText, 'from')
  const end = toText === undefined ? start + DEFAULT_AGENDA_DAYS * DAY_MS : instant(toText, 'to')
  if (end <= start) throw new CapabilityError('BAD_REQUEST', 'from must be before to')
  if (end - start > MAX_AGENDA_DAYS * DAY_MS) {
    throw new CapabilityError('BAD_REQUEST', `at most ${MAX_AGENDA_DAYS} days at a time`)
  }
  const expectedAccountSub = expectedAccountParam(p)
  const expectedBindingRevision = optionalStringParam(p, 'expectedBindingRevision')
  if (expectedBindingRevision !== undefined && expectedBindingRevision.length === 0) {
    throw new CapabilityError('BAD_REQUEST', 'expectedBindingRevision must not be empty')
  }
  if (expectedBindingRevision !== undefined && expectedAccountSub === undefined) {
    throw new CapabilityError(
      'BAD_REQUEST',
      'expectedAccountSub is required with expectedBindingRevision',
    )
  }
  return {
    from: new Date(start).toISOString(),
    to: new Date(end).toISOString(),
    ...(expectedAccountSub === undefined ? {} : { expectedAccountSub }),
    ...(expectedBindingRevision === undefined ? {} : { expectedBindingRevision }),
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

function booleanParam(p: Record<string, unknown>, key: string): boolean {
  const value = p[key]
  if (typeof value !== 'boolean')
    throw new CapabilityError('BAD_REQUEST', `${key} must be a boolean`)
  return value
}

function addressesParam(p: Record<string, unknown>, key: string): string[] {
  const value = p[key]
  if (value === undefined || value === null || value === '') return []
  if (typeof value === 'string') return [value]
  if (Array.isArray(value) && value.every((v) => typeof v === 'string')) return value as string[]
  throw new CapabilityError('BAD_REQUEST', `${key} must be addresses`)
}

type AccountChoice = { account?: string; expectedAccountSub?: string }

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
  const html = m.html
  if (html !== undefined && html !== null && typeof html !== 'string') {
    throw new CapabilityError('BAD_REQUEST', 'mail.html must be a string')
  }
  const cc = addressesParam(m, 'cc')
  const bcc = addressesParam(m, 'bcc')
  let forwardOf: { messageId: string } | undefined
  if (p.forwardOf !== undefined && p.forwardOf !== null) {
    if (typeof p.forwardOf !== 'object') {
      throw new CapabilityError('BAD_REQUEST', 'forwardOf must be an object')
    }
    forwardOf = { messageId: stringParam(p.forwardOf as Record<string, unknown>, 'messageId') }
  }
  const attachments = m.attachments === undefined ? undefined : mailAttachments(m.attachments)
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
      ...(attachments === undefined ? {} : { attachments }),
    },
    ...(attachments === undefined ? {} : { attachments }),
  }
}

function canonicalBase64(value: string): boolean {
  if (value.length % 4 !== 0) return false
  let padding = 0
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    const alphabet =
      (code >= 65 && code <= 90) ||
      (code >= 97 && code <= 122) ||
      (code >= 48 && code <= 57) ||
      code === 43 ||
      code === 47
    if (alphabet) {
      if (padding !== 0) return false
      continue
    }
    if (code !== 61 || index < value.length - 2) return false
    padding += 1
    if (padding > 2) return false
  }
  return true
}

function mailAttachments(value: unknown): MailPart[] {
  if (!Array.isArray(value))
    throw new CapabilityError('BAD_REQUEST', 'mail.attachments must be a list')
  let total = 0
  return value.map((entry) => {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry))
      throw new CapabilityError('BAD_REQUEST', 'Invalid mail attachment')
    const part = entry as Record<string, unknown>
    const encoded = part.data
    if (
      typeof part.filename !== 'string' ||
      /[\r\n\0]/.test(part.filename) ||
      typeof part.mimeType !== 'string' ||
      !/^[\w!#$&^_.+-]+\/[\w!#$&^_.+-]+$/.test(part.mimeType) ||
      typeof encoded !== 'string' ||
      encoded.length > 4 * Math.ceil((18 * 1024 * 1024) / 3) ||
      !canonicalBase64(encoded) ||
      (part.disposition !== undefined &&
        part.disposition !== 'attachment' &&
        part.disposition !== 'inline') ||
      (part.contentId !== undefined &&
        (typeof part.contentId !== 'string' || /[\r\n\0]/.test(part.contentId)))
    )
      throw new CapabilityError('BAD_REQUEST', 'Invalid mail attachment')
    const padding = encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0
    total += (encoded.length / 4) * 3 - padding
    if (total > 18 * 1024 * 1024)
      throw new CapabilityError('BAD_REQUEST', 'Attachments exceed 18 MiB')
    const decoded = Buffer.from(encoded, 'base64')
    if (decoded.toString('base64') !== encoded)
      throw new CapabilityError('BAD_REQUEST', 'Invalid mail attachment encoding')
    return part as unknown as MailPart
  })
}

const fenceMailText = (text: string): string => fenceUntrusted(text, 'mail')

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

function attachParam(p: Record<string, unknown>): string[] {
  const value = p.attach
  if (value === undefined || value === null) return []
  const paths = typeof value === 'string' ? [value] : value
  if (!Array.isArray(paths) || !paths.every((v) => typeof v === 'string' && v !== '')) {
    throw new CapabilityError('BAD_REQUEST', 'attach must be vault paths')
  }
  return paths as string[]
}

function withAttachments(
  ctx: CapabilityContext,
  mail: OutgoingMail,
  attach: readonly string[],
): Promise<OutgoingMail>
function withAttachments(
  ctx: CapabilityContext,
  mail: Partial<OutgoingMail>,
  attach: readonly string[],
): Promise<Partial<OutgoingMail>>
async function withAttachments(
  ctx: CapabilityContext,
  mail: OutgoingMail | Partial<OutgoingMail>,
  attach: readonly string[],
): Promise<OutgoingMail | Partial<OutgoingMail>> {
  if (attach.length === 0) return mail
  return { ...mail, attachments: await vaultAttachments(ctx, attach) }
}

function outgoingFingerprint(
  account: string,
  target: unknown,
  attachments: readonly MailPart[],
  {
    thread,
    invitation,
    calendarId = 'primary',
    all = false,
  }: { thread?: string; invitation?: string; calendarId?: string; all?: boolean } = {},
) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        account,
        thread,
        invitation,
        calendarId,
        all,
        target,
        attachments.map(({ filename, mimeType, data }) => [
          filename,
          mimeType,
          createHash('sha256').update(data).digest('hex'),
        ]),
      ]),
    )
    .digest('hex')
}

function sendParams(raw: unknown): ComposeWrite & {
  attach?: string[]
  expectedAccountSub?: string
  expectedFingerprint?: string
  later?: AgentConfirmation
  mayHaveGone?: boolean
} {
  const p = paramsObject(raw)
  if (p.mail !== undefined) return { ...composeParams(raw), mayHaveGone: p.mayHaveGone === true }
  const draft = optionalStringParam(p, 'draft')
  if (Object.hasOwn(p, 'draft') && draft === undefined)
    throw new CapabilityError('BAD_REQUEST', '--draft needs a draft id')
  for (const key of ['to', 'cc', 'bcc', 'attach']) {
    const given = typeof p[key] === 'string' ? [p[key]] : Array.isArray(p[key]) ? p[key] : []
    if (given.some((value) => typeof value === 'string' && value.startsWith('--')))
      throw new CapabilityError('BAD_REQUEST', `--${key} needs a value, not another option`)
  }
  const expectedAccountSub = expectedAccountParam(p)
  const expectedFingerprint = optionalStringParam(p, 'fingerprint')
  if (expectedFingerprint !== undefined && !/^[0-9a-f]{64}$/.test(expectedFingerprint))
    throw new CapabilityError(
      'BAD_REQUEST',
      'fingerprint must be a reviewed Gmail draft fingerprint',
    )
  const scheduling = Object.hasOwn(p, 'at')
  if (!scheduling && (Object.hasOwn(p, 'zone') || Object.hasOwn(p, 'replace')))
    throw new CapabilityError('BAD_REQUEST', '--zone and --replace go with --at')
  if (scheduling) {
    const at = optionalStringParam(p, 'at')
    if (at === undefined)
      throw new CapabilityError('BAD_REQUEST', '--at needs a time, YYYY-MM-DDTHH:MM')
    if (draft === undefined)
      throw new CapabilityError('BAD_REQUEST', '--at schedules a draft: give --draft <id>')
    if (p.attach !== undefined)
      throw new CapabilityError('BAD_REQUEST', '--draft and --attach are alternatives')
    if (p.subject !== undefined || (typeof p.body === 'string' && p.body !== ''))
      throw new CapabilityError(
        'BAD_REQUEST',
        '--at schedules the draft as it is: change the draft first, then give no subject or body',
      )
    const zone = optionalStringParam(p, 'zone')
    if (zone === undefined)
      throw new CapabilityError(
        'BAD_REQUEST',
        "--at needs --zone <IANA time zone>, this computer's, so the approval shows it",
      )
    if (expectedFingerprint === undefined)
      throw new CapabilityError('BAD_REQUEST', '--at needs --fingerprint from google draftReview')
    const listed = (key: string): string[] => {
      const value = p[key]
      if (value === undefined) return []
      const values = typeof value === 'string' ? [value] : value
      if (!Array.isArray(values) || !values.every((entry) => typeof entry === 'string'))
        throw new CapabilityError('BAD_REQUEST', `${key} must be addresses`)
      return (values as string[]).flatMap((entry) =>
        entry
          .split(',')
          .map((address) => address.trim())
          .filter(Boolean),
      )
    }
    return {
      draftId: draft,
      mail: { to: [], subject: '', body: '' },
      later: {
        at,
        zone,
        to: listed('to'),
        cc: listed('cc'),
        bcc: listed('bcc'),
        replace: flagParam(p, 'replace'),
        ...(expectedFingerprint === undefined ? {} : { expectedFingerprint }),
      } as AgentConfirmation,
    }
  }
  if (draft !== undefined) {
    const ignored = ['to', 'cc', 'bcc', 'subject', 'attach', 'body'].find(
      (key) => p[key] !== undefined,
    )
    if (ignored !== undefined) {
      throw new CapabilityError('BAD_REQUEST', `--draft and --${ignored} are alternatives`)
    }
    return {
      ...(expectedAccountSub === undefined ? {} : { expectedAccountSub }),
      draftId: draft,
      expectedFingerprint,
      mail: { to: [], subject: '', body: '' },
    }
  }
  const attach = attachParam(p)
  if (attach.length > 0 && expectedFingerprint === undefined)
    throw new CapabilityError('BAD_REQUEST', '--attach needs --fingerprint from outgoing-review')
  return {
    ...(expectedAccountSub === undefined ? {} : { expectedAccountSub }),
    mail: cliMail(p, { allowBcc: false }),
    attach,
    expectedFingerprint,
  }
}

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

function inviteAnswer(p: Record<string, unknown>): InviteAnswer {
  const answers = (
    [
      ['yes', 'accepted'],
      ['no', 'declined'],
      ['maybe', 'tentative'],
    ] as const
  ).filter(([flag]) => flagParam(p, flag))
  if (p.answer !== undefined) {
    if (
      answers.length !== 0 ||
      typeof p.answer !== 'string' ||
      !['accepted', 'tentative', 'declined'].includes(p.answer)
    )
      throw new CapabilityError('BAD_REQUEST', 'choose one invitation response')
    return p.answer as InviteAnswer
  }
  if (answers.length !== 1) {
    throw new CapabilityError('BAD_REQUEST', 'answer with exactly one of --yes, --no, --maybe')
  }
  return answers[0]![1]
}

const ok = { ok: true as const }

function instantParam(p: Record<string, unknown>, key: string): number {
  const value = p[key]
  if (typeof value !== 'number' || !Number.isFinite(value))
    throw new CapabilityError('BAD_REQUEST', `${key} must be a time`)
  return value
}

function connectionOf(session: GoogleSession): string {
  const connectionId = session.accountSub
  if (connectionId === null) throw new CapabilityError('UNAVAILABLE', NOT_CONNECTED, CONNECT)
  return connectionId
}

const fenceScheduled = (entry: ScheduledSend): ScheduledSend => ({
  ...entry,
  subject: fenceMailText(entry.subject),
  ...(entry.detail === undefined ? {} : { detail: fenceMailText(entry.detail) }),
})

function scheduledLine(entry: ScheduledSend): string {
  const when = new Intl.DateTimeFormat('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: entry.timeZone,
  }).format(entry.sendAt)
  const state =
    entry.state === 'held'
      ? `held for the person (${entry.hold}), not sent`
      : entry.state === 'sending'
        ? 'sending now'
        : 'scheduled'
  const people = [...entry.to, ...entry.cc, ...entry.bcc].join(', ')
  return `${state}: ${when} ${entry.timeZone}, draft ${entry.draftId}, to ${people}, ${entry.subject}`
}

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

type OutgoingOf<P> = Outgoing | null | ((params: P) => Outgoing | null)

export function googleCapabilities(deps: GoogleCapabilityDeps) {
  let connectFlow: LoopbackFlow | null = null
  let connectRemote: string | null = null
  let disposed = false
  let connectGeneration = 0

  async function composerAttachments<T>(
    ctx: CapabilityContext,
    expectedAccountSub: string,
    read: (window: Electron.BrowserWindow, assertCurrent: () => void) => Promise<T>,
  ): Promise<T> {
    const presentation = deps.presentationLease?.() ?? (() => true)
    const window = deps.getWindow?.() ?? null
    if (!window || window.isDestroyed())
      throw new CapabilityError('UNAVAILABLE', 'The file picker is unavailable.')
    const contents = window.webContents
    let documentCurrent = true
    const onNavigation = (
      _event: Electron.Event,
      _url: string,
      _inPlace: boolean,
      mainFrame: boolean,
    ) => {
      if (mainFrame) documentCurrent = false
    }
    const onDestroyed = () => {
      documentCurrent = false
    }
    contents.on('did-start-navigation', onNavigation)
    contents.once('destroyed', onDestroyed)
    const current = (binding?: { isCurrent(): boolean }) =>
      !disposed &&
      presentation() &&
      documentCurrent &&
      !window.isDestroyed() &&
      !contents.isDestroyed() &&
      deps.getWindow?.() === window &&
      (binding === undefined || binding.isCurrent())
    try {
      if (!current()) throw new CapabilityError('FORBIDDEN', 'The composer is no longer active.')
      const binding = await deps.accounts.bindingFor(ctx.remote, expectedAccountSub)
      if (!binding || !current(binding))
        throw new CapabilityError('FORBIDDEN', 'Google account changed; reload the composer')
      const attachments = await read(window, () => {
        if (!current(binding))
          throw new CapabilityError('FORBIDDEN', 'The composer is no longer active.')
      })
      if (!current(binding))
        throw new CapabilityError('FORBIDDEN', 'The composer is no longer active.')
      return attachments
    } finally {
      contents.removeListener('did-start-navigation', onNavigation)
      contents.removeListener('destroyed', onDestroyed)
    }
  }

  const beforeDispatch = new WeakMap<CapabilityContext, () => Promise<void>>()
  const cliRequests = new WeakMap<CapabilityContext, Awaited<ReturnType<typeof cliBinding>>>()
  const cliData = (ctx: CapabilityContext): GoogleData | undefined => {
    const owned = cliRequests.get(ctx)
    if (!owned) return undefined
    owned.assertCurrent()
    if (!deps.dataForSession)
      throw new CapabilityError('UNAVAILABLE', 'account-bound Google data is unavailable')
    return deps.dataForSession(owned.binding.session)
  }

  function accountCap<P extends object, R, const D extends readonly Door[]>(
    {
      outgoing,
      service,
      ...definition
    }: Capability<P, R> & { doors: D; outgoing: OutgoingOf<P>; service?: 'mail' | 'calendar' },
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
                (outgoing === 'send' || outgoing === 'reply' || outgoing === 'respond'
                  ? '; requires --account <connection-id-or-email>'
                  : '; --account <connection-id-or-email> selects a vault-owned account (omitted: vault default)'),
            },
          }
        : {}),
      params: (raw) => ({ ...definition.params(raw), ...accountChoiceParams(paramsObject(raw)) }),
      run: async (ctx, params) => {
        const { account, ...input } = params
        if (
          ctx.door === 'cli' &&
          outgoing === 'send' &&
          'draftId' in input &&
          !('later' in input) &&
          !('expectedFingerprint' in input && input.expectedFingerprint)
        )
          throw new CapabilityError(
            'BAD_REQUEST',
            '--draft needs --fingerprint from google draftReview',
          )
        if (
          ctx.door === 'cli' &&
          (outgoing === 'send' || outgoing === 'reply' || outgoing === 'respond') &&
          account === undefined
        )
          throw new CapabilityError('BAD_REQUEST', 'sending from the CLI requires --account')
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
        const goesOut = typeof outgoing === 'function' ? outgoing(input as P) : outgoing
        const kind =
          service ??
          (goesOut === 'respond'
            ? 'calendar'
            : goesOut === 'reply' || goesOut === 'send'
              ? 'mail'
              : undefined)
        const guard =
          kind && deps.prepareOutgoing
            ? await deps.prepareOutgoing(kind, connectionOf(owned.binding.session))
            : undefined
        if (goesOut !== null) await deps.sendQuestion(ctx, goesOut)
        if (guard) {
          await guard()
          beforeDispatch.set(scoped, guard)
        }
        assertCurrent()
        const result = await definition.run(scoped, input as P)
        if (readOnly) assertCurrent()
        return result
      },
    })
  }

  const scheduling = (): ScheduledSends => {
    if (!deps.scheduledSends)
      throw new CapabilityError('UNAVAILABLE', 'scheduled sending is unavailable')
    return deps.scheduledSends
  }

  const leaving = <T>(
    session: GoogleSession,
    draftId: string,
    how: 'send' | 'discard',
    work: () => Promise<T>,
    mayHaveGone = false,
  ): Promise<T> =>
    session.accountSub === null || deps.scheduledSends === undefined
      ? work()
      : deps.scheduledSends.leaving(session.accountSub, draftId, how, work, { mayHaveGone })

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

  const boundAgenda = async (
    ctx: CapabilityContext,
    expectedAccountSub: string | undefined,
    expectedBindingRevision?: string,
  ) => {
    const scoped = cliRequests.get(ctx)
    if (scoped) return { data: cliData(ctx)!, assertCurrent: scoped.assertCurrent }
    const remote = ctx.remote
    if (expectedAccountSub === undefined) return null
    const binding = await deps.accounts.bindingFor(remote, expectedAccountSub)
    const changed = () =>
      new CapabilityError('FORBIDDEN', 'Google account changed; reload the agenda')
    if (
      !binding ||
      binding.session.accountSub !== expectedAccountSub ||
      (expectedBindingRevision !== undefined && binding.revision !== expectedBindingRevision)
    )
      throw changed()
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

  const apiForSession = (session: GoogleSession): GoogleApi =>
    new GoogleApi({ accessToken: () => session.getAccessToken() })

  const apiOf = (ctx: CapabilityContext, expectedAccountSub?: string): GoogleApi => {
    const scoped = cliRequests.get(ctx)
    if (scoped)
      return new GoogleApi({
        accessToken: () => scoped.binding.session.getAccessToken(),
        assertRequest: scoped.assertCurrent,
        prepareWrite: beforeDispatch.get(ctx),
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
    'google.outgoing-review': accountCap({
      outgoing: null,
      doors: ['cli'],
      cli: {
        args: [],
        flags: ['all'],
        summary: 'review a reply or invitation target before the native send question',
        values: ['thread', 'invitation', 'calendarId'],
        many: ['attach'],
      },
      params: (raw) => {
        const p = paramsObject(raw)
        const thread = optionalStringParam(p, 'thread')
        const invitation = optionalStringParam(p, 'invitation')
        const attach = attachParam(p)
        if (thread !== undefined && invitation !== undefined)
          throw new CapabilityError('BAD_REQUEST', 'give either --thread or --invitation')
        if (thread === undefined && invitation === undefined && attach.length === 0)
          throw new CapabilityError('BAD_REQUEST', 'give --thread, --invitation or --attach')
        return {
          expectedAccountSub: expectedAccountParam(p),
          ...(thread === undefined ? {} : { thread }),
          ...(invitation === undefined ? {} : { invitation }),
          all: flagParam(p, 'all'),
          attach,
          calendarId: optionalStringParam(p, 'calendarId') ?? 'primary',
        }
      },
      run: async (ctx, { expectedAccountSub, thread, invitation, all, attach, calendarId }) => {
        const { session } = await accountOf(ctx, expectedAccountSub)
        const api = apiOf(ctx, expectedAccountSub)
        const target =
          thread !== undefined
            ? await replyTarget(api, thread, all)
            : invitation !== undefined
              ? await readInvite(api, invitation, calendarId)
              : null
        const attachments = attach.length === 0 ? [] : await vaultAttachments(ctx, attach)
        const fingerprint = outgoingFingerprint(connectionOf(session), target, attachments, {
          thread,
          invitation,
          calendarId,
          all,
        })
        return {
          target: fenceMailText(JSON.stringify(target, null, 2)),
          attachments: attachments.map((part) => fenceMailText(part.filename)),
          fingerprint,
        }
      },
    }),

    ...createMailLabelCapabilities({
      accounts: deps.accounts,
      coordinator: deps.mailLabels,
      isDisposed: () => disposed,
    }),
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

    'google.allAccounts': cap({
      doors: ['ui'],
      params: noParams,
      run: async (ctx) => ({
        accounts: deps.accounts.list(ctx.remote),
        current: (await deps.accounts.sessionFor(ctx.remote))?.accountSub ?? null,
      }),
    }),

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

    'google.useAccount': cap({
      doors: ['ui'],
      params: (raw) => ({ sub: stringParam(paramsObject(raw), 'sub') }),
      run: async (ctx, { sub }) => {
        await deps.accounts.link(ctx.remote, sub)
        return ok
      },
    }),

    'google.removeAccount': cap({
      doors: ['ui'],
      params: (raw) => ({ sub: stringParam(paramsObject(raw), 'sub') }),
      run: async (ctx, { sub }) => {
        await deps.accounts.removeAccount(ctx.remote, sub)
        return ok
      },
    }),

    'google.client': cap({
      doors: ['ui'],
      params: noParams,
      run: async (ctx) => deps.accounts.client(ctx.remote),
    }),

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

    'google.forgetExpired': cap({
      doors: ['ui'],
      params: noParams,
      run: async (ctx) => {
        await deps.accounts.forgetExpired(ctx.remote)
        return ok
      },
    }),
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

    'google.agenda': accountCap(
      {
        outgoing: null,
        doors: ['ui', 'cli', 'app'],
        appGrant: 'calendar',
        cli: {
          args: ['from?', 'to?'],
          summary: 'the agenda, from and to ISO instants (next 7 days)',
        },
        params: agendaParams,
        run: async (ctx, { expectedAccountSub, expectedBindingRevision, ...window }) => {
          const bound = await boundAgenda(ctx, expectedAccountSub, expectedBindingRevision)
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

    'google.agendaCached': cap({
      doors: ['ui'],
      params: agendaParams,
      run: async (ctx, { expectedAccountSub, expectedBindingRevision, ...window }) => {
        const bound = await boundAgenda(ctx, expectedAccountSub, expectedBindingRevision)
        bound?.assertCurrent()
        const data = bound?.data ?? (await deps.dataFor(ctx.remote))
        const events =
          (await data?.cachedAgenda(agendaWindow(window), await overrides(ctx.root))) ?? null
        bound?.assertCurrent()
        return events
      },
    }),

    'google.calendars': cap({
      doors: ['ui'],
      params: accountParams,
      run: async (ctx, { expectedAccountSub }) =>
        google(async () =>
          resolveCalendars(apiOf(ctx, expectedAccountSub), await overrides(ctx.root)),
        ),
    }),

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

    'google.search': accountCap(
      {
        outgoing: null,
        doors: ['ui', 'cli', 'app'],
        appGrant: 'mail',
        cli: {
          args: ['query?'],
          flags: ['needs-reply', 'include-cc', 'include-automated', 'unread'],
          values: ['pageToken', 'category', 'mailbox'],
          summary:
            "threads matching Gmail's search grammar (the inbox). With --mailbox sent and no query, each thread's from and snippet are the latest message the user sent and previewDate is its time, while date stays the thread's newest message. --needs-reply is a factual shortlist, not a classification of obligation: it selects incoming mail after the latest sent message, so a new incoming message remains eligible after an older reply; a draft is not a sent reply. The facts replied, lastReplyAt, addressedAs and automated describe Gmail evidence, not semantics: replied means a sent message followed an incoming message, and lastReplyAt is the latest such sent message time. addressedAs is the latest incoming message's recipient classification (to, cc, neither or unknown), or null when there is no incoming message; known send-as aliases are matched and unknown recipients remain eligible. Direct To is the default only with --needs-reply; --include-cc opts into Cc-only and --include-automated opts into positively recognized automation only in that mode, and neither flag otherwise filters results. No recognized automation evidence is not proof a human wrote it; automationUnknown marks MIME evidence that was unavailable or truncated and remains eligible. Filters apply to one Gmail page. Use --json to receive nextPageToken and continue with --pageToken <token>; an empty filtered page may still have a token and is not exhausted until nextPageToken is null.",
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
    'google.validateNotificationBinding': cap({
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
            return { ...result, invitation: null, refreshPending: true }
          }
        }),
    }),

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
            assertBinding()
          }
        })
      },
    }),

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

    'google.read': accountCap(
      {
        outgoing: null,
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
          google(async () =>
            textOnly(await readThread(apiOf(ctx), id, { includeInlineImages: false }), { full }),
          ),
        cliValue: fenceThread,
      },
      true,
    ),

    'google.mark-read': accountCap({
      service: 'mail',
      outgoing: null,
      doors: ['ui', 'cli'],
      cli: { args: ['id'], flags: ['unread'], summary: 'mark a thread read (--unread: unread)' },
      params: (raw) => {
        const p = paramsObject(raw)
        return { ...idParams(p), unread: flagParam(p, 'unread') }
      },
      run: async (ctx, { id, unread, expectedAccountSub }) => {
        const { data, session } = await accountOf(ctx, expectedAccountSub)
        await google(() =>
          data.setRead(id, !unread, ...(ctx.door === 'cli' ? ([apiOf(ctx)] as const) : [])),
        )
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
      service: 'mail',
      outgoing: null,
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
        await google(() =>
          data.setStarred(
            id,
            !off,
            validate,
            ...(ctx.door === 'cli' ? ([apiOf(ctx)] as const) : []),
          ),
        )
        return ok
      },
    }),

    'google.archive': accountCap({
      service: 'mail',
      outgoing: null,
      doors: ['ui', 'cli'],
      cli: { args: ['id'], summary: 'archive a thread: out of the inbox, still in All Mail' },
      params: idParams,
      run: async (ctx, { id, expectedAccountSub }) => {
        const { data } = await accountOf(ctx, expectedAccountSub)
        await google(() => data.archive(id, ...(ctx.door === 'cli' ? ([apiOf(ctx)] as const) : [])))
        return ok
      },
    }),

    'google.trash': accountCap({
      service: 'mail',
      outgoing: null,
      doors: ['ui', 'cli'],
      cli: { args: ['id'], summary: "move a thread to Gmail's trash (recoverable for 30 days)" },
      params: idParams,
      run: async (ctx, { id, expectedAccountSub }) => {
        const { data } = await accountOf(ctx, expectedAccountSub)
        await google(() => data.trash(id, ...(ctx.door === 'cli' ? ([apiOf(ctx)] as const) : [])))
        return ok
      },
    }),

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

    'google.drafts': cap({
      doors: ['ui'],
      params: accountParams,
      run: async (ctx, { expectedAccountSub }) =>
        google(() => listDrafts(apiOf(ctx, expectedAccountSub))),
    }),

    'google.chooseMailAttachments': cap({
      doors: ['ui'],
      params: accountParams,
      run: async (ctx, { expectedAccountSub }) => {
        if (expectedAccountSub === undefined)
          throw new CapabilityError('BAD_REQUEST', 'expectedAccountSub is required')
        const choose = deps.chooseLocalMailFiles
        if (!choose) throw new CapabilityError('UNAVAILABLE', 'The file picker is unavailable.')
        return composerAttachments(ctx, expectedAccountSub, async (window, assertCurrent) => {
          const paths = await choose(window)
          assertCurrent()
          return paths === null ? null : readMailFiles(paths)
        })
      },
    }),

    'google.attachVaultMailFiles': cap({
      doors: ['ui'],
      params: (raw) => {
        const p = paramsObject(raw)
        const paths = p.paths
        if (!Array.isArray(paths) || paths.some((path) => typeof path !== 'string'))
          throw new CapabilityError('BAD_REQUEST', 'paths must be an array of file paths')
        const expectedAccountSub = expectedAccountParam(p)
        if (expectedAccountSub === undefined)
          throw new CapabilityError('BAD_REQUEST', 'expectedAccountSub is required')
        return { paths: paths as string[], expectedAccountSub }
      },
      run: async (ctx, { paths, expectedAccountSub }) => {
        return composerAttachments(ctx, expectedAccountSub, async () =>
          vaultAttachments(ctx, paths),
        )
      },
    }),

    'google.forwardAttachments': cap({
      doors: ['ui'],
      params: (raw) => {
        const p = paramsObject(raw)
        return {
          messageId: stringParam(p, 'messageId'),
          ...(expectedAccountParam(p) === undefined
            ? {}
            : { expectedAccountSub: expectedAccountParam(p) }),
        }
      },
      run: async (ctx, { messageId, expectedAccountSub }) => {
        const { session } = await accountOf(ctx, expectedAccountSub)
        const validate = validateSession(ctx.remote, session)
        await validate()
        const attachments = await google(() =>
          fetchMessageAttachments(apiForSession(session), messageId),
        )
        await validate()
        return attachments
      },
    }),

    'google.draft-read': accountCap({
      outgoing: null,
      doors: ['cli'],
      cli: { args: ['id'], summary: 'read a draft as plain text' },
      params: (raw) => idParams(paramsObject(raw)),
      run: async (ctx, { id }) => {
        const draft = await google(() =>
          readDraft(apiOf(ctx), id, { includeAttachmentBytes: false }),
        )
        return {
          draftId: draft.draftId,
          threadId: draft.threadId,
          to: draft.to.map((address) => address.email),
          cc: draft.cc.map((address) => address.email),
          bcc: draft.bcc.map((address) => address.email),
          subject: draft.subject,
          body: draft.text,
          attachments: draft.attachments.map(({ filename, mimeType }) => ({ filename, mimeType })),
        }
      },
      cliValue: (draft) => ({
        ...draft,
        subject: fenceMailText(draft.subject),
        body: fenceMailText(draft.body),
        attachments: draft.attachments.map((attachment) => ({
          ...attachment,
          filename: fenceMailText(attachment.filename),
        })),
      }),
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

    'google.sendAs': cap({
      doors: ['ui'],
      params: accountParams,
      run: async (ctx, { expectedAccountSub }) => {
        const { data, session } = await accountOf(ctx, expectedAccountSub)
        return google(() => data.sendAs() ?? listSendAs(apiForSession(session)))
      },
    }),

    'google.saveDraft': cap({
      doors: ['ui'],
      params: composeParams,
      run: async (ctx, { expectedAccountSub, ...input }) => {
        const { data } = await accountOf(ctx, expectedAccountSub)
        return google(
          () => data.saveDraft(input),
          'Google may have saved this draft. Check Drafts before trying again.',
        )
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
        const { session, data } = await accountOf(ctx, expectedAccountSub)
        await google(
          () => leaving(session, input.draftId, 'discard', () => data.discardDraft(input)),
          'Google may have deleted this draft. Check Drafts before trying again.',
        )
        return ok
      },
    }),

    'google.draft': accountCap({
      service: 'mail',
      outgoing: null,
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
        const update = optionalStringParam(p, 'update')
        const thread = optionalStringParam(p, 'thread')
        if (update === undefined) {
          return { mail: cliMail(p), thread, update, attach: attachParam(p) }
        }
        const repeated = (key: string): string[] | undefined => {
          if (p[key] === undefined) return undefined
          const values = typeof p[key] === 'string' ? [p[key]] : p[key]
          if (!Array.isArray(values) || !values.every((value) => typeof value === 'string'))
            throw new CapabilityError('BAD_REQUEST', `${key} must be addresses`)
          return values.flatMap((value) =>
            value
              .split(',')
              .map((entry) => entry.trim())
              .filter(Boolean),
          )
        }
        return {
          mail: {
            ...(p.to === undefined ? {} : { to: addressesParam(p, 'to') }),
            ...(repeated('cc') === undefined ? {} : { cc: repeated('cc') }),
            ...(repeated('bcc') === undefined ? {} : { bcc: repeated('bcc') }),
            ...(p.subject === undefined ? {} : { subject: stringParam(p, 'subject') }),
            ...(typeof p.body === 'string' ? { body: p.body } : {}),
          },
          thread,
          update,
          attach: attachParam(p),
        }
      },
      run: async (ctx, { mail, thread, update, attach }) => {
        const attached = await withAttachments(ctx, mail, attach)
        return google(
          () => createDraft(apiOf(ctx), attached, thread, update, update !== undefined),
          'Google may have saved this draft. Check Drafts before trying again.',
        )
      },
    }),

    'google.draftReview': accountCap(
      {
        outgoing: null,
        doors: ['cli'],
        cli: {
          args: [],
          summary:
            'review a Gmail draft before sending it; returns a fingerprint for --fingerprint',
          values: ['draft'],
        },
        params: (raw) => ({ draftId: stringParam(paramsObject(raw), 'draft') }),
        run: async (ctx, { draftId }) => {
          const draft = await readDraft(apiOf(ctx), draftId)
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
        },
        cliValue: (draft) => ({
          ...draft,
          sender: fenceMailText(draft.sender),
          to: draft.to.map(fenceMailText),
          cc: draft.cc.map(fenceMailText),
          bcc: draft.bcc.map(fenceMailText),
          subject: fenceMailText(draft.subject),
          body: fenceMailText(draft.body),
          attachments: draft.attachments.map(fenceMailText),
        }),
        text: (draft) => JSON.stringify(draft, null, 2),
      },
      true,
    ),

    'google.send': accountCap({
      outgoing: 'send',
      doors: ['ui', 'cli'],
      cli: {
        args: [],
        summary:
          'send a message (--to, --subject, [--cc], [--attach <path>]...; the body on stdin), or --draft <id> --fingerprint <reviewed-value>; ' +
          "with --draft, --at <YYYY-MM-DDTHH:MM> --zone <IANA zone> and the draft's recipients as --to, --cc, --bcc " +
          'schedule it to send later from this computer ([--replace] a time it already has); asks first',
        stdin: 'body',
        stdinUnless: 'draft',
        values: ['to', 'subject', 'draft', 'at', 'zone', 'fingerprint'],
        flags: ['replace'],
        many: ['attach', 'cc', 'bcc'],
      },
      params: sendParams,
      run: async (
        ctx,
        { attach, expectedAccountSub, expectedFingerprint, later, mayHaveGone, ...input },
      ): Promise<{ id: string | null; scheduled?: ScheduledSend }> => {
        if (later !== undefined) {
          const scoped = cliRequests.get(ctx)
          if (!scoped) throw new CapabilityError('BAD_REQUEST', '--at is only available to the CLI')
          const scheduled = await google(() =>
            scheduling().schedule(ctx.remote, {
              connectionId: connectionOf(scoped.binding.session),
              draftId: input.draftId!,
              origin: 'agent',
              confirmed: later,
            }),
          )
          return { id: null, scheduled }
        }
        const { session, data } = await accountOf(ctx, expectedAccountSub)
        const mail = await withAttachments(ctx, input.mail, attach ?? [])
        const { draftId } = input
        if (draftId === undefined && (attach?.length ?? 0) > 0) {
          const actual = outgoingFingerprint(connectionOf(session), null, mail.attachments ?? [])
          if (actual !== expectedFingerprint)
            throw new CapabilityError('CONFLICT', 'attachments changed; review them again')
        }
        const send = () =>
          data.sendMail(
            { ...input, mail, expectedFingerprint },
            ctx.door === 'cli' ? apiOf(ctx) : undefined,
          )
        return google(
          () =>
            draftId === undefined
              ? send()
              : leaving(session, draftId, 'send', send, ctx.door === 'ui' && mayHaveGone === true),
          'Google may have sent this message. Check Sent before trying again.',
        )
      },
      cliValue: (result) =>
        result.scheduled === undefined
          ? result
          : { ...result, scheduled: fenceScheduled(result.scheduled) },
      text: (result) =>
        result.scheduled === undefined
          ? JSON.stringify(result, null, 2)
          : `scheduled, not sent yet: ${scheduledLine(result.scheduled)}\n` +
            'Holi sends it then only while it is running and online on this computer. ' +
            'A missed time is held for the person, never sent late.',
    }),

    'google.announceHeldScheduled': cap({
      doors: ['ui'],
      params: () => ({}),
      run: async (ctx): Promise<HeldScheduledNotice | null> => {
        const held = await scheduling().announceHeld(ctx.remote)
        return held.length === 0
          ? null
          : { count: held.length, connectionId: held[0]!.connectionId }
      },
    }),

    'google.scheduled': cap({
      doors: ['ui', 'cli'],
      cli: { args: [], summary: 'list the drafts scheduled to send later from this computer' },
      params: accountParams,
      run: async (ctx, { expectedAccountSub }) => {
        const all = await scheduling().list(ctx.remote)
        return expectedAccountSub === undefined
          ? all
          : all.filter((entry) => entry.connectionId === expectedAccountSub)
      },
      cliValue: (entries) => entries.map(fenceScheduled),
      text: (entries) =>
        entries.length === 0
          ? 'nothing is scheduled'
          : entries.map((entry) => `${entry.id}  ${scheduledLine(entry)}`).join('\n'),
    }),

    'google.cancel-scheduled': cap({
      doors: ['ui', 'cli'],
      cli: {
        args: ['id'],
        summary:
          'stop a scheduled send and hand it to the person, who sends, reschedules or removes it; ids from `scheduled`',
      },
      params: (raw) => idParams(paramsObject(raw)),
      run: async (ctx, { id }): Promise<{ ok: true; held?: ScheduledSend }> => {
        const by = ctx.door === 'ui' ? 'person' : 'agent'
        const kept = await scheduling().cancel(ctx.remote, id, by)
        return kept === null ? ok : { ...ok, held: kept }
      },
      cliValue: (result) =>
        result.held === undefined ? result : { ...result, held: fenceScheduled(result.held) },
      text: (result) =>
        result.held === undefined
          ? 'removed'
          : `it will not send on its own: ${scheduledLine(result.held)}\n` +
            'Holi has told the person, who can send it, give it a new time or remove it in Mail.',
    }),

    'google.scheduleSend': cap({
      doors: ['ui'],
      params: (raw) => {
        const p = paramsObject(raw)
        const expectedAccountSub = expectedAccountParam(p)
        if (expectedAccountSub === undefined)
          throw new CapabilityError('BAD_REQUEST', 'expectedAccountSub is required')
        return {
          expectedAccountSub,
          draftId: stringParam(p, 'draftId'),
          sendAt: instantParam(p, 'sendAt'),
        }
      },
      run: async (ctx, { expectedAccountSub, draftId, sendAt }) => {
        const { session } = await accountOf(ctx, expectedAccountSub)
        return google(() =>
          scheduling().schedule(ctx.remote, {
            connectionId: connectionOf(session),
            draftId,
            origin: 'ui',
            sendAt,
          }),
        )
      },
    }),

    'google.rescheduleSend': cap({
      doors: ['ui'],
      params: (raw) => {
        const p = paramsObject(raw)
        return { ...idParams(p), sendAt: instantParam(p, 'sendAt') }
      },
      run: async (ctx, { id, sendAt }) =>
        google(() => scheduling().reschedule(ctx.remote, id, sendAt)),
    }),

    'google.sendScheduledNow': cap({
      doors: ['ui'],
      params: (raw) => idParams(paramsObject(raw)),
      run: async (ctx, { id }) => google(() => scheduling().sendNow(ctx.remote, id)),
    }),

    'google.reply': accountCap({
      outgoing: 'reply',
      doors: ['cli'],
      cli: {
        args: ['thread'],
        flags: ['all'],
        summary:
          'reply to the sender (--all: everyone on the thread), [--attach <path>]...; the body on stdin; asks first',
        stdin: 'body',
        values: ['fingerprint'],
        many: ['attach'],
      },
      params: (raw) => {
        const p = paramsObject(raw)
        const fingerprint = stringParam(p, 'fingerprint')
        if (!/^[0-9a-f]{64}$/.test(fingerprint))
          throw new CapabilityError('BAD_REQUEST', 'reply needs a fingerprint from outgoing-review')
        return {
          thread: stringParam(p, 'thread'),
          body: typeof p.body === 'string' ? p.body : '',
          all: flagParam(p, 'all'),
          attach: attachParam(p),
          expectedAccountSub: expectedAccountParam(p),
          fingerprint,
        }
      },
      run: async (ctx, { thread, body, all, attach, expectedAccountSub, fingerprint }) => {
        const attachments = attach.length === 0 ? [] : await vaultAttachments(ctx, attach)
        const account = expectedAccountSub ?? connectionOf((await accountOf(ctx)).session)
        const reviewed = (target: unknown) =>
          outgoingFingerprint(account, target, attachments, { thread, all })
        return google(() =>
          replyToThread(apiOf(ctx, expectedAccountSub), thread, body, {
            all,
            ...(attachments.length === 0 ? {} : { attachments }),
            checkTarget: (target) => {
              if (reviewed(target) !== fingerprint)
                throw new CapabilityError('CONFLICT', 'reply target changed; review it again')
            },
          }),
        )
      },
    }),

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

    'google.schedule': accountCap({
      service: 'calendar',
      outgoing: null,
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
        google(
          () => createEvent(apiOf(ctx, expectedAccountSub), event),
          'Google may have created this event. Check the calendar before trying again.',
        ),
    }),

    'google.reschedule': accountCap({
      service: 'calendar',
      outgoing: null,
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
        await google(
          () => updateEvent(apiOf(ctx, expectedAccountSub), id, patch),
          'Google may have updated this event. Check the calendar before trying again.',
        )
        return ok
      },
    }),

    'google.unschedule': accountCap({
      service: 'calendar',
      outgoing: null,
      doors: ['ui', 'cli'],
      cli: { args: ['id'], summary: 'delete an event nobody else is invited to' },
      params: idParams,
      run: async (ctx, { id, expectedAccountSub }) => {
        await google(
          () => deleteEvent(apiOf(ctx, expectedAccountSub), id),
          'Google may have deleted this event. Check the calendar before trying again.',
        )
        return ok
      },
    }),

    'google.respond': accountCap({
      outgoing: 'respond',
      doors: ['cli', 'ui'],
      cli: {
        args: ['id'],
        flags: ['yes', 'no', 'maybe'],
        values: ['fingerprint', 'comment', 'calendarId'],
        summary:
          'answer an invitation: --yes, --no or --maybe, [--comment <text>], --fingerprint <reviewed-value>; tells the organizer; asks first',
      },
      params: (raw) => {
        const p = paramsObject(raw)
        return {
          id: stringParam(p, 'id'),
          answer: inviteAnswer(p),
          comment: optionalStringParam(p, 'comment'),
          calendarId: optionalStringParam(p, 'calendarId') ?? 'primary',
          expectedAccountSub: expectedAccountParam(p),
          ...(p.fingerprint === undefined ? {} : { fingerprint: stringParam(p, 'fingerprint') }),
        }
      },
      run: async (ctx, { id, answer, comment, calendarId, expectedAccountSub, fingerprint }) => {
        if (ctx.door === 'cli' && fingerprint === undefined)
          throw new CapabilityError(
            'BAD_REQUEST',
            'respond needs a fingerprint from outgoing-review',
          )
        if (ctx.door === 'ui' && expectedAccountSub === undefined)
          throw new CapabilityError('BAD_REQUEST', 'expectedAccountSub is required')
        const bound =
          ctx.door === 'ui' && expectedAccountSub !== undefined
            ? await invitationBinding(ctx.remote, expectedAccountSub)
            : null
        const api = bound
          ? new GoogleApi({
              accessToken: () => bound.session.getAccessToken(),
              assertRequest: bound.assertBinding,
            })
          : apiOf(ctx, expectedAccountSub)
        await google(() =>
          respondToEvent(api, id, answer, comment, calendarId, (event) => {
            if (ctx.door !== 'cli') return
            const actual = outgoingFingerprint(
              expectedAccountSub ?? connectionOf(cliRequests.get(ctx)!.binding.session),
              event,
              [],
              { invitation: id, calendarId },
            )
            if (actual !== fingerprint)
              throw new CapabilityError('CONFLICT', 'invitation changed; review it again')
          }),
        )
        bound?.assertBinding()
        return { ok: true as const, response: answer }
      },
    }),

    'google.api': accountCap({
      outgoing: ({ kind }) => (kind === 'reaches-others' ? 'api' : null),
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

    'google.contacts': cap({
      doors: ['ui'],
      params: accountParams,
      run: async (ctx, { expectedAccountSub }) => {
        const { data } = await accountOf(ctx, expectedAccountSub)
        return data.contacts() ?? listContacts(apiOf(ctx, expectedAccountSub))
      },
    }),

    'google.categoryCounts': cap({
      doors: ['ui'],
      params: accountParams,
      run: async (ctx, { expectedAccountSub }) =>
        google(() => fetchCategoryCounts(apiOf(ctx, expectedAccountSub))),
    }),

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
