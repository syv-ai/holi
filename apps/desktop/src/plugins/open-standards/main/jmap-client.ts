import { DiscoveryError, requestJson } from './http'
import { JmapError, type JmapClient } from './jmap'

export const jmapMethodResponses = Symbol('jmapMethodResponses')

type JmapClientOptions = {
  endpoint: string
  username: string
  password: string
  accountId: string
  maxObjectsInGet: number
  maxObjectsInSet: number
  consentedOrigins: readonly string[]
  using?: readonly string[]
}

export function createJmapClient(options: JmapClientOptions): JmapClient {
  const endpoint = secureEndpoint(options.endpoint, options.consentedOrigins)
  return {
    maxObjectsInGet: positiveLimit(options.maxObjectsInGet),
    maxObjectsInSet: positiveLimit(options.maxObjectsInSet),
    async call<T>(method: string, args: Record<string, unknown>, signal: AbortSignal) {
      if (!method || !args || typeof args !== 'object' || Array.isArray(args))
        throw new JmapError('invalidArguments', 'invalid-input')
      try {
        const response = await requestJson(
          endpoint,
          options.username,
          options.password,
          signal,
          JSON.stringify({
            using: options.using ?? ['urn:ietf:params:jmap:core', 'urn:ietf:params:jmap:mail'],
            methodCalls: [[method, { ...args, accountId: options.accountId }, 'holi-0']],
          }),
        )
        let payload: unknown
        try {
          payload = JSON.parse(response.body)
        } catch {
          throw new JmapError('invalidResponse', 'unavailable')
        }
        if (!isRecord(payload) || !Array.isArray(payload.methodResponses))
          throw new JmapError('invalidResponse', 'unavailable')
        const item = payload.methodResponses.find(
          (entry) => Array.isArray(entry) && entry[2] === 'holi-0',
        )
        if (!Array.isArray(item) || item.length !== 3 || typeof item[0] !== 'string')
          throw new JmapError('invalidResponse', 'unavailable')
        if (item[0] === 'error') {
          const detail = isRecord(item[1]) ? item[1] : {}
          const type = typeof detail.type === 'string' ? detail.type : 'unknown'
          throw new JmapError(type, 'unavailable', 'JMAP method failed')
        }
        if (item[0] !== method || !isRecord(item[1]) || item[1].accountId !== options.accountId)
          throw new JmapError('invalidResponse', 'unavailable')
        const result = { ...item[1] }
        Object.defineProperty(result, jmapMethodResponses, { value: payload.methodResponses })
        return result as T
      } catch (error) {
        if (error instanceof JmapError) throw error
        if (error instanceof DiscoveryError) {
          const write = method.endsWith('/set') || method === 'EmailSubmission/set'
          const code =
            error.failure === 'credentials'
              ? 'permission-denied'
              : error.failure === 'revoked'
                ? 'revoked'
                : error.failure === 'permission-denied'
                  ? 'permission-denied'
                  : error.failure === 'missing'
                    ? 'not-found'
                    : error.failure === 'throttled'
                      ? 'rate-limited'
                      : error.failure === 'unsupported'
                        ? 'unsupported'
                        : write && error.failure === 'unreachable'
                          ? 'uncertain'
                          : error.failure === 'unreachable' || error.failure === 'tls'
                            ? 'offline'
                            : 'unavailable'
          throw new JmapError(
            error.failure,
            code,
            code === 'uncertain'
              ? 'The operation may have completed. Check the destination before trying again.'
              : undefined,
            error.retryAfterMs,
          )
        }
        throw new JmapError(
          'transport',
          method.endsWith('/set') || method === 'EmailSubmission/set' ? 'uncertain' : 'offline',
          method.endsWith('/set') || method === 'EmailSubmission/set'
            ? 'The operation may have completed. Check the destination before trying again.'
            : undefined,
        )
      }
    },
  }
}

function secureEndpoint(value: string, origins: readonly string[]): URL {
  let endpoint: URL
  try {
    endpoint = new URL(value)
  } catch {
    throw new JmapError('invalidUrl', 'invalid-input')
  }
  if (
    endpoint.protocol !== 'https:' ||
    endpoint.username ||
    endpoint.password ||
    endpoint.hash ||
    !origins.includes(endpoint.origin)
  )
    throw new JmapError('unsafeEndpoint', 'invalid-input')
  return endpoint
}

function positiveLimit(value: number): number {
  return Number.isSafeInteger(value) && value > 0 ? value : 1
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
