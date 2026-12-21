export type ScheduledSendHold =
  'missed' | 'draft-changed' | 'draft-gone' | 'account-changed' | 'unconfirmed' | 'refused'

export interface ScheduledSend {
  id: string
  connectionId: string
  draftId: string
  fingerprint: string
  sendAt: number
  timeZone: string
  to: string[]
  cc: string[]
  bcc: string[]
  subject: string
  origin: 'ui' | 'agent'
  createdAt: number
  state: 'scheduled' | 'sending' | 'held'
  hold?: ScheduledSendHold
  detail?: string
}

export type ScheduledSendOutcome =
  | { outcome: 'sent' }
  | { outcome: 'scheduled' }
  | { outcome: 'unchanged' }
  | { outcome: 'held'; hold: ScheduledSendHold }

export const SCHEDULED_SENDS_EVENT = 'scheduled-sends-changed'
