import { describe, expect, it, vi } from 'vitest'
import {
  createCapabilityRegistry,
  type CapabilityContext,
} from '../../../main/capabilities/registry'
import type { Booking, BookingApi } from '../main/api'
import type { BookingAuth } from '../main/auth'
import { BOOKING_NAMESPACES, bookingCapabilities, resolveRoom } from '../main/capabilities'
import type { MailLookup } from '../main/login-mail'
import { ROOMS, SITE } from './helpers'

const NOW = Date.parse('2026-11-05T08:00:00Z')
const ctx = { remote: 'o/r', root: '/v', bundle: null } as unknown as CapabilityContext
const appCtx = { ...ctx, bundle: 'Booking.local.app' } as CapabilityContext

function booking(over: Partial<Booking>): Booking {
  return {
    id: 'b',
    roomId: 'room-2',
    title: 'Taken',
    description: null,
    start: '2026-11-05T10:00:00Z',
    end: '2026-11-05T11:00:00Z',
    status: 'confirmed',
    organizer: 'someone@example.test',
    userId: 'user-2',
    ...over,
  }
}

function setup(opts: { bookings?: Booking[]; mail?: MailLookup; signedIn?: boolean } = {}) {
  const createBooking = vi.fn<BookingApi['createBooking']>(async (_t, booker, b) =>
    booking({
      id: 'new',
      roomId: b.roomId,
      title: b.title,
      start: b.start.toISOString(),
      end: b.end.toISOString(),
      userId: booker.userId,
      organizer: booker.email,
    }),
  )
  const api = {
    rooms: async () => ROOMS,
    bookings: async () => opts.bookings ?? [],
    createBooking,
  } as unknown as BookingApi
  const finish = vi.fn(async (_input: string) => ({ email: 'me@example.test' }))
  let signedIn = opts.signedIn ?? true
  const auth: BookingAuth = {
    current: async () => (signedIn ? { email: 'me@example.test', userId: 'user-1' } : null),
    pending: () => null,
    start: async (email) => ({ email, sentAt: NOW }),
    finish: async (input) => {
      signedIn = true
      return finish(input)
    },
    accessToken: async () => ({ token: 't', userId: 'user-1', email: 'me@example.test' }),
    signOut: async () => {},
  }
  const registry = createCapabilityRegistry()
  registry.register(
    BOOKING_NAMESPACES,
    bookingCapabilities({
      site: SITE,
      api,
      auth,
      mailFor: () => opts.mail ?? { search: async () => [], messages: async () => [] },
      loginWait: { timeoutMs: 0, intervalMs: 1, sleep: async () => {} },
      now: () => NOW,
    }),
  )
  const run = (name: string, params: unknown) => registry.run(name, 'cli', ctx, params)
  return { registry, run, createBooking, finish }
}

