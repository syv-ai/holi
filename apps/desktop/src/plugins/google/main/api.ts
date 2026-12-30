export type GoogleErrorCode = 'reconnect' | 'scope' | 'rate-limit' | 'not-found' | 'unknown'

export class GoogleApiError extends Error {
  code: GoogleErrorCode
  status: number
  retryAfterMs?: number
  constructor(code: GoogleErrorCode, status: number, message: string, retryAfterMs?: number) {
    super(message)
    this.name = 'GoogleApiError'
    this.code = code
    this.status = status
    this.retryAfterMs = retryAfterMs
  }
}

export class GoogleResourceTimeoutError extends Error {
  constructor(cause: unknown) {
    super('Google did not finish the read in time', { cause })
    this.name = 'GoogleResourceTimeoutError'
  }
}

export class GoogleResourceDecodeError extends SyntaxError {
  constructor(cause: SyntaxError) {
    super(cause.message, { cause })
    this.name = 'GoogleResourceDecodeError'
  }
}

export class GoogleWriteUncertainError extends Error {
  constructor(cause: unknown) {
    super('Google did not confirm the write', { cause })
    this.name = 'GoogleWriteUncertainError'
  }
}

export type GoogleDispatchGate = {
  validate: () => Promise<void>
  reserveDispatch: () => Promise<void>
  assertDispatch?: () => void
}

export type GoogleRequestOptions = { ifMatch?: string; signal?: AbortSignal }

