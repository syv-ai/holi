import { DAY_MS, lastDayOfMonth } from './dates'

export interface Cron {
  source: string
  minutes: ReadonlySet<number>
  hours: ReadonlySet<number>
  days: ReadonlySet<number>
  months: ReadonlySet<number>
  weekdays: ReadonlySet<number>
  anyDay: boolean
  anyWeekday: boolean
}

export class CronError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CronError'
  }
}

const MACROS: Record<string, string> = {
  '@hourly': '0 * * * *',
  '@daily': '0 0 * * *',
  '@midnight': '0 0 * * *',
  '@weekly': '0 0 * * 0',
  '@monthly': '0 0 1 * *',
  '@yearly': '0 0 1 1 *',
  '@annually': '0 0 1 1 *',
}

const MONTH_NAMES = [
  'jan',
  'feb',
  'mar',
  'apr',
  'may',
  'jun',
  'jul',
  'aug',
  'sep',
  'oct',
  'nov',
  'dec',
]
const DAY_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']

interface FieldSpec {
  label: string
  min: number
  max: number
  names?: readonly string[]
  nameBase?: number
}

const FIELDS: readonly FieldSpec[] = [
  { label: 'minute', min: 0, max: 59 },
  { label: 'hour', min: 0, max: 23 },
  { label: 'day of month', min: 1, max: 31 },
  { label: 'month', min: 1, max: 12, names: MONTH_NAMES, nameBase: 1 },
  { label: 'day of week', min: 0, max: 7, names: DAY_NAMES, nameBase: 0 },
]

function value(raw: string, spec: FieldSpec): number {
  const lower = raw.toLowerCase()
  const named = spec.names?.indexOf(lower) ?? -1
  if (named >= 0) return named + (spec.nameBase ?? 0)
  if (!/^\d+$/.test(raw)) throw new CronError(`${spec.label}: "${raw}" is not a number`)
  const n = Number(raw)
  if (n < spec.min || n > spec.max) {
    throw new CronError(`${spec.label}: ${n} is outside ${spec.min}-${spec.max}`)
  }
  return n
}

function field(raw: string, spec: FieldSpec): Set<number> {
  const out = new Set<number>()
  for (const part of raw.split(',')) {
    if (part === '') throw new CronError(`${spec.label}: an empty item in "${raw}"`)
    const [range, stepText, extra] = part.split('/')
    if (extra !== undefined) throw new CronError(`${spec.label}: "${part}" has two steps`)
    let step = 1
    if (stepText !== undefined) {
      if (!/^\d+$/.test(stepText) || Number(stepText) === 0) {
        throw new CronError(`${spec.label}: the step in "${part}" must be a positive number`)
      }
      step = Number(stepText)
    }
    let lo: number
    let hi: number
    if (range === '*') {
      lo = spec.min
      hi = spec.max
    } else if (range!.includes('-')) {
      const [a, b] = range!.split('-')
      lo = value(a ?? '', spec)
      hi = value(b ?? '', spec)
      if (lo > hi) throw new CronError(`${spec.label}: "${range}" runs backwards`)
    } else {
      lo = value(range!, spec)
      hi = stepText === undefined ? lo : spec.max
    }
    for (let n = lo; n <= hi; n += step) out.add(n)
  }
  return out
}

export function parseCron(expression: string): Cron {
  const source = expression.trim()
  const expanded = MACROS[source.toLowerCase()] ?? source
  const parts = expanded.split(/\s+/)
  if (parts.length !== 5) {
    throw new CronError(
      `a cron expression has five fields (minute hour day month weekday), not ${parts.length}`,
    )
  }
  const [minutes, hours, days, months, weekdays] = parts.map((p, i) => field(p, FIELDS[i]!))
  if (weekdays!.delete(7)) weekdays!.add(0)
  return {
    source,
    minutes: minutes!,
    hours: hours!,
    days: days!,
    months: months!,
    weekdays: weekdays!,
    anyDay: parts[2] === '*',
    anyWeekday: parts[4] === '*',
  }
}

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const LONGEST_WAIT_MONTHS = 8 * 12 + 1

