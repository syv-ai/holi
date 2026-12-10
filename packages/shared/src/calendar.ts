import { DAY_MS, formatDate, lastDayOfMonth, parseDate } from './dates'

export interface GridDay {
  date: string
  inMonth: boolean
}

const WEEK = 7
const WEEKS = 6

export function monthGrid(year: number, month: number): GridDay[][] {
  const first = Date.UTC(year, month - 1, 1)
  const lead = (new Date(first).getUTCDay() + 6) % WEEK
  const start = first - lead * DAY_MS

  const normalizedMonth = new Date(first).getUTCMonth()
  const normalizedYear = new Date(first).getUTCFullYear()

  const grid: GridDay[][] = []
  for (let w = 0; w < WEEKS; w++) {
    const week: GridDay[] = []
    for (let d = 0; d < WEEK; d++) {
      const epoch = start + (w * WEEK + d) * DAY_MS
      const at = new Date(epoch)
      week.push({
        date: formatDate(epoch),
        inMonth: at.getUTCMonth() === normalizedMonth && at.getUTCFullYear() === normalizedYear,
      })
    }
    grid.push(week)
  }
  return grid
}

export function gridFocusMove(date: string, key: string): string | null {
  const epoch = parseDate(date)
  if (epoch === null) return null
  switch (key) {
    case 'ArrowLeft':
      return formatDate(epoch - DAY_MS)
    case 'ArrowRight':
      return formatDate(epoch + DAY_MS)
    case 'ArrowUp':
      return formatDate(epoch - WEEK * DAY_MS)
    case 'ArrowDown':
      return formatDate(epoch + WEEK * DAY_MS)
    case 'PageUp':
      return shiftMonth(date, -1)
    case 'PageDown':
      return shiftMonth(date, 1)
    default:
      return null
  }
}

function shiftMonth(date: string, delta: number): string {
  const year = Number(date.slice(0, 4))
  const month = Number(date.slice(5, 7))
  const day = Number(date.slice(8, 10))
  const target = month - 1 + delta
  const y = year + Math.floor(target / 12)
  const m = ((target % 12) + 12) % 12
  return formatDate(Date.UTC(y, m, Math.min(day, lastDayOfMonth(y, m + 1))))
}

export function isoWeek(day: string): number {
  const epoch = parseDate(day) ?? 0
  const weekday = (new Date(epoch).getUTCDay() + 6) % WEEK
  const thursday = epoch + (3 - weekday) * DAY_MS
  const jan1 = Date.UTC(new Date(thursday).getUTCFullYear(), 0, 1)
  return Math.floor((thursday - jan1) / DAY_MS / WEEK) + 1
}