export async function untilGoogleAbort<T>(
  signal: AbortSignal | undefined,
  work: () => Promise<T>,
): Promise<T> {
  if (!signal) return work()
  signal.throwIfAborted()
  let abort!: () => void
  const expired = new Promise<never>((_resolve, reject) => {
    abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
  })
  try {
    return await Promise.race([
      expired,
      Promise.resolve().then(() => {
        signal.throwIfAborted()
        return work()
      }),
    ])
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

function eitherSignal(first?: AbortSignal, second?: AbortSignal): AbortSignal | undefined {
  return first && second ? AbortSignal.any([first, second]) : (first ?? second)
}

function requestSignal(signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  return signal ? AbortSignal.any([signal, timeout]) : timeout
}

export const googleReconnectNeeded = (error: unknown): boolean =>
  error instanceof GoogleApiError && (error.code === 'scope' || error.code === 'reconnect')

export function isUncertainGoogleWrite(error: unknown): boolean {
  return error instanceof GoogleWriteUncertainError
}

export interface GoogleApiDeps {
  accessToken: () => Promise<string>
  fetch?: typeof globalThis.fetch
  beforeRequest?: () => void
  prepareWrite?: () => Promise<void>
  assertRequest?: () => void
  untilDispatched?: AbortSignal
}

const REQUEST_TIMEOUT_MS = 20_000

export type GoogleParams = Record<string, string | string[] | undefined>

export class GoogleApi {
  #deps: GoogleApiDeps

  constructor(deps: GoogleApiDeps) {
    this.#deps = deps
  }

  async get<T>(
    url: string,
    params: GoogleParams = {},
    validate?: () => Promise<void>,
    options?: { signal?: AbortSignal },
  ): Promise<T> {
    const query = new URLSearchParams()
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined) continue
      if (Array.isArray(v)) for (const item of v) query.append(k, item)
      else query.set(k, v)
    }
    const full = query.size > 0 ? `${url}?${query.toString()}` : url
    const cancelled = eitherSignal(options?.signal, this.#deps.untilDispatched)
    const token = await this.#accessToken(cancelled)
    this.#deps.assertRequest?.()
    if (validate) await untilGoogleAbort(cancelled, validate)
    this.#deps.assertRequest?.()
    const deadline = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    const signal = cancelled ? AbortSignal.any([cancelled, deadline]) : deadline
    const readFailed = (error: unknown, readingBody = false): never => {
      this.#deps.assertRequest?.()
      if (deadline.aborted && error === deadline.reason) throw new GoogleResourceTimeoutError(error)
      cancelled?.throwIfAborted()
      if (readingBody && error instanceof SyntaxError) throw new GoogleResourceDecodeError(error)
      if (error instanceof TypeError)
        throw new GoogleApiError('unknown', 0, 'Google is temporarily unavailable')
      throw error
    }
    let res: Response
    try {
      res = await untilGoogleAbort(signal, () => {
        this.#deps.assertRequest?.()
        this.#deps.beforeRequest?.()
        return (this.#deps.fetch ?? globalThis.fetch)(full, {
          headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
          signal,
        })
      })
    } catch (error) {
      return readFailed(error)
    }
    this.#deps.assertRequest?.()
    if (!res.ok) {
      const error = await classify(res, signal)
      cancelled?.throwIfAborted()
      this.#deps.assertRequest?.()
      throw error
    }
    let data: T
    try {
      data = (await untilGoogleAbort(signal, () => res.json())) as T
    } catch (error) {
      return readFailed(error, true)
    }
    this.#deps.assertRequest?.()
    return data
  }

  async #accessToken(signal?: AbortSignal): Promise<string> {
    try {
      return await untilGoogleAbort(signal, () => this.#deps.accessToken())
    } catch (err) {
      signal?.throwIfAborted()
      const definitive = err instanceof Error && err.name === 'GoogleReconnectRequiredError'
      throw new GoogleApiError(
        definitive ? 'reconnect' : 'unknown',
        definitive ? 401 : 0,
        definitive ? 'not connected to Google' : 'Google token refresh is temporarily unavailable',
      )
    }
  }

  async #write(
    method: string,
    url: string,
    body?: unknown,
    validate?: () => Promise<void>,
    options?: GoogleRequestOptions & Partial<GoogleDispatchGate>,
    contentType = 'application/json',
    encode: (body: unknown) => BodyInit = JSON.stringify,
  ): Promise<{ res: Response; signal: AbortSignal }> {
    const isWrite = !['GET', 'HEAD'].includes(method.toUpperCase())
    const undispatched = eitherSignal(options?.signal, this.#deps.untilDispatched)
    const cancelled = isWrite ? options?.signal : undispatched
    const token = await this.#accessToken(undispatched)
    this.#deps.beforeRequest?.()
    if (validate) await untilGoogleAbort(undispatched, validate)
    const init: RequestInit = {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        ...(body === undefined ? {} : { 'Content-Type': contentType }),
        ...(options?.ifMatch === undefined ? {} : { 'If-Match': options.ifMatch }),
      },
      ...(body === undefined ? {} : { body: encode(body) }),
    }
    if (isWrite && this.#deps.prepareWrite) await this.#deps.prepareWrite()
    if (options?.reserveDispatch) await untilGoogleAbort(undispatched, options.reserveDispatch)
    this.#deps.assertRequest?.()
    options?.assertDispatch?.()
    undispatched?.throwIfAborted()
    this.#deps.beforeRequest?.()
    const signal = requestSignal(cancelled)
    let dispatched = false
    let res: Response
    try {
      res = await untilGoogleAbort(signal, () => {
        this.#deps.assertRequest?.()
        options?.assertDispatch?.()
        this.#deps.beforeRequest?.()
        undispatched?.throwIfAborted()
        dispatched = true
        return (this.#deps.fetch ?? globalThis.fetch)(url, { ...init, signal })
      })
    } catch (error) {
      if (dispatched && isWrite) {
        throw new GoogleWriteUncertainError(error)
      }
      throw error
    }

    if (!res.ok) {
      const possiblyAccepted =
        isWrite &&
        (res.status === 408 ||
          res.status >= 500 ||
          (method.toUpperCase() !== 'PATCH' && this.#deps.assertRequest && res.status === 404))
      let error: GoogleApiError
      try {
        error = await classify(res, signal)
      } catch (classificationError) {
        if (possiblyAccepted) throw new GoogleWriteUncertainError(classificationError)
        throw classificationError
      }
      if (cancelled?.aborted && possiblyAccepted)
        throw new GoogleWriteUncertainError(cancelled.reason)
      cancelled?.throwIfAborted()
      const uncertain = possiblyAccepted
      try {
        this.#deps.assertRequest?.()
      } catch (ownershipError) {
        if (uncertain) throw new GoogleWriteUncertainError(error)
        throw ownershipError
      }
      if (uncertain) throw new GoogleWriteUncertainError(error)
      throw error
    }
    if (!isWrite) this.#deps.assertRequest?.()
    return { res, signal }
  }

  async post(url: string, body: unknown): Promise<void> {
    const { res, signal } = await this.#write('POST', url, body)
    await untilGoogleAbort(signal, () => res.text()).catch(() => '')
  }

  async patch<T = unknown>(
    url: string,
    body: unknown,
    options?: Partial<GoogleDispatchGate> & GoogleRequestOptions,
  ): Promise<T | undefined> {
    const { res, signal } = await this.#write('PATCH', url, body, options?.validate, options)
    const text = await untilGoogleAbort(signal, () => res.text()).catch(() => '')
    if (!text) return undefined
    try {
      return JSON.parse(text) as T
    } catch {
      return undefined
    }
  }

  async del(url: string): Promise<void> {
    const { res, signal } = await this.#write('DELETE', url)
    await untilGoogleAbort(signal, () => res.text()).catch(() => '')
  }

  async postBinary<T>(
    url: string,
    body: Uint8Array,
    contentType: string,
    validate?: () => Promise<void>,
    options?: GoogleRequestOptions,
  ): Promise<T | null> {
    const { res, signal } = await this.#write(
      'POST',
      url,
      body,
      validate,
      options,
      contentType,
      (value) => new Blob([Buffer.from(value as Uint8Array)]),
    )
    const answer = await untilGoogleAbort(signal, () => res.json()).catch(() => null)
    return answer
  }

  async postJson<T>(
    url: string,
    body: unknown,
    gate?: GoogleDispatchGate,
    options?: GoogleRequestOptions,
  ): Promise<T | null> {
    const { res, signal } = await this.#write('POST', url, body, gate?.validate, {
      ...options,
      reserveDispatch: gate?.reserveDispatch,
      assertDispatch: gate?.assertDispatch,
    })
    const answer = await untilGoogleAbort(signal, () => res.json()).catch(() => null)
    return answer
  }

  async putJson<T>(url: string, body: unknown): Promise<T | null> {
    const { res, signal } = await this.#write('PUT', url, body)
    return await untilGoogleAbort(signal, () => res.json()).catch(() => null)
  }

  async request(
    method: string,
    url: string,
    body?: unknown,
    validate?: () => Promise<void>,
    options?: GoogleRequestOptions,
  ): Promise<unknown> {
    const { res, signal } = await this.#write(method, url, body, validate, options)
    const text = await untilGoogleAbort(signal, () => res.text()).catch((error: unknown) => {
      const cancelled = options?.signal?.aborted || this.#deps.untilDispatched?.aborted
      if (method.toUpperCase() === 'GET' && cancelled) throw error
      return ''
    })
    try {
      this.#deps.assertRequest?.()
    } catch (error) {
      if (!['GET', 'HEAD'].includes(method.toUpperCase()))
        throw new GoogleWriteUncertainError(error)
      throw error
    }
    if (text === '') return null
    try {
      return JSON.parse(text) as unknown
    } catch {
      return text
    }
  }

  async getAll<T>(
    url: string,
    params: GoogleParams,
    items: (page: { items?: T[]; nextPageToken?: string }) => T[],
    cap = 10,
    strict = false,
  ): Promise<T[]> {
    const all: T[] = []
    let pageToken: string | undefined
    for (let i = 0; i < cap; i++) {
      const page = await this.get<{ items?: T[]; nextPageToken?: string }>(url, {
        ...params,
        pageToken,
      })
      all.push(...items(page))
      pageToken = page.nextPageToken
      if (pageToken === undefined) break
      if (strict && i === cap - 1) throw new Error(`Google pagination exceeded ${cap} pages`)
    }
    return all
  }
}

