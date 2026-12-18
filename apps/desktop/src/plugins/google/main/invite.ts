import { parseMailInvitation } from './mail-invitation'

export function parseCalendarMail(messageId: string, source: string, mimeMethod?: string) {
  const value = parseMailInvitation(messageId, source, mimeMethod)
  return value && { value, joinOnly: value.method === 'PUBLISH' || value.method === 'EXPORT' }
}
