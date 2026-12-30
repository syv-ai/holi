import type {
  CalendarEvent,
  CalendarResource,
  CalendarResponse,
  MailDraft,
  MailFolder,
  MailLabel,
  MailMessage,
  MailThread,
  ResourceScope,
  ResourceContact,
  ResourceContactAddress,
} from './plugin-resources'

export type ProviderOperationErrorCode =
  | 'unsupported'
  | 'offline'
  | 'revoked'
  | 'disabled'
  | 'uncertain'
  | 'submitted'
  | 'stale'
  | 'permission-denied'
  | 'not-found'
  | 'conflict'
  | 'rate-limited'
  | 'unavailable'
  | 'invalid-input'

export interface ProviderOperationError {
  code: ProviderOperationErrorCode
  message: string
  retryAfterMs?: number
}

export function isProviderWrite(operation: string): boolean {
  return [
    'send',
    'createDraft',
    'updateDraft',
    'triage',
    'createEvent',
    'updateEvent',
    'deleteEvent',
    'respondEvent',
  ].includes(operation)
}

export function providerRecovery(
  error: ProviderOperationError,
  operation: string,
): {
  message: string
  action: 'retry' | 'wait' | 'reconnect' | 'manage-plugins' | 'verify' | 'none'
  next: string
} {
  switch (error.code) {
    case 'submitted':
      return {
        message: 'Sent, filing incomplete. Do not send again.',
        action: 'verify',
        next: 'Reconcile filing only; do not submit the message again.',
      }
    case 'uncertain':
      return {
        message: `The ${operation} may have completed.`,
        action: 'verify',
        next: 'Check the destination before trying again.',
      }
    case 'rate-limited':
      return {
        message: 'The provider is temporarily limiting requests.',
        action: 'wait',
        next: 'Wait before retrying.',
      }
    case 'revoked':
    case 'permission-denied':
      return {
        message: 'The provider connection needs attention.',
        action: 'reconnect',
        next: 'Reconnect this account to continue.',
      }
    case 'disabled':
      return {
        message: 'This provider is disabled.',
        action: 'manage-plugins',
        next: 'Enable it in plugin settings to continue.',
      }
    case 'offline':
      return {
        message: 'This service is offline.',
        action: 'retry',
        next: 'Retry when the connection is restored.',
      }
    case 'unavailable':
      if (isProviderWrite(operation))
        return {
          message: 'The result could not be confirmed.',
          action: 'verify',
          next: 'Check the destination before trying again.',
        }
      return {
        message: 'The provider is temporarily unavailable.',
        action: 'retry',
        next: 'Retry when the provider is reachable.',
      }
    case 'stale':
      return {
        message: 'Showing data that may be out of date.',
        action: 'retry',
        next: 'Refresh when the provider is available.',
      }
    case 'conflict':
      return {
        message: 'The remote item changed.',
        action: 'none',
        next: 'Refresh and review the current item before editing.',
      }
    case 'invalid-input':
      return {
        message: 'The provider rejected the request.',
        action: 'none',
        next: 'Check the supplied details.',
      }
    case 'not-found':
      return {
        message: 'This item is no longer available.',
        action: 'none',
        next: 'Refresh and select an existing item.',
      }
    case 'unsupported':
      return {
        message: 'This operation is not supported.',
        action: 'none',
        next: 'Choose a supported operation.',
      }
  }
}

export type ProviderResult<T> =
  { ok: true; value: T } | { ok: false; error: ProviderOperationError }

export interface ProviderPage<T> {
  items: T[]
  nextCursor: string | null
}

type DraftInput = Omit<MailDraft, keyof ResourceScope | 'id'>
type EventInput = Pick<
  CalendarEvent,
  'title' | 'time' | 'recurrence' | 'status' | 'attendees' | 'reminders'
>
type EventTarget = {
  calendarId: string
  eventId: string
  recurrenceId?: string
  expectedRevision?: string
}

