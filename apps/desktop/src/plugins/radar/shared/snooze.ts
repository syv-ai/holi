/**
 * When a snooze ends, from what a person types or says: `3h`, `2d`,
 * `tomorrow`, `monday`, `next-week`, a date or an instant. A day without a
 * time wakes at eight in the morning, local time. Pure: the clock comes in.
 */

const WAKE_HOUR = 8
const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']

/** The morning of the day `days` after `now`'s, local time. */
function morning(now: number, days: number): number {
  const d = new Date(now)
  d.setDate(d.getDate() + days)
  d.setHours(WAKE_HOUR, 0, 0, 0)
  return d.getTime()
}

/** The instant a snooze typed as `text` ends, as ISO, or null when `text`
 *  says no time after `now`. */
export function snoozeUntil(text: string, now: number): string | null {
  const t = text.trim().toLowerCase()
  let at: number | null = null
  const span = /^(\d+)\s*([hdw])$/.exec(t)
  if (span !== null) {
    const n = Number(span[1])
    at = now + n * { h: 3_600_000, d: 86_400_000, w: 7 * 86_400_000 }[span[2] as 'h' | 'd' | 'w']
  } else if (t === 'tomorrow') {
    at = morning(now, 1)
  } else if (t === 'next-week' || t === 'next week') {
    const today = new Date(now).getDay()
    at = morning(now, (1 - today + 7) % 7 || 7)
  } else if (DAYS.some((d) => d === t || d.slice(0, 3) === t)) {
    const want = DAYS.findIndex((d) => d === t || d.slice(0, 3) === t)
    const today = new Date(now).getDay()
    at = morning(now, (want - today + 7) % 7 || 7)
  } else if (/^\d{4}-\d{2}-\d{2}$/.test(t)) {
    const [y, m, d] = t.split('-').map(Number) as [number, number, number]
    at = new Date(y, m - 1, d, WAKE_HOUR).getTime()
  } else if (/^\d{4}-\d{2}-\d{2}t\d{2}:\d{2}/.test(t)) {
    at = Date.parse(text.trim())
  }
  if (at === null || Number.isNaN(at) || at <= now) return null
  return new Date(at).toISOString()
}
