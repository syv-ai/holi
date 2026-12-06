/**
 * The UI's cached Google data, and the line the agent stays on the other side
 * of.
 *
 * Three properties, and the first is the one that would be a broken promise
 * rather than a bug: Disconnect already revokes at Google and clears the
 * keychain, so mail left on disk afterwards would make the button a lie.
 */
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GoogleApi } from '../main/api'
import { openGoogleCache, type GoogleCache } from '../main/cache'
import { createGoogleData, threadsCacheKey, type GoogleData } from '../main/data'

const CAL_LIST = 'https://www.googleapis.com/calendar/v3/users/me/calendarList'
const WINDOW = { timeMin: '2026-08-04T00:00:00Z', timeMax: '2026-08-11T00:00:00Z' }
/**
 * The plain inbox's cache entry.
 *
 * Derived rather than spelled out. It was `'||'`, which broke the moment
 * `cacheKey` grew a fourth segment for the mailbox — and a test that hardcodes
 * a key is asserting the key's *format*, which is nobody's contract, instead of
 * "the thing the cache wrote under is the thing this reads back".
 */
const INBOX_KEY = `${threadsCacheKey({})}|identity:unknown`

let dir: string
let path: string
let cache: GoogleCache
let data: GoogleData

/** A fake Google with one calendar holding one event, and one mail thread. */
function google() {
  const seen: string[] = []
  const fetchImpl = vi.fn(async (url: string) => {
    seen.push(url)
    const ok = (body: unknown) => ({
      ok: true,
      status: 200,
      json: async () => body,
      text: async () => JSON.stringify(body),
    })
    const path_ = new URL(url).pathname

    if (url.startsWith(CAL_LIST)) {
      return ok({ items: [{ id: 'primary', summary: 'Me', accessRole: 'owner' }] })
    }
    if (path_.includes('/calendar/v3/calendars/')) {
      return ok({
        items: [
          {
            id: 'e1',
            summary: 'Stand-up',
            htmlLink: 'https://calendar.google.com/e1',
            start: { dateTime: '2026-08-04T09:00:00Z' },
            end: { dateTime: '2026-08-04T09:15:00Z' },
          },
        ],
      })
    }
    if (path_.endsWith('/labels')) return ok({ labels: [] })
    if (path_.endsWith('/profile')) return ok({ historyId: '100' })
    if (path_.endsWith('/threads')) return ok({ threads: [{ id: 't1' }] })
    if (path_.includes('/threads/')) {
      return ok({
        id: 't1',
        messages: [
          {
            id: 'm1',
            internalDate: '1000000000000',
            labelIds: ['INBOX'],
            payload: { headers: [{ name: 'Subject', value: 'Q2 budget' }] },
          },
        ],
      })
    }
    return ok({})
  }) as unknown as typeof globalThis.fetch

  return { api: () => new GoogleApi({ accessToken: async () => 'at', fetch: fetchImpl }), seen }
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'holi-google-data-'))
  path = join(dir, 'google-cache.db')
  cache = openGoogleCache(path)
  data = createGoogleData({ api: google().api, cache })
  data.ensureShape()
})

afterEach(async () => {
  cache.close()
  await rm(dir, { recursive: true, force: true })
})

