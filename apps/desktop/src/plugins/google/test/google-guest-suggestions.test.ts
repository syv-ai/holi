import { describe, expect, it } from 'vitest'
import { GoogleApi } from '../main/api'
import { readGuestSuggestions } from '../main/guest-suggestions'

const CALENDAR_EVENTS = '/calendar/v3/calendars/'

function realResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function google(fetchImpl: typeof fetch = async () => realResponse({})) {
  return new GoogleApi({ accessToken: async () => 'guest-test-token', fetch: fetchImpl })
}

describe('readGuestSuggestions', () => {
  it('merges People, calendar, and all mail address headers, preferring known names', async () => {
    const fetchImpl: typeof fetch = async (input) => {
      const url = new URL(String(input))
      if (url.pathname === '/calendar/v3/users/me/calendarList') {
        return realResponse({ items: [{ id: 'team', accessRole: 'owner' }] })
      }
      if (url.pathname.includes(CALENDAR_EVENTS)) {
        expect(url.searchParams.get('orderBy')).toBe('updated')
        expect(url.searchParams.has('timeMin')).toBe(true)
        expect(url.searchParams.has('timeMax')).toBe(true)
        return realResponse({
          items: [
            {
              organizer: { email: 'Ada@Example.com', displayName: 'Calendar Ada' },
              attendees: [
                { email: 'JANE@example.com', displayName: 'Calendar Jane' },
                { email: 'room@example.com', resource: true },
              ],
            },
            {
              status: 'cancelled',
              organizer: { email: 'cancelled@example.com' },
              attendees: [{ email: 'cancelled-attendee@example.com' }],
            },
            {
              eventType: 'workingLocation',
              organizer: { email: 'location@example.com' },
            },
            { attendees: [{ email: 'not an address' }] },
          ],
        })
      }
      if (url.pathname.endsWith('/messages')) {
        return realResponse({ messages: [{ id: 'a1' }] })
      }
      if (url.pathname.endsWith('/messages/a1')) {
        return realResponse({
          payload: {
            headers: [
              { name: 'From', value: 'Ada Example <ada@example.com>' },
              { name: 'To', value: 'Jane Doe <jane@example.com>' },
              { name: 'Cc', value: 'Cc Person <cc@example.com>' },
              { name: 'Bcc', value: 'bcc@example.com' },
              { name: 'Reply-To', value: 'reply@example.com' },
            ],
          },
        })
      }
      throw new Error(`Unexpected Google request: ${url}`)
    }

    const result = await readGuestSuggestions(
      google(fetchImpl),
      async () => [{ email: 'KNOWN@example.com', name: 'Known Person' }],
      {},
      () => undefined,
    )

    expect(result).toEqual({
      people: [
        { email: 'ada@example.com', name: 'Calendar Ada' },
        { email: 'bcc@example.com', name: '' },
        { email: 'cc@example.com', name: 'Cc Person' },
        { email: 'jane@example.com', name: 'Calendar Jane' },
        { email: 'known@example.com', name: 'Known Person' },
        { email: 'reply@example.com', name: '' },
      ],
      limited: false,
      failed: false,
    })
  })

  it('requests metadata-only messages with the required minimal projections', async () => {
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = new URL(String(input))
      const headers = new Headers(init?.headers)
      expect(headers.get('authorization')).toBe('Bearer guest-test-token')
      expect(headers.get('accept')).toBe('application/json')
      if (url.pathname.endsWith('/calendarList')) {
        expect(url.searchParams.get('fields')).toBe(
          'items(id,primary,accessRole,selected,hidden,deleted),nextPageToken',
        )
        return realResponse({ items: [] })
      }
      if (url.pathname.endsWith('/messages')) {
        expect(url.searchParams.get('fields')).toBe('messages(id),nextPageToken')
        return realResponse({ messages: [{ id: 'a1' }] })
      }
      if (url.pathname.endsWith('/messages/a1')) {
        expect(url.searchParams.get('format')).toBe('metadata')
        expect(url.searchParams.getAll('metadataHeaders')).toEqual([
          'From',
          'To',
          'Cc',
          'Bcc',
          'Reply-To',
        ])
        expect(url.searchParams.get('fields')).toBe('payload(headers(name,value))')
        expect(url.searchParams.has('q')).toBe(false)
        return realResponse({ payload: { headers: [] } })
      }
      throw new Error(`Unexpected Google request: ${url}`)
    }

    await readGuestSuggestions(
      google(fetchImpl),
      async () => [],
      {},
      () => undefined,
    )
  })

  it('keeps People and mail suggestions when calendar discovery fails', async () => {
    const fetchImpl: typeof fetch = async (input) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/calendarList')) return realResponse({}, 503)
      if (url.pathname.endsWith('/messages')) return realResponse({ messages: [] })
      throw new Error(`Unexpected Google request: ${url}`)
    }

    const result = await readGuestSuggestions(
      google(fetchImpl),
      async () => [{ email: 'friend@example.com', name: 'Friend' }],
      {},
      () => undefined,
    )

    expect(result.people).toEqual([{ email: 'friend@example.com', name: 'Friend' }])
    expect(result.failed).toBe(true)
    expect(result.limited).toBe(false)
  })

  it('retains completed mail metadata when another fetch fails', async () => {
    const fetchImpl: typeof fetch = async (input) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/calendarList')) return realResponse({ items: [] })
      if (url.pathname.endsWith('/messages'))
        return realResponse({ messages: [{ id: 'a1' }, { id: 'a2' }] })
      if (url.pathname.endsWith('/messages/a1'))
        return realResponse({ payload: { headers: [{ name: 'To', value: 'kept@example.com' }] } })
      if (url.pathname.endsWith('/messages/a2')) return realResponse({}, 503)
      throw new Error('unexpected metadata request')
    }
    const result = await readGuestSuggestions(
      google(fetchImpl),
      async () => [],
      {},
      () => undefined,
    )
    expect(result.people).toContainEqual({ email: 'kept@example.com', name: '' })
    expect(result.failed).toBe(true)
  })

  it('treats a message disappearing between listing and metadata fetch as normal', async () => {
    const fetchImpl: typeof fetch = async (input) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/calendarList')) return realResponse({ items: [] })
      if (url.pathname.endsWith('/messages')) return realResponse({ messages: [{ id: 'b2' }] })
      if (url.pathname.endsWith('/messages/b2')) return realResponse({}, 404)
      throw new Error(`Unexpected Google request: ${url}`)
    }

    const result = await readGuestSuggestions(
      google(fetchImpl),
      async () => [],
      {},
      () => undefined,
    )

    expect(result).toEqual({ people: [], limited: false, failed: false })
  })

  it('marks truncated message listings limited without following their continuation', async () => {
    const fetchImpl: typeof fetch = async (input) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/calendarList')) return realResponse({ items: [] })
      if (url.pathname.endsWith('/messages'))
        return realResponse({ messages: [], nextPageToken: 'more' })
      throw new Error(`Unexpected Google request: ${url}`)
    }

    const result = await readGuestSuggestions(
      google(fetchImpl),
      async () => [],
      {},
      () => undefined,
    )

    expect(result.limited).toBe(true)
    expect(result.failed).toBe(false)
  })

  it('includes a hidden calendar only when explicitly enabled', async () => {
    const requested: string[] = []
    const fetchImpl: typeof fetch = async (input) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/calendarList'))
        return realResponse({
          items: [
            { id: 'hidden-on', hidden: true, accessRole: 'reader' },
            { id: 'hidden-off', hidden: true, accessRole: 'reader' },
          ],
        })
      if (url.pathname.includes(CALENDAR_EVENTS)) {
        requested.push(url.pathname)
        return realResponse({ items: [] })
      }
      if (url.pathname.endsWith('/messages')) return realResponse({ messages: [] })
      throw new Error(`Unexpected Google request: ${url}`)
    }

    await readGuestSuggestions(
      google(fetchImpl),
      async () => [],
      { 'hidden-on': true },
      () => undefined,
    )

    expect(requested).toEqual([`${CALENDAR_EVENTS}hidden-on/events`])
  })

  it('stops issuing requests when the account is revoked during an in-flight read', async () => {
    let release!: (response: Response) => void
    let started!: () => void
    const waiting = new Promise<Response>((resolve) => (release = resolve))
    const requestStarted = new Promise<void>((resolve) => (started = resolve))
    const requested: string[] = []
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input)
      requested.push(url)
      if (url.includes('/calendarList')) {
        started()
        return waiting
      }
      throw new Error(`Unexpected post-revocation request: ${url}`)
    }
    let current = true
    const result = readGuestSuggestions(
      google(fetchImpl),
      async () => [],
      {},
      () => {
        if (!current) throw new Error('no longer connected')
      },
    )
    await requestStarted
    current = false
    release(realResponse({ items: [] }))

    await expect(result).rejects.toThrow('no longer connected')
    expect(requested).toHaveLength(1)
  })
})