export interface MailOperations {
  folders: { request: Record<string, never>; result: MailFolder[] }
  threads: {
    request: {
      folderId?: string
      query?: string
      cursor?: string
      limit?: number
    }
    result: ProviderPage<MailThread>
  }
  messages: { request: { threadId: string }; result: MailMessage[] }
  labels: { request: Record<string, never>; result: MailLabel[] }
  createDraft: { request: { draft: DraftInput }; result: MailDraft }
  updateDraft: {
    request: { draftId: string; draft: Omit<DraftInput, 'attachments' | 'threadId'> }
    result: MailDraft
  }
  reviewDraft: {
    request: { draftId: string }
    result: {
      fingerprint: string
      sender: string
      to: string[]
      cc: string[]
      bcc: string[]
      subject: string
      body: string
      attachments: string[]
    }
  }
  send: {
    request:
      | { draft: DraftInput; draftId?: never; expectedFingerprint?: never }
      | { draftId: string; draft?: never; expectedFingerprint?: string }
    result: void
  }
  triage: {
    request: {
      threadId: string
      action: 'archive' | 'restore' | 'trash' | 'untrash' | 'read' | 'unread' | 'star' | 'unstar'
    }
    result: void
  }
  historyCheckpoint: { request: Record<string, never>; result: string }
  historyChanges: {
    request: { checkpoint: string; cursor?: string }
    result: {
      checkpoint: string
      changes: { threadId: string }[]
      deletedThreadIds: string[]
      labelChanges: { threadId: string; added: string[]; removed: string[] }[]
      nextCursor: string | null
      expired: boolean
    }
  }
}

export interface CalendarOperations {
  calendars: { request: Record<string, never>; result: CalendarResource[] }
  events: {
    request: {
      calendarId: string
      from: string
      to: string
      cursor?: string
      limit?: number
    }
    result: ProviderPage<CalendarEvent>
  }
  createEvent: {
    request: { calendarId: string; event: EventInput }
    result: CalendarEvent
  }
  updateEvent: {
    request: EventTarget & { event: Partial<EventInput> }
    result: CalendarEvent
  }
  deleteEvent: { request: EventTarget; result: void }
  respondEvent: { request: EventTarget & { response: CalendarResponse }; result: void }
}

export interface ContactOperations {
  suggestions: {
    request: { query: string }
    result: ResourceContactAddress[]
  }
  contacts: {
    request: { addressBookId: string; cursor?: string; limit?: number }
    result: ProviderPage<ResourceContact>
  }
  addressBooks: { request: Record<string, never>; result: string[] }
}

export type ProviderOperationMap = {
  mail: MailOperations
  calendar: CalendarOperations
  contacts: ContactOperations
}

export type ProviderServiceKind = keyof ProviderOperationMap
export type ProviderOperation<K extends ProviderServiceKind> = keyof ProviderOperationMap[K]
export type ProviderRequest<
  K extends ProviderServiceKind,
  O extends ProviderOperation<K>,
> = ProviderOperationMap[K][O] extends { request: infer R } ? R : never
export type ProviderValue<
  K extends ProviderServiceKind,
  O extends ProviderOperation<K>,
> = ProviderOperationMap[K][O] extends { result: infer R } ? R : never
export type ProviderHandler<K extends ProviderServiceKind, O extends ProviderOperation<K>> = (
  request: ProviderRequest<K, O>,
  signal: AbortSignal,
) => Promise<ProviderResult<ProviderValue<K, O>>>

export interface ProviderRegistration<K extends ProviderServiceKind> {
  account: string
  label?: string
  operations: Partial<{ [O in ProviderOperation<K>]: ProviderHandler<K, O> }>
}

export interface ProviderService<K extends ProviderServiceKind> {
  kind: K
  provider: string
  account: string
  bindingId?: string
  label?: string
  operations: readonly ProviderOperation<K>[]
}