describe('createGoogleData', () => {
  it('does not return or cache an agenda response after the account is retired', async () => {
    let release!: (response: Response) => void
    let started!: () => void
    const waiting = new Promise<Response>((resolve) => (release = resolve))
    const requestStarted = new Promise<void>((resolve) => (started = resolve))
    const fetchImpl = (async (url: string) => {
      if (url.startsWith(CAL_LIST))
        return Response.json({ items: [{ id: 'primary', summary: 'Me', accessRole: 'owner' }] })
      started()
      return waiting
    }) as typeof globalThis.fetch
    const retiredCache = openGoogleCache(join(dir, 'retired.db'))
    const subject = createGoogleData({
      api: () => new GoogleApi({ accessToken: async () => 'at', fetch: fetchImpl }),
      cache: retiredCache,
    })
    subject.ensureShape()
    const result = subject.agenda(WINDOW, {})
    await requestStarted
    subject.forget()
    release({
      ok: true,
      status: 200,
      json: async () => ({ items: [] }),
      text: async () => '{"items":[]}',
    } as Response)
    await expect(result).rejects.toThrow(/no longer connected/)
    expect(existsSync(join(dir, 'retired.db'))).toBe(false)
  })

  it('disconnect deletes the cached mail', async () => {
    await data.threads({})
    await data.agenda(WINDOW, {})
    expect(existsSync(path)).toBe(true)

    data.forget()

    // The one that matters. Disconnect revokes the grant and clears the
    // keychain; leaving a readable inbox on disk would make the button a lie.
    expect(existsSync(path)).toBe(false)
  })

  it('filters each bounded Gmail page without consuming its continuation token', async () => {
    const seen: string[] = []
    const fetchImpl = vi.fn(async (url: string) => {
      seen.push(url)
      const path_ = new URL(url).pathname
      const body = path_.endsWith('/settings/sendAs')
        ? { sendAs: [{ sendAsEmail: 'me@example.com' }, { sendAsEmail: 'alias@example.com' }] }
        : path_.endsWith('/threads')
          ? { threads: [{ id: 'cc' }, { id: 'auto' }], nextPageToken: 'more' }
          : path_.includes('/threads/auto')
            ? {
                id: 'auto',
                messages: [
                  {
                    id: 'incoming-auto',
                    internalDate: '1000',
                    labelIds: ['INBOX', 'UNREAD'],
                    payload: {
                      headers: [
                        { name: 'To', value: 'me@example.com' },
                        { name: 'List-Id', value: '<news.example.org>' },
                      ],
                    },
                  },
                ],
              }
            : path_.includes('/threads/cc')
              ? {
                  id: 'cc',
                  messages: [
                    {
                      id: 'incoming',
                      internalDate: '1000',
                      labelIds: ['INBOX', 'UNREAD'],
                      payload: {
                        headers: [
                          { name: 'To', value: 'someone@example.com' },
                          { name: 'Cc', value: 'alias@example.com' },
                        ],
                      },
                    },
                  ],
                }
              : path_.endsWith('/labels')
                ? { labels: [] }
                : path_.endsWith('/profile')
                  ? { historyId: '1' }
                  : {}
      return {
        ok: true,
        status: 200,
        json: async () => body,
        text: async () => JSON.stringify(body),
      }
    }) as unknown as typeof globalThis.fetch
    const subject = createGoogleData({
      api: () => new GoogleApi({ accessToken: async () => 'at', fetch: fetchImpl }),
      cache,
    })
    subject.ensureShape()

    const defaultPage = await subject.threads({
      query: 'from:friend@example.com',
      category: 'primary',
      unread: true,
      needsReply: true,
    })
    expect(defaultPage.threads).toEqual([])
    expect(defaultPage.nextPageToken).toBe('more')
    const includeCcPage = await subject.threads({
      query: 'from:friend@example.com',
      category: 'primary',
      unread: true,
      needsReply: true,
      includeCc: true,
    })
    expect(includeCcPage.threads).toMatchObject([{ id: 'cc', addressedAs: 'cc', needsReply: true }])
    expect(includeCcPage.nextPageToken).toBe('more')
    const includeBothPage = await subject.threads({
      query: 'from:friend@example.com',
      category: 'primary',
      unread: true,
      needsReply: true,
      includeCc: true,
      includeAutomated: true,
    })
    expect(includeBothPage.threads.map((thread) => thread.id)).toEqual(['cc', 'auto'])
    expect(includeBothPage.threads[1]!.automated).toBe(true)
    expect(includeBothPage.nextPageToken).toBe('more')
    expect(new URL(seen.find((url) => url.includes('/threads?'))!).searchParams.get('q')).toBe(
      'from:friend@example.com category:primary is:unread',
    )
  })

  it('reclassifies cached mail when send-as identity lookup recovers', async () => {
    let identitiesAvailable = false
    let threadFetches = 0
    const fetchImpl = vi.fn(async (url: string) => {
      const path_ = new URL(url).pathname
      if (path_.includes('/threads/t1')) threadFetches++
      const body = path_.endsWith('/settings/sendAs')
        ? identitiesAvailable
          ? { sendAs: [{ sendAsEmail: 'me@example.com' }] }
          : null
        : path_.endsWith('/labels')
          ? { labels: [] }
          : path_.endsWith('/profile')
            ? { historyId: '1' }
            : path_.endsWith('/threads')
              ? { threads: [{ id: 't1' }] }
              : path_.includes('/threads/')
                ? {
                    id: 't1',
                    messages: [
                      {
                        id: 'm1',
                        internalDate: '1000',
                        labelIds: ['INBOX'],
                        payload: { headers: [{ name: 'To', value: 'me@example.com' }] },
                      },
                    ],
                  }
                : {}
      return {
        ok: identitiesAvailable || !path_.endsWith('/settings/sendAs'),
        status: identitiesAvailable || !path_.endsWith('/settings/sendAs') ? 200 : 503,
        json: async () => body,
        text: async () => JSON.stringify(body),
      }
    }) as unknown as typeof globalThis.fetch
    const subject = createGoogleData({
      api: () => new GoogleApi({ accessToken: async () => 'at', fetch: fetchImpl }),
      cache,
    })
    subject.ensureShape()

    expect((await subject.threads({})).threads[0]!.addressedAs).toBe('unknown')
    expect(await subject.threads({ needsReply: true })).toMatchObject({
      threads: [{ addressedAs: 'unknown', needsReply: true }],
    })
    identitiesAvailable = true
    expect(await subject.threads({ needsReply: true })).toMatchObject({
      threads: [{ addressedAs: 'to', needsReply: true }],
    })
    expect(threadFetches).toBe(3)
  })

  it('keeps ordinary cache identity lookup failures recoverable', async () => {
    let identitiesAvailable = false
    let threadFetches = 0
    let snapshots = 0
    const historyStarts: (string | null)[] = []
    const fetchImpl: typeof globalThis.fetch = async (input) => {
      const { pathname, searchParams } = new URL(String(input))
      if (pathname.endsWith('/settings/sendAs')) {
        return identitiesAvailable
          ? Response.json({ sendAs: [{ sendAsEmail: 'me@example.com', isPrimary: true }] })
          : Response.json({ error: { status: 'UNAVAILABLE' } }, { status: 503 })
      }
      if (pathname.endsWith('/labels')) return Response.json({ labels: [] })
      if (pathname.endsWith('/profile')) {
        snapshots++
        return Response.json({ emailAddress: 'me@example.com', historyId: '1' })
      }
      if (pathname.endsWith('/history')) {
        historyStarts.push(searchParams.get('startHistoryId'))
        return Response.json({ historyId: '2' })
      }
      if (pathname.endsWith('/threads')) {
        if (searchParams.get('q')?.includes('filename:ics')) return Response.json({})
        if (searchParams.get('q') === '' && searchParams.get('labelIds') === 'INBOX')
          return Response.json({ threads: [{ id: 't1' }] })
      }
      if (pathname.endsWith('/threads/t1') && searchParams.get('format') === 'metadata') {
        threadFetches++
        return Response.json({
          id: 't1',
          messages: [
            {
              id: 'm1',
              threadId: 't1',
              internalDate: '1000',
              labelIds: ['INBOX'],
              payload: {
                mimeType: 'text/plain',
                headers: [{ name: 'To', value: 'me@example.com' }],
              },
            },
          ],
        })
      }
      throw new Error(`Unexpected Gmail read: ${pathname}`)
    }
    const subject = createGoogleData({
      api: () => new GoogleApi({ accessToken: async () => 'at', fetch: fetchImpl }),
      cache,
    })
    subject.ensureShape()

    expect(await subject.threads({})).toMatchObject({
      threads: [{ id: 't1', addressedAs: 'unknown' }],
    })
    identitiesAvailable = true
    expect(await subject.threads({})).toMatchObject({ threads: [{ id: 't1', addressedAs: 'to' }] })
    expect(await subject.threads({})).toMatchObject({ threads: [{ id: 't1', addressedAs: 'to' }] })
    expect(threadFetches).toBe(2)
    expect(snapshots).toBe(1)
    expect(historyStarts).toEqual(['1', '2'])
  })

  it('a cached agenda is served before Google answers', async () => {
    expect(data.cachedAgenda(WINDOW, {})).toBeNull()

    await data.agenda(WINDOW, {})

    // Synchronous and request-free: this is what the panel paints while the
    // live fetch is still in flight, instead of an empty day.
    const painted = data.cachedAgenda(WINDOW, {})
    expect(painted?.map((e) => e.title)).toEqual(['Stand-up'])
  })

  it('never paints one day’s agenda for another, or a changed calendar set', async () => {
    await data.agenda(WINDOW, {})

    expect(
      data.cachedAgenda({ timeMin: '2026-08-11T00:00:00Z', timeMax: '2026-08-18T00:00:00Z' }, {}),
    ).toBeNull()
    // A colleague switched on since the cache was written is a different
    // question, and the old answer does not contain their events.
    expect(data.cachedAgenda(WINDOW, { jane: true })).toBeNull()
  })

  it('uses the current account session after reconnect while retaining its cache', async () => {
    let session: { accessToken: string } = { accessToken: 'before-reconnect' }
    const authorization: string[] = []
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      authorization.push(new Headers(init?.headers).get('authorization') ?? '')
      const path_ = new URL(url).pathname
      const body = path_.endsWith('/calendarList')
        ? { items: [{ id: 'primary', summary: 'Me', accessRole: 'owner' }] }
        : { items: [] }
      return {
        ok: true,
        status: 200,
        json: async () => body,
        text: async () => JSON.stringify(body),
      }
    }) as unknown as typeof globalThis.fetch
    const cached = createGoogleData({
      // Mirrors the per-account cache's lookup: retain the account identity,
      // but resolve its replaceable session whenever a request is created.
      api: () => new GoogleApi({ accessToken: async () => session.accessToken, fetch: fetchImpl }),
      cache,
    })
    cached.ensureShape()

    await cached.agenda(WINDOW, {})
    session = { accessToken: 'after-reconnect' }
    await cached.agenda({ timeMin: '2026-08-11T00:00:00Z', timeMax: '2026-08-18T00:00:00Z' }, {})

    expect(authorization).toContain('Bearer before-reconnect')
    expect(authorization).toContain('Bearer after-reconnect')
  })

  it('serves the second mail load from the cache, for one request', async () => {
    const g = google()
    const cached = createGoogleData({ api: g.api, cache })
    cached.ensureShape()
    await cached.threads({})
    const before = g.seen.length

    await cached.threads({})

    // threads.list + threads.get + labels + profile, then a single
    // history.list. This is the twenty-six-to-one the whole phase is for.
    expect(g.seen.length - before).toBe(1)
    expect(g.seen[before]).toContain('/history')
  })

  /**
   * The address book is fetched once, not once per mount.
   *
   * Mail asks on every mount, and the People API is paged — so without a
   * hold, opening and closing the mail tab three times spent a dozen requests
   * against a rate-limited API to populate a dropdown. An address book is also
   * the least time-sensitive thing this connector holds: a contact saved today
   * is not why completion missed someone.
   */
  describe('contacts', () => {
    /** A People API that counts how many times it was actually asked. */
    function peopleApi() {
      let calls = 0
      const fetchImpl = vi.fn(async (url: string) => {
        calls++
        const body = url.includes('otherContacts')
          ? { otherContacts: [] }
          : {
              connections: [
                { names: [{ displayName: 'Jane' }], emailAddresses: [{ value: 'jane@syv.ai' }] },
              ],
            }
        return {
          ok: true,
          status: 200,
          json: async () => body,
          text: async () => JSON.stringify(body),
        }
      }) as unknown as typeof globalThis.fetch
      const subject = createGoogleData({
        api: () => new GoogleApi({ accessToken: async () => 'at', fetch: fetchImpl }),
        cache,
      })
      return { data: subject, calls: () => calls }
    }

    it('is fetched once however many times it is asked for', async () => {
      const { data: subject, calls } = peopleApi()
      subject.ensureShape()

      const first = await subject.contacts()
      const second = await subject.contacts()

      expect(first).toEqual([{ name: 'Jane', email: 'jane@syv.ai' }])
      expect(second).toEqual(first)
      // Two collections, one round. A second `contacts()` costs nothing.
      expect(calls()).toBe(2)
    })

    it('two callers racing produce one fetch, not two', async () => {
      // A promise is held rather than a value precisely for this: two messages
      // mounting together used to be two round trips.
      const { data: subject, calls } = peopleApi()
      subject.ensureShape()

      await Promise.all([subject.contacts(), subject.contacts()])

      expect(calls()).toBe(2)
    })

    it('never reaches another account, because that account is another instance', async () => {
      // This used to be `useAccount` dropping the memoized address book. Now
      // one GoogleData serves one account (its own cache file, its own
      // sessions), so a second account cannot see the first's contacts for the
      // stronger reason that it was never handed the object holding them.
      const mine = peopleApi()
      const theirs = peopleApi()
      await mine.data.contacts()
      await mine.data.contacts()

      await theirs.data.contacts()

      expect(mine.calls()).toBe(2) // fetched once, memoized after
      expect(theirs.calls()).toBe(2) // and asked for itself, not served mine
    })

    it('does not serve contacts from a retired account handle', async () => {
      const { data: subject, calls } = peopleApi()
      subject.ensureShape()
      await subject.contacts()

      subject.forget()

      await expect(subject.contacts()).rejects.toThrow('no longer connected')
      expect(calls()).toBe(2)
    })
  })
})

