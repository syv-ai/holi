import { ProviderSyncError, type ProviderOperationErrorCode } from '../../../main/plugin-api'
import { URL } from 'node:url'
import { davChild, davDescendants, davHref, davProps, parseDav } from './caldav-xml'
import { DiscoveryError, request } from './http'

const DAV = 'DAV:'
const CAL = 'urn:ietf:params:xml:ns:caldav'
const propfind = (properties: string) =>
  `<d:propfind xmlns:d="DAV:" xmlns:c="${CAL}"><d:prop>${properties}</d:prop></d:propfind>`
const prop =
  '<d:resourcetype/><d:displayname/><c:supported-calendar-component-set/><d:sync-token/><d:current-user-privilege-set/>'

export class CaldavError extends ProviderSyncError {
  constructor(
    readonly code: ProviderOperationErrorCode,
    message = code === 'conflict'
      ? 'Calendar changed. Refresh before editing.'
      : code === 'permission-denied'
        ? 'This event cannot be edited.'
        : 'CalDAV request failed',
    readonly retryAfterMs?: number,
  ) {
    super({ code, message: message, retryAfterMs })
  }
}

function safeError(error: unknown): CaldavError {
  if (error instanceof CaldavError) return error
  if (error instanceof DiscoveryError) {
    const code: ProviderOperationErrorCode =
      error.failure === 'missing'
        ? 'not-found'
        : error.failure === 'credentials'
          ? 'revoked'
          : error.failure === 'revoked'
            ? 'revoked'
            : error.failure === 'permission-denied'
              ? 'permission-denied'
              : error.failure === 'throttled'
                ? 'rate-limited'
                : error.failure === 'unsupported'
                  ? 'unsupported'
                  : error.failure === 'invalid-response'
                    ? 'invalid-input'
                    : 'offline'
    return new CaldavError(code, undefined, error.retryAfterMs)
  }
  return new CaldavError('unavailable')
}

function checkedUrl(value: string, base: URL, collection?: URL): URL {
  let url: URL
  try {
    url = new URL(value, base)
  } catch {
    throw new CaldavError('invalid-input')
  }
  if (url.protocol !== 'https:' || url.origin !== base.origin || url.username || url.password)
    throw new CaldavError('permission-denied')
  if (url.search || url.hash || /%(?:2f|5c)/i.test(url.pathname))
    throw new CaldavError('permission-denied')
  if (collection) {
    const basePath = collection.pathname.endsWith('/')
      ? collection.pathname
      : `${collection.pathname}/`
    const relative = url.pathname.startsWith(basePath) ? url.pathname.slice(basePath.length) : ''
    if (!relative || relative.includes('/') || relative === '.' || relative === '..')
      throw new CaldavError('permission-denied')
  }
  return url
}

