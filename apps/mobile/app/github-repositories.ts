import { isRemote } from '@holi/shared/mobile-path-safety'
import type { Repo } from '@holi/shared/repo'
import { createCancellation } from './device-auth'

type Signal = ReturnType<typeof createCancellation>['signal']

type GitHubResponse = {
  ok: boolean
  status: number
  headers: { get(name: string): string | null; has(name: string): boolean }
  json(): Promise<unknown>
}

/** Adapters must honor redirect: 'error'; pagination links are validated independently. */
export type GitHubRepositoriesHttp = (
  url: string,
  init: { method: 'GET'; headers: Record<string, string>; redirect: 'error'; signal: Signal },
) => Promise<GitHubResponse>

export type GitHubRepository = Pick<
  Repo,
  'remote' | 'owner' | 'private' | 'defaultBranch' | 'canPush'
>
export type GitHubRepositoriesErrorCode =
  | 'cancelled'
  | 'unauthorized'
  | 'forbidden'
  | 'rate-limited'
  | 'network'
  | 'http'
  | 'invalid-response'

export class GitHubRepositoriesError extends Error {
  constructor(readonly code: GitHubRepositoriesErrorCode) {
    super(`GitHub repository listing failed: ${code}`)
    this.name = 'GitHubRepositoriesError'
  }
}

export type ListGitHubRepositoriesOptions = {
  token: string
  fetch: GitHubRepositoriesHttp
  signal?: Signal
}

const endpoint = 'https://api.github.com/user/repos?per_page=100&sort=pushed'
const base = new URL(endpoint)

function fail(code: GitHubRepositoriesErrorCode): never {
  throw new GitHubRepositoriesError(code)
}

function validateNext(raw: string, currentPage: number): { url: string; page: number } {
  let url: URL
  try {
    url = new URL(raw, base)
  } catch {
    return fail('invalid-response')
  }
  const keys = [...url.searchParams.keys()]
  const pageValues = url.searchParams.getAll('page')
  if (
    url.protocol !== 'https:' ||
    url.origin !== base.origin ||
    url.pathname !== base.pathname ||
    url.username ||
    url.password ||
    url.port ||
    url.hash ||
    keys.length !== 3 ||
    new Set(keys).size !== 3 ||
    keys.some((key) => !['page', 'per_page', 'sort'].includes(key)) ||
    url.searchParams.get('per_page') !== '100' ||
    url.searchParams.get('sort') !== 'pushed' ||
    pageValues.length !== 1 ||
    !pageValues[0] ||
    !/^[1-9]\d*$/.test(pageValues[0])
  )
    return fail('invalid-response')
  const page = Number(pageValues[0])
  if (!Number.isSafeInteger(page) || page !== currentPage + 1) return fail('invalid-response')
  const canonical = new URL(endpoint)
  canonical.searchParams.set('page', String(page))
  return { url: canonical.href, page }
}

function nextLink(
  header: string | null,
  currentPage: number,
): { url: string; page: number } | undefined {
  if (!header) return undefined
  const links = header.split(/,(?=\s*<)/)
  let next: { url: string; page: number } | undefined
  for (const link of links) {
    const match = /^\s*<([^<>]+)>\s*;\s*rel="([^"]+)"\s*$/.exec(link)
    if (!match?.[1] || !match[2]) return fail('invalid-response')
    if (match[2].split(/\s+/).includes('next')) {
      if (next) return fail('invalid-response')
      next = validateNext(match[1], currentPage)
    }
  }
  return next
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail('invalid-response')
  return value as Record<string, unknown>
}

