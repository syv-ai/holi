import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { it, expect, vi } from 'vitest'
import type {
  ProviderOperation,
  ProviderRequest,
  ProviderServiceKind,
} from '../src/main/plugin-api'
import type { Overview } from '../src/plugins/open-standards/shared/discovery'
import { standardsHost } from './helpers/standards-host'
import { startStalwart } from './stalwart-server'

const clipboard = vi.hoisted(() => ({ readText: vi.fn<() => string>() }))
vi.mock('electron', () => ({
  dialog: { showMessageBox: async () => ({ response: 0 }) },
  clipboard,
}))

it.runIf(process.env.HOLI_STALWART_TEST === '1')(
  'exchanges local mail, events and contacts with isolated Stalwart',
  async ({ onTestFinished, signal }) => {
    const root = await mkdtemp(join(tmpdir(), 'holi-interop-'))
    onTestFinished(() => rm(root, { recursive: true, force: true }))
    const server = await startStalwart({ onTestFinished, signal })
    let host = await standardsHost(root)
    onTestFinished(() => host.close())
    const connect = async (username: string) =>
      (await host.invoke('open-standards.connect', {
        server: server.origin,
        username,
        endpoints: {},
      })) as Overview
    clipboard.readText.mockReturnValue(server.password)
    await expect(connect('alice@example.org')).rejects.toThrow()
    expect(server.requests()).toBe(0)
    await host.enable(true)
    expect(server.requests()).toBe(0)
    const alice = await connect('alice@example.org')
    expect(alice.failures).toEqual({})
    clipboard.readText.mockReturnValue(server.bobPassword)
    const both = await connect('bob@example.org')
    expect(both.failures).toEqual({})
    const bob = both.connections.filter(
      (item) => !alice.connections.some((a) => a.account === item.account),
    )
    function user(accounts: Overview['connections']) {
      expect(accounts.map((x) => x.kind).sort()).toEqual(['calendar', 'contacts', 'mail'])
      const account = (kind: ProviderServiceKind) =>
        accounts.find((item) => item.kind === kind)!.account
      async function run<K extends ProviderServiceKind, O extends ProviderOperation<K>>(
        kind: K,
        op: O,
        request: ProviderRequest<K, O>,
      ) {
        const result = await host
          .ctx()
          .executeProvider(kind, 'open-standards', account(kind), op, request)
        if (!result.ok) throw Error(op + ': ' + JSON.stringify(result.error))
        return result.value
      }
      return {
        account,
        run,
        async send(address: string, subject: string) {
          await run('mail', 'send', {
            draft: {
              to: [{ address }],
              cc: [],
              bcc: [],
              subject,
              bodyText: subject,
              attachments: [],
            },
          })
        },
        async inbox() {
          const folders = await run('mail', 'folders', {})
          const folderId = folders.find((f) => f.role === 'inbox')!.id
          return (await run('mail', 'threads', { folderId })).items.map((t) => t.subject)
        },
        async contacts() {
          const books = await run('contacts', 'addressBooks', {})
          expect(books.length).toBeGreaterThan(0)
          return (await run('contacts', 'contacts', { addressBookId: books[0]! })).items.map(
            (c) => c.name,
          )
        },
      }
    }
    const a = user(alice.connections)
    const b = user(bob)
    await a.send('bob@example.org', 'Local delivery')
    await vi.waitFor(async () => expect(await b.inbox()).toEqual(['Local delivery']), {
      timeout: 15000,
      interval: 400,
    })
    expect(await a.inbox()).toEqual([])
    await b.send('alice@example.org', 'Acknowledged')
    await vi.waitFor(async () => expect(await a.inbox()).toEqual(['Acknowledged']), {
      timeout: 15000,
      interval: 400,
    })
    const calendarId = (await a.run('calendar', 'calendars', {}))[0]!.id
    const event = await a.run('calendar', 'createEvent', {
      calendarId,
      event: {
        title: 'Original',
        time: { kind: 'all-day', startDate: '2027-01-05', endDate: '2027-01-06' },
        attendees: [],
      },
    })
    const events = async (client: ReturnType<typeof user>, id: string) =>
      (
        await client.run('calendar', 'events', {
          calendarId: id,
          from: '2027-01-01T00:00:00Z',
          to: '2027-01-10T00:00:00Z',
        })
      ).items
    const observed = (await events(a, calendarId)).find((item) => item.id === event.id)
    expect(observed?.title).toBe('Original')
    await a.run('calendar', 'updateEvent', {
      calendarId,
      eventId: event.id,
      expectedRevision: observed!.revision,
      event: { title: 'Updated' },
    })
    expect(await events(a, calendarId)).toMatchObject([{ title: 'Updated' }])
    const bobCalendar = (await b.run('calendar', 'calendars', {}))[0]!.id
    expect(await events(b, bobCalendar)).toEqual([])
    await server.putContact('Zoë')
    expect(await a.contacts()).toEqual(['Zoë'])
    expect(await b.contacts()).toEqual([])
    await host.close()
    await server.restart()
    await server.putContact('Zoë Li')
    host = await standardsHost(root)
    await host.enable(true)
    await vi.waitFor(async () => expect(await host.ctx().contactProviders()).toHaveLength(2), {
      timeout: 5000,
    })
    expect(await a.contacts()).toEqual(['Zoë Li'])
    expect(await events(a, calendarId)).toMatchObject([{ title: 'Updated' }])
    clipboard.readText.mockReturnValue(server.password)
    const next = await server.rotateAlice()
    const reconnect = (kind: ProviderServiceKind = 'mail') =>
      host.invoke('open-standards.reconnect', { account: a.account(kind) })
    expect(await reconnect()).toMatchObject({ failures: { mail: 'credentials' } })
    expect(await b.inbox()).toEqual(['Local delivery'])
    expect(
      await host.ctx().executeProvider('mail', 'open-standards', a.account('mail'), 'folders', {}),
    ).toMatchObject({ ok: false, error: { code: 'revoked' } })
    expect(
      await host
        .ctx()
        .executeProvider('calendar', 'open-standards', a.account('calendar'), 'calendars', {}),
    ).toMatchObject({ ok: false, error: { code: 'revoked' } })
    expect(
      await host
        .ctx()
        .executeProvider('contacts', 'open-standards', a.account('contacts'), 'addressBooks', {}),
    ).toMatchObject({ ok: false, error: { code: 'revoked' } })
    const rejected = server.requests()
    expect(await host.ctx().mailProviders()).toHaveLength(1)
    expect(await host.ctx().calendarProviders()).toHaveLength(1)
    expect(await host.ctx().contactProviders()).toHaveLength(1)
    expect(
      (await host.ctx().executeProvider('mail', 'open-standards', a.account('mail'), 'folders', {}))
        .ok,
    ).toBe(false)
    expect(server.requests()).toBe(rejected)
    expect(await b.inbox()).toEqual(['Local delivery'])
    const stale = host.ctx()
    await host.enable(false)
    const stopped = server.requests()
    expect(stale.activationSignal.aborted).toBe(true)
    await expect(reconnect()).rejects.toThrow()
    expect(
      (await stale.executeProvider('mail', 'open-standards', a.account('mail'), 'folders', {})).ok,
    ).toBe(false)
    expect(server.requests()).toBe(stopped)
    await host.enable(true)
    clipboard.readText.mockReturnValue(next)
    for (const { kind } of alice.connections)
      expect(((await reconnect(kind)) as Overview).failures).toEqual({})
    expect(await a.contacts()).toEqual(['Zoë Li'])
    expect(await events(a, calendarId)).toMatchObject([{ title: 'Updated' }])
    expect(await a.inbox()).toEqual(['Acknowledged'])
  },
  120000,
)
