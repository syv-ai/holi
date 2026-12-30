import { describe, expect, it, vi } from 'vitest'
import { GoogleApi, GoogleApiError, GoogleResourceDecodeError } from '../main/api'

function fetchWith(response: Partial<Response> & { status?: number }) {
  const calls: { url: string; init: RequestInit }[] = []
  const fn = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init })
    return {
      ok: response.status === undefined || response.status < 400,
      status: response.status ?? 200,
      headers: response.headers,
      json: response.json ?? (async () => ({})),
      text: response.text ?? (async () => ''),
    }
  })
  return { calls, fetch: fn as unknown as typeof globalThis.fetch }
}

function apiWith(response: Parameters<typeof fetchWith>[0], token = 'at-1') {
  const { calls, fetch } = fetchWith(response)
  return { calls, api: new GoogleApi({ accessToken: async () => token, fetch }) }
}

const MODIFY = 'https://gmail.googleapis.com/gmail/v1/users/me/threads/t1/modify'
const SEND = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send'

it('preserves the server retry delay for throttled requests', async () => {
  const { api } = apiWith({
    status: 429,
    headers: new Headers({ 'Retry-After': '3' }),
  })

  await expect(api.get('https://gmail.googleapis.com/test')).rejects.toMatchObject({
    code: 'rate-limit',
    retryAfterMs: 3000,
  })
})

it('validates a raw GET after token acquisition and before dispatch', async () => {
  let refreshed!: (value: string) => void
  const token = new Promise<string>((resolve) => {
    refreshed = resolve
  })
  const refusal = new Error('request no longer authorized')
  let allowed = true
  const { fetch, calls } = fetchWith({ text: async () => '{"files":[]}' })
  const api = new GoogleApi({ accessToken: () => token, fetch })
  const read = api.request(
    'GET',
    'https://www.googleapis.com/drive/v3/files',
    undefined,
    async () => {
      if (!allowed) throw refusal
    },
  )
  allowed = false
  refreshed('refreshed-token')
  await expect(read).rejects.toBe(refusal)
  expect(calls).toEqual([])
})

it.each([
  ['before its request is built', 1],
  ['as its request is about to leave', 2],
])('does not dispatch a write whose work stops %s', async (_name, stopsAt) => {
  const work = new AbortController()
  const reason = new Error('the vault stopped')
  const { fetch, calls } = fetchWith({})
  const api = new GoogleApi({
    accessToken: async () => 'at-1',
    fetch,
    untilDispatched: work.signal,
  })
  let checks = 0
  const sending = api.postJson(
    SEND,
    {},
    {
      validate: async () => {},
      reserveDispatch: async () => {},
      assertDispatch: () => {
        checks += 1
        if (checks === stopsAt) work.abort(reason)
      },
    },
  )
  await expect(sending).rejects.toBe(reason)
  expect(calls).toEqual([])
})

it('cancels a request while waiting for the shared access token', async () => {
  const controller = new AbortController()
  const pendingToken = new Promise<string>(() => {})
  const fetch = vi.fn()
  const api = new GoogleApi({ accessToken: () => pendingToken, fetch })
  const pending = api.request(
    'GET',
    'https://www.googleapis.com/drive/v3/files',
    undefined,
    undefined,
    {
      signal: controller.signal,
    },
  )
  controller.abort(new Error('caller cancelled'))
  await expect(pending).rejects.toThrow('caller cancelled')
  expect(fetch).not.toHaveBeenCalled()
})

it('distinguishes invalid JSON in a resource GET from a non-JSON HTTP refusal', async () => {
  const resource = 'https://www.googleapis.com/calendar/v3/calendars/primary/events/id'
  const get = (status: number) =>
    new GoogleApi({
      accessToken: async () => 'fixture-token',
      fetch: async () => new Response('<html>not JSON</html>', { status }),
    }).get(resource)

  await expect(get(200)).rejects.toBeInstanceOf(GoogleResourceDecodeError)
  for (const [status, code] of [
    [401, 'reconnect'],
    [403, 'unknown'],
    [429, 'rate-limit'],
  ] as const) {
    await expect(get(status)).rejects.toMatchObject({ status, code })
  }
})

it('keeps an ambiguous HTTP write refusal uncertain when body reading is aborted', async () => {
  const controller = new AbortController()
  const api = new GoogleApi({
    accessToken: async () => 'fixture-token',
    fetch: async () =>
      ({
        ok: false,
        status: 500,
        text: () => new Promise<string>(() => {}),
      }) as Response,
  })
  const write = api.request('POST', 'https://www.googleapis.com/drive/v3/files', {}, undefined, {
    signal: controller.signal,
  })
  await new Promise((resolve) => setTimeout(resolve, 0))
  controller.abort(new Error('deadline'))
  await expect(write).rejects.toMatchObject({ name: 'GoogleWriteUncertainError' })
})

