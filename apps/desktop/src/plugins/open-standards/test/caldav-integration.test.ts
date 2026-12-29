import https from 'node:https'
import { readFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { afterEach, expect, it } from 'vitest'
import { caldavOperations } from '../main/caldav'
import { createCaldavClient } from '../main/caldav-client'
import { eventId, revision, type CaldavSnapshot } from '../main/caldav-sync'

const cert = readFileSync(new URL('./fixtures/server.crt', import.meta.url))
const key = readFileSync(new URL('./fixtures/server.key', import.meta.url))
const originalCa = https.globalAgent.options.ca
const servers: ReturnType<typeof https.createServer>[] = []
const signal = new AbortController().signal
const scope = { vault: 'ada/notes', provider: 'open-standards', account: 'calendar' }
const homePath = '/dav/'
const writablePath = '/dav/work/'
const readOnlyPath = '/dav/readonly/'

const ics = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'PRODID:-//Holi test//EN',
  'BEGIN:VEVENT',
  'UID:series',
  'DTSTART;TZID=Europe/Copenhagen:20270327T090000',
  'DTEND;TZID=Europe/Copenhagen:20270327T100000',
  'RRULE:FREQ=DAILY;COUNT=3',
  'SUMMARY:Planning',
  'END:VEVENT',
  'END:VCALENDAR',
  '',
].join('\r\n')

afterEach(async () => {
  https.globalAgent.options.ca = originalCa
  await Promise.all(
    servers
      .splice(0)
      .map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  )
})

async function serve(handler: Parameters<typeof https.createServer>[1]) {
  const server = https.createServer({ cert, key }, handler)
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return `https://localhost:${(server.address() as AddressInfo).port}`
}

function multistatus(content: string) {
  return `<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">${content}</d:multistatus>`
}

function response(path: string, properties: string, status = 'HTTP/1.1 200 OK') {
  return `<d:response><d:href>${path}</d:href><d:propstat><d:prop>${properties}</d:prop><d:status>${status}</d:status></d:propstat></d:response>`
}

it('discovers calendars, preserves a DST recurrence, rejects read-only writes and conditional conflicts', async () => {
  https.globalAgent.options.ca = cert
  let etag = '"v1"'
  let body = ics
  let rejectWrite = false
  const origin = await serve((request, result) => {
    const path = new URL(request.url!, 'https://localhost').pathname
    if (request.method === 'PROPFIND' && path === homePath) {
      result
        .writeHead(207)
        .end(
          multistatus(
            [
              response(homePath, '<d:resourcetype><d:collection/></d:resourcetype>'),
              response(
                writablePath,
                '<d:resourcetype><d:collection/><c:calendar/></d:resourcetype><d:displayname>Work</d:displayname><d:sync-token>token-1</d:sync-token><d:current-user-privilege-set><d:privilege><d:write/></d:privilege></d:current-user-privilege-set>',
              ),
              response(
                readOnlyPath,
                '<d:resourcetype><d:collection/><c:calendar/></d:resourcetype><d:displayname>Read only</d:displayname><d:current-user-privilege-set><d:privilege><d:read/></d:privilege></d:current-user-privilege-set>',
              ),
            ].join(''),
          ),
        )
      return
    }
    if (request.method === 'PROPFIND' && path === writablePath) {
      result
        .writeHead(207)
        .end(multistatus(response(`${writablePath}series.ics`, `<d:getetag>${etag}</d:getetag>`)))
      return
    }
    if (path === readOnlyPath)
      return result
        .writeHead(207)
        .end(
          multistatus(response(readOnlyPath, '<d:resourcetype><d:collection/></d:resourcetype>')),
        )
    if (request.method === 'GET') {
      result.writeHead(200, { etag }).end(body)
      return
    }
    if (request.method === 'PUT') {
      if (request.headers['if-match'] !== etag) return result.writeHead(428).end()
      if (rejectWrite) return result.writeHead(412).end()
      const chunks: Buffer[] = []
      request.on('data', (chunk: Buffer) => chunks.push(chunk))
      request.on('end', () => {
        body = Buffer.concat(chunks).toString()
        etag = '"v2"'
        result.writeHead(204).end()
      })
      return
    }
    result.writeHead(404).end()
  })
  const collectionHref = `${origin}${writablePath}`
  const readOnlyHref = `${origin}${readOnlyPath}`
  const resourceHref = `${collectionHref}series.ics`
  const client = createCaldavClient(`${origin}${homePath}`, 'ada', 'secret')
  const initial: CaldavSnapshot = { collections: { [collectionHref]: { events: {} } } }
  let snapshot = initial
  const ctx = {
    providerSyncRead: async () => ({ value: snapshot, cursor: null }),
    refreshProviderSync: async (
      _binding: unknown,
      adapter: {
        refresh(input: {
          previous: unknown
          cursor: string | null
          signal: AbortSignal
        }): Promise<{ value: CaldavSnapshot }>
      },
    ) => {
      const value = await adapter.refresh({ previous: snapshot, cursor: null, signal })
      snapshot = value.value
      return snapshot
    },
  }
  const operations = caldavOperations({
    scope,
    binding: { bindingId: 'binding', resources: {} },
    client,
    ctx: ctx as never,
    writable: true,
  })
  const calendars = await operations.calendars!({}, signal)
  expect(calendars).toMatchObject({
    ok: true,
    value: [
      { name: 'Work', writable: true },
      { name: 'Read only', writable: false },
    ],
  })
  const events = await operations.events!(
    {
      calendarId: eventId(collectionHref),
      from: '2027-03-26T00:00:00Z',
      to: '2027-03-31T00:00:00Z',
    },
    signal,
  )
  expect(events, JSON.stringify(events)).toMatchObject({
    ok: true,
    value: { items: Array.from({ length: 3 }, () => ({ title: 'Planning' })) },
  })
  if (!events.ok) throw new Error('event read failed')
  const instances = events.value.items
  expect(
    instances.map(
      (item) =>
        item.time.kind === 'timed' && item.time.timeZone === 'Europe/Copenhagen' && item.time.start,
    ),
  ).toEqual(['2027-03-27T08:00:00.000Z', '2027-03-28T07:00:00.000Z', '2027-03-29T07:00:00.000Z'])
  const readOnly = await operations.createEvent!(
    {
      calendarId: eventId(readOnlyHref),
      event: { title: 'Nope', attendees: [], time: instances[0]!.time },
    },
    signal,
  )
  expect(readOnly).toMatchObject({ ok: false, error: { code: 'permission-denied' } })
  const stale = await operations.updateEvent!(
    {
      calendarId: eventId(collectionHref),
      eventId: eventId(resourceHref),
      expectedRevision: revision(resourceHref, '"old"'),
      event: { title: 'Changed' },
    },
    signal,
  )
  expect(stale).toMatchObject({ ok: false, error: { code: 'conflict' } })
  expect(body).toBe(ics)
  const edit = {
    calendarId: eventId(collectionHref),
    eventId: instances[1]!.id,
    recurrenceId: instances[1]!.recurrenceId,
    expectedRevision: instances[1]!.revision,
    event: { title: 'Special' },
  }
  rejectWrite = true
  expect(await operations.updateEvent!(edit, signal)).toMatchObject({
    ok: false,
    error: { code: 'conflict' },
  })
  expect(body).toBe(ics)
  rejectWrite = false
  expect(await operations.updateEvent!(edit, signal)).toMatchObject({
    ok: true,
    value: { title: 'Special', id: edit.eventId, time: instances[1]!.time },
  })
  const changed = await operations.events!(
    {
      calendarId: eventId(collectionHref),
      from: '2027-03-26T00:00:00Z',
      to: '2027-03-31T00:00:00Z',
    },
    signal,
  )
  expect(changed.ok && changed.value.items.map((i) => i.title)).toEqual([
    'Planning',
    'Special',
    'Planning',
  ])
})

