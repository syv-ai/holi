import https from 'node:https'
import { URL } from 'node:url'

export type Response = {
  status: number
  headers: Record<string, string | string[] | undefined>
  body: string
  url: URL
}

export function requestJson(
  url: URL,
  username: string,
  password: string,
  signal: AbortSignal,
  body: string,
): Promise<Response> {
  return request(url, username, password, signal, 'POST', body, 0, url.origin, 'application/json')
}

export class DiscoveryError extends Error {
  constructor(
    readonly failure:
      | 'missing'
      | 'credentials'
      | 'revoked'
      | 'permission-denied'
      | 'tls'
      | 'unsafe-redirect'
      | 'invalid-response'
      | 'unreachable'
      | 'throttled'
      | 'unsupported',
    readonly retryAfterMs?: number,
  ) {
    super(failure)
  }
}

const MAX_BODY = 1024 * 1024
const TIMEOUT = 10000
const REDIRECTS = 4

function retryAfter(value: string | string[] | undefined): number | undefined {
  const header = Array.isArray(value) ? value[0] : value
  if (!header) return undefined
  const seconds = Number(header)
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000)
  const date = Date.parse(header)
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now())
}

export async function request(
  url: URL,
  username: string,
  password: string,
  signal: AbortSignal,
  method = 'GET',
  body?: string,
  redirects = REDIRECTS,
  origin = url.origin,
  contentType = 'application/xml',
  headers: Record<string, string> = {},
): Promise<Response> {
  if (url.protocol !== 'https:' || url.origin !== origin || url.username || url.password)
    throw new DiscoveryError('unsafe-redirect')
  if (signal.aborted) throw signal.reason
  const authorization = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`
  let response: Response
  try {
    response = await new Promise<Response>((resolve, reject) => {
      const timer = setTimeout(() => req.destroy(new DiscoveryError('unreachable')), TIMEOUT)
      const req = https.request(
        url,
        {
          method,
          headers: {
            authorization,
            ...(method === 'PROPFIND' ? { depth: '0' } : {}),
            ...headers,
            ...(body !== undefined ? { 'content-type': contentType } : {}),
          },
          rejectUnauthorized: true,
          signal,
          timeout: TIMEOUT,
        },
        (res) => {
          const chunks: Buffer[] = []
          let size = 0
          res.on('data', (chunk: Buffer) => {
            size += chunk.length
            if (size > MAX_BODY) {
              req.destroy(new DiscoveryError('invalid-response'))
              return
            }
            chunks.push(chunk)
          })
          res.on('end', () => {
            clearTimeout(timer)
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              body: Buffer.concat(chunks).toString('utf8'),
              url,
            })
          })
          res.on('error', (error) => {
            clearTimeout(timer)
            reject(error)
          })
        },
      )
      req.on('timeout', () => req.destroy(new DiscoveryError('unreachable')))
      req.on('error', (error) => {
        clearTimeout(timer)
        reject(error)
      })
      req.end(body)
    })
  } catch (error) {
    if (error instanceof DiscoveryError) throw error
    if (
      error &&
      typeof error === 'object' &&
      'code' in error &&
      /^(?:CERT_|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT|ERR_TLS|ERR_SSL)/.test(
        String(error.code),
      )
    )
      throw new DiscoveryError('tls')
    if (signal.aborted) throw signal.reason
    throw new DiscoveryError('unreachable')
  }
  if ([301, 302, 303, 307, 308].includes(response.status)) {
    const location = response.headers.location
    if (typeof location !== 'string' || redirects === 0) throw new DiscoveryError('unsafe-redirect')
    let next: URL
    try {
      next = new URL(location, url)
    } catch {
      throw new DiscoveryError('unsafe-redirect')
    }
    if (next.origin !== origin || next.protocol !== 'https:' || next.username || next.password)
      throw new DiscoveryError('unsafe-redirect')
    return request(
      next,
      username,
      password,
      signal,
      method,
      body,
      redirects - 1,
      origin,
      contentType,
      headers,
    )
  }
  if (method === 'REPORT' && [403, 405, 501].includes(response.status)) return response
  if ((method === 'PUT' || method === 'DELETE') && response.status === 412) return response
  if (response.status === 401) throw new DiscoveryError('credentials')
  if (response.status === 403) throw new DiscoveryError('permission-denied')
  if (response.status === 404 || response.status === 410) throw new DiscoveryError('missing')
  if (response.status === 429) {
    throw new DiscoveryError('throttled', retryAfter(response.headers['retry-after']))
  }
  if (response.status === 501) throw new DiscoveryError('unsupported')
  if (response.status >= 500) throw new DiscoveryError('unreachable')
  if (response.status < 200 || response.status >= 300) {
    throw new DiscoveryError('invalid-response')
  }
  return response
}
