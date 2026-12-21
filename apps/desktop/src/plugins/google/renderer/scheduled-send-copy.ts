import type { ScheduledSend, ScheduledSendHold } from '../shared/scheduled-send'
import { shortDay, timeOf, type TimeFormat } from './calendar/calendar-format'

const HOLD_COPY: Record<ScheduledSendHold, string> = {
  missed: 'Not sent: Holi was not running and online at that time.',
  'draft-changed': 'Not sent: the draft changed after it was scheduled.',
  'draft-gone': 'The draft is no longer in Gmail. It was sent or deleted there.',
  'account-changed': 'Not sent: the Google connection changed after it was scheduled.',
  unconfirmed: 'Google did not confirm this send. Check Sent before sending it again.',
  refused: 'Not sent: it could not be sent at that time.',
}

export const holdCopy = (hold: ScheduledSendHold): string => HOLD_COPY[hold]

export function scheduledStatus(entry: ScheduledSend, clock: TimeFormat): string {
  if (entry.state === 'sending') return 'Sending now'
  const date = new Date(entry.sendAt)
  const when = `${shortDay(date)}, ${timeOf(date, clock)}`
  if (entry.state === 'scheduled') return `Sends ${when}`
  return `${holdCopy(entry.hold ?? 'missed')} Was set for ${when}.`
}
