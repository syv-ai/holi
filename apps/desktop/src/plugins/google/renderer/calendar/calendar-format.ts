export type TimeFormat = '24h' | '12h'

export const WEEK_STARTS_ON = 1

export const timeOf = (date: Date, clock: TimeFormat): string =>
  date.toLocaleTimeString(
    undefined,
    clock === '12h'
      ? { hour: 'numeric', minute: '2-digit', hour12: true }
      : { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' },
  )

export function chipTimeOf(date: Date, clock: TimeFormat): string {
  if (date.getMinutes() !== 0) return timeOf(date, clock)
  return date.toLocaleTimeString(
    undefined,
    clock === '12h' ? { hour: 'numeric', hour12: true } : { hour: 'numeric', hourCycle: 'h23' },
  )
}

export function clockLabel(hhmm: string, clock: TimeFormat): string {
  const [h = 0, m = 0] = hhmm.split(':').map(Number)
  return timeOf(new Date(2000, 0, 1, h, m), clock)
}

export const shortDay = (date: Date): string =>
  date.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })

export const longDay = (date: Date): string =>
  date.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })

export const dayMonth = (date: Date): string =>
  date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })

export const hhmm = (date: Date): string =>
  `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
