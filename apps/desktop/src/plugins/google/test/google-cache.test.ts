import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openGoogleCache, type GoogleCache } from '../main/cache'
import type { MailThreadSummary } from '../main/gmail'
import type { CalendarEvent } from '../main/calendar'

let dir: string
let path: string
let cache: GoogleCache

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'holi-google-cache-'))
  path = join(dir, 'google-cache.db')
  cache = openGoogleCache(path)
})

afterEach(async () => {
  cache.close()
  await rm(dir, { recursive: true, force: true })
})

function thread(id: string, overrides: Partial<MailThreadSummary> = {}): MailThreadSummary {
  return {
    id,
    subject: `Subject ${id}`,
    from: { name: 'Jane', email: 'jane@example.com' },
    date: '2026-08-04T09:00:00.000Z',
    snippet: 'a snippet',
    unread: false,
    answered: false,
    messageCount: 1,
    webUrl: `https://mail.google.com/${id}`,
    starred: false,
    important: false,
    hasDraft: false,
    category: 'primary',
    labels: [],
    unsubscribeUrl: null,
    hasInvite: false,
    replied: false,
    lastReplyAt: null,
    addressedAs: null,
    automated: false,
    needsReply: false,
    ...overrides,
  }
}

function event(id: string): CalendarEvent {
  return {
    id,
    title: `Event ${id}`,
    start: '2026-08-04T09:00:00.000Z',
    end: '2026-08-04T10:00:00.000Z',
    allDay: false,
    htmlLink: `https://calendar.google.com/${id}`,
    calendarId: 'primary',
    calendarName: 'Me',
    mine: true,
    color: '#039be5',
    myResponse: null,
    kind: 'default',
    busy: true,
    description: null,
    attendeeCount: 0,
    organizer: null,
    organizerEmail: null,
    conferenceUrl: null,
    recurring: false,
  }
}

describe('GoogleCache', () => {
  it('returns null before anything has been cached', () => {
    cache.ensureShape()

    expect(cache.readThreads('in:inbox|primary')).toBeNull()
    expect(cache.readAgenda('2026-08-04|primary')).toBeNull()
    expect(cache.historyId('in:inbox|primary')).toBeNull()
  })

  it('round-trips a thread list', () => {
    cache.ensureShape()
    const threads = [thread('t1', { starred: true, labels: ['Work'] }), thread('t2')]

    cache.writeThreads('in:inbox|primary', threads)

    expect(cache.readThreads('in:inbox|primary')).toEqual(threads)
  })

  it('round-trips an agenda', () => {
    cache.ensureShape()
    const events = [event('e1'), event('e2')]

    cache.writeAgenda('2026-08-04|primary', events)

    expect(cache.readAgenda('2026-08-04|primary')).toEqual(events)
  })

  it('never serves one query’s results for another', () => {
    cache.ensureShape()
    cache.writeThreads('in:inbox|primary', [thread('t1')])

    expect(cache.readThreads('from:jane|primary')).toBeNull()
    expect(cache.readThreads('in:inbox|promotions')).toBeNull()
  })

  it('keeps one account out of another by living in a different FILE', () => {
    const other = openGoogleCache(join(dir, 'google-cache-sub-b.db'))
    other.ensureShape()

    cache.ensureShape()
    cache.writeThreads('in:inbox|primary', [thread('secret', { subject: 'Client contract' })])
    cache.writeAgenda('2026-08-04|primary', [event('e1')])
    cache.setHistoryId('in:inbox|primary', '9001')

    expect(other.readThreads('in:inbox|primary')).toBeNull()
    expect(other.readAgenda('2026-08-04|primary')).toBeNull()
    expect(other.historyId('in:inbox|primary')).toBeNull()
  })

  it('does NOT wipe on a second call — that was the per-switch re-fetch', () => {
    cache.ensureShape()
    cache.writeThreads('in:inbox|primary', [thread('t1')])

    cache.ensureShape()

    expect(cache.readThreads('in:inbox|primary')).toHaveLength(1)
  })

  it('keeps only the newest N threads', () => {
    cache.ensureShape()
    const many = Array.from({ length: 620 }, (_, i) => thread(`t${i}`))

    cache.writeThreads('in:inbox|primary', many)

    const cached = cache.readThreads('in:inbox|primary')!
    expect(cached).toHaveLength(500)
    expect(cached[0]!.id).toBe('t0')
    expect(cached.at(-1)!.id).toBe('t499')
  })

  it('replaces a query’s results rather than appending to them', () => {
    cache.ensureShape()
    cache.writeThreads('in:inbox|primary', [thread('old')])

    cache.writeThreads('in:inbox|primary', [thread('new')])

    expect(cache.readThreads('in:inbox|primary')!.map((t) => t.id)).toEqual(['new'])
  })

  it('remembers the Gmail history id across a close', () => {
    cache.ensureShape()
    cache.setHistoryId('in:inbox|primary', '9001')
    cache.close()

    const reopened = openGoogleCache(path)
    reopened.ensureShape()
    expect(reopened.historyId('in:inbox|primary')).toBe('9001')
    reopened.close()
  })

  it('retire is terminal and never recreates a deleted account cache', () => {
    cache.ensureShape()
    cache.writeThreads('in:inbox|primary', [thread('t1')])
    cache.retire()
    expect(existsSync(path)).toBe(false)
    expect(() => cache.ensureShape()).toThrow(/closed/)
    expect(existsSync(path)).toBe(false)
  })

  it('destroy leaves no file behind', () => {
    cache.ensureShape()
    cache.writeThreads('in:inbox|primary', [thread('t1')])
    expect(existsSync(path)).toBe(true)

    cache.destroy()

    expect(existsSync(path)).toBe(false)
  })

  it('is usable again after a destroy, holding none of what it held', () => {
    cache.ensureShape()
    cache.writeThreads('in:inbox|primary', [thread('t1')])

    cache.destroy()

    cache.ensureShape()
    expect(cache.readThreads('in:inbox|primary')).toBeNull()
    cache.writeThreads('in:inbox|primary', [thread('t2')])
    expect(cache.readThreads('in:inbox|primary')!.map((t) => t.id)).toEqual(['t2'])
  })

  it('survives a corrupt database file rather than crashing', async () => {
    cache.close()
    await writeFile(path, 'this is not a database', 'utf8')

    const reopened = openGoogleCache(path)
    expect(() => reopened.ensureShape()).not.toThrow()
    expect(reopened.readThreads('in:inbox|primary')).toBeNull()
    expect(() => reopened.writeThreads('in:inbox|primary', [thread('t1')])).not.toThrow()
    reopened.close()
  })
})