function dayMatches(cron: Cron, day: number, weekday: number): boolean {
  const byDate = cron.days.has(day)
  const byWeekday = cron.weekdays.has(weekday)
  if (cron.anyDay && cron.anyWeekday) return true
  if (cron.anyDay) return byWeekday
  if (cron.anyWeekday) return byDate
  return byDate || byWeekday
}

function minuteOfDay(cron: Cron, from: number): number | null {
  const firstHour = Math.floor(from / 60)
  for (let hour = firstHour; hour < 24; hour++) {
    if (!cron.hours.has(hour)) continue
    for (let minute = hour === firstHour ? from % 60 : 0; minute < 60; minute++) {
      if (cron.minutes.has(minute)) return hour * 60 + minute
    }
  }
  return null
}

function nextWallTime(cron: Cron, after: number): number | null {
  const start = new Date((Math.floor(after / MINUTE_MS) + 1) * MINUTE_MS)
  const year = start.getUTCFullYear()
  const startMonth = start.getUTCMonth()
  const startDay = start.getUTCDate()
  const startMinute = start.getUTCHours() * 60 + start.getUTCMinutes()
  for (let ahead = 0; ahead < LONGEST_WAIT_MONTHS; ahead++) {
    const month = startMonth + ahead
    if (!cron.months.has((month % 12) + 1)) continue
    const firstWeekday = new Date(Date.UTC(year, month, 1)).getUTCDay()
    const lastDay = lastDayOfMonth(year, month + 1)
    for (let day = ahead === 0 ? startDay : 1; day <= lastDay; day++) {
      if (!dayMatches(cron, day, (firstWeekday + day - 1) % 7)) continue
      const minute = minuteOfDay(cron, ahead === 0 && day === startDay ? startMinute : 0)
      if (minute !== null) return Date.UTC(year, month, day, 0, minute)
    }
  }
  return null
}

const offsetAt = (instant: number): number => -new Date(instant).getTimezoneOffset() * MINUTE_MS

function changeBetween(before: number, after: number): number {
  const offset = offsetAt(before)
  let lo = before
  let hi = after
  while (hi - lo > 1) {
    const mid = lo + Math.floor((hi - lo) / 2)
    if (offsetAt(mid) === offset) lo = mid
    else hi = mid
  }
  return hi
}

const takesEveryHour = (cron: Cron): boolean => cron.hours.size === 24

function evenAroundTheHour(minutes: ReadonlySet<number>): boolean {
  const all = sorted(minutes)
  if (all.length < 2) return false
  const acrossTheHour = all[0]! + 60 - all[all.length - 1]!
  return all.every((minute, i) => i === 0 || minute - all[i - 1]! === acrossTheHour)
}

const runsThroughTheHour = (cron: Cron): boolean =>
  takesEveryHour(cron) || stepOf(cron.minutes, 0, 59) !== null || evenAroundTheHour(cron.minutes)

function comesWithinTheHour(cron: Cron, instant: number): boolean {
  const wall = instant + offsetAt(instant)
  const next = nextWallTime(cron, wall - 1)
  return next !== null && next - wall < HOUR_MS
}

function firstInstantOf(cron: Cron, wall: number): number | null {
  const d = new Date(wall)
  const instant = new Date(
    d.getUTCFullYear(),
    d.getUTCMonth(),
    d.getUTCDate(),
    d.getUTCHours(),
    d.getUTCMinutes(),
  ).getTime()
  const skipped = instant + offsetAt(instant) - wall
  if (skipped === 0) return instant
  if (takesEveryHour(cron)) return null
  const jump = changeBetween(instant - skipped, instant)
  return runsThroughTheHour(cron) && comesWithinTheHour(cron, jump) ? null : jump
}

function nextInstant(cron: Cron, after: number, offset: number): number | null {
  let wall = nextWallTime(cron, after + offset)
  while (wall !== null) {
    const first = firstInstantOf(cron, wall)
    if (first !== null && first > after) return first
    if (first !== null && runsThroughTheHour(cron)) return wall - offset
    wall = nextWallTime(cron, wall)
  }
  return null
}

