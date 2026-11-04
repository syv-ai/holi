/**
 * Room booking's capabilities (docs/features/booking.md), one list for every
 * door: the Booking app's bridge (`holi.booking.*`), the agent's
 * `holi booking <verb>`, and Holi's own UI.
 *
 * **At the app door every entry needs the `booking` grant.** The session is
 * one person's sign-in, and a booking is made in their name, so an app must
 * declare `dangerously-allow: [booking]` and the person approve it, as for
 * mail and the calendar.
 *
 * **Signing in reads Gmail through the Google plugin**, at its UI door
 * (`call`), when that plugin is on and an account is connected; otherwise
 * the person pastes the link from the email (`booking.finish`).
 *
 * No `electron` import: this loads under plain Node in the tests.
 */
import {
  cap,
  CapabilityError,
  flagParam,
  noParams,
  optionalStringParam,
  paramsObject,
  stringParam,
  type CapabilityTable,
} from '../../../main/plugin-api'
import { BookingApiError, type Booking, type BookingApi, type Room } from './api'
import type { BookingAuth } from './auth'
import { waitForLoginSecret, type MailLookup } from './login-mail'
import type { BookingSite } from './site'

export const BOOKING_NAMESPACES = ['booking'] as const

/** The affordance an app declares to reach any of this. */
const GRANT = 'booking'
/** The longest one booking may run. */
const MAX_BOOKING_MS = 12 * 60 * 60_000
/** The widest window `bookings` reads at once. */
const MAX_WINDOW_MS = 31 * 24 * 60 * 60_000
const DAY_MS = 24 * 60 * 60_000
/** A booking may start this far in the past: "now" typed a minute ago. */
const PAST_SLACK_MS = 15 * 60_000

export interface BookingCapabilityDeps {
  site: BookingSite
  api: BookingApi
  auth: BookingAuth
  /** Gmail for the vault `remote`, through the Google plugin. */
  mailFor(remote: string): MailLookup
  /** How long `login` watches Gmail for the email. */
  loginWait?: { timeoutMs: number; intervalMs: number; sleep?: (ms: number) => Promise<void> }
  now?: () => number
}

/** A booking, with its room's name and whether it is the caller's. */
export interface BookingView extends Booking {
  roomName: string
  mine: boolean
}

