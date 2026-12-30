import {
  cap,
  CapabilityError,
  noParams,
  paramsObject,
  stringParam,
  type MainPlugin,
  type ProviderServiceKind,
} from '../../../main/plugin-api'
import { OPEN_STANDARDS_INFO } from '../info'
import type { AccountImpact, Config, Discovery, Overview } from '../shared/discovery'
import { createHash } from 'node:crypto'
import { discover, wellKnown } from './discovery'
import { reconcileStandardsAccount, registerStandardsProviders } from './provider-registration'

export type StoredCredential = {
  kind: ProviderServiceKind
  identity: string
  endpoint: string
  label: string
  config: Config
  password: string
  apiUrl?: string
  capabilities?: Record<string, unknown>
  accountCapabilities?: Record<string, unknown>
  isReadOnly?: boolean
}

type Connection = {
  kind: ProviderServiceKind
  label: string
  username: string
  origin: string
}

const kinds = ['mail', 'calendar', 'contacts'] as const
const namespaces = ['open-standards'] as const

export const openStandardsMain: MainPlugin = {
  info: OPEN_STANDARDS_INFO,
  activate(ctx) {
    const connections = new Map<string, Connection>()
    const overview = async (failures: Discovery['failures'] = {}): Promise<Overview> => ({
      connections: [...connections].map(([account, value]) => ({
        account,
        ...value,
        connected: true,
      })),
      failures,
    })
    const loadConnections = async () => {
      connections.clear()
      for (const binding of await ctx.providerBindings()) {
        if (!kinds.includes(binding.kind)) continue
        const grant = await ctx.providerAccountSecret(binding.kind, binding.account)
        const serialized = grant?.secret ?? (await ctx.providerAccountMetadata(binding.account))
        if (!serialized) continue
        try {
          const stored = JSON.parse(serialized) as StoredCredential
          if (stored.kind !== binding.kind || !stored.endpoint) continue
          connections.set(binding.account, {
            kind: stored.kind,
            label: stored.label,
            username: stored.config.username,
            origin: new URL(stored.endpoint).origin,
          })
        } catch {
          continue
        }
      }
    }
    const providers = registerStandardsProviders(ctx)
    const registered = ctx.register(namespaces, {
      'open-standards.list': cap({
        doors: ['ui'],
        params: noParams,
        run: async () => {
          await loadConnections()
          return overview()
        },
      }),
      'open-standards.connect': cap({
        doors: ['ui'],
        params: parseConfig,
        run: async (_input, config: Config) => connect(config),
      }),
      'open-standards.reconnect': cap({
        doors: ['ui'],
        params: (raw) => paramsObject(raw),
        run: async (_input, raw) => reconnect(stringParam(raw, 'account')),
      }),
      'open-standards.preview': cap({
        doors: ['ui'],
        params: (raw) => paramsObject(raw),
        run: async (_input, raw): Promise<AccountImpact> => {
          const account = stringParam(raw, 'account')
          await loadConnections()
          const item = connections.get(account)
          if (!item) throw new CapabilityError('NOT_FOUND', 'Account is no longer connected')
          const bindings = await ctx.providerAccountBindings(account)
          return {
            account,
            kind: item.kind,
            label: item.label,
            username: item.username,
            origin: item.origin,
            bindings: bindings.map(({ remote, kind, bindingId }) => ({ remote, kind, bindingId })),
          }
        },
      }),
      'open-standards.unlink': cap({
        doors: ['ui'],
        params: (raw) => paramsObject(raw),
        run: async (_input, raw) => {
          const account = stringParam(raw, 'account')
          const bindingId = stringParam(raw, 'bindingId')
          const binding = (await ctx.providerBindings()).find(
            (item) => item.account === account && item.bindingId === bindingId,
          )
          if (!binding)
            throw new CapabilityError('BAD_REQUEST', 'Connection changed. Reload accounts.')
          await ctx.unlinkProviderAccount(binding.kind, account, bindingId)
          await loadConnections()
          await providers.reconcile()
          return overview()
        },
      }),
      'open-standards.remove': cap({
        doors: ['ui'],
        params: (raw) => paramsObject(raw),
        run: async (_input, raw) => {
          const account = stringParam(raw, 'account')
          if (!Array.isArray(raw.expectedBindingIds))
            throw new CapabilityError('BAD_REQUEST', 'Inspect account bindings before removal')
          const expectedBindingIds = raw.expectedBindingIds.map((id) => {
            if (typeof id !== 'string')
              throw new CapabilityError('BAD_REQUEST', 'Invalid binding selection')
            return id
          })
          if (
            !(await ctx.providerBindings()).some(
              (b) => b.account === account && expectedBindingIds.includes(b.bindingId),
            )
          )
            throw new CapabilityError('BAD_REQUEST', 'Connection changed. Reload accounts.')
          await ctx.removeProviderAccount(account, expectedBindingIds)
          await loadConnections()
          await providers.reconcile()
          return overview()
        },
      }),
    })

    const readPassword = async (config: Config): Promise<string | null> => {
      const current = ctx.presentationLease()
      const origins = endpointOrigins(config)
      if (!current() || !(await confirm(origins)) || !current()) return null
      const { clipboard } = await import('electron')
      if (!current() || ctx.activationSignal.aborted) return null
      const password = clipboard.readText()
      if (!password) throw new Error('Copy the app password before connecting')
      return password
    }

    const replaceGrant = async (account: string, stored: StoredCredential) => {
      const current = ctx.presentationLease()
      const bindings = await ctx.providerAccountBindings(account)
      if (!current()) return false
      if (bindings.some((binding) => binding.remote !== ctx.remote)) {
        const { dialog } = await import('electron')
        if (!current()) return false
        const result = await dialog.showMessageBox({
          type: 'warning',
          buttons: ['Replace password', 'Cancel'],
          defaultId: 1,
          cancelId: 1,
          title: 'Shared account',
          message: `Replace the ${stored.kind} password for ${stored.config.username} at ${new URL(stored.endpoint).origin} (${account.slice(0, 10)})?`,
          detail:
            'Affected vaults: ' +
            [...new Set([ctx.remote, ...bindings.map((b) => b.remote)])].join(', '),
        })
        if (result.response !== 0 || !current()) return false
      }
      await ctx.reconnectProviderAccount(
        account,
        JSON.stringify(stored),
        bindings.map((b) => b.bindingId),
      )
      return true
    }

    const connect = async (config: Config): Promise<Overview> => {
      await loadConnections()
      const password = await readPassword(config)
      if (!password || ctx.activationSignal.aborted) return overview()
      const found = await discover(config, password, ctx.activationSignal)
      if (ctx.activationSignal.aborted) return overview()
      for (const account of found.accounts) {
        if (ctx.activationSignal.aborted) return overview(found.failures)
        const key = accountKey(account.kind, account.endpoint, account.identity, config.username)
        const start =
          config.endpoints[account.kind] ?? new URL(wellKnown[account.kind], config.server).href
        const stored: StoredCredential = {
          kind: account.kind,
          identity: account.identity,
          endpoint: account.endpoint,
          label: account.label,
          apiUrl: account.apiUrl,
          capabilities: account.capabilities,
          accountCapabilities: account.accountCapabilities,
          isReadOnly: account.isReadOnly,
          config: { username: config.username, endpoints: { [account.kind]: start } },
          password,
        }
        const states = await ctx.providerAccounts()
        const registeredAccount = states.find((item) => item.account === key)
        if (!registeredAccount) await ctx.registerProviderAccount(key, JSON.stringify(stored))
        else if (!(await replaceGrant(key, stored))) continue
        await ctx.bindProviderAccount(account.kind, key)
        connections.set(key, {
          kind: account.kind,
          label: account.label,
          username: config.username,
          origin: new URL(account.endpoint).origin,
        })
        await reconcileStandardsAccount(key)
      }
      await providers.reconcile()
      return overview(found.failures)
    }

    const reconnect = async (account: string): Promise<Overview> => {
      await loadConnections()
      const current = connections.get(account)
      if (!current) return overview()
      const grant = await ctx.providerAccountSecret(current.kind, account)
      const serialized = grant?.secret ?? (await ctx.providerAccountMetadata(account))
      if (!serialized) return overview()
      let stored: StoredCredential
      try {
        stored = JSON.parse(serialized) as StoredCredential
      } catch {
        return overview({ [current.kind]: 'invalid-response' })
      }
      if (
        stored.kind !== current.kind ||
        accountKey(stored.kind, stored.endpoint, stored.identity, stored.config.username) !==
          account
      )
        return overview({ [current.kind]: 'invalid-response' })
      const config = stored.config
      const password = await readPassword(config)
      if (!password || ctx.activationSignal.aborted) return overview()
      const found = await discover(config, password, ctx.activationSignal)
      const failures = found.failures[current.kind]
        ? { [current.kind]: found.failures[current.kind] }
        : {}
      if (ctx.activationSignal.aborted) return overview(failures)
      const match = found.accounts.find(
        (item) =>
          item.kind === stored.kind &&
          item.identity === stored.identity &&
          accountKey(item.kind, item.endpoint, item.identity, config.username) === account,
      )
      if (!match)
        return overview({ [current.kind]: found.failures[current.kind] ?? 'invalid-response' })
      const replacement: StoredCredential = {
        ...stored,
        endpoint: match.endpoint,
        label: match.label,
        apiUrl: match.apiUrl,
        capabilities: match.capabilities,
        accountCapabilities: match.accountCapabilities,
        isReadOnly: match.isReadOnly,
        password,
      }
      if (!(await replaceGrant(account, replacement))) return overview()
      connections.set(account, {
        kind: match.kind,
        label: match.label,
        username: config.username,
        origin: new URL(match.endpoint).origin,
      })
      await providers.reconcile()
      await reconcileStandardsAccount(account)
      return overview(failures)
    }

    return async () => {
      registered()
      await providers.dispose()
    }
  },
}