describe('post', () => {
  it('sends a POST carrying the bearer token and a JSON body', async () => {
    const { calls, api } = apiWith({ json: async () => ({ id: 't1' }) })

    await expect(api.post(MODIFY, { removeLabelIds: ['UNREAD'] })).resolves.toBeUndefined()

    expect(calls).toHaveLength(1)
    expect(calls[0]!.url).toBe(MODIFY)
    expect(calls[0]!.init.method).toBe('POST')
    const headers = calls[0]!.init.headers as Record<string, string>
    expect(headers.Authorization).toBe('Bearer at-1')
    expect(headers['Content-Type']).toBe('application/json')
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ removeLabelIds: ['UNREAD'] })
  })

  it('classifies a 403 insufficientPermissions as `scope`, not `reconnect`', async () => {
    const { api } = apiWith({
      status: 403,
      text: async () =>
        JSON.stringify({ error: { errors: [{ reason: 'insufficientPermissions' }] } }),
    })

    const error = await api.post(MODIFY, {}).catch((e: unknown) => e)

    expect(error).toBeInstanceOf(GoogleApiError)
    expect((error as GoogleApiError).code).toBe('scope')
    expect((error as GoogleApiError).status).toBe(403)
  })

  it('treats a transient token refresh failure as unavailable rather than revoked', async () => {
    const { fetch } = fetchWith({})
    const api = new GoogleApi({
      accessToken: async () => {
        throw new TypeError('fetch failed')
      },
      fetch,
    })

    const error = await api.get('https://www.googleapis.com/test').catch((e: unknown) => e)

    expect(error).toMatchObject({ code: 'unknown', status: 0 })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('surfaces a dead grant as `reconnect` when the token cannot be minted', async () => {
    const { fetch } = fetchWith({})
    const api = new GoogleApi({
      accessToken: async () => {
        const error = new Error('the Google connection has expired')
        error.name = 'GoogleReconnectRequiredError'
        throw error
      },
      fetch,
    })

    const error = await api.post(MODIFY, {}).catch((e: unknown) => e)

    expect((error as GoogleApiError).code).toBe('reconnect')
  })

  it('tolerates an empty body — a modify that returns nothing is a success', async () => {
    const { api } = apiWith({
      json: async () => {
        throw new SyntaxError('Unexpected end of JSON input')
      },
      text: async () => '',
    })

    await expect(api.post(MODIFY, {})).resolves.toBeUndefined()
  })
})

describe('postJson', () => {
  it('returns the parsed body on 200', async () => {
    const { calls, api } = apiWith({ json: async () => ({ id: 'm-1', threadId: 't1' }) })

    await expect(api.postJson<{ id: string }>(SEND, { raw: 'x' })).resolves.toEqual({
      id: 'm-1',
      threadId: 't1',
    })
    expect(calls[0]!.init.method).toBe('POST')
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ raw: 'x' })
  })

  it('returns null when a 200 carries no body', async () => {
    const { api } = apiWith({
      json: async () => {
        throw new SyntaxError('Unexpected end of JSON input')
      },
      text: async () => '',
    })

    await expect(api.postJson(SEND, {})).resolves.toBeNull()
  })

  it('returns null rather than throwing when a 200 body is not JSON', async () => {
    const { api } = apiWith({
      json: async () => {
        throw new SyntaxError('Unexpected token <')
      },
      text: async () => '<html>proxy says hello</html>',
    })

    await expect(api.postJson(SEND, {})).resolves.toBeNull()
  })

  it('throws on a 403 exactly as post does', async () => {
    const { api } = apiWith({
      status: 403,
      text: async () =>
        JSON.stringify({ error: { errors: [{ reason: 'insufficientPermissions' }] } }),
    })

    const error = await api.postJson(SEND, {}).catch((e: unknown) => e)

    expect(error).toBeInstanceOf(GoogleApiError)
    expect((error as GoogleApiError).code).toBe('scope')
  })
})