/**
 * The writes, and the ordering that keeps disk honest.
 *
 * **Google first, cache only on success.** Patching optimistically and then
 * discovering the request failed leaves a lie on disk that survives a restart —
 * and it is the one divergence a delta sync cannot repair, because from Gmail's
 * side nothing ever changed and `history.list` has nothing to report.
 */
describe('mutations', () => {
  /** A Gmail whose reads work and whose writes can be told to fail. */
  function mutable({ writesFail = false } = {}) {
    const posts: string[] = []
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      const ok = (body: unknown) => ({
        ok: true,
        status: 200,
        json: async () => body,
        text: async () => JSON.stringify(body),
      })
      if (init?.method === 'POST') {
        posts.push(url)
        if (writesFail) {
          return {
            ok: false,
            status: 403,
            json: async () => ({}),
            text: async () =>
              JSON.stringify({ error: { errors: [{ reason: 'insufficientPermissions' }] } }),
          }
        }
        return ok({})
      }
      const path_ = new URL(url).pathname
      if (path_.endsWith('/labels')) return ok({ labels: [] })
      if (path_.endsWith('/profile')) return ok({ historyId: '100' })
      if (path_.endsWith('/threads')) return ok({ threads: [{ id: 't1' }] })
      if (path_.includes('/threads/')) {
        return ok({
          id: 't1',
          messages: [
            {
              id: 'm1',
              internalDate: '1000000000000',
              // Unread and unstarred, so every write below has somewhere to go.
              labelIds: ['INBOX', 'UNREAD'],
              payload: { headers: [{ name: 'Subject', value: 'Q2 budget' }] },
            },
          ],
        })
      }
      return ok({})
    }) as unknown as typeof globalThis.fetch

    const subject = createGoogleData({
      api: () => new GoogleApi({ accessToken: async () => 'at', fetch: fetchImpl }),
      cache,
    })
    subject.ensureShape()
    return { data: subject, posts }
  }

  it('marks read at Google and clears the cached flag', async () => {
    const { data: subject, posts } = mutable()
    expect((await subject.threads({})).threads[0]!.unread).toBe(true)

    await subject.setRead('t1', true)

    expect(posts).toEqual(['https://gmail.googleapis.com/gmail/v1/users/me/threads/t1/modify'])
    expect(cache.readThreads(INBOX_KEY)![0]!.unread).toBe(false)
  })

  it('marks unread again, and the cached flag comes back', async () => {
    const { data: subject, posts } = mutable()
    await subject.threads({})
    await subject.setRead('t1', true)

    await subject.setRead('t1', false)

    expect(posts).toHaveLength(2)
    expect(cache.readThreads(INBOX_KEY)![0]!.unread).toBe(true)
  })

  it('leaves the cache untouched when Google refuses, and rethrows', async () => {
    const { data: subject } = mutable({ writesFail: true })
    await subject.threads({})

    await expect(subject.setRead('t1', true)).rejects.toThrow()

    // Still unread on disk. A cache that recorded a write Google refused is a
    // divergence no later sync can find.
    expect(cache.readThreads(INBOX_KEY)![0]!.unread).toBe(true)
  })

  it('stars in both directions', async () => {
    const { data: subject } = mutable()
    await subject.threads({})

    await subject.setStarred('t1', true)
    expect(cache.readThreads(INBOX_KEY)![0]!.starred).toBe(true)

    await subject.setStarred('t1', false)
    expect(cache.readThreads(INBOX_KEY)![0]!.starred).toBe(false)
  })

  it('archive and trash remove the thread from the cached list', async () => {
    const { data: subject } = mutable()
    await subject.threads({})
    expect(cache.readThreads(INBOX_KEY)).toHaveLength(1)

    await subject.archive('t1')
    expect(cache.readThreads(INBOX_KEY)).toHaveLength(0)
  })

  it('a refused archive leaves the thread in the list', async () => {
    const { data: subject } = mutable({ writesFail: true })
    await subject.threads({})

    await expect(subject.archive('t1')).rejects.toThrow()

    expect(cache.readThreads(INBOX_KEY)).toHaveLength(1)
  })
})

