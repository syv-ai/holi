/**
 * The booking site's HTTP surface, and nothing else: Supabase's auth endpoints
 * (`/auth/v1`) and the data API (`/rest/v1`, PostgREST). No state, no
 * storage, no Electron; `fetch` is injected so the tests never reach the site.
 *
 * Every failure is a `BookingApiError` with a kind the capabilities map to a
 * refusal: `auth` is a sign-in to make again, `conflict` a slot someone else
 * holds, `rejected` a request the site refused, `network` the site not
 * answering.
 */
import type { BookingSite } from './site'

export type BookingErrorKind = 'auth' | 'conflict' | 'rejected' | 'network'

export class BookingApiError extends Error {
  constructor(
    readonly kind: BookingErrorKind,
    message: string,
    readonly status?: number,
  ) {
    super(message)
    this.name = 'BookingApiError'
  }
}

/** What the auth server hands back for a sign-in or a refresh. */
export interface AuthTokens {
  accessToken: string
  refreshToken: string
  /** Epoch ms. */
  expiresAt: number
  userId: string
  email: string
}

export interface Room {
  id: string
  name: string
  /** The room's own mailbox, such as `Garage4@birdsatfive.dk`. Stable where
   *  the display name is not, so the app places rooms by it. */
  email: string
  capacity: number | null
  amenities: string[]
  imageUrl: string | null
}

export interface Booking {
  id: string
  roomId: string
  title: string
  description: string | null
  /** ISO instants, as the site stores them. */
  start: string
  end: string
  status: string
  organizer: string | null
  userId: string | null
}

export interface NewBooking {
  roomId: string
  title: string
  description?: string
  start: Date
  end: Date
}

/** Who is booking: the signed-in person, from their session. */
export interface Booker {
  userId: string
  email: string
}

type Fetch = typeof fetch

export interface BookingApi {
  /** Email a login link. `codeChallenge` makes it a PKCE link, so only the
   *  holder of the matching verifier (Holi) can turn it into a session. */
  sendLoginEmail(email: string, codeChallenge: string): Promise<void>
  /** Follow the emailed link to the auth server, without following it on to
   *  the site, and return what the site's callback would have received. */
  followLoginLink(link: string): Promise<{ code: string } | { tokens: AuthTokens }>
  exchangeCode(code: string, verifier: string): Promise<AuthTokens>
  /** A typed one-time code from the email, for a template that sends one. */
  verifyCode(email: string, code: string): Promise<AuthTokens>
  refresh(refreshToken: string): Promise<AuthTokens>
  signOut(accessToken: string): Promise<void>
  rooms(): Promise<Room[]>
  bookings(accessToken: string, window: { from: Date; to: Date }): Promise<Booking[]>
  createBooking(accessToken: string, booker: Booker, booking: NewBooking): Promise<Booking>
}

const ROOM_COLUMNS = 'id,display_name,email_address,capacity,amenities,image_url'
const BOOKING_COLUMNS =
  'id,room_id,title,description,start_time,end_time,status,organizer_email,user_id'

export function createBookingApi(site: BookingSite, fetchImpl: Fetch = fetch): BookingApi {
  const host = new URL(site.base).host

  async function request(
    path: string,
    init: { method?: string; body?: unknown; token?: string; headers?: Record<string, string> },
  ): Promise<Response> {
    let res: Response
    try {
      res = await fetchImpl(`${site.base}${path}`, {
        method: init.method ?? 'GET',
        headers: {
          apikey: site.anonKey,
          Authorization: `Bearer ${init.token ?? site.anonKey}`,
          ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...init.headers,
        },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
        redirect: 'manual',
      })
    } catch (err) {
      throw new BookingApiError(
        'network',
        `the booking site did not answer: ${(err as Error).message}`,
      )
    }
    if (res.ok) return res
    throw await failure(res)
  }

  async function json(path: string, init: Parameters<typeof request>[1]): Promise<unknown> {
    const res = await request(path, init)
    const text = await res.text()
    return text === '' ? null : (JSON.parse(text) as unknown)
  }

  async function tokens(path: string, body: unknown): Promise<AuthTokens> {
    return readTokens(await json(path, { method: 'POST', body }))
  }

  return {
    async sendLoginEmail(email, codeChallenge) {
      const redirect = encodeURIComponent(site.callback)
      await request(`/auth/v1/otp?redirect_to=${redirect}`, {
        method: 'POST',
        // `create_user: false`: Holi signs people in, it never signs them up.
        body: {
          email,
          create_user: false,
          data: {},
          code_challenge: codeChallenge,
          code_challenge_method: 's256',
        },
      })
    },

    async followLoginLink(link) {
      const url = loginUrl(link, host)
      // A link that already landed on the callback carries its code.
      const direct = fromCallback(url.toString())
      if (direct !== null) return direct
      let res: Response
      try {
        res = await fetchImpl(url.toString(), {
          headers: { apikey: site.anonKey },
          redirect: 'manual',
        })
      } catch (err) {
        throw new BookingApiError(
          'network',
          `the booking site did not answer: ${(err as Error).message}`,
        )
      }
      const location = res.headers.get('location')
      if (res.status < 300 || res.status >= 400 || location === null) {
        throw new BookingApiError(
          'auth',
          'that login link did not sign in; it may be used or expired',
        )
      }
      const landed = fromCallback(new URL(location, site.base).toString())
      if (landed === null) {
        // GoTrue sends an expired or used link to the callback with an error.
        const reason = new URL(location, site.base)
        const why =
          reason.searchParams.get('error_description') ??
          new URLSearchParams(reason.hash.slice(1)).get('error_description')
        throw new BookingApiError('auth', why ?? 'that login link did not sign in')
      }
      return landed
    },

    exchangeCode: (code, verifier) =>
      tokens('/auth/v1/token?grant_type=pkce', { auth_code: code, code_verifier: verifier }),

    verifyCode: (email, code) => tokens('/auth/v1/verify', { type: 'email', email, token: code }),

    refresh: (refreshToken) =>
      tokens('/auth/v1/token?grant_type=refresh_token', { refresh_token: refreshToken }),

    async signOut(accessToken) {
      await request('/auth/v1/logout?scope=local', { method: 'POST', token: accessToken })
    },

    async rooms() {
      const rows = await json(
        `/rest/v1/rooms?select=${ROOM_COLUMNS}&is_active=eq.true&order=display_name`,
        {},
      )
      return asArray(rows).map(readRoom)
    },

    async bookings(accessToken, { from, to }) {
      const q = new URLSearchParams({
        select: BOOKING_COLUMNS,
        start_time: `lt.${to.toISOString()}`,
        end_time: `gt.${from.toISOString()}`,
        status: 'neq.cancelled',
        order: 'start_time',
      })
      return asArray(await json(`/rest/v1/bookings?${q}`, { token: accessToken })).map(readBooking)
    },

    async createBooking(accessToken, booker, b) {
      const rows = await json('/rest/v1/bookings', {
        method: 'POST',
        token: accessToken,
        headers: { Prefer: 'return=representation' },
        body: {
          room_id: b.roomId,
          title: b.title,
          description: b.description ?? null,
          start_time: b.start.toISOString(),
          end_time: b.end.toISOString(),
          user_id: booker.userId,
          organizer_email: booker.email,
        },
      })
      const [row] = asArray(rows)
      if (row === undefined)
        throw new BookingApiError('rejected', 'the site did not return the booking')
      return readBooking(row)
    },
  }
}