describe('connection ownership during raw requests', () => {
  const READ = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/fixture-message'
  it('refuses a raw GET whose connection changes during transport', async () => {
    let current = true
    const changed = new GoogleApiError('reconnect', 401, 'fixture connection changed')
    let atTransport!: () => void
    let release!: (response: Response) => void
    const started = new Promise<void>((resolve) => {
      atTransport = resolve
    })
    const response = new Promise<Response>((resolve) => {
      release = resolve
    })
    const api = new GoogleApi({
      accessToken: async () => 'fixture-token',
      assertRequest: () => {
        if (!current) throw changed
      },
      fetch: async () => {
        atTransport()
        return response
      },
    })
    const pending = api.request('get', READ)
    await started
    current = false
    release(Response.json({ privateData: 'old connection' }))
    await expect(pending).rejects.toBe(changed)
  })

  it.each([
    ['raw', 200],
    ['raw', 403],
    ['get', 403],
  ] as const)(
    'refuses %s status %s when ownership changes while consuming its body',
    async (entry, status) => {
      let current = true
      const changed = new GoogleApiError('reconnect', 401, 'fixture connection changed')
      let atRead!: () => void
      let body!: ReadableStreamDefaultController<Uint8Array>
      const reading = new Promise<void>((resolve) => {
        atRead = resolve
      })
      const stream = new ReadableStream<Uint8Array>(
        {
          start(controller) {
            body = controller
          },
          pull() {
            atRead()
          },
        },
        { highWaterMark: 0 },
      )
      const api = new GoogleApi({
        accessToken: async () => 'fixture-token',
        assertRequest: () => {
          if (!current) throw changed
        },
        fetch: async () => new Response(stream, { status }),
      })
      const pending = entry === 'raw' ? api.request('GET', READ) : api.get(READ)
      await reading
      current = false
      body.enqueue(
        new TextEncoder().encode(
          JSON.stringify(
            status === 200
              ? { privateData: 'old connection' }
              : { error: { message: 'old connection error' } },
          ),
        ),
      )
      body.close()
      await expect(pending).rejects.toBe(changed)
    },
  )

  it.each(['GET', 'POST'])(
    'refuses %s before transport if ownership changes during async validation',
    async (method) => {
      let current = true
      const changed = new GoogleApiError('reconnect', 401, 'fixture connection changed')
      let atValidation!: () => void
      let release!: () => void
      const validating = new Promise<void>((resolve) => {
        atValidation = resolve
      })
      const permitted = new Promise<void>((resolve) => {
        release = resolve
      })
      const transport = vi.fn(async () => Response.json({ id: 'should-not-be-sent' }))
      const api = new GoogleApi({
        accessToken: async () => 'fixture-token',
        assertRequest: () => {
          if (!current) throw changed
        },
        fetch: transport,
      })
      const pending = api.request(method, method === 'GET' ? READ : SEND, undefined, async () => {
        atValidation()
        await permitted
      })
      await validating
      current = false
      release()
      await expect(pending).rejects.toBe(changed)
      expect(transport).not.toHaveBeenCalled()
    },
  )

  it('marks a dispatched write uncertain when ownership changes during successful body reading', async () => {
    let current = true
    let body!: ReadableStreamDefaultController<Uint8Array>
    let atBodyRead!: () => void
    const bodyStarted = new Promise<void>((resolve) => {
      atBodyRead = resolve
    })
    const stream = new ReadableStream<Uint8Array>(
      {
        start(controller) {
          body = controller
        },
        pull() {
          atBodyRead()
        },
      },
      { highWaterMark: 0 },
    )
    const changed = new GoogleApiError('reconnect', 401, 'fixture connection changed')
    const api = new GoogleApi({
      accessToken: async () => 'fixture-token',
      assertRequest: () => {
        if (!current) throw changed
      },
      fetch: async () => new Response(stream),
    })
    const pending = api.request('POST', SEND, { raw: 'synthetic mail' })
    await bodyStarted
    current = false
    body.enqueue(new TextEncoder().encode('{"id":"accepted"}'))
    body.close()
    await expect(pending).rejects.toMatchObject({ name: 'GoogleWriteUncertainError' })
  })

  it('preserves an accepted raw write receipt when its connection changes during transport', async () => {
    let current = true
    let atTransport!: () => void
    let release!: (response: Response) => void
    const started = new Promise<void>((resolve) => {
      atTransport = resolve
    })
    const response = new Promise<Response>((resolve) => {
      release = resolve
    })
    const api = new GoogleApi({
      accessToken: async () => 'fixture-token',
      beforeRequest: () => {
        if (!current) throw new Error('connection changed')
      },
      fetch: async () => {
        atTransport()
        return response
      },
    })
    const pending = api.request('POST', SEND, { raw: 'synthetic mail' })
    await started
    current = false
    release(Response.json({ id: 'accepted-receipt' }))
    await expect(pending).resolves.toEqual({ id: 'accepted-receipt' })
  })
})
