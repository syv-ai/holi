import { describe, expect, it } from 'vitest'
import { createCancellation, authorizeWithGitHub } from '../app/device-auth'
import { createGitHubHttp, type NativeRequest } from '../app/github-http'
import { listGitHubRepositories } from '../app/github-repositories'

const deviceUrl = 'https://github.com/login/device/code'
const tokenUrl = 'https://github.com/login/oauth/access_token'
const reposUrl = 'https://api.github.com/user/repos?per_page=100&sort=pushed'
const signal = () => createCancellation().signal

function response(
  statusCode: number,
  body: unknown,
  headers: Record<string, string | string[]> = {},
) {
  return { statusCode, headers, content: { toJSON: () => body } }
}

const repo = (name: string) => ({
  name,
  owner: { login: 'example', type: 'User' },
  private: true,
  default_branch: 'main',
  permissions: { push: false },
})

function nativeDouble(
  handler: Parameters<typeof createGitHubHttp>[0] extends (arg: infer A) => unknown
    ? (options: A) => ReturnType<NativeRequest>
    : never,
): NativeRequest {
  return handler as NativeRequest
}

describe('native GitHub HTTP', () => {
  it('passes the canonical validated endpoint to native URL parsing', async () => {
    let sentUrl: string | undefined
    const http = createGitHubHttp(async ({ url }) => {
      sentUrl = url
      return response(200, {})
    })
    await http.deviceAuth(` ${deviceUrl}\n`, {
      method: 'POST',
      headers: {},
      body: '',
      signal: signal(),
    })
    expect(sentUrl).toBe(deviceUrl)
  })

  it('does not expose native errors that imitate adapter messages', async () => {
    const nativeError = new Error('Invalid GitHub response', { cause: 'synthetic-secret' })
    const http = createGitHubHttp(async () => {
      throw nativeError
    })
    const error = await http
      .deviceAuth(deviceUrl, {
        method: 'POST',
        headers: {},
        body: '',
        signal: signal(),
      })
      .catch((failure: unknown) => failure)
    expect(error).toBeInstanceOf(Error)
    expect(error).not.toBe(nativeError)
    expect((error as Error).cause).toBeUndefined()
  })

  it('treats response headers as wire values rather than object properties', async () => {
    const http = createGitHubHttp(async () => response(200, {}, { CONSTRUCTOR: 'wire-value' }))
    const result = await http.deviceAuth(deviceUrl, {
      method: 'POST',
      headers: {},
      body: '',
      signal: signal(),
    })
    expect(result.headers.get('constructor')).toBe('wire-value')
    expect(result.headers.has('toString')).toBe(false)
    expect(result.headers.get('toString')).toBeNull()
    expect(result.headers.has('__proto__')).toBe(false)
    expect(result.headers.get('__proto__')).toBeNull()
  })

  it('runs device authorization and token exchange through native HTTP', async () => {
    const calls: Parameters<NativeRequest>[0][] = []
    const http = createGitHubHttp(
      nativeDouble(async (options) => {
        calls.push(options)
        return response(
          200,
          calls.length === 1
            ? {
                device_code: 'device-code',
                user_code: 'USER-CODE',
                verification_uri: 'https://github.com/login/device',
                expires_in: 60,
                interval: 0,
              }
            : { access_token: 'synthetic-token' },
        )
      }),
    )
    let now = 0
    const auth = await authorizeWithGitHub({
      clientId: 'client-id',
      fetch: http.deviceAuth,
      now: () => now,
      wait: async () => {
        now += 1
      },
    })
    expect(auth.userCode).toBe('USER-CODE')
    await expect(auth.wait()).resolves.toBe('synthetic-token')
    expect(calls.map(({ url, method }) => [url, method])).toEqual([
      [deviceUrl, 'POST'],
      [tokenUrl, 'POST'],
    ])
    expect(calls[0]?.content).toContain('scope=repo')
    expect(calls[0]?.headers['Content-Type']).toBe('application/x-www-form-urlencoded')
    expect(calls[1]?.content).toContain('device_code=device-code')
    expect(calls.every((call) => call.dontFollowRedirects && call.timeout > 0)).toBe(true)
  })

  it('lists every read-only repository across native pagination', async () => {
    const calls: Parameters<NativeRequest>[0][] = []
    const http = createGitHubHttp(
      nativeDouble(async (options) => {
        calls.push(options)
        return calls.length === 1
          ? response(200, [repo('first')], {
              Link: '<https://api.github.com/user/repos?per_page=100&sort=pushed&page=2>; rel="next"',
            })
          : response(200, [repo('second')])
      }),
    )
    const repositories = await listGitHubRepositories({
      token: 'synthetic-token',
      fetch: http.repositories,
    })
    expect(repositories.map(({ remote, canPush }) => [remote, canPush])).toEqual([
      ['example/first', false],
      ['example/second', false],
    ])
    expect(calls).toHaveLength(2)
    expect(calls[1]?.url).toContain('page=2')
    expect(calls[0]?.headers.Authorization).toBe('Bearer synthetic-token')
    expect(calls.every((call) => call.dontFollowRedirects && call.timeout > 0)).toBe(true)
  })

  it('collects repository branches through the native adapter with authenticated safe pagination', async () => {
    const calls: Parameters<NativeRequest>[0][] = []
    const http = createGitHubHttp(
      nativeDouble(async (options) => {
        calls.push(options)
        return calls.length === 1
          ? response(200, [{ name: 'feature/topic' }], {
              Link: '<https://api.github.com/repositories/123456/branches?per_page=100&page=2>; rel="next"',
            })
          : response(200, [{ name: 'Main' }])
      }),
    )
    const { listGitHubBranches } = await import('../app/github-repositories')
    await expect(
      listGitHubBranches({ remote: 'Example/Notes', token: 'safe-token', fetch: http.branches }),
    ).resolves.toEqual(['feature/topic', 'Main'])
    expect(calls.map(({ url, headers }) => [url, headers.Authorization])).toEqual([
      ['https://api.github.com/repos/Example/Notes/branches?per_page=100', 'Bearer safe-token'],
      [
        'https://api.github.com/repos/Example/Notes/branches?per_page=100&page=2',
        'Bearer safe-token',
      ],
    ])
    expect(calls.every(({ dontFollowRedirects }) => dontFollowRedirects)).toBe(true)
  })

  it('rejects hostile branch continuations before a second authenticated request', async () => {
    let calls = 0
    const http = createGitHubHttp(async () => {
      calls += 1
      return response(200, [{ name: 'main' }], {
        Link: '<https://api.github.com/repositories/123456/branches?per_page=100&page=2&extra=x>; rel="next"',
      })
    })
    const { listGitHubBranches } = await import('../app/github-repositories')
    await expect(
      listGitHubBranches({ remote: 'Example/Notes', token: 'safe-token', fetch: http.branches }),
    ).rejects.toMatchObject({ code: 'invalid-response' })
    expect(calls).toBe(1)
  })

  it('rejects unsafe endpoints before native I/O', async () => {
    let calls = 0
    const http = createGitHubHttp(async () => {
      calls += 1
      return response(200, {})
    })
    for (const [url, method] of [
      ['http://github.com/login/device/code', 'POST'],
      ['https://user:pass@github.com/login/device/code', 'POST'],
      ['https://github.com/login/device/code#fragment', 'POST'],
      ['https://github.com/login/device/code/extra', 'POST'],
      ['https://evil.example/user/repos?per_page=100&sort=pushed', 'GET'],
      ['https://api.github.com/user/repos?per_page=100&sort=pushed&page=2', 'POST'],
      ['https://github.com/login/device/code', 'GET'],
    ] as const) {
      await expect(
        method === 'POST'
          ? http.deviceAuth(url, { method, headers: {}, body: '', signal: signal() })
          : http.repositories(url, { method, headers: {}, redirect: 'error', signal: signal() }),
      ).rejects.toThrow('Unsupported')
    }
    expect(calls).toBe(0)
  })

  it('preserves case-insensitive response headers and non-success status', async () => {
    const http = createGitHubHttp(async () =>
      response(
        403,
        { message: 'do not expose' },
        {
          'X-RateLimit-Remaining': '0',
          'Set-Cookie': ['a=1', 'b=2'],
          Link: '<next>; rel="next"',
        },
      ),
    )
    const result = await http.repositories(reposUrl, {
      method: 'GET',
      headers: { Authorization: 'Bearer safe' },
      redirect: 'error',
      signal: signal(),
    })
    expect(result.status).toBe(403)
    expect(result.ok).toBe(false)
    expect(result.headers.get('x-ratelimit-remaining')).toBe('0')
    expect(result.headers.get('set-cookie')).toBe('a=1, b=2')
    expect(result.headers.get('link')).toBe('<next>; rel="next"')
    await expect(result.json()).resolves.toEqual({ message: 'do not expose' })
  })

  it('keeps provider status handling in both real callers', async () => {
    const auth = createGitHubHttp(async () => response(401, { message: 'private provider detail' }))
    await expect(authorizeWithGitHub({ clientId: 'id', fetch: auth.deviceAuth })).rejects.toThrow(
      'GitHub authorization HTTP error (401)',
    )
    const listing = createGitHubHttp(async () =>
      response(403, { message: 'private provider detail' }, { 'X-RateLimit-Remaining': '0' }),
    )
    await expect(
      listGitHubRepositories({ token: 'synthetic-token', fetch: listing.repositories }),
    ).rejects.toMatchObject({ code: 'rate-limited' })
  })

  it('refuses redirects and sanitizes malformed bodies and native rejection', async () => {
    let redirectRequests = 0
    const redirect = createGitHubHttp(async () => {
      redirectRequests += 1
      return response(302, { token: 'secret' })
    })
    const result = await redirect.deviceAuth(deviceUrl, {
      method: 'POST',
      headers: {},
      body: 'secret',
      signal: signal(),
    })
    await expect(result.json()).rejects.toThrow('redirect')
    expect(result.status).toBe(302)
    expect(redirectRequests).toBe(1)
    const malformed = createGitHubHttp(async () => ({
      statusCode: 200,
      content: {
        toJSON: () => {
          throw new Error('https://leak/token/body')
        },
      },
    }))
    const bad = await malformed.deviceAuth(deviceUrl, {
      method: 'POST',
      headers: {},
      body: 'secret',
      signal: signal(),
    })
    await expect(bad.json()).rejects.toThrow('Invalid GitHub response')
    const rejected = createGitHubHttp(async () => {
      throw new Error('https://leak/token/body')
    })
    await expect(
      rejected.deviceAuth(deviceUrl, {
        method: 'POST',
        headers: {},
        body: 'secret',
        signal: signal(),
      }),
    ).rejects.toThrow('GitHub network request failed')
  })

  it('cancels before dispatch, while pending, and before parsing', async () => {
    let calls = 0
    const http = createGitHubHttp(async () => {
      calls += 1
      return response(200, { ok: true })
    })
    const already = createCancellation()
    already.abort()
    await expect(
      http.deviceAuth(deviceUrl, {
        method: 'POST',
        headers: {},
        body: '',
        signal: already.signal,
      }),
    ).rejects.toThrow('cancelled')
    const beforeDispatch = createCancellation()
    const pending = http.deviceAuth(deviceUrl, {
      method: 'POST',
      headers: {},
      body: '',
      signal: beforeDispatch.signal,
    })
    beforeDispatch.abort()
    await expect(pending).rejects.toThrow('cancelled')
    expect(calls).toBe(0)

    let resolve!: (value: ReturnType<typeof response>) => void
    let started!: () => void
    const requestStarted = new Promise<void>((done) => {
      started = done
    })
    const neverSettling = createGitHubHttp(
      () =>
        new Promise((done) => {
          resolve = done
          started()
        }),
    )
    const during = createCancellation()
    const outstanding = neverSettling.deviceAuth(deviceUrl, {
      method: 'POST',
      headers: {},
      body: '',
      signal: during.signal,
    })
    await requestStarted
    during.abort()
    await expect(outstanding).rejects.toThrow('cancelled')
    resolve(response(200, { secret: true }))
    await Promise.resolve()

    let reject!: (error: Error) => void
    let rejectedStarted!: () => void
    const rejectedRequestStarted = new Promise<void>((done) => {
      rejectedStarted = done
    })
    const lateReject = createGitHubHttp(
      () =>
        new Promise((_, fail) => {
          reject = fail
          rejectedStarted()
        }),
    )
    const alsoDuring = createCancellation()
    const rejectedLate = lateReject.deviceAuth(deviceUrl, {
      method: 'POST',
      headers: {},
      body: '',
      signal: alsoDuring.signal,
    })
    await rejectedRequestStarted
    alsoDuring.abort()
    await expect(rejectedLate).rejects.toThrow('cancelled')
    reject(new Error('late native failure'))
    await Promise.resolve()

    const parsing = createCancellation()
    const abortInJson = createGitHubHttp(async () => ({
      statusCode: 200,
      content: {
        toJSON: () => {
          parsing.abort()
          return { secret: true }
        },
      },
    }))
    const gotResponse = await abortInJson.deviceAuth(deviceUrl, {
      method: 'POST',
      headers: {},
      body: '',
      signal: parsing.signal,
    })
    await expect(gotResponse.json()).rejects.toThrow('cancelled')
  })
})
