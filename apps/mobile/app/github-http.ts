import type { HttpRequestOptions, HttpResponse } from '@nativescript/core'
import type { DeviceAuthHttp } from './device-auth'
import { validateGitHubBranchesUrl, type GitHubRepositoriesHttp } from './github-repositories'

type Signal = Parameters<DeviceAuthHttp>[1]['signal']
type NativeResponse = Pick<HttpResponse, 'statusCode' | 'headers'> & {
  content?: Pick<NonNullable<HttpResponse['content']>, 'toJSON'>
}
export type NativeRequest = (options: HttpRequestOptions) => Promise<NativeResponse>

const API = 'https://api.github.com'
const LOGIN = 'https://github.com'
const TIMEOUT = 20_000
const rejected = () => new Error('Unsupported GitHub request')

function permitted(raw: string, method: 'GET' | 'POST'): string {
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
    return url.href
  if (
    method === 'GET' &&
    url.origin === API &&
    /^\/repos\/[^/]+\/[^/]+\/branches$/.test(url.pathname)
  ) {
    const remote = url.pathname.slice('/repos/'.length, -'/branches'.length)
    try {
      return validateGitHubBranchesUrl(url.href, remote)
    } catch {
      throw rejected()
    }
  }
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
    return url.href
  throw rejected()
}

export function createGitHubHttp(request: NativeRequest): {
  deviceAuth: DeviceAuthHttp
  repositories: GitHubRepositoriesHttp
  branches: GitHubRepositoriesHttp
} {
  const send = async (
    url: string,
    method: 'GET' | 'POST',
    headers: Record<string, string>,
    body: string | undefined,
    signal: Signal,
  ) => {
    const endpoint = permitted(url, method)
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
        url: endpoint,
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
      const normalized = new Map<string, string>()
      for (const [key, value] of Object.entries(response.headers ?? {})) {
        const name = key.toLowerCase()
        const text = Array.isArray(value) ? value.join(', ') : value
        const previous = normalized.get(name)
        normalized.set(name, previous === undefined ? text : `${previous}, ${text}`)
      }
      return {
        status: response.statusCode,
        ok: response.statusCode >= 200 && response.statusCode < 300,
        headers: {
          get: (name: string) => normalized.get(name.toLowerCase()) ?? null,
          has: (name: string) => normalized.has(name.toLowerCase()),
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
    } catch {
      if (signal.aborted) throw new Error('GitHub request cancelled')
      throw new Error('GitHub network request failed')
    } finally {
      if (listener) signal.removeEventListener('abort', listener)
    }
  }
  return {
    deviceAuth: (url, init) => send(url, 'POST', init.headers, init.body, init.signal),
    repositories: (url, init) => send(url, 'GET', init.headers, undefined, init.signal),
    branches: (url, init) => send(url, 'GET', init.headers, undefined, init.signal),
  }
}
