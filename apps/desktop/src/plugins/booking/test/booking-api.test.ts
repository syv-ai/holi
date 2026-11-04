import { describe, expect, it } from 'vitest'
import { BookingApiError, createBookingApi } from '../main/api'
import { fakeFetch, json, SITE } from './helpers'

const session = {
  access_token: 'access',
  refresh_token: 'refresh',
  expires_in: 3600,
  user: { id: 'user-1', email: 'me@example.test' },
}

describe('booking site client', () => {
  it('asks for a PKCE login email that lands on the callback, and never signs anyone up', async () => {
    const f = fakeFetch(() => json({}))
    await createBookingApi(SITE, f.fetch).sendLoginEmail('me@example.test', 'challenge')
    const [req] = f.seen
    expect(req!.url).toBe(
      `${SITE.base}/auth/v1/otp?redirect_to=${encodeURIComponent(SITE.callback)}`,
    )
    expect(req!.headers.apikey).toBe('anon-key')
    expect(req!.body).toMatchObject({
      email: 'me@example.test',
      create_user: false,
      code_challenge: 'challenge',
      code_challenge_method: 's256',
    })
  })

  it('follows a login link one hop, to the code the callback would get', async () => {
    const f = fakeFetch(
      () => new Response(null, { status: 303, headers: { location: `${SITE.callback}?code=abc` } }),
    )
    const api = createBookingApi(SITE, f.fetch)
    const landed = await api.followLoginLink(
      `${SITE.base}/auth/v1/verify?token=pkce_x&type=magiclink&redirect_to=${SITE.callback}`,
    )
    expect(landed).toEqual({ code: 'abc' })
    expect(f.seen).toHaveLength(1)
  })

  it('takes a link that already landed without fetching it', async () => {
    const f = fakeFetch(() => json({}))
    const landed = await createBookingApi(SITE, f.fetch).followLoginLink(
      `${SITE.callback}?code=xyz`,
    )
    expect(landed).toEqual({ code: 'xyz' })
    expect(f.seen).toHaveLength(0)
  })

  it('refuses a link to any other host, or over http', async () => {
    const api = createBookingApi(SITE, fakeFetch(() => json({})).fetch)
    await expect(api.followLoginLink('https://evil.test/auth/v1/verify?token=x')).rejects.toThrow(
      /must point at booking\.example\.test/,
    )
    await expect(
      api.followLoginLink('http://booking.example.test/auth/v1/verify?token=x'),
    ).rejects.toThrow(/must point at/)
  })

  it('says why a used link failed', async () => {
    const f = fakeFetch(
      () =>
        new Response(null, {
          status: 303,
          headers: {
            location: `${SITE.callback}#error=access_denied&error_description=Email+link+is+invalid+or+has+expired`,
          },
        }),
    )
    await expect(
      createBookingApi(SITE, f.fetch).followLoginLink(`${SITE.base}/auth/v1/verify?token=t`),
    ).rejects.toThrow('Email link is invalid or has expired')
  })

  it('exchanges the code with the verifier for a session', async () => {
    const f = fakeFetch(() => json(session))
    const tokens = await createBookingApi(SITE, f.fetch).exchangeCode('abc', 'verifier')
    expect(f.seen[0]!.url).toBe(`${SITE.base}/auth/v1/token?grant_type=pkce`)
    expect(f.seen[0]!.body).toEqual({ auth_code: 'abc', code_verifier: 'verifier' })
    expect(tokens).toMatchObject({
      accessToken: 'access',
      userId: 'user-1',
      email: 'me@example.test',
    })
  })

  it('reads bookings overlapping a window, with the session as the bearer', async () => {
    const f = fakeFetch(() =>
      json([
        {
          id: 'b1',
          room_id: 'r1',
          title: 'Standup',
          description: null,
          start_time: '2026-11-05T09:00:00+00:00',
          end_time: '2026-11-05T09:30:00+00:00',
          status: 'confirmed',
          organizer_email: 'me@example.test',
          user_id: 'user-1',
        },
      ]),
    )
    const list = await createBookingApi(SITE, f.fetch).bookings('access', {
      from: new Date('2026-11-05T00:00:00Z'),
      to: new Date('2026-11-06T00:00:00Z'),
    })
    const url = new URL(f.seen[0]!.url)
    expect(url.pathname).toBe('/rest/v1/bookings')
    expect(url.searchParams.get('start_time')).toBe('lt.2026-11-06T00:00:00.000Z')
    expect(url.searchParams.get('end_time')).toBe('gt.2026-11-05T00:00:00.000Z')
    expect(url.searchParams.get('status')).toBe('neq.cancelled')
    expect(f.seen[0]!.headers.Authorization).toBe('Bearer access')
    expect(list[0]).toMatchObject({ id: 'b1', roomId: 'r1', title: 'Standup', userId: 'user-1' })
  })

  it('creates a booking in the booker’s name', async () => {
    const f = fakeFetch((req) =>
      json(
        [
          {
            ...(req.body as object),
            id: 'b2',
            status: 'confirmed',
          },
        ],
        201,
      ),
    )
    const made = await createBookingApi(SITE, f.fetch).createBooking(
      'access',
      { userId: 'user-1', email: 'me@example.test' },
      {
        roomId: 'r1',
        title: 'Client call',
        start: new Date('2026-11-05T10:00:00Z'),
        end: new Date('2026-11-05T11:00:00Z'),
      },
    )
    expect(f.seen[0]!.method).toBe('POST')
    expect(f.seen[0]!.headers.Prefer).toBe('return=representation')
    expect(f.seen[0]!.body).toEqual({
      room_id: 'r1',
      title: 'Client call',
      description: null,
      start_time: '2026-11-05T10:00:00.000Z',
      end_time: '2026-11-05T11:00:00.000Z',
      user_id: 'user-1',
      organizer_email: 'me@example.test',
    })
    expect(made).toMatchObject({ id: 'b2', roomId: 'r1', status: 'confirmed' })
  })

  it('names an overlapping booking a conflict, and an expired session an auth failure', async () => {
    const conflict = createBookingApi(
      SITE,
      fakeFetch(() => json({ code: '23P01', message: 'conflicting key value' }, 409)).fetch,
    )
    await expect(conflict.rooms()).rejects.toMatchObject({ kind: 'conflict' })
    const expired = createBookingApi(
      SITE,
      fakeFetch(() => json({ code: 'PGRST301', message: 'JWT expired' }, 401)).fetch,
    )
    await expect(expired.rooms()).rejects.toMatchObject({ kind: 'auth', message: 'JWT expired' })
  })

  it('names a site that does not answer a network failure', async () => {
    const api = createBookingApi(SITE, (async () => {
      throw new TypeError('fetch failed')
    }) as typeof fetch)
    const err = await api.rooms().catch((e: unknown) => e)
    expect(err).toBeInstanceOf(BookingApiError)
    expect(err).toMatchObject({ kind: 'network' })
  })
})
