import https from 'node:https'
import { readFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { afterEach, expect, it, vi } from 'vitest'
import type { MainPlugin, PluginCtx, ProviderRegistration } from '../../../main/plugin-api'
import type { Discovery } from '../shared/discovery'

const mocks = vi.hoisted(() => ({
  confirm: vi.fn(async () => ({ response: 0 })),
  readText: vi.fn(() => 'secret'),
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

const cert = readFileSync(new URL('./fixtures/server.crt', import.meta.url))
const key = readFileSync(new URL('./fixtures/server.key', import.meta.url))
const originalCa = https.globalAgent.options.ca
const servers: ReturnType<typeof https.createServer>[] = []
const discovered: Discovery = {
  accounts: [
    {
      kind: 'mail',
      identity: 'jmap-account',
      label: 'Mail',
      endpoint: '',
      apiUrl: '',
      capabilities: {
        'urn:ietf:params:jmap:core': { maxObjectsInGet: 2, maxObjectsInSet: 2 },
        'urn:ietf:params:jmap:submission': {},
      },
      accountCapabilities: { 'urn:ietf:params:jmap:submission': {} },
    },
  ],
  failures: {},
}

type Operations = ProviderRegistration<'mail'>['operations']

function harness() {
  const activation = new AbortController()
  const grants = new Map<string, { secret: string; revision: string }>()
  const bindings = new Map<string, { kind: 'mail'; account: string; bindingId: string }>()
  const operations = new Map<string, Operations>()
  const pending = new Map<string, unknown[]>()
  const registered: Record<
    string,
    { params(raw: unknown): unknown; run(context: never, params: never): Promise<unknown> }
  > = {}
  const ctx = {
    remote: 'vault',
    activationSignal: activation.signal,
    presentationLease: () => () => true,
    log: vi.fn(),
    register: (_namespaces: readonly string[], entries: typeof registered) => {
      Object.assign(registered, entries)
      return () => Object.keys(entries).forEach((name) => delete registered[name])
    },
    providerAccountBindings: async (account: string) =>
      bindings.has(account) ? [{ remote: 'vault', kind: 'mail', bindingId: 'binding' }] : [],
    providerBindings: async () => [...bindings.values()],
    providerAccounts: async () =>
      [...grants.keys()].map((account) => ({ account, connected: true })),
    providerAccountSecret: async (_kind: string, account: string) => grants.get(account) ?? null,
    registerProviderAccount: async (account: string, secret: string) =>
      grants.set(account, { secret, revision: 'r1' }),
    reconnectProviderAccount: async (account: string, secret: string) =>
      grants.set(account, { secret, revision: 'r2' }),
    bindProviderAccount: async (_kind: string, account: string) =>
      bindings.set(account, { kind: 'mail', account, bindingId: 'binding' }),
    unlinkProviderAccount: async (_kind: string, account: string) => bindings.delete(account),
    registerMailProvider: ({
      account,
      operations: value,
    }: {
      account: string
      operations: Operations
    }) => {
      operations.set(account, value)
      return () => operations.delete(account)
    },
    providerSyncRead: async () => ({ value: null, cursor: null }),
    refreshProviderSync: async () => null,
    providerSyncPending: async (_kind: string, account: string) => pending.get(account) ?? [],
    setProviderSyncPending: async (_kind: string, account: string, value: unknown[]) =>
      pending.set(account, value),
  } as unknown as PluginCtx
  const dispose = (openStandardsMain as MainPlugin).activate!(ctx)
  const invoke = async (name: string, input?: unknown) => {
    const entry = registered[name]
    if (!entry) throw new Error(`Missing capability: ${name}`)
    return entry.run({} as never, entry.params(input) as never)
  }
  return { activation, bindings, dispose, grants, invoke, operations, pending }
}

async function server(
  handler: (
    method: string,
    args: Record<string, unknown>,
    response: import('node:http').ServerResponse,
  ) => void,
) {
  const instance = https.createServer({ cert, key }, (request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString()) as {
        methodCalls: [string, Record<string, unknown>, string][]
      }
      const [method, args] = body.methodCalls[0]!
      response.writeHead(200, { 'content-type': 'application/json' })
      handler(method, args, response)
    })
  })
  servers.push(instance)
  await new Promise<void>((resolve) => instance.listen(0, '127.0.0.1', resolve))
  return `https://localhost:${(instance.address() as AddressInfo).port}/jmap`
}

function answer(
  response: import('node:http').ServerResponse,
  method: string,
  value: Record<string, unknown>,
) {
  response.end(
    JSON.stringify({
      methodResponses: [[method, { accountId: 'jmap-account', ...value }, 'holi-0']],
    }),
  )
}

async function connect(app: ReturnType<typeof harness>, endpoint: string) {
  discovered.accounts[0]!.endpoint = endpoint
  discovered.accounts[0]!.apiUrl = endpoint
  mocks.discover.mockResolvedValue(discovered)
  await app.invoke('open-standards.connect', { username: 'ada', endpoints: { mail: endpoint } })
  const account = [...app.bindings.keys()][0]!
  const operations = app.operations.get(account)
  if (!operations) throw new Error('mail provider was not registered')
  return { account, operations }
}

afterEach(async () => {
  https.globalAgent.options.ca = originalCa
  await Promise.all(
    servers
      .splice(0)
      .map((instance) => new Promise<void>((resolve) => instance.close(() => resolve()))),
  )
  vi.clearAllMocks()
})

it('registers standalone JMAP mail and preserves unrelated memberships after a state conflict', async () => {
  https.globalAgent.options.ca = cert
  let attempt = 0
  let patch: Record<string, unknown> | undefined
  const endpoint = await server((method, args, response) => {
    let value: Record<string, unknown>
    if (method === 'Thread/get') value = { list: [{ id: 'thread', emailIds: ['email'] }] }
    else if (method === 'Email/get')
      value = {
        state: 's1',
        list: [{ id: 'email', mailboxIds: { inbox: true, label: true }, keywords: {} }],
      }
    else if (method === 'Mailbox/get')
      value = {
        list: [
          { id: 'inbox', role: 'inbox' },
          { id: 'archive', role: 'archive' },
        ],
      }
    else if (method === 'Email/set') {
      attempt++
      patch = args.update as Record<string, unknown>
      value =
        attempt === 1
          ? { notUpdated: { email: { type: 'stateMismatch' } } }
          : { updated: { email: null }, newState: 's2' }
    } else throw new Error(`Unexpected JMAP method ${method}`)
    response.end(
      JSON.stringify({
        methodResponses: [[method, { ...value, accountId: 'jmap-account' }, 'holi-0']],
      }),
    )
  })
  const app = harness()
  const { operations } = await connect(app, endpoint)
  expect(operations.triage).toBeTypeOf('function')
  const result = await operations.triage!(
    { threadId: 'thread', action: 'archive' },
    new AbortController().signal,
  )
  expect(result.ok).toBe(true)
  expect(attempt).toBe(2)
  expect(patch).toEqual({ email: { 'mailboxIds/inbox': null, 'mailboxIds/archive': true } })
  await (
    await app.dispose
  )?.()
})

it('refuses dispatch through a provider registered against an older grant revision', async () => {
  const app = harness()
  const endpoint = 'https://localhost:1/jmap'
  const { operations } = await connect(app, endpoint)
  const storedGrant = [...app.bindings.keys()][0]!
  app.grants.set(storedGrant, { secret: '{}', revision: 'r2' })
  const result = await operations.folders!({}, new AbortController().signal)
  expect(result.ok).toBe(false)
  if (!result.ok) expect(result.error.code).toBe('unavailable')
  await (
    await app.dispose
  )?.()
})

it('does not retry or automatically resubmit failed or uncertain submissions after reconnect', async () => {
  https.globalAgent.options.ca = cert
  let submission = 'rejected'
  let sends = 0
  const endpoint = await server((method, _args, response) => {
    if (method === 'Identity/get')
      return answer(response, method, { list: [{ id: 'identity', email: 'ada@example.test' }] })
    if (method === 'Email/get')
      return answer(response, method, {
        list: [{ id: 'draft', from: [{ email: 'ada@example.test' }], keywords: { $draft: true } }],
      })
    if (method === 'Mailbox/get')
      return answer(response, method, {
        list: [
          { id: 'sent', role: 'sent' },
          { id: 'drafts', role: 'drafts' },
        ],
      })
    if (method === 'EmailSubmission/set') {
      sends++
      if (submission === 'lost') return response.socket?.destroy()
      return answer(response, method, { notCreated: { submission: { type: 'overQuota' } } })
    }
    throw new Error(`Unexpected JMAP method ${method}`)
  })
  const app = harness()
  const { account, operations } = await connect(app, endpoint)
  const signal = new AbortController().signal
  const rejected = await operations.send!({ draftId: 'draft' }, signal)
  expect(rejected.ok).toBe(false)
  expect(sends).toBe(1)
  expect(app.pending.get(account)).toEqual([])
  submission = 'lost'
  const uncertain = await operations.send!({ draftId: 'draft' }, signal)
  expect(uncertain.ok).toBe(false)
  expect(sends).toBe(2)
  expect(app.pending.get(account)).toMatchObject([
    { kind: 'jmap-send', id: 'draft', status: 'uncertain' },
  ])
  await app.invoke('open-standards.reconnect', { account })
  expect(sends).toBe(2)
  const reactivated = app.operations.get(account)
  expect(reactivated?.send).toBeTypeOf('function')
  const blocked = await reactivated!.send!({ draftId: 'draft' }, signal)
  expect(blocked.ok).toBe(false)
  expect(sends).toBe(2)
  expect(app.pending.get(account)).toMatchObject([
    { kind: 'jmap-send', id: 'draft', status: 'uncertain' },
  ])
  await (
    await app.dispose
  )?.()
})

it('aborts in-flight JMAP reads and withdraws mail operations when disabled', async () => {
  https.globalAgent.options.ca = cert
  let started!: () => void
  const began = new Promise<void>((resolve) => {
    started = resolve
  })
  const endpoint = await server((_method, _args, response) => {
    started()
    response.socket?.on('close', () => undefined)
  })
  const app = harness()
  const { operations } = await connect(app, endpoint)
  const read = operations.folders!({}, app.activation.signal)
  await began
  app.activation.abort()
  await expect(read).resolves.toMatchObject({ ok: false })
  await (
    await app.dispose
  )?.()
  expect(app.operations.size).toBe(0)
})