describe('shape version', () => {
  it('drops rows written by an older shape', () => {
    cache.ensureShape()
    cache.writeThreads('inbox', [thread('t1')])
    expect(cache.readThreads('inbox')).toHaveLength(1)
    cache.close()

    const raw = new DatabaseSync(path)
    raw.prepare("UPDATE meta SET value = '1' WHERE key = 'shape'").run()
    raw.close()

    cache = openGoogleCache(path)
    cache.ensureShape()

    expect(cache.readThreads('inbox')).toBeNull()
  })

  it('keeps the cache when the shape matches', () => {
    cache.ensureShape()
    cache.writeThreads('inbox', [thread('t1')])

    cache.ensureShape()

    expect(cache.readThreads('inbox')).toHaveLength(1)
  })
})

describe('mutating one thread', () => {
  function seedTwoLists() {
    cache.ensureShape()
    cache.writeThreads('|', [thread('t1', { unread: true }), thread('t2', { unread: true })])
    cache.writeThreads('|unread', [thread('t1', { unread: true }), thread('t3', { unread: true })])
  }

  it('patches a flag in every list holding the thread, not just one', async () => {
    seedTwoLists()

    cache.patchThread('t1', { added: [], removed: ['UNREAD'] })

    expect(cache.readThreads('|')!.find((t) => t.id === 't1')!.unread).toBe(false)
    expect(cache.readThreads('|unread')!.find((t) => t.id === 't1')!.unread).toBe(false)
  })

  it('leaves every other thread alone', async () => {
    seedTwoLists()

    cache.patchThread('t1', { added: [], removed: ['UNREAD'] })

    expect(cache.readThreads('|')!.find((t) => t.id === 't2')!.unread).toBe(true)
    expect(cache.readThreads('|unread')!.find((t) => t.id === 't3')!.unread).toBe(true)
  })

  it('adds a flag as well as removing one', async () => {
    seedTwoLists()

    cache.patchThread('t1', { added: ['STARRED'], removed: [] })

    expect(cache.readThreads('|')!.find((t) => t.id === 't1')!.starred).toBe(true)
    expect(cache.readThreads('|')!.find((t) => t.id === 't1')!.unread).toBe(true)
  })

  it('preserves list order — a patch is not a re-sort', async () => {
    seedTwoLists()

    cache.patchThread('t1', { added: [], removed: ['UNREAD'] })

    expect(cache.readThreads('|')!.map((t) => t.id)).toEqual(['t1', 't2'])
  })

  it('drops a thread from every list — archive and trash remove it outright', async () => {
    seedTwoLists()

    cache.dropThread('t1')

    expect(cache.readThreads('|')!.map((t) => t.id)).toEqual(['t2'])
    expect(cache.readThreads('|unread')!.map((t) => t.id)).toEqual(['t3'])
  })

  it('is a no-op for an id nothing holds', async () => {
    seedTwoLists()

    cache.patchThread('nope', { added: [], removed: ['UNREAD'] })
    cache.dropThread('nope')

    expect(cache.readThreads('|')!.map((t) => t.id)).toEqual(['t1', 't2'])
    expect(cache.readThreads('|unread')!.map((t) => t.id)).toEqual(['t1', 't3'])
  })

  it('survives a reopen — the patch is on disk, not in memory', async () => {
    seedTwoLists()
    cache.patchThread('t1', { added: [], removed: ['UNREAD'] })

    cache.close()
    cache = openGoogleCache(path)
    cache.ensureShape()

    expect(cache.readThreads('|')!.find((t) => t.id === 't1')!.unread).toBe(false)
  })
})
