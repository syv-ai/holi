export interface ResourceScope {
  vault: string
  provider: string
  account: string
}

export interface ScopedResource extends ResourceScope {
  id: string
  parentId?: string
}

export type ResourceKind =
  | 'account'
  | 'mail-folder'
  | 'mail-label'
  | 'mail-thread'
  | 'mail-message'
  | 'mail-draft'
  | 'mail-attachment'
  | 'calendar'
  | 'calendar-event'
  | 'contact'

export type ResourceIdentity = { scope: ResourceScope; id: string } & (
  | { kind: 'calendar-event'; parentId: string; recurrenceId?: string }
  | { kind: 'contact' | 'mail-attachment'; parentId: string; recurrenceId?: never }
  | {
      kind: Exclude<ResourceKind, 'calendar-event' | 'contact' | 'mail-attachment'>
      parentId?: string
      recurrenceId?: never
    }
)

export function resourceKey(identity: ResourceIdentity): string {
  const { scope, kind, id, parentId, recurrenceId } = identity
  const parentRequired =
    kind === 'mail-attachment' || kind === 'contact' || kind === 'calendar-event'
  if (parentRequired && !parentId) {
    throw new Error(`${kind} identity requires a parentId`)
  }
  return JSON.stringify([
    scope.vault,
    scope.provider,
    scope.account,
    kind,
    parentId ?? null,
    id,
    recurrenceId ?? null,
  ])
}

export interface ResourceAccount extends ResourceScope {
  address?: string
  displayName?: string
}

export interface MailFolder extends ScopedResource {
  name: string
  role?: 'inbox' | 'sent' | 'drafts' | 'archive' | 'trash' | 'spam' | 'custom'
}

export interface MailLabel extends ScopedResource {
  name: string
  color?: string
}

export interface MailAttachment extends ScopedResource {
  parentId: string
  filename: string
  mediaType: string
  size?: number
  inline?: boolean
  contentId?: string
}

export interface MailMessage extends ScopedResource {
  threadId: string
  from: ResourceContactAddress
  to: ResourceContactAddress[]
  cc?: ResourceContactAddress[]
  bcc?: ResourceContactAddress[]
  subject: string
  sentAt?: string
  receivedAt?: string
  bodyText?: string
  attachments: MailAttachment[]
  folderIds: string[]
  labelIds: string[]
}

export interface MailThread extends ScopedResource {
  subject: string
  messageIds: string[]
  folderIds: string[]
  labelIds: string[]
  unread: boolean
}

export interface MailDraft extends ScopedResource {
  threadId?: string
  replyToMessageId?: string
  to: ResourceContactAddress[]
  cc: ResourceContactAddress[]
  bcc: ResourceContactAddress[]
  subject: string
  bodyText: string
  attachments: Pick<MailAttachment, 'id' | 'parentId'>[]
}

export interface ResourceContactAddress {
  address: string
  name?: string
}

export interface CalendarResource extends ScopedResource {
  name: string
  timeZone?: string
  writable: boolean
  supportsReminders?: boolean
  guestChanges?: 'none' | 'create'
}

export type ResourceEventTime =
  | { kind: 'timed'; start: string; end: string; timeZone: string }
  | { kind: 'all-day'; startDate: string; endDate: string }

export type CalendarReminder = { minutesBefore: number; method: 'device' | 'email' }

export type CalendarResponse = 'accept' | 'tentative' | 'decline'

export type CalendarEvent = ScopedResource & {
  revision?: string
  calendarId: string
  title: string
  time: ResourceEventTime
  recurrence?: string[]

  status?: 'confirmed' | 'tentative' | 'cancelled'
  attendees: ResourceContactAddress[]
  reminders?: CalendarReminder[]
  writable?: boolean
  invitation?: { organizer: string; response?: CalendarResponse }
} & (
    | { seriesId?: never; recurrenceId?: never; originalStart?: never }
    | {
        seriesId: string
        recurrenceId: string
        originalStart:
          | { kind: 'timed'; start: string; timeZone: string }
          | { kind: 'all-day'; startDate: string }
      }
  )

export interface ResourceContact extends ScopedResource {
  parentId: string
  name: string
  addresses: ResourceContactAddress[]
  phoneNumbers?: string[]
}
