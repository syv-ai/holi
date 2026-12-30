import { tzOffset } from '@date-fns/tz'

export type ScheduledSendHold =
  | 'missed'
  | 'draft-changed'
  | 'draft-gone'
  | 'account-changed'
  | 'unconfirmed'
  | 'refused'
  | 'cancelled-by-agent'

export interface ScheduledSend {
  id: string
  connectionId: string
  bindingId?: string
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
  claimedAt?: number
  announced?: true
}

export type ScheduledSendOutcome =
  | { outcome: 'sent' }
  | { outcome: 'scheduled' }
  | { outcome: 'unchanged' }
  | { outcome: 'stopped' }
  | { outcome: 'held'; hold: ScheduledSendHold }

export const SCHEDULED_SENDS_EVENT = 'scheduled-sends-changed'
export const SCHEDULED_SEND_NOTICE_EVENT = 'scheduled-send-notice'

export type ScheduledSendNotice = { kind: 'held' } | { kind: 'lost' }

export type LocalInstant =
  | { ok: true; instant: number }
  | { ok: false; reason: 'format' | 'zone' | 'nonexistent' | 'ambiguous' }

const DAY_MS = 24 * 60 * 60_000

export function localInstant(at: string, zone: string): LocalInstant {
  const match = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})$/.exec(at)
  if (!match) return { ok: false, reason: 'format' }
  const [year, month, day, hour, minute] = match.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
    number,
  ]
  const wall = Date.UTC(year, month - 1, day, hour, minute)
  const read = new Date(wall)
  if (
    hour > 23 ||
    minute > 59 ||
    read.getUTCFullYear() !== year ||
    read.getUTCMonth() !== month - 1 ||
    read.getUTCDate() !== day
  )
    return { ok: false, reason: 'format' }
  const offsets = [tzOffset(zone, new Date(wall - DAY_MS)), tzOffset(zone, new Date(wall + DAY_MS))]
  if (offsets.some((offset) => !Number.isFinite(offset))) return { ok: false, reason: 'zone' }
  const instants = [...new Set(offsets)]
    .map((offset) => ({ offset, instant: wall - offset * 60_000 }))
    .filter(({ offset, instant }) => tzOffset(zone, new Date(instant)) === offset)
    .map(({ instant }) => instant)
  if (instants.length === 0) return { ok: false, reason: 'nonexistent' }
  if (instants.length > 1) return { ok: false, reason: 'ambiguous' }
  return { ok: true, instant: instants[0]! }
}

export function localInstantProblem(
  reason: Exclude<LocalInstant, { ok: true }>['reason'],
  zone: string,
): string {
  if (reason === 'format') return 'That is not a date and time.'
  if (reason === 'zone') return `Holi does not know the time zone ${zone}.`
  return reason === 'nonexistent'
    ? `The clocks go forward over that time in ${zone}, so it does not exist. Choose another time.`
    : `The clocks go back over that time in ${zone}, so it happens twice. Choose another time.`
}

export interface HeldScheduledNotice {
  count: number
  connectionId: string
}
