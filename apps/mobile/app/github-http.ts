import type { HttpRequestOptions, HttpResponse } from '@nativescript/core'
import type { DeviceAuthHttp } from './device-auth'
import type { GitHubRepositoriesHttp } from './github-repositories'

type Signal = Parameters<DeviceAuthHttp>[1]['signal']
type NativeResponse = Pick<HttpResponse, 'statusCode' | 'headers' | 'content'>
export type NativeRequest = (options: HttpRequestOptions) => Promise<NativeResponse>

const API = 'https://api.github.com'
const LOGIN = 'https://github.com'
const TIMEOUT = 20_000
const rejected = () => new Error('Unsupported GitHub request')

function permitted(raw: string, method: 'GET' | 'POST'): void {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw rejected()
  }
  if (url.username || url.password || url.hash || url.port || url.protocol !== 'https:')
    throw rejected()
  if (
    method === 'POST' &&
    url.origin === LOGIN &&
    !url.search &&
    (url.pathname === '/login/device/code' || url.pathname === '/login/oauth/access_token')
  )
    return
  if (
    method === 'GET' &&
    url.origin === API &&
    url.pathname === '/user/repos' &&
    [...url.searchParams.entries()].every(([key]) => ['per_page', 'sort', 'page'].includes(key)) &&
    url.searchParams.get('per_page') === '100' &&
    url.searchParams.get('sort') === 'pushed' &&
    url.searchParams.getAll('per_page').length === 1 &&
    url.searchParams.getAll('sort').length === 1 &&
    url.searchParams.getAll('page').length <= 1 &&
    (!url.searchParams.has('page') || /^[1-9]\d*$/.test(url.searchParams.get('page') ?? ''))
  )
    return
  throw rejected()
}

export function createGitHubHttp(request: NativeRequest): {
  deviceAuth: DeviceAuthHttp
  repositories: GitHubRepositoriesHttp
} {
  const send = async (
    url: string,
    method: 'GET' | 'POST',
    headers: Record<string, string>,
    body: string | undefined,
    signal: Signal,
  ) => {
    permitted(url, method)
    if (signal.aborted) throw new Error('GitHub request cancelled')
    let listener: (() => void) | undefined
    let rejectAbort!: (error: Error) => void
    const aborted = new Promise<never>((_, reject) => {
      rejectAbort = reject
      listener = () => reject(new Error('GitHub request cancelled'))
      signal.addEventListener('abort', listener, { once: true })
    })
    if (signal.aborted) rejectAbort(new Error('GitHub request cancelled'))
    const pending = Promise.resolve().then(() => {
      if (signal.aborted) throw new Error('GitHub request cancelled')
      return request({
        url,
        method,
        headers,
        ...(body === undefined ? {} : { content: body }),
        timeout: TIMEOUT,
        dontFollowRedirects: true,
      })
    })
    void pending.catch(() => undefined)
    try {
      const response = await Promise.race([pending, aborted])
      if (signal.aborted) throw new Error('GitHub request cancelled')
      const normalized: Record<string, string> = {}
      for (const [key, value] of Object.entries(response.headers ?? {})) {
        const name = key.toLowerCase()
        const text = Array.isArray(value) ? value.join(', ') : value
        normalized[name] = normalized[name] ? `${normalized[name]}, ${text}` : text
      }
      return {
        status: response.statusCode,
        ok: response.statusCode >= 200 && response.statusCode < 300,
        headers: {
          get: (name: string) => normalized[name.toLowerCase()] ?? null,
          has: (name: string) => name.toLowerCase() in normalized,
        },
        json: async () => {
          if (signal.aborted) throw new Error('GitHub request cancelled')
          if (response.statusCode >= 300 && response.statusCode < 400)
            throw new Error('GitHub redirect refused')
          let value: unknown
          try {
            value = response.content?.toJSON()
          } catch {
            if (signal.aborted) throw new Error('GitHub request cancelled')
            throw new Error('Invalid GitHub response')
          }
          if (signal.aborted) throw new Error('GitHub request cancelled')
          return value
        },
      }
    } catch (error) {
      if (signal.aborted) throw new Error('GitHub request cancelled')
      if (error instanceof Error && error.message === 'GitHub redirect refused') throw error
      if (error instanceof Error && error.message === 'Invalid GitHub response') throw error
      throw new Error('GitHub network request failed')
    } finally {
      if (listener) signal.removeEventListener('abort', listener)
    }
  }
  return {
    deviceAuth: (url, init) => send(url, 'POST', init.headers, init.body, init.signal),
    repositories: (url, init) => send(url, 'GET', init.headers, undefined, init.signal),
  }
}
