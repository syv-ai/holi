/**
 * The site's room schedule, read as times Holi can use.
 *
 * The site thinks in its own wall clock: a schedule is a list of half-hour
 * slots for one local day (`2026-11-04T09:00:00`, no offset) in the site's
 * timezone (`Europe/Oslo`), each `free` or `busy`, and a booking is sent the
 * same way. Holi's callers speak in instants, so this converts both ways
 * through `Intl`, which knows the zone's daylight saving, and folds a run of
 * busy slots into one busy interval.
 */

/** A slot as the site sends it. */
export interface SiteSlot {
  /** Local wall-clock time, no offset. */
  start: string
  end: string
  status: string
  booking?: SiteSlotBooking | null
}

interface SiteSlotBooking {
  id?: string
  title?: string | null
  organizer_email?: string | null
  user_id?: string | null
}

/** A stretch of time a room is taken, as instants. */
export interface BusyInterval {
  start: string
  end: string
  /** The site's booking behind it, when the site says; an Outlook event or
   *  another company's booking may come with none. */
  bookingId: string | null
  title: string | null
  organizer: string | null
  mine: boolean
}

function wallClock(ms: number, timeZone: string): Record<string, number> {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(ms))
  const out: Record<string, number> = {}
  for (const p of parts) if (p.type !== 'literal') out[p.type] = Number(p.value)
  return out
}

/** How far `timeZone` is ahead of UTC at the instant `ms`, in ms. */
function offsetAt(ms: number, timeZone: string): number {
  const w = wallClock(ms, timeZone)
  const asUtc = Date.UTC(w.year!, w.month! - 1, w.day!, w.hour!, w.minute!, w.second!)
  return asUtc - Math.floor(ms / 1000) * 1000
}

const pad = (n: number) => String(n).padStart(2, '0')

/** `instant` on the site's wall clock: `2026-11-04T09:00:00`. */
export function toLocal(instant: Date, timeZone: string): string {
  const w = wallClock(instant.getTime(), timeZone)
  return `${w.year}-${pad(w.month!)}-${pad(w.day!)}T${pad(w.hour!)}:${pad(w.minute!)}:${pad(w.second!)}`
}

/** The site's local day `instant` falls on: `2026-11-04`. */
export function localDay(instant: Date, timeZone: string): string {
  return toLocal(instant, timeZone).slice(0, 10)
}

/** A wall-clock time on the site's clock, as an instant. */
export function fromLocal(local: string, timeZone: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/.exec(local)
  if (m === null) throw new Error(`not a local time: ${local}`)
  const [y, mo, d, h, mi, s] = m.slice(1).map((v) => Number(v ?? 0))
  const guess = Date.UTC(y!, mo! - 1, d!, h!, mi!, s!)
  // The offset at the guess, then again at the answer, which differs only
  // across a daylight-saving change.
  const first = guess - offsetAt(guess, timeZone)
  return new Date(guess - offsetAt(first, timeZone))
}

/**
 * The busy slots, folded into intervals: consecutive busy slots that share a
 * booking are one interval. Slots with no booking id (an Outlook event, say)
 * are one interval while their title and organizer stay the same, so two
 * events back to back stay two.
 */
export function busyIntervals(
  slots: readonly SiteSlot[],
  timeZone: string,
  me: { userId: string; email: string },
): BusyInterval[] {
  const out: BusyInterval[] = []
  for (const slot of slots) {
    if (slot.status === 'free') continue
    const booking = slot.booking ?? null
    const id = booking?.id ?? null
    const title = booking?.title ?? null
    const organizer = booking?.organizer_email ?? null
    const start = fromLocal(slot.start, timeZone).toISOString()
    const end = fromLocal(slot.end, timeZone).toISOString()
    const last = out.at(-1)
    const same =
      last !== undefined &&
      last.end === start &&
      last.bookingId === id &&
      (id !== null || (last.title === title && last.organizer === organizer))
    if (same) {
      last.end = end
      continue
    }
    out.push({
      start,
      end,
      bookingId: id,
      title,
      organizer,
      mine: booking !== null && isMine(booking, me),
    })
  }
  return out
}

/** A booking is the signed-in person's by their user id or their address; an
 *  unknown id or address on either side matches nothing. */
function isMine(booking: SiteSlotBooking, me: { userId: string; email: string }): boolean {
  if (me.userId !== '' && booking.user_id === me.userId) return true
  const organizer = booking.organizer_email ?? ''
  return organizer !== '' && organizer.toLowerCase() === me.email.toLowerCase()
}