export function createCaldavClient(home: string, username: string, password: string) {
  let homeUrl: URL
  try {
    homeUrl = new URL(home)
  } catch {
    throw new CaldavError('invalid-input')
  }
  if (homeUrl.protocol !== 'https:' || homeUrl.username || homeUrl.password)
    throw new CaldavError('permission-denied')
  const origin = homeUrl.origin
  const collections = new Map<string, { writable: boolean; token?: string }>()
  const call = async (
    url: URL,
    method: string,
    body: string | undefined,
    signal: AbortSignal,
    headers: Record<string, string> = {},
  ) => {
    try {
      const type = headers['content-type'] ?? 'application/xml; charset=utf-8'
      return await request(url, username, password, signal, method, body, 0, origin, type, headers)
    } catch (error) {
      if (
        error instanceof DiscoveryError &&
        error.failure === 'unreachable' &&
        (method === 'PUT' || method === 'DELETE')
      )
        throw new CaldavError(
          'uncertain',
          'The operation may have completed. Check the destination before trying again.',
        )
      throw safeError(error)
    }
  }
  const collectionUrl = (href: string) => {
    const url = checkedUrl(href, homeUrl)
    const key = [...collections.keys()].find((candidate) => {
      const known = new URL(candidate)
      return (
        known.origin === url.origin &&
        known.pathname.replace(/\/$/, '') === url.pathname.replace(/\/$/, '')
      )
    })
    const grant = key ? collections.get(key) : undefined
    if (!grant) throw new CaldavError('permission-denied')
    return { url: new URL(key!), grant }
  }
  const resourceUrl = (href: string, collection: URL) => checkedUrl(href, collection, collection)
  const authorizedResource = (href: string) => {
    for (const [collectionHref, grant] of collections) {
      try {
        return { url: resourceUrl(href, new URL(collectionHref)), grant }
      } catch {}
    }
    throw new CaldavError('permission-denied')
  }
  const validateResponse = (item: ReturnType<typeof parseDav>) => {
    const status = davChild(item, DAV, 'status')?.text.trim() ?? ''
    if (status && !/^HTTP\/\S+\s+2\d\d(?:\s|$)/i.test(status))
      throw new CaldavError('invalid-input')
    for (const propstat of item.children.filter((child) => child.name === `${DAV}|propstat`)) {
      const propStatus = davChild(propstat, DAV, 'status')?.text.trim() ?? ''
      if (!/^HTTP\/\S+\s+(?:2\d\d|404)(?:\s|$)/i.test(propStatus))
        throw new CaldavError('invalid-input')
    }
  }
  return {
    async collections(signal: AbortSignal) {
      const discovered = new Map<string, { writable: boolean; token?: string }>()
      const response = await call(homeUrl, 'PROPFIND', propfind(prop), signal, { depth: '1' })
      const root = parseDav(response.body)
      const found = davDescendants(root, DAV, 'response').flatMap((item) => {
        const href = davHref(item)
        validateResponse(item)
        const properties = davProps(item)
        if (!href) throw new CaldavError('invalid-input')
        const target = checkedUrl(href, response.url)
        const resourceTypes = properties.flatMap((entry) =>
          entry.children.flatMap((child) => child.children),
        )
        const isCalendar = resourceTypes.some((entry) => entry.name === `${CAL}|calendar`)
        const isCollection = resourceTypes.some((entry) => entry.name === `${DAV}|collection`)
        if (!isCalendar || !isCollection) return []
        const rootPath = homeUrl.pathname.replace(/\/$/, '') + '/'
        const path = target.pathname.replace(/\/$/, '') + '/'
        if (!path.startsWith(rootPath) || path.slice(rootPath.length, -1).includes('/'))
          throw new CaldavError('permission-denied')
        target.pathname = path
        const supported = properties.flatMap((p) => davDescendants(p, CAL, 'comp'))
        if (supported.length && !supported.some((comp) => comp.component === 'VEVENT')) return []
        const privileges = properties.flatMap((entry) => davDescendants(entry, DAV, 'privilege'))
        const writable = privileges.some(
          (entry) =>
            davDescendants(entry, DAV, 'write').length > 0 ||
            davDescendants(entry, DAV, 'all').length > 0,
        )
        const token = properties
          .map((entry) => davChild(entry, DAV, 'sync-token')?.text.trim())
          .find(Boolean)
        const name = properties
          .map((entry) => davChild(entry, DAV, 'displayname')?.text.trim())
          .find(Boolean)
        discovered.set(target.href, { writable, ...(token ? { token } : {}) })
        return [
          {
            href: target.href,
            name: name || target.pathname,
            writable,
            ...(token ? { token } : {}),
          },
        ]
      })
      if (found.length === 0 && !davDescendants(root, DAV, 'response').length)
        throw new CaldavError('invalid-input')
      collections.clear()
      for (const [href, grant] of discovered) collections.set(href, grant)
      return found
    },
    async list(collectionHref: string, signal: AbortSignal) {
      const { url } = collectionUrl(collectionHref)
      const response = await call(
        url,
        'PROPFIND',
        propfind('<d:getetag/> <d:resourcetype/>'),
        signal,
        { depth: '1' },
      )
      const root = parseDav(response.body)
      const results = davDescendants(root, DAV, 'response').flatMap((item) => {
        const href = davHref(item)
        validateResponse(item)
        const properties = davProps(item)
        if (!href) throw new CaldavError('invalid-input')
        const etag = properties
          .map((entry) => davChild(entry, DAV, 'getetag')?.text.trim())
          .find(Boolean)
        const target = checkedUrl(href, url)
        if (target.pathname.replace(/\/$/, '') === url.pathname.replace(/\/$/, '')) return []
        const types = properties.flatMap((entry) => entry.children)
        if (types.some((entry) => entry.name === `${DAV}|collection`)) return []
        if (!etag) throw new CaldavError('invalid-input')
        resourceUrl(href, url)
        return [{ href: target.href, etag }]
      })
      return results
    },
    async sync(collectionHref: string, token: string, signal: AbortSignal) {
      const { url } = collectionUrl(collectionHref)
      const escapedToken = token
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
      const body = `<d:sync-collection xmlns:d="DAV:"><d:sync-token>${escapedToken}</d:sync-token><d:sync-level>1</d:sync-level><d:prop><d:getetag/></d:prop></d:sync-collection>`
      const response = await call(url, 'REPORT', body, signal, { depth: '0' })
      if (response.status === 403) {
        let error: ReturnType<typeof parseDav>
        try {
          error = parseDav(response.body, 'error')
        } catch {
          throw new CaldavError('permission-denied')
        }
        if (davDescendants(error, DAV, 'valid-sync-token').length) return 'expired' as const
        throw new CaldavError('permission-denied')
      }
      if (response.status === 405 || response.status === 501) return 'unsupported' as const
      const root = parseDav(response.body)
      const resultToken = davDescendants(root, DAV, 'sync-token')[0]?.text.trim()
      if (!resultToken) return 'expired' as const
      const changes: Array<{ href: string; etag: string | null }> = davDescendants(
        root,
        DAV,
        'response',
      ).flatMap((item): Array<{ href: string; etag: string | null }> => {
        const href = davHref(item)
        if (!href) throw new CaldavError('invalid-input')
        const status = davChild(item, DAV, 'status')?.text ?? ''
        if (status && !/^HTTP\/\S+\s+2\d\d(?:\s|$)/i.test(status) && !/\s404(?:\s|$)/.test(status))
          throw new CaldavError('invalid-input')
        const target = resourceUrl(href, url)
        if (/\s404(?:\s|$)/.test(status)) return [{ href: target.href, etag: null }]
        validateResponse(item)
        const etag = davProps(item)
          .map((entry) => davChild(entry, DAV, 'getetag')?.text.trim())
          .find(Boolean)
        if (!etag) throw new CaldavError('invalid-input')
        return [{ href: target.href, etag }]
      })
      return { token: resultToken, changes }
    },
    async get(href: string, signal: AbortSignal) {
      const { url } = authorizedResource(href)
      const response = await call(url, 'GET', undefined, signal)
      const etag = response.headers.etag
      if (typeof etag !== 'string') throw new CaldavError('invalid-input')
      return { ics: response.body, etag }
    },
    async put(href: string, ics: string, etag: string | null, signal: AbortSignal) {
      const { url, grant } = authorizedResource(href)
      if (!grant.writable) throw new CaldavError('permission-denied')
      const response = await call(url, 'PUT', ics, signal, {
        ...(etag ? { 'if-match': etag } : { 'if-none-match': '*' }),
        'content-type': 'text/calendar; charset=utf-8',
      })
      if (response.status === 412) throw new CaldavError('conflict')
    },
    async remove(href: string, etag: string, signal: AbortSignal) {
      const { url, grant } = authorizedResource(href)
      if (!grant.writable) throw new CaldavError('permission-denied')
      const response = await call(url, 'DELETE', undefined, signal, {
        'if-match': etag,
      })
      if (response.status === 412) throw new CaldavError('conflict')
    },
  }
}
