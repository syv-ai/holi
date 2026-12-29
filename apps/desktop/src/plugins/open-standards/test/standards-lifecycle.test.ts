import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { MainPlugin, PluginCtx, ProviderServiceKind } from '../../../main/plugin-api'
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
vi.mock('../main/discovery', () => ({ discover: mocks.discover }))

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
const account = 'mail:https://mail.example.test:stable-id'

type CapabilityEntry = {
  params(raw: unknown): unknown
  run(context: never, params: never): Promise<unknown>
}

function harness() {
  const table: Record<string, CapabilityEntry> = {}
  const grants = new Map<string, string>()
  const bindings = new Map<string, ProviderServiceKind>()
  const ctx = {
    activationSignal: new AbortController().signal,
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
  } as unknown as PluginCtx
  ;(openStandardsMain as MainPlugin).activate?.(ctx)
  const invoke = async (name: string, input?: unknown) => {
    const capability = table[name]
    if (!capability) throw new Error(`Missing capability: ${name}`)
    return capability.run({} as never, capability.params(input) as never)
  }
  return { invoke, grants, bindings }
}

beforeEach(() => {
  mocks.confirm.mockReset().mockResolvedValue({ response: 0 })
  mocks.readText.mockReset().mockReturnValue('app-password')
  mocks.discover.mockReset().mockResolvedValue(result)
})

afterEach(() => vi.clearAllMocks())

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
  await first.invoke('open-standards.connect', config)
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
      origin: 'https://mail.example.test',
      connected: true,
    },
  ])

  const prior = restarted.grants.get(account)
  mocks.discover.mockResolvedValueOnce({ accounts: [], failures: { mail: 'credentials' } })
  await restarted.invoke('open-standards.reconnect', { account })
  expect(restarted.grants.get(account)).toBe(prior)

  mocks.readText.mockReturnValue('replacement-password')
  await restarted.invoke('open-standards.reconnect', { account })
  expect(JSON.parse(restarted.grants.get(account)!).password).toBe('replacement-password')
  expect(mocks.discover).toHaveBeenLastCalledWith(
    { username: 'ada', endpoints: { mail: 'https://mail.example.test/jmap' } },
    'replacement-password',
    expect.any(AbortSignal),
  )

  await restarted.invoke('open-standards.unlink', { account })
  expect(restarted.bindings.has(account)).toBe(false)
})
