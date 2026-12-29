import type { ProviderServiceKind } from '@holi/shared'
import type { Config, Discovery } from '../shared/discovery'
import { discoverDav } from './dav'
import { DiscoveryError, request } from './http'

export const wellKnown: Record<ProviderServiceKind, string> = {
  mail: '/.well-known/jmap',
  calendar: '/.well-known/caldav',
  contacts: '/.well-known/carddav',
}

function secureUrl(value: string): URL {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new DiscoveryError('invalid-response')
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash)
    throw new DiscoveryError('invalid-response')
  return url
}

async function find(
  kind: ProviderServiceKind,
  url: URL,
  config: Config,
  password: string,
  signal: AbortSignal,
) {
  const discovered =
    kind === 'mail'
      ? await jmap(url, config.username, password, signal)
      : [await davAccount(kind, url, config.username, password, signal)]
  return discovered.map(
    ({ id, label, url, apiUrl, capabilities, accountCapabilities, isReadOnly }) => ({
      kind,
      identity: String(id),
      label,
      endpoint: url.href,
      ...(kind === 'mail'
        ? {
            apiUrl: apiUrl?.href,
            capabilities,
            accountCapabilities,
            accountId: String(id),
            isReadOnly,
          }
        : {}),
    }),
  )
}

async function davAccount(
  kind: 'calendar' | 'contacts',
  url: URL,
  username: string,
  password: string,
  signal: AbortSignal,
) {
  const endpoint = await discoverDav(url, username, password, signal, kind)
  return {
    id: endpoint.href,
    label: `${kind === 'calendar' ? 'CalDAV' : 'CardDAV'} — ${username}`,
    url: endpoint,
  }
}

async function jmap(url: URL, username: string, password: string, signal: AbortSignal) {
  const response = await request(url, username, password, signal)
  let session: unknown
  try {
    session = JSON.parse(response.body)
  } catch {
    throw new DiscoveryError('invalid-response')
  }
  if (
    !session ||
    typeof session !== 'object' ||
    !('accounts' in session) ||
    !session.accounts ||
    typeof session.accounts !== 'object'
  )
    throw new DiscoveryError('invalid-response')
  const apiUrl =
    'apiUrl' in session && typeof session.apiUrl === 'string'
      ? secureUrl(session.apiUrl)
      : response.url
  if (apiUrl.origin !== response.url.origin) throw new DiscoveryError('unsafe-redirect')
  const capabilities =
    'capabilities' in session && session.capabilities && typeof session.capabilities === 'object'
      ? (session.capabilities as Record<string, unknown>)
      : {}
  const accounts = Object.entries(session.accounts).filter(
    ([, account]) =>
      account &&
      typeof account === 'object' &&
      'name' in account &&
      typeof account.name === 'string' &&
      'accountCapabilities' in account &&
      account.accountCapabilities &&
      typeof account.accountCapabilities === 'object' &&
      'urn:ietf:params:jmap:mail' in account.accountCapabilities,
  )
  if (!accounts.length) throw new DiscoveryError('missing')
  return accounts.map(([id, account]) => ({
    id,
    label: (account as { name: string }).name,
    url: response.url,
    apiUrl,
    capabilities,
    accountCapabilities: (account as { accountCapabilities: Record<string, unknown> })
      .accountCapabilities,
    isReadOnly: 'isReadOnly' in account ? account.isReadOnly === true : false,
  }))
}

export async function discover(
  config: Config,
  password: string,
  signal: AbortSignal,
): Promise<Discovery> {
  const result: Discovery = { accounts: [], failures: {} }
  let server: URL | undefined
  if (config.server) {
    try {
      server = secureUrl(config.server)
    } catch {
      for (const kind of ['mail', 'calendar', 'contacts'] as const)
        if (!config.endpoints[kind]) result.failures[kind] = 'invalid-response'
    }
  }
  await Promise.all(
    (['mail', 'calendar', 'contacts'] as const).map(async (kind) => {
      const configured = config.endpoints[kind]
      if (!configured && !server) return
      try {
        const url = configured ? secureUrl(configured) : new URL(wellKnown[kind], server)
        const accounts = await find(kind, url, config, password, signal)
        result.accounts.push(...accounts)
      } catch (error) {
        result.failures[kind] = error instanceof DiscoveryError ? error.failure : 'unreachable'
      }
    }),
  )
  result.accounts.sort((a, b) => a.kind.localeCompare(b.kind))
  return result
}
