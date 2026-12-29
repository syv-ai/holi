import { DiscoveryError, requestJson } from './http'
import { JmapError, type JmapClient } from './jmap'

export const jmapMethodResponses = Symbol('jmapMethodResponses')

export type JmapClientOptions = {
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
        if (error instanceof DiscoveryError)
          throw new JmapError(
            error.failure,
            error.failure === 'credentials' ? 'permission-denied' : 'unavailable',
          )
        throw new JmapError('transport', 'unavailable')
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
