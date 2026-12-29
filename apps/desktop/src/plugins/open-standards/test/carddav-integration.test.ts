import https from 'node:https'
import { readFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { afterEach, expect, it, vi } from 'vitest'
import type { MainPlugin, PluginCtx, ProviderRegistration } from '../../../main/plugin-api'
import type { Config, Discovery } from '../shared/discovery'

const mocks = vi.hoisted(() => ({
  confirm: vi.fn(async () => ({ response: 0 })),
  readText: vi.fn(() => 'app-password'),
  discover: vi.fn(),
}))

vi.mock('electron', () => ({
  dialog: { showMessageBox: mocks.confirm },
  clipboard: { readText: mocks.readText },
}))
vi.mock('../main/discovery', async (original) => ({
  ...(await original<typeof import('../main/discovery')>()),
  discover: mocks.discover,
}))

import { openStandardsMain } from '../main'
import { addressBookId } from '../main/carddav-sync'

const cert = readFileSync(new URL('./fixtures/server.crt', import.meta.url))
const key = readFileSync(new URL('./fixtures/server.key', import.meta.url))
const originalCa = https.globalAgent.options.ca
const servers: ReturnType<typeof https.createServer>[] = []
const config: Config = { server: 'https://contacts.example.test', username: 'ada', endpoints: {} }
const vcard = (name: string, emails: string[]) =>
  [
    'BEGIN:VCARD',
    'VERSION:3.0',
    `FN:${name}`,
    ...emails.map((email) => `EMAIL:${email}`),
    'END:VCARD',
    '',
  ].join('\r\n')

function response(path: string, props: string, status = 'HTTP/1.1 200 OK') {
  return `<d:response><d:href>${path}</d:href><d:propstat><d:prop>${props}</d:prop><d:status>${status}</d:status></d:propstat></d:response>`
}

function multistatus(content: string) {
  return `<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:carddav">${content}</d:multistatus>`
}

async function serve(handler: Parameters<typeof https.createServer>[1]) {
  const server = https.createServer({ cert, key }, handler)
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return `https://localhost:${(server.address() as AddressInfo).port}`
}

function harness() {
  const table: Record<
    string,
    { params(raw: unknown): unknown; run(ctx: never, params: never): Promise<unknown> }
  > = {}
  const grants = new Map<string, { kind: 'contacts'; secret: string; revision: string }>()
  const bindings = new Map<string, string>()
  const activation = new AbortController()
  const providers = new Map<string, ProviderRegistration<'contacts'>>()
  const snapshots = new Map<string, { value: unknown; cursor: string | null }>()
  const ctx = {
    remote: 'ada/notes',
    activationSignal: activation.signal,
    presentationLease: () => () => true,
    register: (_namespaces: readonly string[], entries: typeof table) => {
      Object.assign(table, entries)
      return () => undefined
    },
    registerContactProvider: (provider: ProviderRegistration<'contacts'>) => {
      providers.set(provider.account, provider)
      return () => providers.delete(provider.account)
    },
    providerBindings: async () =>
      [...bindings].map(([account, bindingId]) => ({
        kind: 'contacts' as const,
        account,
        bindingId,
        resources: {},
      })),
    providerAccountSecret: async (_kind: string, account: string) => grants.get(account) ?? null,
    providerAccounts: async () =>
      [...grants.keys()].map((account) => ({ account, connected: true })),
    registerProviderAccount: async (account: string, secret: string) =>
      grants.set(account, { kind: 'contacts', secret, revision: 'r1' }),
    bindProviderAccount: async (_kind: string, account: string) =>
      bindings.set(account, `binding-${account}`),
    unlinkProviderAccount: async (_kind: string, account: string) => bindings.delete(account),
    providerSyncRead: async (binding: { account: string }) =>
      snapshots.get(binding.account) ?? null,
    refreshProviderSync: async (
      binding: { account: string },
      adapter: {
        refresh(input: {
          previous: unknown
          cursor: string | null
          signal: AbortSignal
        }): Promise<{ value: unknown; cursor: string }>
      },
      signal: AbortSignal,
    ) => {
      const previous = snapshots.get(binding.account) ?? { value: null, cursor: null }
      try {
        const refreshed = await adapter.refresh({
          previous: previous.value,
          cursor: previous.cursor,
          signal,
        })
        snapshots.set(binding.account, refreshed)
        return refreshed.value
      } catch {
        return null
      }
    },
  } as unknown as PluginCtx
  const stop = (openStandardsMain as MainPlugin).activate?.(ctx)
  return {
    invoke: async (name: string, input?: unknown) => {
      const capability = table[name]
      if (!capability) throw new Error(`Missing capability: ${name}`)
      return capability.run({} as never, capability.params(input) as never)
    },
    providers,
    async disable() {
      activation.abort()
      await (
        await stop
      )?.()
    },
  }
}

afterEach(async () => {
  https.globalAgent.options.ca = originalCa
  await Promise.all(
    servers
      .splice(0)
      .map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  )
  vi.clearAllMocks()
})

it('registers address-book-only accounts, preserves vCards, scopes contacts, and withdraws on disable', async () => {
  https.globalAgent.options.ca = cert
  const books = ['/dav/one/', '/dav/two/', '/dav/secret/']
  const cards = new Map([
    ['/dav/one/a.vcf', vcard('Zoë Example', ['zoe@example.test', 'z@example.test'])],
    ['/dav/one/b.vcf', vcard('Zoë Example', ['second@example.test'])],
    ['/dav/two/c.vcf', vcard('Zoë Example', ['other@example.test'])],
  ])
  let token = 'one'
  let reports = 0
  let invalidToken = true
  let offline = false
  let deniedSync = false
  const requests: string[] = []
  const origin = await serve((request, result) => {
    const path = new URL(request.url!, 'https://localhost').pathname
    requests.push(`${request.method} ${path}`)
    if (offline) return result.writeHead(503).end()
    if (request.method === 'PROPFIND' && path === '/dav/') {
      return result
        .writeHead(207)
        .end(
          multistatus(
            books
              .map((book, index) =>
                index === 1
                  ? `<d:response><d:href>${book}</d:href><d:propstat><d:prop><d:sync-token/></d:prop><d:status>HTTP/1.1 403 Forbidden</d:status></d:propstat><d:propstat><d:prop><d:resourcetype><d:collection/><c:addressbook/></d:resourcetype><d:current-user-privilege-set><d:privilege><d:read/></d:privilege></d:current-user-privilege-set></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`
                  : response(
                      book,
                      `<d:resourcetype><d:collection/><c:addressbook/></d:resourcetype><d:sync-token>${token}</d:sync-token>${index === 2 ? '' : '<d:current-user-privilege-set><d:privilege><d:read/></d:privilege><d:privilege><d:write/></d:privilege></d:current-user-privilege-set>'}`,
                    ),
              )
              .join(''),
          ),
        )
    }
    if (request.method === 'PROPFIND' && books.includes(path)) {
      return result.writeHead(207).end(
        multistatus(
          [...cards]
            .filter(([href]) => href.startsWith(path))
            .map(([href], index) => response(href, `<d:getetag>"${index}-${token}"</d:getetag>`))
            .join(''),
        ),
      )
    }
    if (request.method === 'REPORT') {
      reports++
      if (deniedSync)
        return result.writeHead(403).end('<d:error xmlns:d="DAV:"><d:need-privileges/></d:error>')
      if (invalidToken) {
        invalidToken = false
        return result.writeHead(403).end('<d:error xmlns:d="DAV:"><d:valid-sync-token/></d:error>')
      }
      token = 'two'
      const changes =
        path === '/dav/one/'
          ? `${response('/dav/one/a.vcf', '<d:getetag>"edited"</d:getetag>')}<d:response><d:href>/dav/one/b.vcf</d:href><d:status>HTTP/1.1 404 Not Found</d:status></d:response>`
          : response('/dav/two/c.vcf', '<d:getetag>"other"</d:getetag>')
      return result
        .writeHead(207)
        .end(multistatus(`<d:sync-token>${token}</d:sync-token>${changes}`))
    }
    if (request.method === 'GET') {
      const body = cards.get(path)
      return body
        ? result.writeHead(200, { etag: '"card"' }).end(body)
        : result.writeHead(404).end()
    }
    result.writeHead(405).end()
  })
  mocks.discover.mockResolvedValue({
    accounts: [
      { kind: 'contacts', identity: 'ada', endpoint: `${origin}/dav/`, label: 'Address books' },
      { kind: 'contacts', identity: 'grace', endpoint: `${origin}/dav/`, label: 'Other account' },
    ],
    failures: {},
  } satisfies Discovery)
  const app = harness()
  const connected = await app.invoke('open-standards.connect', {
    ...config,
    endpoints: { contacts: `${origin}/dav/` },
  })
  const accounts = [...app.providers.values()]
  expect(connected).toMatchObject({
    connections: expect.arrayContaining([expect.objectContaining({ kind: 'contacts' })]),
  })
  expect(accounts, JSON.stringify({ connected, bindings: [...app.providers.keys()] })).toHaveLength(
    2,
  )
  expect(app.providers.size).toBe(2)
  const account = [...app.providers.keys()][0]!
  const operations = app.providers.get(account)!.operations
  const signal = new AbortController().signal
  const listedBooks = await operations.addressBooks!({}, signal)
  expect(listedBooks).toMatchObject({ ok: true, value: expect.any(Array) })
  if (!listedBooks.ok) throw new Error('address-book discovery failed')
  const bookId = addressBookId(`${origin}/dav/one/`)
  expect(listedBooks.value).toContain(bookId)
  const first = await operations.contacts!({ addressBookId: bookId }, signal)
  expect(first).toMatchObject({
    ok: true,
    value: {
      items: expect.arrayContaining([
        expect.objectContaining({
          name: 'Zoë Example',
          addresses: [{ address: 'zoe@example.test' }, { address: 'z@example.test' }],
        }),
      ]),
    },
  })
  if (!first.ok) throw new Error('contact read failed')
  expect(first.value.items.filter((item) => item.name === 'Zoë Example')).toHaveLength(2)
  const otherAccount = [...app.providers.keys()][1]!
  const otherBooks = await app.providers.get(otherAccount)!.operations.addressBooks!({}, signal)
  expect(otherBooks).toMatchObject({ ok: true })
  if (!otherBooks.ok) throw new Error('second account address-book discovery failed')
  const otherContacts = await app.providers.get(otherAccount)!.operations.contacts!(
    { addressBookId: otherBooks.value[0]! },
    signal,
  )
  expect(
    otherContacts.ok && otherContacts.value.items.every((item) => item.account === otherAccount),
  ).toBe(true)
  expect(listedBooks.value).toHaveLength(2)
  expect(requests.some((entry) => entry.includes('/dav/secret/'))).toBe(false)
  const readonlyBook = listedBooks.value[1]!
  const readonlyContacts = await operations.contacts!({ addressBookId: readonlyBook }, signal)
  expect(
    readonlyContacts,
    `${JSON.stringify(readonlyContacts)} ${JSON.stringify(requests)}`,
  ).toMatchObject({
    ok: true,
    value: { items: expect.any(Array) },
  })
  expect(Object.keys(operations).sort()).toEqual(['addressBooks', 'contacts'])
  expect(reports).toBeGreaterThan(0)
  cards.set('/dav/one/a.vcf', vcard('Updated Zoë', ['updated@example.test']))
  const refreshed = await operations.contacts!({ addressBookId: bookId }, signal)
  expect(refreshed).toMatchObject({ ok: true, value: { items: expect.any(Array) } })
  if (!refreshed.ok) throw new Error('contact refresh failed')
  expect(refreshed.value.items).toHaveLength(1)
  expect(refreshed.value.items[0]).toMatchObject({
    name: 'Updated Zoë',
    addresses: [{ address: 'updated@example.test' }],
  })
  offline = true
  expect(await operations.contacts!({ addressBookId: bookId }, signal)).toMatchObject({
    ok: false,
    error: { code: 'unavailable' },
  })
  offline = false
  const recovered = await operations.contacts!({ addressBookId: bookId }, signal)
  expect(recovered).toMatchObject({ ok: true, value: { items: expect.any(Array) } })
  deniedSync = true
  expect(await operations.contacts!({ addressBookId: bookId }, signal)).toMatchObject({
    ok: false,
    error: { code: 'permission-denied' },
  })
  await app.disable()
  const count = requests.length
  expect(await operations.contacts!({ addressBookId: bookId }, signal)).toMatchObject({ ok: false })
  expect(requests).toHaveLength(count)
})
