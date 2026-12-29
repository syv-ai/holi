import { createHash } from 'node:crypto'
import type { ProviderServiceKind } from '@holi/shared'
import type { Config, Discovery } from '../shared/discovery'
import { discoverDav } from './dav'
import { DiscoveryError, request } from './http'

const wellKnown: Record<ProviderServiceKind, string> = {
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
      : await davAccount(kind, url, config.username, password, signal)
  const remoteId = String(discovered.id)
  const endpoint = discovered.url
  const identity = createHash('sha256')
    .update(`${endpoint.origin}\0${kind}\0${remoteId}`)
    .digest('hex')
  return { kind, identity, label: discovered.label, endpoint: endpoint.href }
}

async function davAccount(
  kind: 'calendar' | 'contacts',
  url: URL,
  username: string,
  password: string,
  signal: AbortSignal,
) {
  const endpoint = await discoverDav(url, username, password, signal, kind)
  return { id: endpoint.href, label: kind === 'calendar' ? 'CalDAV' : 'CardDAV', url: endpoint }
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
  const accounts = Object.entries(session.accounts).filter(
    ([, account]) =>
      account &&
      typeof account === 'object' &&
      'name' in account &&
      typeof account.name === 'string',
  )
  const mailAccount =
    accounts.find(
      ([, account]) =>
        account &&
        typeof account === 'object' &&
        'isPersonal' in account &&
        account.isPersonal === true,
    ) ?? accounts[0]
  if (!mailAccount) throw new DiscoveryError('missing')
  return { id: mailAccount[0], label: mailAccount[1].name as string, url: response.url }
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
      if (!configured && !server) {
        result.failures[kind] = 'missing'
        return
      }
      try {
        const url = configured ? secureUrl(configured) : new URL(wellKnown[kind], server)
        const account = await find(kind, url, config, password, signal)
        result.accounts.push(account)
      } catch (error) {
        result.failures[kind] = error instanceof DiscoveryError ? error.failure : 'unreachable'
      }
    }),
  )
  result.accounts.sort((a, b) => a.kind.localeCompare(b.kind))
  return result
}