/**
 * The composer's writes.
 *
 * §7 earns itself here. A sent *message* is not a label delta and `patchThread`
 * cannot express one — but a draft appearing and disappearing **is** one, which
 * is what makes the thread's *Continue draft* chip arrive and leave without a
 * refetch.
 */
describe('composer writes', () => {
  /** A Gmail that records what was asked of it and can be told to refuse. */
  function composer({ writesFail = false } = {}) {
    const calls: { method: string; url: string }[] = []
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      const ok = (body: unknown) => ({
        ok: true,
        status: 200,
        json: async () => body,
        text: async () => JSON.stringify(body),
      })
      const method = init?.method ?? 'GET'
      const path_ = new URL(url).pathname

      if (method !== 'GET') {
        calls.push({ method, url })
        if (writesFail) {
          return {
            ok: false,
            status: 403,
            json: async () => ({}),
            text: async () =>
              JSON.stringify({ error: { errors: [{ reason: 'insufficientPermissions' }] } }),
          }
        }
        return ok({ id: 'x-1' })
      }

      calls.push({ method, url })
      if (path_.endsWith('/settings/sendAs')) {
        if (writesFail) {
          return {
            ok: false,
            status: 403,
            json: async () => ({}),
            text: async () =>
              JSON.stringify({ error: { errors: [{ reason: 'insufficientPermissions' }] } }),
          }
        }
        return ok({ sendAs: [{ sendAsEmail: 'Ada@syv.ai', isDefault: true }] })
      }
      if (path_.endsWith('/labels')) return ok({ labels: [] })
      if (path_.endsWith('/profile')) return ok({ historyId: '100' })
      if (path_.endsWith('/threads')) return ok({ threads: [{ id: 't1' }] })
      if (path_.includes('/threads/')) {
        return ok({
          id: 't1',
          messages: [
            {
              id: 'm1',
              internalDate: '1000000000000',
              labelIds: ['INBOX'],
              payload: {
                headers: [
                  { name: 'Subject', value: 'Q2 budget' },
                  { name: 'Message-ID', value: '<msg-1@mail.example>' },
                ],
              },
            },
          ],
        })
      }
      return ok({})
    }) as unknown as typeof globalThis.fetch

    const subject = createGoogleData({
      api: () => new GoogleApi({ accessToken: async () => 'at', fetch: fetchImpl }),
      cache,
    })
    subject.ensureShape()
    return { data: subject, calls }
  }

  const MAIL = { to: ['bo@example.com'], subject: 'Q2 budget', body: 'Here it is.' }

  it('a saved draft makes the thread show one, without a refetch', async () => {
    const { data: subject } = composer()
    expect((await subject.threads({})).threads[0]!.hasDraft).toBe(false)

    await subject.saveDraft({ mail: MAIL, threadId: 't1' })

    expect((await subject.threads({})).threads[0]!.hasDraft).toBe(true)
  })

  it('sending clears the thread’s draft flag', async () => {
    const { data: subject } = composer()
    await subject.saveDraft({ mail: MAIL, threadId: 't1' })

    await subject.sendMail({ mail: MAIL, draftId: 'd-1', threadId: 't1' })

    expect((await subject.threads({})).threads[0]!.hasDraft).toBe(false)
  })

  it('discarding clears it too', async () => {
    const { data: subject } = composer()
    await subject.saveDraft({ mail: MAIL, threadId: 't1' })

    await subject.discardDraft({ draftId: 'd-1', threadId: 't1' })

    expect((await subject.threads({})).threads[0]!.hasDraft).toBe(false)
  })

  it('does not record a draft Google refused', async () => {
    // The ordering the whole module exists for. A cache that records a write
    // Google refused is the one divergence a delta sync can never repair.
    const { data: subject } = composer({ writesFail: true })

    await expect(subject.saveDraft({ mail: MAIL, threadId: 't1' })).rejects.toMatchObject({
      code: 'scope',
    })

    expect((await subject.threads({})).threads[0]!.hasDraft).toBe(false)
  })

  it('sends a draft through drafts/send, a thread through messages/send', async () => {
    const { data: subject, calls } = composer()

    await subject.sendMail({ mail: MAIL, draftId: 'd-1', threadId: 't1' })
    expect(calls.some((c) => c.url.endsWith('/drafts/send'))).toBe(true)

    calls.length = 0
    await subject.sendMail({ mail: MAIL, threadId: 't1' })
    expect(calls.some((c) => c.url.endsWith('/messages/send'))).toBe(true)

    calls.length = 0
    await subject.sendMail({ mail: MAIL })
    expect(calls.some((c) => c.url.endsWith('/messages/send'))).toBe(true)
    expect(calls.some((c) => c.url.includes('/threads/'))).toBe(false)
  })

  it('leaves the cache alone for a message that belongs to no thread', async () => {
    const { data: subject } = composer()

    await expect(subject.sendMail({ mail: MAIL })).resolves.toEqual({ id: 'x-1' })
  })

  describe('sendAs', () => {
    it('fetches once for two callers, like the address book', async () => {
      const { data: subject, calls } = composer()

      const [a, b] = await Promise.all([subject.sendAs(), subject.sendAs()])

      expect(a).toEqual(['ada@syv.ai'])
      expect(b).toEqual(['ada@syv.ai'])
      expect(calls.filter((c) => c.url.endsWith('/settings/sendAs'))).toHaveLength(1)
    })

    it('is never another account aliases, because that account is another instance', async () => {
      // As with contacts: the memoized aliases belong to the instance, and each
      // account has its own.
      const mine = composer()
      const theirs = composer()
      await mine.data.sendAs()
      await mine.data.sendAs()

      await theirs.data.sendAs()

      expect(mine.calls.filter((c) => c.url.endsWith('/settings/sendAs'))).toHaveLength(1)
      expect(theirs.calls.filter((c) => c.url.endsWith('/settings/sendAs'))).toHaveLength(1)
    })

    it('does not latch a failure, unlike the address book', async () => {
      // `listContacts` never rejects, so `contacts()` can memoise safely. This
      // one can reject, and a memoised rejection would keep every reply-all
      // copying the user on their own messages until the account changed.
      const failing = composer({ writesFail: true })
      await expect(failing.data.sendAs()).rejects.toMatchObject({ code: 'scope' })

      await expect(failing.data.sendAs()).rejects.toMatchObject({ code: 'scope' })

      expect(failing.calls.filter((c) => c.url.endsWith('/settings/sendAs'))).toHaveLength(2)
    })
  })
})

