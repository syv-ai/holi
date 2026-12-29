import type { ProviderOperationErrorCode } from '../../../main/plugin-api'
import { URL } from 'node:url'
import { davChild, davDescendants, davHref, davProps, parseDav } from './caldav-xml'
import { DiscoveryError, request } from './http'

const DAV = 'DAV:'
const CARDDAV = 'urn:ietf:params:xml:ns:carddav'
const propfind = (properties: string) =>
  `<d:propfind xmlns:d="DAV:" xmlns:c="${CARDDAV}"><d:prop>${properties}</d:prop></d:propfind>`
const properties = '<d:resourcetype/><d:displayname/><d:sync-token/><d:current-user-privilege-set/>'

export type CarddavClient = ReturnType<typeof createCarddavClient>

export class CarddavError extends Error {
  constructor(readonly code: ProviderOperationErrorCode) {
    super(code === 'permission-denied' ? 'Address book is read-only.' : 'CardDAV request failed.')
  }
}

function safeError(error: unknown): CarddavError {
  if (error instanceof CarddavError) return error
  if (error instanceof DiscoveryError && error.failure === 'credentials')
    return new CarddavError('permission-denied')
  return new CarddavError('unavailable')
}

function checkedUrl(value: string, base: URL, collection?: URL): URL {
  let url: URL
  try {
    url = new URL(value, base)
  } catch {
    throw new CarddavError('invalid-input')
  }
  if (url.protocol !== 'https:' || url.origin !== base.origin || url.username || url.password)
    throw new CarddavError('permission-denied')
  if (url.search || url.hash || /%(?:2f|5c)/i.test(url.pathname))
    throw new CarddavError('permission-denied')
  if (collection) {
    const root = collection.pathname.endsWith('/') ? collection.pathname : `${collection.pathname}/`
    const relative = url.pathname.startsWith(root) ? url.pathname.slice(root.length) : ''
    if (!relative || relative.includes('/') || relative === '.' || relative === '..')
      throw new CarddavError('permission-denied')
  }
  return url
}

