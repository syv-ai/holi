import { getEventListeners } from 'node:events'
import { describe, expect, it } from 'vitest'
import { createCancellation } from '../app/device-auth'
import { listGitHubRepositories, type GitHubRepositoriesHttp } from '../app/github-repositories'

const repo = (owner: string, name: string, options: Record<string, unknown> = {}) => ({
  owner: { login: owner, type: 'User' },
  name,
  private: false,
  default_branch: 'main',
  permissions: { push: true },
  ...options,
})
const response = (body: unknown, headers?: HeadersInit, status = 200) =>
  new Response(JSON.stringify(body), { status, headers })
const link = (href: string) => ({ Link: `<${href}>; rel="next"` })
const errorCode = async (promise: Promise<unknown>, code: string) =>
  expect(promise).rejects.toMatchObject({ code })

describe('listGitHubRepositories', () => {
  it('lists validated branch names preserving case and slash while deduplicating', async () => {
    const { listGitHubBranches } = await import('../app/github-repositories')
    const result = await listGitHubBranches({
      remote: 'Owner/Repo',
      token: 'token',
      fetch: async () =>
        response([{ name: 'feature/topic' }, { name: 'Main' }, { name: 'feature/topic' }]),
    })
    expect(result).toEqual(['feature/topic', 'Main'])
  })

  it('collects validated branch pages and discards results when a later page fails', async () => {
    const urls: string[] = []
    const result = await (
      await import('../app/github-repositories')
    ).listGitHubBranches({
      remote: 'Owner/Repo',
      token: 'token',
      fetch: async (url) => {
        urls.push(url)
        return urls.length === 1
          ? response(
              [{ name: 'feature/topic' }, { name: 'Main' }],
              link('https://api.github.com/repositories/123456/branches?per_page=100&page=2'),
            )
          : response([{ name: 'Feature/topic' }, { name: 'release/v1' }])
      },
    })
    expect(result).toEqual(['feature/topic', 'Main', 'Feature/topic', 'release/v1'])
    expect(urls[1]).toBe('https://api.github.com/repos/Owner/Repo/branches?per_page=100&page=2')
    let requests = 0
    await errorCode(
      (await import('../app/github-repositories')).listGitHubBranches({
        remote: 'Owner/Repo',
        token: 'token',
        fetch: async () => {
          requests++
          return requests === 1
            ? response(
                [{ name: 'main' }],
                link('https://api.github.com/repos/Owner/Repo/branches?per_page=100&page=2'),
              )
            : response({}, undefined, 503)
        },
      }),
      'http',
    )
    expect(requests).toBe(2)
  })

  it.each([
    'https://attacker.example/repos/Owner/Repo/branches?per_page=100&page=2',
    'https://api.github.com/repos/Owner/Other/branches?per_page=100&page=2',
    'https://api.github.com/repos/Owner/Repo/branches?per_page=100&page=3',
    'https://api.github.com/repos/Owner/Repo/branches?per_page=100&page=2#fragment',
  ])('does not follow unsafe branch pagination URL %s', async (href) => {
    let requests = 0
    await errorCode(
      (await import('../app/github-repositories')).listGitHubBranches({
        remote: 'Owner/Repo',
        token: 'token',
        fetch: async () => {
          requests++
          return response([{ name: 'main' }], link(href))
        },
      }),
      'invalid-response',
    )
    expect(requests).toBe(1)
  })

  it('classifies branch lookup failures without exposing provider text', async () => {
    const { listGitHubBranches } = await import('../app/github-repositories')
    for (const [status, headers, code] of [
      [401, {}, 'unauthorized'],
      [403, {}, 'forbidden'],
      [404, {}, 'not-found'],
      [429, {}, 'rate-limited'],
      [503, {}, 'http'],
      [403, { 'x-ratelimit-remaining': '0' }, 'rate-limited'],
    ] as const) {
      await errorCode(
        listGitHubBranches({
          remote: 'Owner/Repo',
          token: 'token',
          fetch: async () => response({ message: 'private provider detail' }, headers, status),
        }),
        code,
      )
    }
    await errorCode(
      listGitHubBranches({
        remote: 'Owner/Repo',
        token: 'token',
        fetch: async () => {
          throw new Error('secret')
        },
      }),
      'network',
    )
    await expect(
      listGitHubBranches({
        remote: 'Owner/Repo',
        token: 'token',
        fetch: async () => {
          throw new Error('secret')
        },
      }),
    ).rejects.not.toThrow('secret')
  })

  it('returns a genuine empty result and does not request without a valid token', async () => {
    await expect(
      listGitHubRepositories({ token: 'token', fetch: async () => response([]) }),
    ).resolves.toEqual([])
    let requests = 0
    const fetch: GitHubRepositoriesHttp = async () => {
      requests++
      return response([])
    }
    await errorCode(listGitHubRepositories({ token: 'bad token', fetch }), 'unauthorized')
    const cancellation = createCancellation()
    cancellation.abort()
    await errorCode(
      listGitHubRepositories({ token: 'token', fetch, signal: cancellation.signal }),
      'cancelled',
    )
    expect(requests).toBe(0)
  })

  it('collects canonical pages and retains metadata while deduplicating case-insensitively', async () => {
    const urls: string[] = []
    const fetch: GitHubRepositoriesHttp = async (url, init) => {
      urls.push(url)
      expect(init.redirect).toBe('error')
      return urls.length === 1
        ? response([repo('Owner', 'One')], {
            Link: '<https://api.github.com/user/repos?sort=pushed&page=2&per_page=100>; rel="next", <https://api.github.com/user/repos?per_page=100&sort=pushed&page=1>; rel="prev"',
          })
        : response([
            repo('OWNER', 'one'),
            repo('team', 'readonly', {
              owner: { login: 'team', type: 'Organization' },
              private: true,
              permissions: { push: false },
            }),
          ])
    }
    await expect(listGitHubRepositories({ token: 'token', fetch })).resolves.toEqual([
      {
        remote: 'Owner/One',
        owner: { login: 'Owner', kind: 'user' },
        private: false,
        defaultBranch: 'main',
        canPush: true,
      },
      {
        remote: 'team/readonly',
        owner: { login: 'team', kind: 'org' },
        private: true,
        defaultBranch: 'main',
        canPush: false,
      },
    ])
    expect(new URL(urls[1]).searchParams.get('page')).toBe('2')
  })

  it.each([
    'https://attacker.example/user/repos?per_page=100&sort=pushed&page=2',
    'https://api.github.com.evil/user/repos?per_page=100&sort=pushed&page=2',
    'https://user@api.github.com/user/repos?per_page=100&sort=pushed&page=2',
    'https://api.github.com:444/user/repos?per_page=100&sort=pushed&page=2',
    'https://api.github.com/user/repos?per_page=100&sort=pushed&page=2#fragment',
    'https://api.github.com/other?per_page=100&sort=pushed&page=2',
    'https://api.github.com/user/repos?per_page=100&sort=pushed&page=0',
    'https://api.github.com/user/repos?per_page=100&sort=pushed&page=02',
    'https://api.github.com/user/repos?per_page=100&sort=pushed&page=1',
    'https://api.github.com/user/repos?per_page=100&per_page=100&sort=pushed&page=2',
    'https://api.github.com/user/repos?per_page=100&sort=pushed&page=3',
    'https://api.github.com/user/repos?per_page=100&sort=pushed&page=2&page=2',
  ])('rejects unsafe pagination URL %s', async (href) => {
    const requests: string[] = []
    const fetch: GitHubRepositoriesHttp = async (url, init) => {
      requests.push(url)
      expect(init.headers.Authorization).toBe('Bearer token')
      return response([], link(href))
    }
    await errorCode(listGitHubRepositories({ token: 'token', fetch }), 'invalid-response')
    expect(requests).toEqual(['https://api.github.com/user/repos?per_page=100&sort=pushed'])
  })

  it('rejects malformed, duplicate and cyclic next links without partial results', async () => {
    for (const header of [
      '<https://api.github.com/user/repos?per_page=100&sort=pushed&page=2>; rel="next", <https://api.github.com/user/repos?per_page=100&sort=pushed&page=3>; rel="next"',
      '<not a url>; rel="next"',
    ])
      await errorCode(
        listGitHubRepositories({
          token: 'token',
          fetch: async () => response([repo('a', 'b')], { Link: header }),
        }),
        'invalid-response',
      )
    let n = 0
    await errorCode(
      listGitHubRepositories({
        token: 'token',
        fetch: async () => {
          n++
          return response(
            [repo('a', 'b')],
            link(
              `https://api.github.com/user/repos?per_page=100&sort=pushed&page=${n === 1 ? 2 : 2}`,
            ),
          )
        },
      }),
      'invalid-response',
    )
  })

  it('cancels active requests and propagates abort to the HTTP adapter', async () => {
    let resolveRequest!: (value: Response) => void
    let requestStarted!: () => void
    const started = new Promise<void>((resolve) => {
      requestStarted = resolve
    })
    let requestSignal: Parameters<GitHubRepositoriesHttp>[1]['signal'] | undefined
    const cancellation = new AbortController()
    const pending = listGitHubRepositories({
      token: 'token',
      signal: cancellation.signal,
      fetch: (_url, init) => {
        requestSignal = init.signal
        requestStarted()
        return new Promise((resolve) => {
          resolveRequest = resolve
        })
      },
    })
    await started
    cancellation.abort()
    await errorCode(pending, 'cancelled')
    expect(requestSignal?.aborted).toBe(true)
    expect(getEventListeners(cancellation.signal, 'abort')).toHaveLength(0)
    resolveRequest(response([]))
  })

  it('cancels a real response already consuming its streamed body and discards late success', async () => {
    let bodyRead!: () => void
    const reading = new Promise<void>((resolve) => {
      bodyRead = resolve
    })
    let consumed!: () => void
    const finished = new Promise<void>((resolve) => {
      consumed = resolve
    })
    let body!: ReadableStreamDefaultController<Uint8Array>
    class ReadingResponse extends Response {
      override json(): Promise<unknown> {
        const result = super.json()
        bodyRead()
        return result.finally(consumed)
      }
    }
    const streamed = new ReadingResponse(
      new ReadableStream<Uint8Array>({
        start(controller) {
          body = controller
        },
      }),
    )
    const cancellation = new AbortController()
    const pending = listGitHubRepositories({
      token: 'token',
      signal: cancellation.signal,
      fetch: async () => streamed,
    })
    await reading
    expect(streamed.bodyUsed).toBe(true)
    cancellation.abort()
    await errorCode(pending, 'cancelled')
    expect(getEventListeners(cancellation.signal, 'abort')).toHaveLength(0)
    body.enqueue(new TextEncoder().encode(JSON.stringify([repo('a', 'b')])))
    body.close()
    await finished
  })

  it('does not start an HTTP request cancelled before its dispatch', async () => {
    const cancellation = createCancellation()
    let requests = 0
    const pending = listGitHubRepositories({
      token: 'token',
      signal: cancellation.signal,
      fetch: async () => {
        requests++
        return response([])
      },
    })
    cancellation.abort()
    await errorCode(pending, 'cancelled')
    expect(requests).toBe(0)
  })

  it.each([200, 503])(
    'releases the caller cancellation subscription after HTTP %s',
    async (status) => {
      const cancellation = new AbortController()
      const result = listGitHubRepositories({
        token: 'token',
        signal: cancellation.signal,
        fetch: async () => response([], undefined, status),
      })
      if (status === 200) await expect(result).resolves.toEqual([])
      else await errorCode(result, 'http')
      expect(getEventListeners(cancellation.signal, 'abort')).toHaveLength(0)
    },
  )

  it('sanitizes synchronously aborted and rejected adapter operations', async () => {
    for (const phase of ['fetch', 'json'] as const) {
      const cancellation = createCancellation()
      const fetch: GitHubRepositoriesHttp = async () => {
        if (phase === 'fetch') {
          cancellation.abort()
          return await Promise.reject(new Error('sensitive fetch failure'))
        }
        class RejectingResponse extends Response {
          override json(): Promise<unknown> {
            cancellation.abort()
            return Promise.reject(new Error('sensitive json failure'))
          }
        }
        return new RejectingResponse('[]')
      }
      await errorCode(
        listGitHubRepositories({ token: 'token', fetch, signal: cancellation.signal }),
        'cancelled',
      )
    }
  })

  it('rejects malformed data and discards all pages after later-page failures', async () => {
    for (const value of [
      {},
      [repo('a', 'b', { owner: { login: 'a', type: 'Bot' } })],
      [repo('a', 'b', { owner: { login: 'a', type: ['User'] } })],
      [repo('a', 'b', { default_branch: '' })],
      [repo('a', 'b', { permissions: {} })],
    ])
      await errorCode(
        listGitHubRepositories({ token: 'token', fetch: async () => response(value) }),
        'invalid-response',
      )
    let n = 0
    await errorCode(
      listGitHubRepositories({
        token: 'token',
        fetch: async () => {
          n++
          return n === 1
            ? response(
                [repo('a', 'b')],
                link('https://api.github.com/user/repos?per_page=100&sort=pushed&page=2'),
              )
            : response({}, undefined, 503)
        },
      }),
      'http',
    )
    expect(n).toBe(2)
    await errorCode(
      listGitHubRepositories({
        token: 'token',
        fetch: async () => new Response('{', { status: 200 }),
      }),
      'invalid-response',
    )
  })

  it('sanitizes authentication, rate-limit, HTTP, and network outcomes', async () => {
    for (const [status, headers, code] of [
      [401, {}, 'unauthorized'],
      [403, {}, 'forbidden'],
      [429, {}, 'rate-limited'],
      [403, { 'x-ratelimit-remaining': '0' }, 'rate-limited'],
      [403, { 'retry-after': '5' }, 'rate-limited'],
    ] as const)
      await errorCode(
        listGitHubRepositories({
          token: 'token',
          fetch: async () => response({}, headers, status),
        }),
        code,
      )
    const failure: GitHubRepositoriesHttp = async () => {
      throw new Error('token in adapter message')
    }
    await errorCode(listGitHubRepositories({ token: 'token', fetch: failure }), 'network')
    await expect(listGitHubRepositories({ token: 'token', fetch: failure })).rejects.toMatchObject({
      message: 'GitHub repository listing failed: network',
    })
    await expect(listGitHubRepositories({ token: 'token', fetch: failure })).rejects.not.toThrow(
      'token in adapter message',
    )
  })
})
