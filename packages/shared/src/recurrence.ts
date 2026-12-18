import {
  DAY_MS,
  formatDate,
  lastDayOfMonth,
  parseDate,
  stampDate,
  stampTime,
  withTime,
} from '@holi/shared'
import type { Recurrence, RecurrenceFrequency, RecurrenceWeekday } from './types'

const WEEKDAY_ORDER: readonly RecurrenceWeekday[] = [
  'mon',
  'tue',
  'wed',
  'thu',
  'fri',
  'sat',
  'sun',
]

const FREQUENCY_NOUN: Record<RecurrenceFrequency, string> = {
  daily: 'day',
  weekly: 'week',
  monthly: 'month',
  yearly: 'year',
}

export function describeRecurrence(rule: Recurrence): string {
  const noun = FREQUENCY_NOUN[rule.frequency]
  const every = rule.interval === 1 ? `every ${noun}` : `every ${rule.interval} ${noun}s`
  const days =
    rule.frequency === 'weekly' && rule.weekdays !== undefined && rule.weekdays.length > 0
      ? ` on ${WEEKDAY_ORDER.filter((d) => rule.weekdays!.includes(d))
          .map((d) => d.charAt(0).toUpperCase() + d.slice(1))
          .join(', ')}`
      : ''
  const until = rule.endDate === undefined ? '' : ` until ${rule.endDate}`
  return `${every}${days}${until}`
}

export function nextDue(currentDue: string, rule: Recurrence): string | null {
  const time = stampTime(currentDue)
  const date = stampDate(currentDue)
  const current = date === null ? null : parseDate(date)
  if (current === null) return null
  const interval = Math.max(1, rule.interval)

  let next: number | null
  switch (rule.frequency) {
    case 'daily':
      next = current + interval * DAY_MS
      break
    case 'weekly':
      next = rule.weekdays?.length
        ? nextWeeklyWeekday(current, interval, rule.weekdays)
        : current + interval * 7 * DAY_MS
      break
    case 'monthly':
      next = addMonths(current, interval)
      break
    case 'yearly':
      next = addYears(current, interval)
      break
  }
  if (next === null) return null

  if (rule.endDate !== undefined) {
    const end = parseDate(rule.endDate)
    if (end !== null && next > end) return null
  }
  return withTime(formatDate(next), time)
}

export function nextDueCatchup(currentDue: string, rule: Recurrence, today: string): string | null {
  const time = stampTime(currentDue)
  const date = stampDate(currentDue)
  const current = date === null ? null : parseDate(date)
  const todayEpoch = parseDate(today)
  if (current === null || todayEpoch === null) return null

  let cursor = withTime(formatDate(leapCloseToToday(current, rule, todayEpoch)), time)!

  for (let i = 0; i < 60; i++) {
    const next = nextDue(cursor, rule)
    if (next === null) return null
    if (next >= today) return next
    cursor = next
  }
  return null
}

function leapCloseToToday(current: number, rule: Recurrence, today: number): number {
  if (current >= today) return current
  const interval = Math.max(1, rule.interval)
  switch (rule.frequency) {
    case 'daily': {
      const days = Math.floor((today - current) / DAY_MS)
      const n = Math.max(0, Math.floor(days / interval) - 1)
      return current + n * interval * DAY_MS
    }
    case 'weekly': {
      const weeks = Math.floor((today - current) / (7 * DAY_MS))
      const n = Math.max(0, Math.floor(weeks / interval) - 1)
      return current + n * interval * 7 * DAY_MS
    }
    case 'monthly': {
      let n = Math.floor(monthsBetween(current, today) / interval)
      for (;;) {
        if (n <= 0) return current
        const candidate = addMonths(current, n * interval)
        if (candidate < today) return candidate
        n -= 1
      }
    }
    case 'yearly': {
      let n = Math.floor((ymd(today).y - ymd(current).y) / interval)
      for (;;) {
        if (n <= 0) return current
        const candidate = addYears(current, n * interval)
        if (candidate < today) return candidate
        n -= 1
      }
    }
  }
}

function monthsBetween(from: number, to: number): number {
  const a = ymd(from)
  const b = ymd(to)
  return (b.y - a.y) * 12 + (b.m - a.m)
}

function ymd(epoch: number): { y: number; m: number; d: number } {
  const date = new Date(epoch)
  return { y: date.getUTCFullYear(), m: date.getUTCMonth() + 1, d: date.getUTCDate() }
}

function clampDay(y: number, m: number, d: number): number {
  return Date.UTC(y, m - 1, Math.min(d, lastDayOfMonth(y, m)))
}

function addMonths(epoch: number, months: number): number {
  const { y, m, d } = ymd(epoch)
  const totalMonth0 = m - 1 + months
  const year = y + Math.floor(totalMonth0 / 12)
  const month = ((totalMonth0 % 12) + 12) % 12
  return clampDay(year, month + 1, d)
}

function addYears(epoch: number, years: number): number {
  const { y, m, d } = ymd(epoch)
  return clampDay(y + years, m, d)
}

const WEEKDAY_INDEX: Record<RecurrenceWeekday, number> = {
  mon: 0,
  tue: 1,
  wed: 2,
  thu: 3,
  fri: 4,
  sat: 5,
  sun: 6,
}

const weekdayMon0 = (epoch: number) => (new Date(epoch).getUTCDay() + 6) % 7

const mondayOf = (epoch: number) => epoch - weekdayMon0(epoch) * DAY_MS

function nextWeeklyWeekday(
  current: number,
  interval: number,
  weekdays: RecurrenceWeekday[],
): number | null {
  const allowed = new Set(weekdays.map((w) => WEEKDAY_INDEX[w]))
  if (allowed.size === 0) return null

  const currentMonday = mondayOf(current)
  let cursor = current + DAY_MS

  for (let i = 0; i < 14; i++) {
    const sameWeek = mondayOf(cursor) === currentMonday
    if (sameWeek || interval <= 1) {
      if (allowed.has(weekdayMon0(cursor))) return cursor
      cursor += DAY_MS
    } else {
      const targetMonday = mondayOf(cursor) + (interval - 1) * 7 * DAY_MS
      for (let offset = 0; offset < 7; offset++) {
        const candidate = targetMonday + offset * DAY_MS
        if (allowed.has(weekdayMon0(candidate))) return candidate
      }
      return null
    }
  }
  return null
}

export function fieldRecurrence(value: unknown): Recurrence | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const raw = value as Partial<Recurrence>
  if (typeof raw.frequency !== 'string') return undefined
  return { ...raw, frequency: raw.frequency, interval: raw.interval ?? 1 }
}