export function bookingCapabilities(deps: BookingCapabilityDeps) {
  const now = deps.now ?? Date.now
  const host = new URL(deps.site.base).host
  const wait = deps.loginWait ?? { timeoutMs: 120_000, intervalMs: 4_000 }

  const status = async () => {
    const who = await deps.auth.current()
    const pending = deps.auth.pending()
    return {
      signedIn: who !== null,
      email: who?.email ?? null,
      pending: pending === null ? null : { email: pending.email },
      site: host,
    }
  }

  async function view(): Promise<{ token: string; userId: string; email: string; rooms: Room[] }> {
    const [session, rooms] = await Promise.all([deps.auth.accessToken(), deps.api.rooms()])
    return { ...session, rooms }
  }

  const label =
    (rooms: Room[], userId: string, email: string) =>
    (b: Booking): BookingView => ({
      ...b,
      roomName: rooms.find((r) => r.id === b.roomId)?.name ?? b.roomId,
      mine: b.userId === userId || (b.organizer ?? '').toLowerCase() === email.toLowerCase(),
    })

  return {
    'booking.status': cap({
      doors: ['ui', 'cli', 'app'],
      appGrant: GRANT,
      cli: { args: [], summary: 'whether you are signed in to the booking site' },
      params: noParams,
      run: async () => status(),
    }),

    /**
     * Ask the site for a login email, then watch Gmail for it and finish the
     * sign-in. Long-lived (up to two minutes). When Gmail cannot be read, or
     * the mail is slow, it answers `signedIn: false` with the email sent, and
     * `booking.finish` takes the link the person pastes.
     */
    'booking.login': cap({
      doors: ['ui', 'cli', 'app'],
      appGrant: GRANT,
      cli: {
        args: ['email'],
        flags: ['no-wait'],
        summary: 'email a login link and sign in with it from Gmail',
      },
      params: (raw) => {
        const p = paramsObject(raw)
        const email = stringParam(p, 'email').trim()
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          throw new CapabilityError('BAD_REQUEST', 'that is not an email address')
        }
        return { email, ...(flagParam(p, 'no-wait') ? { noWait: true as const } : {}) }
      },
      run: async (ctx, params) => {
        const { email } = params
        const watch = !('noWait' in params)
        const sent = await site(() => deps.auth.start(email))
        if (!watch) return { ...(await status()), sent: true, message: PASTE }
        let secret
        try {
          secret = await waitForLoginSecret(deps.mailFor(ctx.remote), host, sent.sentAt, wait)
        } catch {
          return {
            ...(await status()),
            sent: true,
            message: `Gmail is not connected here. ${PASTE}`,
          }
        }
        if (secret === null) {
          return {
            ...(await status()),
            sent: true,
            message: `The email has not arrived yet. ${PASTE}`,
          }
        }
        await site(() => deps.auth.finish('link' in secret ? secret.link : secret.code))
        return { ...(await status()), sent: true, message: null }
      },
    }),

    /** Finish a sign-in with the link (or code) from the login email. */
    'booking.finish': cap({
      doors: ['ui', 'cli', 'app'],
      appGrant: GRANT,
      cli: { args: ['link'], summary: 'sign in with the link or code from the login email' },
      params: (raw) => ({ link: stringParam(paramsObject(raw), 'link') }),
      run: async (_ctx, { link }) => {
        await site(() => deps.auth.finish(link))
        return status()
      },
    }),

    'booking.logout': cap({
      doors: ['ui', 'cli', 'app'],
      appGrant: GRANT,
      cli: { args: [], summary: 'sign out of the booking site on this machine' },
      params: noParams,
      run: async () => {
        await deps.auth.signOut()
        return status()
      },
    }),

    /** The bookable rooms. Needs no sign-in. */
    'booking.rooms': cap({
      doors: ['ui', 'cli', 'app'],
      appGrant: GRANT,
      cli: { args: [], summary: 'the meeting rooms' },
      params: noParams,
      run: async () => site(() => deps.api.rooms()),
      text: (rooms: Room[]) => rooms.map((r) => `${r.name}\t${r.email}\t${r.id}`).join('\n'),
    }),

    /** Every booking overlapping a window (today, by default). */
    'booking.bookings': cap({
      doors: ['ui', 'cli', 'app'],
      appGrant: GRANT,
      cli: { args: ['from?', 'to?'], summary: 'bookings between two ISO instants (today)' },
      params: (raw) => {
        const p = paramsObject(raw)
        const from = optionalInstant(p, 'from') ?? startOfDay(now())
        const to = optionalInstant(p, 'to') ?? new Date(from.getTime() + DAY_MS)
        if (to <= from) throw new CapabilityError('BAD_REQUEST', '`to` must be after `from`')
        if (to.getTime() - from.getTime() > MAX_WINDOW_MS) {
          throw new CapabilityError('BAD_REQUEST', 'ask for at most 31 days at once')
        }
        return { from, to }
      },
      run: async (_ctx, window) =>
        site(async () => {
          const v = await view()
          const list = await deps.api.bookings(v.token, window)
          return list.map(label(v.rooms, v.userId, v.email))
        }),
      text: (list: BookingView[]) =>
        list.length === 0
          ? 'no bookings'
          : list
              .map(
                (b) =>
                  `${b.start} – ${b.end}\t${b.roomName}\t${b.title}${b.mine ? '\t(yours)' : ''}`,
              )
              .join('\n'),
    }),

    /**
     * Book a room. `room` is its id, its mailbox, its name ("Garage 2") or its
     * number ("2"). Refused when a booking Holi can see already overlaps it;
     * the site has the last word.
     */
    'booking.book': cap({
      doors: ['ui', 'cli', 'app'],
      appGrant: GRANT,
      cli: {
        args: ['room', 'start', 'end', 'title', 'description?'],
        summary: 'book a room from start to end (ISO instants)',
      },
      params: (raw) => {
        const p = paramsObject(raw)
        const start = instant(p, 'start')
        const end = instant(p, 'end')
        const title = stringParam(p, 'title').trim()
        const description = optionalStringParam(p, 'description')?.trim()
        if (end <= start)
          throw new CapabilityError('BAD_REQUEST', 'the booking must end after it starts')
        if (end.getTime() - start.getTime() > MAX_BOOKING_MS) {
          throw new CapabilityError('BAD_REQUEST', 'a booking can run at most 12 hours')
        }
        if (title === '' || title.length > 200) {
          throw new CapabilityError(
            'BAD_REQUEST',
            'a booking needs a title of at most 200 characters',
          )
        }
        return {
          room: stringParam(p, 'room'),
          start,
          end,
          title,
          ...(description ? { description: description.slice(0, 2000) } : {}),
        }
      },
      run: async (_ctx, b) => {
        if (b.start.getTime() < now() - PAST_SLACK_MS) {
          throw new CapabilityError('BAD_REQUEST', 'that time has passed')
        }
        return site(async () => {
          const v = await view()
          const room = resolveRoom(v.rooms, b.room)
          const clash = (await deps.api.bookings(v.token, { from: b.start, to: b.end })).find(
            (x) => x.roomId === room.id,
          )
          if (clash !== undefined) {
            throw new CapabilityError(
              'BAD_REQUEST',
              `${room.name} is already booked from ${clash.start} to ${clash.end}`,
            )
          }
          const made = await deps.api.createBooking(
            v.token,
            { userId: v.userId, email: v.email },
            {
              roomId: room.id,
              title: b.title,
              description: b.description,
              start: b.start,
              end: b.end,
            },
          )
          return label(v.rooms, v.userId, v.email)(made)
        })
      },
      text: (b: BookingView) => `booked ${b.roomName}, ${b.start} – ${b.end}: ${b.title}`,
    }),
  } satisfies CapabilityTable
}

