import https from 'node:https'
import { readFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type {
  MainPlugin,
  PluginCtx,
  ProviderServiceKind,
  ProviderRegistration,
} from '../../../main/plugin-api'
import type { Config, Discovery, Overview } from '../shared/discovery'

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

const config: Config = {
  server: 'https://mail.example.test',
  username: 'ada',
  endpoints: { mail: 'https://mail.example.test/jmap' },
}
const result: Discovery = {
  accounts: [
    {
      kind: 'mail',
      identity: 'stable-id',
      label: 'Ada mail',
      endpoint: 'https://mail.example.test/jmap',
    },
  ],
  failures: {},
}

type CapabilityEntry = {
  params(raw: unknown): unknown
  run(context: never, params: never): Promise<unknown>
}

function harness(displayed = () => true, shared = false) {
  const table: Record<string, CapabilityEntry> = {}
  const grants = new Map<string, string>()
  const metadata = new Map<string, string>()
  const bindings = new Map<string, ProviderServiceKind>()
  const services = new Set<string>()
  const activation = new AbortController()
  let calendar: ProviderRegistration<'calendar'> | undefined
  const ctx = {
    remote: 'ada/notes',
    registerCalendarProvider: (provider: ProviderRegistration<'calendar'>) => {
      calendar = provider
      return () => {
        calendar = undefined
      }
    },
    registerContactProvider: ({ account }: ProviderRegistration<'contacts'>) => {
      services.add(account)
      return () => services.delete(account)
    },
    registerMailProvider: ({ account }: { account: string }) => {
      services.add(account)
      return () => services.delete(account)
    },
    activationSignal: activation.signal,
    presentationLease: () => displayed,
    register: (_namespaces: readonly string[], entries: Record<string, CapabilityEntry>) => {
      Object.assign(table, entries)
      return () => undefined
    },
    providerBindings: async () =>
      [...bindings].map(([account, kind]) => ({
        kind,
        account,
        bindingId: 'binding',
        resources: {},
      })),
    providerAccountSecret: async (_kind: ProviderServiceKind, id: string) => {
      const secret = grants.get(id)
      return secret ? { secret, revision: 'r1' } : null
    },
    providerAccountMetadata: async (id: string) => metadata.get(id) ?? null,
    revokeProviderAccount: async (id: string, _revision: string, value?: string) => {
      grants.delete(id)
      if (value) metadata.set(id, value)
    },
    providerAccountBindings: async (id: string) =>
      bindings.has(id)
        ? [
            { remote: 'ada/notes', kind: bindings.get(id)!, bindingId: 'binding' },
            ...(shared ? [{ remote: 'ada/work', kind: 'mail', bindingId: 'other' }] : []),
          ]
        : [],
    providerAccounts: async () => [...grants].map(([id]) => ({ account: id, connected: true })),
    registerProviderAccount: async (id: string, secret: string) => {
      if (grants.has(id)) throw new Error('provider account is already registered')
      grants.set(id, secret)
    },
    reconnectProviderAccount: async (id: string, secret: string) => {
      if (!grants.has(id)) throw new Error('provider account is not registered')
      grants.set(id, secret)
    },
    bindProviderAccount: async (kind: ProviderServiceKind, id: string) => {
      bindings.set(id, kind)
    },
    unlinkProviderAccount: async (kind: ProviderServiceKind, id: string) => {
      if (bindings.get(id) === kind) bindings.delete(id)
    },
    removeProviderAccount: async (id: string) => {
      grants.delete(id)
      bindings.delete(id)
    },
  } as unknown as PluginCtx
  const dispose = (openStandardsMain as MainPlugin).activate?.(ctx)
  const invoke = async (name: string, input?: unknown) => {
    const capability = table[name]
    if (!capability) throw new Error(`Missing capability: ${name}`)
    return capability.run({} as never, capability.params(input) as never)
  }
  return {
    invoke,
    grants,
    bindings,
    services,
    calendar: () => calendar,
    disable: async () => {
      activation.abort()
      const stop = await dispose
      if (stop) await stop()
    },
  }
}

beforeEach(() => {
  mocks.confirm.mockReset().mockResolvedValue({ response: 0 })
  mocks.readText.mockReset().mockReturnValue('app-password')
  mocks.discover.mockReset().mockResolvedValue(result)
})

afterEach(() => vi.clearAllMocks())

it('does not read the clipboard after switching vaults during confirmation', async () => {
  let displayed = true
  const app = harness(() => displayed)
  mocks.confirm.mockImplementationOnce(async () => {
    displayed = false
    return { response: 0 }
  })
  await app.invoke('open-standards.connect', config)
  expect(mocks.readText).not.toHaveBeenCalled()
})

it('requires confirmation before reading credentials', async () => {
  mocks.confirm.mockResolvedValueOnce({ response: 1 })
  const instance = harness()
  await instance.invoke('open-standards.connect', config)
  expect(mocks.readText).not.toHaveBeenCalled()
  expect(instance.grants.size).toBe(0)
  expect(mocks.discover).not.toHaveBeenCalled()
})

it('activates, reloads, reconnects without replacing a failed connection, then unlinks', async () => {
  const first = harness()
  expect(await first.invoke('open-standards.list')).toEqual({ connections: [], failures: {} })
  expect(mocks.discover).not.toHaveBeenCalled()
  await first.invoke('open-standards.connect', config)
  const [account] = [...first.bindings.keys()] as [string]
  expect(first.services.has(account)).toBe(true)
  expect(first.grants.has(account)).toBe(true)
  expect(first.bindings.get(account)).toBe('mail')

  const restarted = harness()
  restarted.grants.set(account, first.grants.get(account)!)
  restarted.bindings.set(account, 'mail')
  const listed = (await restarted.invoke('open-standards.list')) as {
    connections: { account: string; label: string }[]
  }
  expect(listed.connections).toEqual([
    {
      account,
      kind: 'mail',
      label: 'Ada mail',
      username: 'ada',
      origin: 'https://mail.example.test',
      connected: true,
    },
  ])

  const prior = restarted.grants.get(account)
  mocks.discover.mockResolvedValueOnce({ accounts: [], failures: { mail: 'credentials' } })
  await restarted.invoke('open-standards.reconnect', { account })
  expect(restarted.grants.get(account)).toBe(prior)

  mocks.discover.mockResolvedValueOnce({
    accounts: [{ ...result.accounts[0], identity: 'different' }],
    failures: {},
  })
  expect(await restarted.invoke('open-standards.reconnect', { account })).toMatchObject({
    failures: { mail: 'invalid-response' },
  })
  expect(restarted.grants.get(account)).toBe(prior)
  mocks.readText.mockReturnValue('replacement-password')
  await restarted.invoke('open-standards.reconnect', { account })
  expect(JSON.parse(restarted.grants.get(account)!).password).toBe('replacement-password')
  expect(mocks.discover).toHaveBeenLastCalledWith(
    { username: 'ada', endpoints: { mail: 'https://mail.example.test/jmap' } },
    'replacement-password',
    expect.any(AbortSignal),
  )

  const impact = (await restarted.invoke('open-standards.preview', { account })) as {
    bindings: { bindingId: string; remote: string }[]
    label: string
  }
  expect(impact).toMatchObject({ label: 'Ada mail', bindings: [{ remote: 'ada/notes' }] })
  await expect(
    restarted.invoke('open-standards.unlink', { account, bindingId: 'stale-binding' }),
  ).rejects.toThrow()
  expect(restarted.bindings.has(account)).toBe(true)
  await restarted.invoke('open-standards.unlink', {
    account,
    bindingId: impact.bindings[0]!.bindingId,
  })
  expect(restarted.bindings.has(account)).toBe(false)
})

it('isolates same-host mail endpoints and replaces only the verified grant across services', async () => {
  const cert = readFileSync(new URL('./fixtures/server.crt', import.meta.url))
  const key = readFileSync(new URL('./fixtures/server.key', import.meta.url))
  const original = https.globalAgent.options.ca
  const actual = await vi.importActual<typeof import('../main/discovery')>('../main/discovery')
  mocks.discover.mockImplementation(actual.discover)
  let accepted = 'app-password'
  const visited: string[] = []
  const servers = ['mail', 'contacts'].map((kind) =>
    https.createServer({ cert, key }, (req, res) => {
      visited.push(req.url!)
      if (
        req.headers.authorization !==
        'Basic ' + Buffer.from('ada:' + accepted).toString('base64')
      )
        return res.writeHead(401).end()
      if (kind === 'contacts')
        return res
          .writeHead(207)
          .end(
            '<d:multistatus xmlns:d="DAV:" xmlns:a="urn:ietf:params:xml:ns:carddav"><d:response><d:propstat><d:prop><a:addressbook-home-set><d:href>/home/</d:href></a:addressbook-home-set></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>',
          )
      res.end(
        JSON.stringify({
          accounts: {
            same: { name: req.url, accountCapabilities: { 'urn:ietf:params:jmap:mail': {} } },
          },
        }),
      )
    }),
  )
  try {
    https.globalAgent.options.ca = cert
    const [mail, contacts] = await Promise.all(
      servers.map(async (server) => {
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
        return 'https://localhost:' + (server.address() as AddressInfo).port
      }),
    )
    const app = harness()
    await app.invoke('open-standards.list')
    expect(visited).toEqual([])
    const connect = (path: string) =>
      app.invoke('open-standards.connect', {
        username: 'ada',
        endpoints: { mail: mail + path, contacts: contacts + '/dav' },
      }) as Promise<Overview>
    const first = await connect('/first')
    expect(first.connections.map((c) => c.origin).sort()).toEqual([mail, contacts].sort())
    expect(app.services.has(first.connections.find((c) => c.kind === 'contacts')!.account)).toBe(
      true,
    )
    const account = first.connections.find((c) => c.kind === 'mail')!.account
    const previous = app.grants.get(account)
    expect((await connect('/second')).connections).toHaveLength(3)
    accepted = 'replacement'
    expect(await app.invoke('open-standards.reconnect', { account })).toMatchObject({
      failures: { mail: 'credentials' },
    })
    expect(app.grants.get(account)).toBe(previous)
    mocks.readText.mockReturnValue(accepted)
    expect(await app.invoke('open-standards.reconnect', { account })).toMatchObject({
      failures: {},
    })
    expect(visited.slice(-2)).toEqual(['/first', '/first'])
    expect(JSON.parse(app.grants.get(account)!).password).toBe(accepted)
  } finally {
    https.globalAgent.options.ca = original
    await Promise.all(servers.map((s) => new Promise<void>((resolve) => s.close(() => resolve()))))
  }
})

it('withdraws the only calendar and prevents even retained operations from reaching DAV after disablement', async () => {
  const instance = harness()
  const requests: string[] = []
  const cert = readFileSync(new URL('./fixtures/server.crt', import.meta.url))
  const key = readFileSync(new URL('./fixtures/server.key', import.meta.url))
  const server = https.createServer({ cert, key }, (req, res) => {
    requests.push(req.method!)
    res
      .writeHead(207)
      .end(
        '<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:response><d:href>/home/work/</d:href><d:propstat><d:prop><d:resourcetype><d:collection/><c:calendar/></d:resourcetype><d:displayname>Work</d:displayname></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>',
      )
  })
  const ca = https.globalAgent.options.ca
  try {
    https.globalAgent.options.ca = cert
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const endpoint = 'https://localhost:' + (server.address() as AddressInfo).port + '/home/'
    mocks.discover.mockResolvedValueOnce({
      accounts: [{ kind: 'calendar', endpoint, label: 'Work', identity: 'ada' }],
      failures: {},
    })
    await instance.invoke('open-standards.connect', {
      username: 'ada',
      endpoints: { calendar: endpoint },
    })
    expect(instance.services.size).toBe(0)
    const operations = instance.calendar()!.operations
    const signal = new AbortController().signal
    expect(await operations.calendars!({}, signal)).toMatchObject({
      ok: true,
      value: [{ name: 'Work' }],
    })
    await instance.disable()
    expect(instance.calendar()).toBeUndefined()
    expect(await operations.calendars!({}, signal)).toMatchObject({ ok: false })
    expect(requests).toEqual(['PROPFIND'])
  } finally {
    https.globalAgent.options.ca = ca
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

it.each(['connect', 'reconnect'])(
  'keeps the existing shared password when replacement is cancelled during %s',
  async (verb) => {
    const app = harness(() => true, true)
    await app.invoke('open-standards.connect', config)
    const [account] = app.grants.keys()
    const before = app.grants.get(account!)
    mocks.readText.mockReturnValue('different')
    mocks.confirm.mockResolvedValueOnce({ response: 0 }).mockResolvedValueOnce({ response: 1 })
    await app.invoke('open-standards.' + verb, verb === 'connect' ? config : { account })
    expect(mocks.confirm).toHaveBeenLastCalledWith(
      expect.objectContaining({ detail: expect.stringMatching(/ada\/notes.*ada\/work/) }),
    )
    expect(app.grants.get(account!)).toEqual(before)
  },
)