function accountKey(
  kind: ProviderServiceKind,
  endpoint: string,
  identity: string,
  username: string,
): string {
  return createHash('sha256')
    .update(JSON.stringify([kind, new URL(endpoint).href, username, identity]))
    .digest('hex')
}

function endpointOrigins(config: Config): string[] {
  const urls = [config.server, ...Object.values(config.endpoints)].filter(
    (value): value is string => !!value,
  )
  const origins = urls.map((value) => {
    if (!URL.canParse(value)) throw new CapabilityError('BAD_REQUEST', 'Enter a valid HTTPS URL')
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.username || url.password || url.hash)
      throw new CapabilityError('BAD_REQUEST', 'HTTPS endpoints are required')
    return url.origin
  })
  return [...new Set(origins)].sort()
}

async function confirm(origins: string[]): Promise<boolean> {
  const { dialog } = await import('electron')
  const result = await dialog.showMessageBox({
    type: 'warning',
    buttons: ['Continue', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    title: 'Connect Open Standards services',
    message: `Holi will read your clipboard app password and send it to: ${origins.join(', ')}`,
  })
  return result.response === 0
}

function parseConfig(raw: unknown): Config {
  const value = paramsObject(raw)
  const username = stringParam(value, 'username')
  if (!username.trim() || username.includes(':'))
    throw new CapabilityError('BAD_REQUEST', 'Enter a valid username')
  const server = typeof value.server === 'string' ? value.server : undefined
  const endpoints = paramsObject(value.endpoints)
  for (const [kind, endpoint] of Object.entries(endpoints)) {
    if (
      !kinds.includes(kind as ProviderServiceKind) ||
      typeof endpoint !== 'string' ||
      !endpoint.trim()
    ) {
      throw new CapabilityError('BAD_REQUEST', 'Invalid service endpoint')
    }
  }
  if (!server && Object.keys(endpoints).length === 0) {
    throw new CapabilityError('BAD_REQUEST', 'A server or endpoint is required')
  }
  const config = { server, username, endpoints: endpoints as Config['endpoints'] }
  endpointOrigins(config)
  return config
}
