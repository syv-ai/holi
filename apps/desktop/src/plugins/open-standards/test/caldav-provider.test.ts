import { describe, expect, it, vi } from 'vitest'
import { caldavOperations } from '../main/caldav'
import { eventId, revision } from '../main/caldav-sync'

const scope = { vault: 'ada/notes', provider: 'open-standards', account: 'caldav' }
const href = 'https://dav.example/cal/event.ics'
const ics =
  'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:series\r\nDTSTART:20270101T120000Z\r\nDTEND:20270101T130000Z\r\nSUMMARY:Lunch\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n'

function setup(etag = '"v1"') {
  const client = {
    collections: vi.fn(async () => [
      { href: 'https://dav.example/cal/', name: 'Work', writable: true, token: 't' },
    ]),
    list: vi.fn(async () => [{ href, etag }]),
    get: vi.fn(async () => ({ ics, etag })),
    sync: vi.fn(async () => 'unsupported' as const),
    put: vi.fn(async () => undefined),
    remove: vi.fn(async () => undefined),
  }
  const ctx = {
    refreshProviderSync: vi.fn(
      async (_binding, adapter) =>
        (
          await adapter.refresh({
            cursor: null,
            previous: null,
            signal: new AbortController().signal,
          })
        ).value,
    ),
    providerSyncRead: vi.fn(async () => ({
      value: { collections: { 'https://dav.example/cal/': { events: { [href]: { ics, etag } } } } },
      cursor: null,
    })),
  }
  const operations = caldavOperations({
    scope,
    binding: { bindingId: 'bind', resources: {} },
    client: client as never,
    ctx: ctx as never,
    writable: true,
  })
  return { client, operations }
}

describe('CalDAV provider', () => {
  it('uses stable href identities and rejects stale event revisions without a write', async () => {
    const { client, operations } = setup()
    const stale = await operations.updateEvent!(
      {
        calendarId: eventId('https://dav.example/cal/'),
        eventId: eventId(href),
        expectedRevision: revision(href, '"old"'),
        event: { title: 'Changed' },
      },
      new AbortController().signal,
    )
    expect(stale).toMatchObject({ ok: false, error: { code: 'conflict' } })
    expect(client.put).not.toHaveBeenCalled()
  })

  it('reads the selected range from the complete ETag fallback snapshot', async () => {
    const { operations, client } = setup()
    const result = await operations.events!(
      {
        calendarId: eventId('https://dav.example/cal/'),
        from: '2027-01-01T00:00:00Z',
        to: '2027-01-02T00:00:00Z',
      },
      new AbortController().signal,
    )
    expect(result.ok && result.value.items).toMatchObject([{ title: 'Lunch', id: eventId(href) }])
    expect(client.list).toHaveBeenCalledOnce()
  })
})
