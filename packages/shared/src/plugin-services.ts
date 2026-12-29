import type {
  CalendarEvent,
  CalendarResource,
  MailDraft,
  MailFolder,
  MailLabel,
  MailMessage,
  MailThread,
  ResourceAccount,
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

export interface ProviderAccount {
  account: ResourceAccount
}

export interface MailOperations {
  folders: { request: { accountId: string }; result: MailFolder[] }
  threads: {
    request: {
      accountId: string
      folderId?: string
      query?: string
      cursor?: string
      limit?: number
    }
    result: ProviderPage<MailThread>
  }
  messages: { request: { accountId: string; threadId: string }; result: MailMessage[] }
  labels: { request: { accountId: string }; result: MailLabel[] }
  createDraft: { request: { accountId: string; draft: MailDraft }; result: MailDraft }
  send: { request: { accountId: string; draft: MailDraft }; result: void }
}

export interface CalendarOperations {
  calendars: { request: { accountId: string }; result: CalendarResource[] }
  events: {
    request: {
      accountId: string
      calendarId: string
      from: string
      to: string
      cursor?: string
      limit?: number
    }
    result: ProviderPage<CalendarEvent>
  }
  createEvent: {
    request: { accountId: string; calendarId: string; event: CalendarEvent }
    result: CalendarEvent
  }
  updateEvent: {
    request: {
      accountId: string
      calendarId: string
      eventId: string
      event: Partial<CalendarEvent>
    }
    result: CalendarEvent
  }
  deleteEvent: { request: { accountId: string; calendarId: string; eventId: string }; result: void }
}

export interface ContactOperations {
  contacts: {
    request: { accountId: string; addressBookId: string; cursor?: string; limit?: number }
    result: ProviderPage<ResourceContact>
  }
  addressBooks: { request: { accountId: string }; result: string[] }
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
) => Promise<ProviderResult<ProviderValue<K, O>>>

export interface ProviderRegistration<K extends ProviderServiceKind> {
  provider: string
  accounts(): Promise<ProviderAccount[]>
  operations: Partial<{ [O in ProviderOperation<K>]: ProviderHandler<K, O> }>
}

export interface ProviderService<K extends ProviderServiceKind = ProviderServiceKind> {
  kind: K
  provider: string
  accounts: readonly ProviderAccount[]
  operations: readonly ProviderOperation<K>[]
}

export interface ProviderServiceRegistration {
  pluginId: string
  provider: string
  kind: ProviderServiceKind
}