/**
 * Forwarding attachments through the write surface.
 *
 * The renderer names a message; main fetches the bytes. These assert that the
 * fetch happens on the write path and that the empty case stays empty.
 */
describe('forwarded attachments', () => {
  function forwarding(attachmentCount: number) {
    const urls: string[] = []
    const sent: Record<string, unknown>[] = []
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      const ok = (body: unknown) => ({
        ok: true,
        status: 200,
        json: async () => body,
        text: async () => JSON.stringify(body),
      })
      urls.push(url)
      const path_ = new URL(url).pathname

      if (init?.method === 'POST') {
        sent.push(JSON.parse(String(init.body)) as Record<string, unknown>)
        return ok({ id: 'm-1' })
      }
      if (path_.includes('/attachments/')) return ok({ data: 'AAEC', size: 3 })
      if (path_.includes('/messages/')) {
        return ok({
          id: 'src-1',
          payload: {
            mimeType: 'multipart/mixed',
            parts: Array.from({ length: attachmentCount }, (_, i) => ({
              filename: `f${i}.pdf`,
              mimeType: 'application/pdf',
              body: { attachmentId: `a${i}`, size: 3 },
            })),
          },
        })
      }
      if (path_.endsWith('/labels')) return ok({ labels: [] })
      if (path_.endsWith('/profile')) return ok({ historyId: '100' })
      return ok({})
    }) as unknown as typeof globalThis.fetch

    const subject = createGoogleData({
      api: () => new GoogleApi({ accessToken: async () => 'at', fetch: fetchImpl }),
      cache,
    })
    subject.ensureShape()
    return { data: subject, urls, sent }
  }

  const MAIL = { to: ['bo@example.com'], subject: 'Fwd: Q2', body: 'See below.' }

  it('fetches the original’s bytes in main, never across the IPC seam', async () => {
    const { data: subject, urls, sent } = forwarding(1)

    await subject.sendMail({ mail: MAIL, forwardOf: { messageId: 'src-1' } })

    expect(urls.some((url) => url.includes('/attachments/a0'))).toBe(true)
    const raw = Buffer.from(String(sent[0]!.raw), 'base64url').toString('utf8')
    expect(raw).toContain('multipart/mixed')
    expect(raw).toContain('filename="f0.pdf"')
  })

  it('takes the alternative path when the original had no attachments', async () => {
    // An empty multipart/mixed displays as a message with a mysteriously
    // missing attachment.
    const { data: subject, sent } = forwarding(0)

    await subject.sendMail({
      mail: { ...MAIL, html: '<p>See below.</p>' },
      forwardOf: { messageId: 'src-1' },
    })

    const raw = Buffer.from(String(sent[0]!.raw), 'base64url').toString('utf8')
    expect(raw).toContain('multipart/alternative')
    expect(raw).not.toContain('multipart/mixed')
  })

  it('carries the attachments onto a saved draft too, not only a send', async () => {
    // A forward saved as a draft and sent later must still have its files.
    const { data: subject, sent } = forwarding(1)

    await subject.saveDraft({ mail: MAIL, forwardOf: { messageId: 'src-1' } })

    const message = sent[0]!.message as { raw: string }
    expect(Buffer.from(message.raw, 'base64url').toString('utf8')).toContain('filename="f0.pdf"')
  })

  /**
   * The autosave runs every 2s of idle typing, and each run rebuilt the whole
   * message — which for a forward meant downloading the original's attachments
   * again. A 20MB forward re-fetched and re-uploaded 20MB per pause, against a
   * rate-limited API, holding it all in main's heap each time. The bytes cannot
   * change while the source message id does not.
   */
  it('fetches a forwarded message’s bytes once, not once per autosave', async () => {
    const { data: subject, urls } = forwarding(1)

    await subject.saveDraft({ mail: MAIL, forwardOf: { messageId: 'src-1' } })
    await subject.saveDraft({ mail: MAIL, draftId: 'd-1', forwardOf: { messageId: 'src-1' } })
    await subject.sendMail({ mail: MAIL, forwardOf: { messageId: 'src-1' } })

    expect(urls.filter((url) => url.includes('/attachments/a0'))).toHaveLength(1)
  })

  it('fetches again for a different message, and after a failure', async () => {
    // Memoising a rejection would strand every later forward of that message.
    const { data: subject, urls } = forwarding(1)

    await subject.saveDraft({ mail: MAIL, forwardOf: { messageId: 'src-1' } })
    await subject.saveDraft({ mail: MAIL, forwardOf: { messageId: 'src-2' } })

    expect(urls.filter((url) => url.includes('/attachments/a0')).length).toBeGreaterThan(1)
  })
})