it('rebuilds expired snapshots then applies a deletion without fetching the deleted event', async () => {
  https.globalAgent.options.ca = cert
  let reports = 0
  let lists = 0
  const origin = await serve((request, result) => {
    if (request.url === homePath)
      return result
        .writeHead(207)
        .end(
          multistatus(
            response(
              writablePath,
              '<d:resourcetype><d:collection/><c:calendar/></d:resourcetype><d:sync-token>token-' +
                (lists + 1) +
                '</d:sync-token>',
            ),
          ),
        )
    if (request.method === 'REPORT') {
      reports++
      if (reports === 1)
        return result.writeHead(403).end('<d:error xmlns:d="DAV:"><d:valid-sync-token/></d:error>')
      return result
        .writeHead(207)
        .end(
          multistatus(
            '<d:response><d:href>/dav/work/series.ics</d:href><d:status>HTTP/1.1 404 Not Found</d:status></d:response><d:sync-token>after</d:sync-token>',
          ),
        )
    }
    if (request.method === 'PROPFIND') {
      lists++
      return result
        .writeHead(207)
        .end(
          multistatus(
            response(writablePath + 'series.ics', '<d:getetag>"v' + lists + '"</d:getetag>'),
          ),
        )
    }
    return result
      .writeHead(200, { etag: '"v' + lists + '"' })
      .end(ics.replace('Planning', 'Version ' + lists))
  })
  let previous: unknown = null
  let cursor: string | null = null
  const operations = caldavOperations({
    scope,
    binding: { bindingId: 'binding', resources: {} },
    client: createCaldavClient(origin + homePath, 'ada', 'secret'),
    writable: true,
    ctx: {
      providerSyncPending: async () => [],
      setProviderSyncPending: async () => undefined,
      providerSyncRead: async () => null,
      refreshProviderSync: async (_, adapter) => {
        const result = await adapter.refresh({ cursor, previous, signal })
        cursor = result.cursor
        previous = result.value
        return previous
      },
    },
  })
  const read = async () => {
    const page = await operations.events!(
      {
        calendarId: eventId(origin + writablePath),
        from: '2027-03-26T00:00:00Z',
        to: '2027-03-31T00:00:00Z',
      },
      signal,
    )
    return page.ok && page.value.items.map((i) => i.title)
  }
  expect(await read()).toEqual(Array(3).fill('Version 1'))
  expect(await read()).toEqual(Array(3).fill('Version 2'))
  expect(await read()).toEqual([])
  expect(reports).toBe(2)
  expect(lists).toBe(2)
})
