import type {
  CalendarEvent,
  CalendarResource,
  MailDraft,
  MailFolder,
  MailLabel,
  MailMessage,
  MailThread,
  ResourceAccount,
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

export interface ProviderPermissionSet {
  read: boolean
  write: boolean
  send: boolean
  labels?: boolean
}

export interface ProviderAccount {
  account: ResourceAccount
  permissions: ProviderPermissionSet
}

export interface MailProviderService {
  provider: string
  accounts(): Promise<ProviderAccount[]>
  folders(accountId: string): Promise<ProviderResult<MailFolder[]>>
  threads(input: {
    accountId: string
    folderId?: string
    query?: string
    cursor?: string
    limit?: number
  }): Promise<ProviderResult<ProviderPage<MailThread>>>
  messages(input: { accountId: string; threadId: string }): Promise<ProviderResult<MailMessage[]>>
  labels?(accountId: string): Promise<ProviderResult<MailLabel[]>>
  createDraft?(input: { accountId: string; draft: MailDraft }): Promise<ProviderResult<MailDraft>>
  send?(input: { accountId: string; draft: MailDraft }): Promise<ProviderResult<void>>
}

export interface CalendarProviderService {
  provider: string
  accounts(): Promise<ProviderAccount[]>
  calendars(accountId: string): Promise<ProviderResult<CalendarResource[]>>
  events(input: {
    accountId: string
    calendarId: string
    from: string
    to: string
    cursor?: string
    limit?: number
  }): Promise<ProviderResult<ProviderPage<CalendarEvent>>>
  createEvent?(input: {
    accountId: string
    calendarId: string
    event: CalendarEvent
  }): Promise<ProviderResult<CalendarEvent>>
  updateEvent?(input: {
    accountId: string
    calendarId: string
    eventId: string
    event: Partial<CalendarEvent>
  }): Promise<ProviderResult<CalendarEvent>>
  deleteEvent?(input: {
    accountId: string
    calendarId: string
    eventId: string
  }): Promise<ProviderResult<void>>
}

export interface ProviderServiceRegistration {
  pluginId: string
  provider: string
  kind: 'mail' | 'calendar'
}
