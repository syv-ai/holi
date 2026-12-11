export const DAY_MS = 86_400_000

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/

export function lastDayOfMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

function isRealDate(y: number, m: number, d: number): boolean {
  return m >= 1 && m <= 12 && d >= 1 && d <= lastDayOfMonth(y, m)
}

export function parseDate(s: string): number | null {
  const m = DATE_RE.exec(s)
  if (!m) return null
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  if (!isRealDate(y, mo, d)) return null
  return Date.UTC(y, mo - 1, d)
}

export function parseDateTime(s: string): number | null {
  const m = DATETIME_RE.exec(s)
  if (!m) return null
  const [y, mo, d, h, min] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5])]
  const sec = m[6] === undefined ? 0 : Number(m[6])
  if (!isRealDate(y, mo, d) || h > 23 || min > 59 || sec > 59) return null
  return Date.UTC(y, mo - 1, d, h, min, sec)
}

const pad = (n: number, width = 2) => String(n).padStart(width, '0')

export function formatDate(epoch: number): string {
  const d = new Date(epoch)
  return `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`
}

export function localDate(date: Date): string {
  return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function dayAfter(day: string): string {
  return formatDate((parseDate(day) ?? 0) + DAY_MS)
}

export function formatDateTime(epoch: number): string {
  const d = new Date(epoch)
  return `${formatDate(epoch)}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`
}

const TIME_RE = /^(\d{2}):(\d{2})$/

export interface ParsedStamp {
  epoch: number
  timed: boolean
}

export function parseStamp(s: string): ParsedStamp | null {
  const date = parseDate(s)
  if (date !== null) return { epoch: date, timed: false }
  const datetime = parseDateTime(s)
  if (datetime !== null) return { epoch: datetime, timed: true }
  return null
}

export function stampEpoch(s: string, defaultHour: number): number | null {
  const parsed = parseStamp(s)
  if (parsed === null) return null
  return parsed.timed ? parsed.epoch : parsed.epoch + defaultHour * 3_600_000
}

export function formatStamp(epoch: number, timed: boolean): string {
  return timed ? formatDateTime(epoch) : formatDate(epoch)
}

export function stampDate(s: string): string | null {
  const parsed = parseStamp(s)
  return parsed === null ? null : formatDate(parsed.epoch)
}

export function stampTime(s: string): string | null {
  const parsed = parseStamp(s)
  if (parsed === null || !parsed.timed) return null
  return formatDateTime(parsed.epoch).slice(11)
}

export function withTime(s: string, time: string | null): string | null {
  const date = stampDate(s)
  if (date === null) return null
  if (time === null) return date
  if (!TIME_RE.test(time)) return null
  const combined = `${date}T${time}`
  return parseDateTime(combined) === null ? null : combined
}

export const ANCHOR_HOUR = 9
