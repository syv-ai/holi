import type {
  CalendarEvent,
  CalendarResource,
  MailDraft,
  MailFolder,
  MailLabel,
  MailMessage,
  MailThread,
  ResourceScope,
  ResourceContact,
} from './plugin-resources'

export type ProviderOperationErrorCode =
  | 'unsupported'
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

export type ProviderResult<T> =
  { ok: true; value: T } | { ok: false; error: ProviderOperationError }

export interface ProviderPage<T> {
  items: T[]
  nextCursor: string | null
}

type DraftInput = Omit<MailDraft, keyof ResourceScope | 'id'>
type EventInput = Pick<CalendarEvent, 'title' | 'time' | 'recurrence' | 'status' | 'attendees'>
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
  send: {
    request: { draft: DraftInput; draftId?: never } | { draftId: string; draft?: never }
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
}

export interface ContactOperations {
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