function parsePage(value: unknown): GitHubRepository[] {
  if (!Array.isArray(value)) return fail('invalid-response')
  return value.map((item) => {
    const entry = object(item)
    const owner = object(entry.owner)
    if (
      typeof owner.login !== 'string' ||
      typeof entry.name !== 'string' ||
      !isRemote(`${owner.login}/${entry.name}`) ||
      typeof entry.private !== 'boolean' ||
      typeof entry.default_branch !== 'string' ||
      !entry.default_branch.trim() ||
      (owner.type !== 'User' && owner.type !== 'Organization') ||
      typeof entry.permissions !== 'object' ||
      entry.permissions === null ||
      typeof (entry.permissions as Record<string, unknown>).push !== 'boolean'
    )
      return fail('invalid-response')
    return {
      remote: `${owner.login}/${entry.name}`,
      owner: { login: owner.login, kind: owner.type === 'Organization' ? 'org' : 'user' },
      private: entry.private,
      defaultBranch: entry.default_branch,
      canPush: (entry.permissions as Record<string, unknown>).push as boolean,
    }
  })
}

export async function listGitHubRepositories(
  options: ListGitHubRepositoriesOptions,
): Promise<GitHubRepository[]> {
  if (typeof options.token !== 'string' || !/^[^\s\r\n]{1,8192}$/.test(options.token))
    fail('unauthorized')
  const cancellation = createCancellation()
  const signal = cancellation.signal
  const abort = () => cancellation.abort()
  options.signal?.addEventListener('abort', abort, { once: true })
  if (options.signal?.aborted) cancellation.abort()
  const raceCancellation = async <T>(start: () => Promise<T>): Promise<T> => {
    if (signal.aborted) return fail('cancelled')
    let listener: (() => void) | undefined
    const cancelled = new Promise<never>((_, reject) => {
      listener = () => reject(new GitHubRepositoriesError('cancelled'))
      signal.addEventListener('abort', listener, { once: true })
    })
    try {
      return await Promise.race([
        Promise.resolve().then(() => {
          if (signal.aborted) return fail('cancelled')
          return start()
        }),
        cancelled,
      ])
    } finally {
      if (listener) signal.removeEventListener('abort', listener)
    }
  }
  const request = async (url: string): Promise<GitHubResponse> => {
    if (signal.aborted) return fail('cancelled')
    try {
      return await raceCancellation(() =>
        options.fetch(url, {
          method: 'GET',
          redirect: 'error',
          signal,
          headers: {
            Accept: 'application/vnd.github+json',
            Authorization: `Bearer ${options.token}`,
          },
        }),
      )
    } catch {
      return fail(signal.aborted ? 'cancelled' : 'network')
    }
  }
  try {
    const results: GitHubRepository[] = []
    const seen = new Set<string>()
    const pages = new Set<string>()
    let url: string | undefined = endpoint
    let page = 1
    while (url) {
      if (pages.has(url)) fail('invalid-response')
      pages.add(url)
      const response = await request(url)
      if (!response.ok) {
        const remaining = response.headers.get('x-ratelimit-remaining')
        if (response.status === 401) fail('unauthorized')
        if (response.status === 403 && (remaining === '0' || response.headers.has('retry-after')))
          fail('rate-limited')
        if (response.status === 403) fail('forbidden')
        if (response.status === 429) fail('rate-limited')
        fail('http')
      }
      let body: unknown
      try {
        body = await raceCancellation(() => response.json())
      } catch {
        if (signal.aborted) fail('cancelled')
        fail('invalid-response')
      }
      if (signal.aborted) fail('cancelled')
      for (const repo of parsePage(body)) {
        const identity = repo.remote.toLocaleLowerCase('en-US')
        if (!seen.has(identity)) {
          seen.add(identity)
          results.push(repo)
        }
      }
      const next = nextLink(response.headers.get('link'), page)
      url = next?.url
      if (next) page = next.page
    }
    if (signal.aborted) fail('cancelled')
    return results
  } catch (error) {
    if (error instanceof GitHubRepositoriesError) throw error
    return fail(signal.aborted ? 'cancelled' : 'invalid-response')
  } finally {
    options.signal?.removeEventListener('abort', abort)
  }
}
