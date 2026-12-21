import type { ScheduledSend, ScheduledSendHold } from '../shared/scheduled-send'
import { shortDay, timeOf, type TimeFormat } from './calendar/calendar-format'

const HOLD_COPY: Record<ScheduledSendHold, string> = {
  missed: 'Not sent: Holi was not running and online at that time.',
  'draft-changed': 'Not sent: the draft changed after it was scheduled.',
  'draft-gone': 'The draft is no longer in Gmail. It may already have been sent: check Sent.',
  'account-changed': 'Not sent: the Google connection changed after it was scheduled.',
  unconfirmed:
    'Google did not confirm this send, so it may already have gone. Check Sent before sending it again.',
  refused: 'Not sent: Google refused it.',
  'cancelled-by-agent': 'Not sent: the agent stopped it.',
}

export function holdCopy(hold: ScheduledSendHold, detail?: string): string {
  return hold === 'refused' && detail !== undefined && detail !== ''
    ? `Not sent. Google said: ${detail}`
    : HOLD_COPY[hold]
}

export const MAY_HAVE_GONE_TITLE = 'This may already have been sent'
export const MAY_HAVE_GONE_BODY =
  'Google did not confirm the first try. Check Sent first. Holi sends it now only if the draft is still in Gmail.'

export const mayHaveGone = (entry: ScheduledSend): boolean =>
  entry.hold === 'draft-gone' || entry.hold === 'unconfirmed'

export function sendTime(sendAt: number, clock: TimeFormat): string {
  const date = new Date(sendAt)
  return `${shortDay(date)}, ${timeOf(date, clock)}`
}

function setElsewhere(entry: ScheduledSend, clock: TimeFormat): string {
  if (entry.timeZone === Intl.DateTimeFormat().resolvedOptions().timeZone) return ''
  const there = new Intl.DateTimeFormat(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: clock === '12h' ? 'h12' : 'h23',
    timeZone: entry.timeZone,
  }).format(entry.sendAt)
  return ` (${there} in ${entry.timeZone}, where it was set)`
}

export function scheduledStatus(entry: ScheduledSend, clock: TimeFormat): string {
  if (entry.state === 'sending') return 'Sending now'
  const when = `${sendTime(entry.sendAt, clock)}${setElsewhere(entry, clock)}`
  if (entry.state === 'scheduled') return `Sends ${when}`
  return `${holdCopy(entry.hold ?? 'missed', entry.detail)} Was set for ${when}.`
}
