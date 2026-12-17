export interface MailAddress {
  name: string
  email: string
}

export interface MailAttachment {
  filename: string
  mimeType: string
  size: number
}

export interface ThreadMessage {
  id: string
  from: MailAddress
  to: MailAddress[]
  cc: MailAddress[]
  bcc: MailAddress[]
  date: string
  body: string
  html: string | null
  inlineImages?: Record<string, { mimeType: string; data: string }>
  attachments: MailAttachment[]
  hasCalendarPayload: boolean
}