export function createCarddavClient(home: string, username: string, password: string) {
  const homeUrl = new URL(home)
  if (homeUrl.protocol !== 'https:' || homeUrl.username || homeUrl.password)
    throw new CarddavError('permission-denied')
  const origin = homeUrl.origin
  const collections = new Map<string, { writable: boolean; token?: string; name: string }>()
  const call = async (
    url: URL,
    method: string,
    body: string | undefined,
    signal: AbortSignal,
    headers: Record<string, string> = {},
  ) => {
    try {
      return await request(
        url,
        username,
        password,
        signal,
        method,
        body,
        0,
        origin,
        headers['content-type'] ?? 'application/xml; charset=utf-8',
        headers,
      )
    } catch (error) {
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
    if (!key) throw new CarddavError('permission-denied')
    return new URL(key)
  }
  const resourceUrl = (href: string, collection: URL) => checkedUrl(href, collection, collection)
  const authorizedResource = (href: string) => {
    for (const [collectionHref, grant] of collections) {
      try {
        return { url: resourceUrl(href, new URL(collectionHref)), grant }
      } catch {}
    }
    throw new CarddavError('permission-denied')
  }
  const validate = (response: ReturnType<typeof parseDav>) => {
    const status = davChild(response, DAV, 'status')?.text.trim() ?? ''
    if (status && !/^HTTP\/\S+\s+2\d\d(?:\s|$)/i.test(status))
      throw new CarddavError('invalid-input')
    for (const propstat of response.children.filter((item) => item.name === `${DAV}|propstat`)) {
      const propStatus = davChild(propstat, DAV, 'status')?.text.trim() ?? ''
      if (!/^HTTP\/\S+\s+(?:2\d\d|404)(?:\s|$)/i.test(propStatus))
        throw new CarddavError('invalid-input')
    }
  }
  return {
    async collections(signal: AbortSignal) {
      const response = await call(homeUrl, 'PROPFIND', propfind(properties), signal, { depth: '1' })
      const root = parseDav(response.body)
      const found = davDescendants(root, DAV, 'response').flatMap((item) => {
        validate(item)
        const href = davHref(item)
        if (!href) throw new CarddavError('invalid-input')
        const target = checkedUrl(href, response.url)
        const props = davProps(item)
        const types = props.flatMap((prop) => prop.children.flatMap((child) => child.children))
        if (!types.some((type) => type.name === `${CARDDAV}|addressbook`)) return []
        const rootPath = homeUrl.pathname.replace(/\/$/, '') + '/'
        const path = target.pathname.replace(/\/$/, '') + '/'
        if (!path.startsWith(rootPath) || path.slice(rootPath.length, -1).includes('/'))
          throw new CarddavError('permission-denied')
        target.pathname = path
        const privileges = props.flatMap((prop) => davDescendants(prop, DAV, 'privilege'))
        const writable = privileges.some(
          (privilege) =>
            davDescendants(privilege, DAV, 'write').length > 0 ||
            davDescendants(privilege, DAV, 'all').length > 0,
        )
        const token = props
          .map((prop) => davChild(prop, DAV, 'sync-token')?.text.trim())
          .find(Boolean)
        const name = props
          .map((prop) => davChild(prop, DAV, 'displayname')?.text.trim())
          .find(Boolean)
        return [
          {
            href: target.href,
            name: name || target.pathname,
            writable,
            ...(token ? { token } : {}),
          },
        ]
      })
      collections.clear()
      for (const item of found) collections.set(item.href, item)
      return found
    },
    async list(collectionHref: string, signal: AbortSignal) {
      const url = collectionUrl(collectionHref)
      const response = await call(
        url,
        'PROPFIND',
        propfind('<d:getetag/> <d:resourcetype/>'),
        signal,
        { depth: '1' },
      )
      const root = parseDav(response.body)
      return davDescendants(root, DAV, 'response').flatMap((item) => {
        validate(item)
        const href = davHref(item)
        if (!href) throw new CarddavError('invalid-input')
        const props = davProps(item)
        const etag = props.map((prop) => davChild(prop, DAV, 'getetag')?.text.trim()).find(Boolean)
        const target = checkedUrl(href, url)
        if (target.pathname.replace(/\/$/, '') === url.pathname.replace(/\/$/, '')) return []
        if (
          props.flatMap((prop) => prop.children).some((entry) => entry.name === `${DAV}|collection`)
        )
          return []
        if (!etag) throw new CarddavError('invalid-input')
        resourceUrl(href, url)
        return [{ href: target.href, etag }]
      })
    },
    async sync(collectionHref: string, token: string, signal: AbortSignal) {
      const url = collectionUrl(collectionHref)
      const escaped = token.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
      const body = `<d:sync-collection xmlns:d="DAV:"><d:sync-token>${escaped}</d:sync-token><d:sync-level>1</d:sync-level><d:prop><d:getetag/></d:prop></d:sync-collection>`
      const response = await call(url, 'REPORT', body, signal, { depth: '0' })
      if (response.status === 403) return 'expired' as const
      if (response.status === 405 || response.status === 501) return 'unsupported' as const
      const root = parseDav(response.body)
      const nextToken = davDescendants(root, DAV, 'sync-token')[0]?.text.trim()
      if (!nextToken) return 'expired' as const
      const changes = davDescendants(root, DAV, 'response').flatMap(
        (item): Array<{ href: string; etag: string | null }> => {
          const href = davHref(item)
          if (!href) throw new CarddavError('invalid-input')
          const target = resourceUrl(href, url)
          const status = davChild(item, DAV, 'status')?.text ?? ''
          if (/\s404(?:\s|$)/.test(status)) return [{ href: target.href, etag: null }]
          validate(item)
          const etag = davProps(item)
            .map((prop) => davChild(prop, DAV, 'getetag')?.text.trim())
            .find(Boolean)
          if (!etag) throw new CarddavError('invalid-input')
          return [{ href: target.href, etag }]
        },
      )
      return { token: nextToken, changes }
    },
    async get(href: string, signal: AbortSignal) {
      const { url } = authorizedResource(href)
      const response = await call(url, 'GET', undefined, signal)
      if (typeof response.headers.etag !== 'string') throw new CarddavError('invalid-input')
      return { vcard: response.body, etag: response.headers.etag }
    },
    writable(href: string) {
      return authorizedResource(href).grant.writable
    },
  }
}