/**
 * The emailed link, only if it points at the booking site. A link from a mail
 * is untrusted input: Holi follows exactly one kind, to exactly one host.
 */
function loginUrl(link: string, host: string): URL {
  let url: URL
  try {
    url = new URL(link.trim())
  } catch {
    throw new BookingApiError('rejected', 'that is not a link')
  }
  if (url.protocol !== 'https:' || url.host !== host) {
    throw new BookingApiError('rejected', `a login link must point at ${host}`)
  }
  return url
}

/** What the site's callback would have read: a PKCE `code`, or, for an
 *  implicit-flow link, the tokens in the fragment. Null when it carries neither. */
function fromCallback(location: string): { code: string } | { tokens: AuthTokens } | null {
  const url = new URL(location)
  const code = url.searchParams.get('code')
  if (code !== null && code !== '') return { code }
  const hash = new URLSearchParams(url.hash.slice(1))
  const access = hash.get('access_token')
  const refresh = hash.get('refresh_token')
  if (access === null || refresh === null) return null
  const claims = jwtClaims(access)
  return {
    tokens: {
      accessToken: access,
      refreshToken: refresh,
      expiresAt: Number(hash.get('expires_at') ?? claims.exp ?? 0) * 1000,
      userId: String(claims.sub ?? ''),
      email: String(claims.email ?? ''),
    },
  }
}

function jwtClaims(token: string): Record<string, unknown> {
  try {
    const payload = token.split('.')[1] ?? ''
    return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Record<string, unknown>
  } catch {
    return {}
  }
}

async function failure(res: Response): Promise<BookingApiError> {
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null
  const message = String(
    body?.msg ?? body?.message ?? body?.error_description ?? body?.error ?? `HTTP ${res.status}`,
  )
  const code = typeof body?.code === 'string' ? body.code : ''
  // 23P01 is an exclusion constraint (an overlapping booking), 23505 a unique one.
  if (res.status === 409 || code === '23P01' || code === '23505') {
    return new BookingApiError('conflict', message, res.status)
  }
  if (res.status === 401 || code === 'PGRST301' || code === 'PGRST303') {
    return new BookingApiError('auth', message, res.status)
  }
  if (res.status === 429)
    return new BookingApiError('network', 'the booking site asks to wait a moment', 429)
  return new BookingApiError(res.status >= 500 ? 'network' : 'rejected', message, res.status)
}

function asArray(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? (value as Record<string, unknown>[]) : []
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const strOrNull = (v: unknown): string | null => (typeof v === 'string' ? v : null)

function readRoom(row: Record<string, unknown>): Room {
  return {
    id: str(row.id),
    name: str(row.display_name),
    email: str(row.email_address),
    capacity: typeof row.capacity === 'number' ? row.capacity : null,
    amenities: Array.isArray(row.amenities)
      ? row.amenities.filter((a) => typeof a === 'string')
      : [],
    imageUrl: strOrNull(row.image_url),
  }
}

function readBooking(row: Record<string, unknown>): Booking {
  return {
    id: str(row.id),
    roomId: str(row.room_id),
    title: str(row.title),
    description: strOrNull(row.description),
    start: str(row.start_time),
    end: str(row.end_time),
    status: str(row.status),
    organizer: strOrNull(row.organizer_email),
    userId: strOrNull(row.user_id),
  }
}

function readTokens(value: unknown): AuthTokens {
  const v = (value ?? {}) as Record<string, unknown>
  const user = (v.user ?? {}) as Record<string, unknown>
  if (typeof v.access_token !== 'string' || typeof v.refresh_token !== 'string') {
    throw new BookingApiError('auth', 'the booking site did not return a session')
  }
  const expiresAt =
    typeof v.expires_at === 'number'
      ? v.expires_at * 1000
      : Date.now() + (typeof v.expires_in === 'number' ? v.expires_in : 3600) * 1000
  return {
    accessToken: v.access_token,
    refreshToken: v.refresh_token,
    expiresAt,
    userId: str(user.id),
    email: str(user.email),
  }
}
