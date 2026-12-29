export interface ResourceScope {
  vault: string
  provider: string
  account: string
}

export interface ScopedResource extends ResourceScope {
  id: string
  parentId?: string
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
  to: ResourceContactAddress[]
  cc: ResourceContactAddress[]
  bcc: ResourceContactAddress[]
  subject: string
  bodyText: string
  attachmentIds: string[]
}

export interface ResourceContactAddress {
  address: string
  name?: string
}

export interface CalendarResource extends ScopedResource {
  name: string
  timeZone?: string
}

export type ResourceEventTime =
  | { kind: 'timed'; start: string; end: string; timeZone: string }
  | { kind: 'all-day'; startDate: string; endDate: string }

export interface CalendarEvent extends ScopedResource {
  calendarId: string
  title: string
  time: ResourceEventTime
  recurrence?: string[]
  recurrenceId?: string
  originalStart?: ResourceEventTime
  status?: 'confirmed' | 'tentative' | 'cancelled'
  attendees: ResourceContactAddress[]
}

export interface ResourceContact extends ScopedResource {
  name: string
  addresses: ResourceContactAddress[]
  phoneNumbers?: string[]
}
