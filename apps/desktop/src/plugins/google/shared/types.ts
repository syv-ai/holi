export interface MailAttachment {
  filename: string
  mimeType: string
  data: string
  disposition?: 'attachment' | 'inline'
  contentId?: string
}

export interface MailAttentionSnapshot {
  accountSub: string | null
  unreadThreads: number | null
  status: 'disconnected' | 'unknown' | 'fresh' | 'stale'
  revision: number
  updatedAt: string | null
}

export const MAIL_ATTENTION_EVENT = 'mail-attention-changed'

export const OPEN_MAIL_EVENT = 'open-mail'

export interface OpenMailEventRequest {
  mailbox: 'inbox'
  expectedAccountSub: string
  expectedBindingRevision: string
}

export const OPEN_CALENDAR_EVENT = 'open-calendar-event'

export interface OpenCalendarEventRequest {
  expectedAccountSub: string
  expectedBindingRevision: string
  calendarId: string
  eventId: string
  start: string
  allDay: boolean
}