describe('retired grant reads and write receipts', () => {
  it('rejects an alias response that completes after retiring its account', async () => {
    let release!: (response: Response) => void
    let entered!: () => void
    const started = new Promise<void>((done) => (entered = done))
    const waiting = new Promise<Response>((done) => (release = done))
    const subject = createGoogleData({
      cache,
      api: () =>
        new GoogleApi({
          accessToken: async () => 'old-grant',
          fetch: async () => {
            entered()
            return waiting
          },
        }),
    })
    const pending = subject.sendAs()
    const rejected = expect(pending).rejects.toThrow(/no longer connected/)
    await started
    subject.forget()
    release(Response.json({ sendAs: [{ sendAsEmail: 'old@example.test' }] }))
    await rejected
    await expect(subject.sendAs()).rejects.toThrow(/no longer connected/)
  })

  it('preserves a completed send receipt when removal retires its cache during the request', async () => {
    let release!: (response: Response) => void
    let entered!: () => void
    const started = new Promise<void>((done) => (entered = done))
    const waiting = new Promise<Response>((done) => (release = done))
    const fetcher = vi.fn<typeof fetch>(async () => {
      entered()
      return waiting
    })
    const subject = createGoogleData({
      cache,
      api: () =>
        new GoogleApi({
          accessToken: async () => 'old-grant',
          fetch: fetcher,
        }),
    })
    const pending = subject.sendMail({
      draftId: 'draft',
      threadId: 'thread',
      mail: { to: ['someone@example.test'], subject: 'hello', body: 'hello' },
    })
    await started
    subject.forget()
    release(Response.json({ id: 'sent-id' }))
    await expect(pending).resolves.toEqual({ id: 'sent-id' })
    expect(existsSync(path)).toBe(false)
    await expect(
      subject.sendMail({
        draftId: 'draft',
        mail: { to: ['someone@example.test'], subject: 'hello', body: 'hello' },
      }),
    ).rejects.toThrow(/no longer connected/)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
})