function retryAfterMs(value: string | null): number | undefined {
  if (!value) return undefined
  const seconds = Number(value)
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000
  const timestamp = Date.parse(value)
  return Number.isNaN(timestamp) ? undefined : Math.max(0, timestamp - Date.now())
}

async function classify(res: Response, signal?: AbortSignal): Promise<GoogleApiError> {
  const body = await untilGoogleAbort(signal, () => res.text()).catch(() => '')
  const reason = reasonOf(body)

  if (res.status === 401) {
    return new GoogleApiError('reconnect', 401, 'the Google connection is no longer valid')
  }
  if (res.status === 403) {
    if (
      reason === 'rateLimitExceeded' ||
      reason === 'userRateLimitExceeded' ||
      reason === 'quotaExceeded'
    ) {
      return new GoogleApiError('rate-limit', 403, 'Google is rate limiting this request')
    }
    if (reason === 'insufficientPermissions' || reason === 'ACCESS_TOKEN_SCOPE_INSUFFICIENT') {
      return new GoogleApiError('scope', 403, 'this Google permission was not granted')
    }
    return new GoogleApiError('unknown', 403, `Google refused the request: ${reason ?? body}`)
  }
  if (res.status === 404) return new GoogleApiError('not-found', 404, 'not found in Google')
  if (res.status === 429) {
    return new GoogleApiError(
      'rate-limit',
      429,
      'Google is rate limiting this request',
      retryAfterMs(res.headers.get('Retry-After')),
    )
  }
  return new GoogleApiError('unknown', res.status, `Google returned ${res.status}: ${body}`)
}

function reasonOf(body: string): string | null {
  try {
    const parsed: unknown = JSON.parse(body)
    if (parsed === null || typeof parsed !== 'object') return null
    const error = (parsed as { error?: unknown }).error
    if (error === null || typeof error !== 'object') return null
    const e = error as {
      errors?: { reason?: string }[]
      details?: { reason?: string }[]
      status?: string
    }
    if (
      Array.isArray(e.details) &&
      e.details.some((detail) => detail?.reason === 'ACCESS_TOKEN_SCOPE_INSUFFICIENT')
    )
      return 'ACCESS_TOKEN_SCOPE_INSUFFICIENT'
    return e.errors?.[0]?.reason ?? e.status ?? null
  } catch {
    return null
  }
}