export function nextCronTime(cron: Cron, after: Date): Date | null {
  const start = after.getTime()
  const offset = offsetAt(start)
  let next = nextInstant(cron, start, offset)
  const dayLater = start + DAY_MS
  if (runsThroughTheHour(cron) && offsetAt(dayLater) < offset) {
    const setBack = changeBetween(start, dayLater)
    if (next === null || next >= setBack) next = nextInstant(cron, setBack - 1, offsetAt(setBack))
  }
  return next === null ? null : new Date(next)
}

export function neverComes(cron: Cron): boolean {
  return nextWallTime(cron, 0) === null
}

function consecutiveDates(cron: Cron): boolean {
  for (const month of cron.months) {
    for (const year of [2023, 2024]) {
      const end = lastDayOfMonth(year, month)
      for (let day = 1; day <= end; day++) {
        if (day === end && !cron.months.has((month % 12) + 1)) continue
        for (let weekday = 0; weekday < 7; weekday++) {
          if (
            dayMatches(cron, day, weekday) &&
            dayMatches(cron, day === end ? 1 : day + 1, (weekday + 1) % 7)
          )
            return true
        }
      }
    }
  }
  return false
}

export function shortestGapMinutes(cron: Cron): number {
  const times: number[] = []
  for (const h of [...cron.hours].sort((a, b) => a - b)) {
    for (const m of [...cron.minutes].sort((a, b) => a - b)) times.push(h * 60 + m)
  }
  if (times.length < 2) return 24 * 60
  let gap = consecutiveDates(cron) ? 24 * 60 - times[times.length - 1]! + times[0]! : 24 * 60
  for (let i = 1; i < times.length; i++) gap = Math.min(gap, times[i]! - times[i - 1]!)
  return gap
}

const pad = (n: number): string => String(n).padStart(2, '0')
const WEEKDAY_WORDS = [
  'Sundays',
  'Mondays',
  'Tuesdays',
  'Wednesdays',
  'Thursdays',
  'Fridays',
  'Saturdays',
]

function sorted(set: ReadonlySet<number>): number[] {
  return [...set].sort((a, b) => a - b)
}

function stepOf(set: ReadonlySet<number>, min: number, max: number): number | null {
  const all = sorted(set)
  if (all.length < 2 || all[0] !== min) return null
  const step = all[1]! - all[0]!
  for (let i = 1; i < all.length; i++) if (all[i]! - all[i - 1]! !== step) return null
  return all[all.length - 1]! + step > max ? step : null
}

function daysPhrase(cron: Cron): string | null {
  if (!cron.anyDay || cron.months.size !== 12) return null
  if (cron.anyWeekday) return 'Every day'
  const days = sorted(cron.weekdays)
  if (days.join() === '1,2,3,4,5') return 'Weekdays'
  if (days.join() === '0,6') return 'Weekends'
  return days.map((d) => WEEKDAY_WORDS[d]).join(', ')
}

export function describeCron(cron: Cron): string {
  const days = daysPhrase(cron)
  const minuteStep = stepOf(cron.minutes, 0, 59)
  if (days === 'Every day' && cron.hours.size === 24 && minuteStep !== null) {
    return minuteStep === 1 ? 'Every minute' : `Every ${minuteStep} minutes`
  }
  if (days !== null && cron.minutes.size === 1) {
    const minute = sorted(cron.minutes)[0]!
    const hourStep = stepOf(cron.hours, 0, 23)
    const scope = days === 'Every day' ? '' : ` on ${days.toLowerCase()}`
    if (cron.hours.size === 24) return `Hourly at :${pad(minute)}${scope}`
    if (hourStep !== null) return `Every ${hourStep} hours at :${pad(minute)}${scope}`
    const times = sorted(cron.hours).map((h) => `${pad(h)}:${pad(minute)}`)
    if (times.length <= 4) return `${days} at ${times.join(', ')}`
  }
  if (days !== null && minuteStep !== null && cron.hours.size < 24) {
    const hours = sorted(cron.hours)
    const contiguous = hours.every((h, i) => i === 0 || h === hours[i - 1]! + 1)
    if (contiguous) {
      const every = minuteStep === 1 ? 'Every minute' : `Every ${minuteStep} minutes`
      const scope = days === 'Every day' ? '' : `, ${days.toLowerCase()}`
      return `${every}, ${pad(hours[0]!)}:00–${pad(hours[hours.length - 1]!)}:59${scope}`
    }
  }
  return cron.source
}
