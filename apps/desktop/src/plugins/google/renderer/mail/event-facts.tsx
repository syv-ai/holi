import type { TimeFormat } from '../calendar/calendar-format'

export function EventFacts({
  when,
  organizer,
  location,
}: {
  when: string | null
  organizer: { email: string; name?: string } | null
  location: string | null
}) {
  if (!when && !organizer && !location) return null
  return (
    <dl className="flex flex-col gap-1 text-sm">
      {when && (
        <div className="flex gap-2">
          <dt className="text-muted-foreground">When</dt>
          <dd>{when}</dd>
        </div>
      )}
      {organizer && (
        <div className="flex gap-2">
          <dt className="text-muted-foreground">Organiser</dt>
          <dd className="min-w-0 wrap-anywhere">
            {organizer.name ? `${organizer.name} <${organizer.email}>` : organizer.email}
          </dd>
        </div>
      )}
      {location && (
        <div className="flex gap-2">
          <dt className="text-muted-foreground">Location</dt>
          <dd className="min-w-0 wrap-anywhere">{location}</dd>
        </div>
      )}
    </dl>
  )
}

export function eventDate(
  {
    start,
    end,
    allDay,
    floating,
  }: { start: string | null; end: string | null; allDay: boolean; floating: boolean },
  clock: TimeFormat,
): string | null {
  if (start === null) return null
  const first = new Date(floating ? `${start}Z` : start)
  if (Number.isNaN(first.getTime())) return null
  const last = end === null ? null : new Date(floating ? `${end}Z` : end)
  const timeZone = allDay || floating ? 'UTC' : undefined
  const day = new Intl.DateTimeFormat(undefined, { dateStyle: 'full', timeZone })
  const firstDay = day.format(first)
  const later = last !== null && last > first
  if (allDay) {
    if (later) last.setUTCDate(last.getUTCDate() - 1)
    const lastDay = later ? day.format(last) : firstDay
    return `${firstDay === lastDay ? firstDay : `${firstDay} – ${lastDay}`} · All day`
  }
  const time = new Intl.DateTimeFormat(
    undefined,
    clock === '12h'
      ? { hour: 'numeric', minute: '2-digit', hour12: true, timeZone }
      : { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone },
  )
  const begins = `${firstDay}, ${time.format(first)}`
  if (!later) return begins
  const lastDay = day.format(last)
  return `${begins} – ${lastDay === firstDay ? '' : `${lastDay}, `}${time.format(last)}`
}