/** The table's type, for the renderer's `capClient`. */
export type BookingCapabilities = ReturnType<typeof bookingCapabilities>

const PASTE = 'Paste the link from the email with booking.finish (holi booking finish <link>).'

/**
 * A room by id, mailbox, name or number. Names compare without spaces,
 * punctuation or case, so "garage 4" finds "Garage 4 – (MuteBox)".
 */
export function resolveRoom(rooms: readonly Room[], query: string): Room {
  const q = query.trim()
  const byKey = rooms.find((r) => r.id === q || r.email.toLowerCase() === q.toLowerCase())
  if (byKey !== undefined) return byKey
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '')
  const wanted = /^\d+$/.test(q) ? `garage${q}` : norm(q)
  const exact = rooms.filter((r) => norm(r.name) === wanted)
  if (exact.length === 1) return exact[0]!
  // A prefix, whose number is whole: "garage1" is not "garage10".
  const hits = rooms.filter((r) => {
    const name = norm(r.name)
    const cutsNumber = /\d$/.test(wanted) && /\d/.test(name[wanted.length] ?? '')
    return name.startsWith(wanted) && !cutsNumber
  })
  if (hits.length === 1) return hits[0]!
  const names = rooms.map((r) => r.name).join(', ')
  throw new CapabilityError(
    hits.length > 1 ? 'BAD_REQUEST' : 'NOT_FOUND',
    `${hits.length > 1 ? 'more than one room matches' : 'no room matches'} "${q}"; the rooms are ${names}`,
  )
}

/** A booking-site failure as a refusal the caller can act on. */
async function site<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (err) {
    if (err instanceof CapabilityError) throw err
    if (!(err instanceof BookingApiError)) throw err
    if (err.kind === 'auth') throw new CapabilityError('UNAUTHORIZED', err.message)
    if (err.kind === 'conflict') {
      throw new CapabilityError('BAD_REQUEST', `that room is already booked then (${err.message})`)
    }
    if (err.kind === 'rejected') throw new CapabilityError('BAD_REQUEST', err.message)
    throw new CapabilityError(err.status === 429 ? 'RATE_LIMITED' : 'UNAVAILABLE', err.message)
  }
}

function instant(p: Record<string, unknown>, key: string): Date {
  const d = optionalInstant(p, key)
  if (d === undefined) throw new CapabilityError('BAD_REQUEST', `\`${key}\` is required`)
  return d
}

function optionalInstant(p: Record<string, unknown>, key: string): Date | undefined {
  const raw = optionalStringParam(p, key)
  if (raw === undefined) return undefined
  // An instant names its offset; a bare local time would mean main's zone.
  if (!/(Z|[+-]\d\d:?\d\d)$/i.test(raw.trim())) {
    throw new CapabilityError(
      'BAD_REQUEST',
      `\`${key}\` must be an ISO instant with an offset, like 2026-11-05T10:00:00+01:00`,
    )
  }
  const d = new Date(raw)
  if (Number.isNaN(d.getTime()))
    throw new CapabilityError('BAD_REQUEST', `\`${key}\` is not a date`)
  return d
}

function startOfDay(ms: number): Date {
  const d = new Date(ms)
  d.setHours(0, 0, 0, 0)
  return d
}
