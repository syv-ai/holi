export const ATTACHMENT_LIMIT = 25

export interface EventAttachmentTarget {
  expectedAccountSub: string
  calendarId: string
  eventId: string
}

export interface EventAttachment {
  fileId?: string
  title: string
  fileUrl: string
  mimeType?: string
  iconLink?: string
}

export interface EventAttachments {
  attachments: EventAttachment[]
  canAttach: boolean
  reason?: string
}

export interface DriveFile {
  id: string
  name: string
  mimeType: string
}

export interface DriveFilePage {
  files: DriveFile[]
  nextPageToken?: string
}

export interface AttachmentSharingResult {
  fileId: string
  guest: string
  status: 'granted' | 'already-accessible' | 'failed' | 'unknown' | 'blocked'
  message?: string
}

export interface AttachEventFilesResult {
  attachments: EventAttachment[]
  attachmentStatus: 'attached' | 'failed' | 'unknown'
  calendarWriteStatus?: 'not-written' | 'confirmed' | 'unknown'
  attachmentsVerified?: boolean
  message?: string
  sharing: AttachmentSharingResult[]
  guestsChecked?: string[]
  reconnect?: boolean
  sharingComplete?: boolean
}