describe('booking capabilities', () => {
  it('opens every entry to the app door only behind the booking grant', async () => {
    const { registry } = setup()
    await expect(registry.run('booking.rooms', 'app', appCtx, {})).rejects.toThrow('no such method')
    const admit = vi.fn(async () => {})
    await registry.run('booking.rooms', 'app', appCtx, {}, admit)
    expect(admit).toHaveBeenCalledWith(appCtx, 'booking')
  })

  it('books a free slot in the caller’s name and labels it theirs', async () => {
    const { run, createBooking } = setup({ bookings: [booking({ roomId: 'room-1' })] })
    const result = await run('booking.book', {
      room: 'garage 2',
      start: '2026-11-05T10:00:00Z',
      end: '2026-11-05T11:00:00+00:00',
      title: '  Client call ',
    })
    expect(createBooking).toHaveBeenCalledWith(
      't',
      { userId: 'user-1', email: 'me@example.test' },
      expect.objectContaining({ roomId: 'room-2', title: 'Client call' }),
    )
    expect(result.value).toMatchObject({ roomName: 'Garage2', mine: true })
    expect(result.text).toBe(
      'booked Garage2, 2026-11-05T10:00:00.000Z – 2026-11-05T11:00:00.000Z: Client call',
    )
  })

  it('refuses a slot it can see is taken', async () => {
    const { run, createBooking } = setup({ bookings: [booking({})] })
    await expect(
      run('booking.book', {
        room: '2',
        start: '2026-11-05T10:30:00Z',
        end: '2026-11-05T11:30:00Z',
        title: 'x',
      }),
    ).rejects.toThrow(/Garage2 is already booked/)
    expect(createBooking).not.toHaveBeenCalled()
  })

  it('wants instants with an offset, in order, in the future', async () => {
    const { run } = setup()
    const book = (start: string, end: string) =>
      run('booking.book', { room: '1', start, end, title: 'x' })
    await expect(book('2026-11-05T10:00', '2026-11-05T11:00')).rejects.toThrow(/with an offset/)
    await expect(book('2026-11-05T11:00Z', '2026-11-05T10:00Z')).rejects.toThrow(/end after/)
    await expect(book('2026-11-05T06:00Z', '2026-11-05T07:00Z')).rejects.toThrow(/has passed/)
    await expect(book('2026-11-05T10:00Z', '2026-11-06T10:00Z')).rejects.toThrow(/12 hours/)
  })

  it('signs in from Gmail when the email arrives', async () => {
    const link = `${SITE.base}/auth/v1/verify?token=pkce_x`
    const mail: MailLookup = {
      search: async () => [{ id: 't', date: new Date(NOW).toISOString() }],
      messages: async () => [{ date: new Date(NOW).toISOString(), body: link, html: null }],
    }
    const { run, finish } = setup({ mail, signedIn: false })
    const result = await run('booking.login', { email: 'me@example.test' })
    expect(finish).toHaveBeenCalledWith(link)
    expect(result.value).toMatchObject({ signedIn: true, email: 'me@example.test', message: null })
  })

  it('asks for the pasted link when Gmail cannot be read', async () => {
    const mail: MailLookup = {
      search: async () => Promise.reject(new Error('no such method: google.search')),
      messages: async () => [],
    }
    const { run, finish } = setup({ mail, signedIn: false })
    const result = await run('booking.login', { email: 'me@example.test' })
    expect(finish).not.toHaveBeenCalled()
    expect(result.value).toMatchObject({ signedIn: false, sent: true })
    expect((result.value as { message: string }).message).toMatch(/Gmail is not connected/)
  })

  it('refuses an address that is not one', async () => {
    const { run } = setup()
    await expect(run('booking.login', { email: 'me' })).rejects.toThrow(/not an email/)
  })
})

describe('naming a room', () => {
  it('finds a room by number, name, mailbox or id', () => {
    expect(resolveRoom(ROOMS, '4').name).toBe('Garage 4 – (MuteBox)')
    expect(resolveRoom(ROOMS, 'garage 6').name).toBe('Garage 6 – (MuteBox Meet)')
    expect(resolveRoom(ROOMS, 'Garage 5 (MuteBox)').id).toBe('room-5')
    expect(resolveRoom(ROOMS, 'garage1@EXAMPLE.test').id).toBe('room-1')
    expect(resolveRoom(ROOMS, 'room-3').id).toBe('room-3')
  })

  it('does not take Garage 1 for Garage 10, and names the rooms when nothing matches', () => {
    const more = [...ROOMS, { ...ROOMS[0]!, id: 'room-10', name: 'Garage10', email: 'g10@x' }]
    expect(resolveRoom(more, '1').id).toBe('room-1')
    expect(() => resolveRoom(ROOMS, 'kitchen')).toThrow(
      /no room matches "kitchen"; the rooms are Garage1/,
    )
    expect(() => resolveRoom(ROOMS, 'garage')).toThrow(/more than one room matches/)
  })
})
