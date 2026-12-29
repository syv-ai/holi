import type { ProviderOperationErrorCode } from '../../../main/plugin-api'
import { URL } from 'node:url'
import { davChild, davDescendants, davHref, davProps, parseDav } from './caldav-xml'
import { DiscoveryError, request } from './http'

const DAV = 'DAV:'
const CAL = 'urn:ietf:params:xml:ns:caldav'
const propfind = (properties: string) =>
  `<d:propfind xmlns:d="DAV:" xmlns:c="${CAL}"><d:prop>${properties}</d:prop></d:propfind>`
const prop =
  '<d:resourcetype/><d:displayname/><d:getetag/><d:sync-token/><d:current-user-privilege-set/>'

export class CaldavError extends Error {
  constructor(
    readonly code: ProviderOperationErrorCode,
    message = 'CalDAV request failed',
  ) {
    super(message)
  }
}

function safeError(error: unknown): CaldavError {
  if (error instanceof CaldavError) return error
  if (error instanceof DiscoveryError) {
    const code: ProviderOperationErrorCode =
      error.failure === 'missing'
        ? 'not-found'
        : error.failure === 'credentials'
          ? 'permission-denied'
          : error.failure === 'invalid-response'
            ? 'invalid-input'
            : 'unavailable'
    return new CaldavError(code)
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
  if (collection) {
    const basePath = collection.pathname.endsWith('/')
      ? collection.pathname
      : `${collection.pathname}/`
    if (!url.pathname.startsWith(basePath) || url.pathname.slice(basePath.length).includes('/'))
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
      throw safeError(error)
    }
  }
  const collectionUrl = (href: string) => {
    const url = checkedUrl(href, homeUrl)
    const grant = collections.get(url.href)
    if (!grant) throw new CaldavError('permission-denied')
    return { url, grant }
  }
  const resourceUrl = (href: string, collection: URL) => checkedUrl(href, collection, collection)
  return {
    async collections(signal: AbortSignal) {
      const response = await call(homeUrl, 'PROPFIND', propfind(prop), signal, { depth: '1' })
      const root = parseDav(response.body)
      const found = davDescendants(root, DAV, 'response').flatMap((item) => {
        const href = davHref(item)
        const properties = davProps(item)
        if (!href) return []
        const target = checkedUrl(href, response.url)
        const resourceTypes = properties.flatMap((entry) =>
          entry.children.flatMap((child) => child.children),
        )
        if (!resourceTypes.some((entry) => entry.name === `${CAL}|calendar`)) return []
        const privileges = properties.flatMap((entry) => davDescendants(entry, DAV, 'privilege'))
        const writable = privileges.some((entry) => davDescendants(entry, DAV, 'write').length > 0)
        const token = properties
          .map((entry) => davChild(entry, DAV, 'sync-token')?.text.trim())
          .find(Boolean)
        const name = properties
          .map((entry) => davChild(entry, DAV, 'displayname')?.text.trim())
          .find(Boolean)
        collections.set(target.href, { writable, ...(token ? { token } : {}) })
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
        const properties = davProps(item)
        if (!href) return []
        const etag = properties
          .map((entry) => davChild(entry, DAV, 'getetag')?.text.trim())
          .find(Boolean)
        const types = properties.flatMap((entry) => entry.children)
        if (types.some((entry) => entry.name === `${DAV}|collection`)) return []
        if (!etag) throw new CaldavError('invalid-input')
        const target = resourceUrl(href, url)
        return [{ href: target.href, etag }]
      })
      return results
    },
    async sync(collectionHref: string, token: string, signal: AbortSignal) {
      const { url } = collectionUrl(collectionHref)
      const body = `<c:sync-collection xmlns:c="${CAL}" xmlns:d="DAV:"><d:sync-token>${token}</d:sync-token><d:sync-level>1</d:sync-level><d:prop><d:getetag/></d:prop></c:sync-collection>`
      let response
      try {
        response = await call(url, 'REPORT', body, signal, { depth: '1' })
      } catch (error) {
        if (error instanceof CaldavError && error.code === 'not-found') return 'expired' as const
        throw error
      }
      if (response.status === 403 || response.status === 501) return 'unsupported' as const
      const root = parseDav(response.body)
      const resultToken = davDescendants(root, DAV, 'sync-token')[0]?.text.trim()
      if (!resultToken) return 'expired' as const
      const changes: Array<{ href: string; etag: string | null }> = davDescendants(
        root,
        DAV,
        'response',
      ).flatMap((item): Array<{ href: string; etag: string | null }> => {
        const href = davHref(item)
        if (!href) return []
        const status = davChild(item, DAV, 'status')?.text ?? ''
        const target = resourceUrl(href, url)
        if (/\s404(?:\s|$)/.test(status)) return [{ href: target.href, etag: null }]
        const etag = davProps(item)
          .map((entry) => davChild(entry, DAV, 'getetag')?.text.trim())
          .find(Boolean)
        return etag ? [{ href: target.href, etag: etag as string }] : []
      })
      return { token: resultToken, changes }
    },
    async get(href: string, signal: AbortSignal) {
      const collection = [...collections.keys()]
        .map((item) => new URL(item))
        .find((candidate) => {
          try {
            resourceUrl(href, candidate)
            return true
          } catch {
            return false
          }
        })
      if (!collection) throw new CaldavError('permission-denied')
      const response = await call(resourceUrl(href, collection), 'GET', undefined, signal)
      const etag = response.headers.etag
      if (typeof etag !== 'string') throw new CaldavError('invalid-input')
      return { ics: response.body, etag }
    },
    async put(href: string, ics: string, etag: string | null, signal: AbortSignal) {
      const collection = [...collections.keys()]
        .map((item) => new URL(item))
        .find((candidate) => {
          try {
            resourceUrl(href, candidate)
            return true
          } catch {
            return false
          }
        })
      if (!collection) throw new CaldavError('permission-denied')
      const grant = collections.get(collection.href)!
      if (!grant.writable) throw new CaldavError('permission-denied')
      const response = await call(resourceUrl(href, collection), 'PUT', ics, signal, {
        ...(etag ? { 'if-match': etag } : { 'if-none-match': '*' }),
        'content-type': 'text/calendar; charset=utf-8',
      })
      if (response.status === 412) throw new CaldavError('conflict')
    },
    async remove(href: string, etag: string, signal: AbortSignal) {
      const collection = [...collections.keys()]
        .map((item) => new URL(item))
        .find((candidate) => {
          try {
            resourceUrl(href, candidate)
            return true
          } catch {
            return false
          }
        })
      if (!collection) throw new CaldavError('permission-denied')
      if (!collections.get(collection.href)?.writable) throw new CaldavError('permission-denied')
      const response = await call(resourceUrl(href, collection), 'DELETE', undefined, signal, {
        'if-match': etag,
      })
      if (response.status === 412) throw new CaldavError('conflict')
    },
  }
}
