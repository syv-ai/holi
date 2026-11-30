/**
 * The authenticated Google request: the one place a token meets a URL.
 *
 * Like `github/api.ts`, deliberately not a generated client. What this owns is
 * **classifying a refusal** so the caller can tell "reconnect Google" apart
 * from "you are rate limited" apart from "that scope was never granted".
 *
 * The write verbs differ mainly in whether the answer is read,
 * because a write reported as failed after Google accepted it can be a second
 * email rather than a stale button. Everything they can reach is bounded by
 * `GOOGLE_SCOPES`, which buys thread state, drafts, sends and calendar events,
 * and no ability to delete a mailbox's contents outright.
 *
 * The token arrives as a **getter returning a promise**, never a string: it is
 * `GoogleSession.getAccessToken()`, which refreshes transparently and
 * single-flights. A resolved string would freeze a token that expires in an
 * hour.
 */

export type GoogleErrorCode =
  /** The grant is gone, or the token could not be minted. Reconnect. */
  | 'reconnect'
  /** Authenticated, but this scope was not granted. Distinct from `reconnect`
   *  because the user must approve something new rather than re-approve. */
  | 'scope'
  /** Google is throttling. Backing off is the fix; nothing is wrong. */
  | 'rate-limit'
  /** The thing is not there (a deleted event, a calendar you lost access to). */
  | 'not-found'
  | 'unknown'

export class GoogleApiError extends Error {
  code: GoogleErrorCode
  status: number
  constructor(code: GoogleErrorCode, status: number, message: string) {
    super(message)
    this.name = 'GoogleApiError'
    this.code = code
    this.status = status
  }
}

/** A resource GET exceeded its own deadline, after acquiring a token. */
export class GoogleResourceTimeoutError extends Error {
  constructor(cause: unknown) {
    super('Google did not finish the read in time', { cause })
    this.name = 'GoogleResourceTimeoutError'
  }
}

/** A successful resource GET returned invalid JSON, not an auth or HTTP refusal.
 * Keep the SyntaxError contract for existing readers of malformed bodies. */
export class GoogleResourceDecodeError extends SyntaxError {
  constructor(cause: SyntaxError) {
    super(cause.message, { cause })
    this.name = 'GoogleResourceDecodeError'
  }
}

/** The request left Holi, but Google did not give a definitive verdict. */
export class GoogleWriteUncertainError extends Error {
  constructor(cause: unknown) {
    super('Google did not confirm the write', { cause })
    this.name = 'GoogleWriteUncertainError'
  }
}

/** Recheck provider evidence, then record a reservation before dispatch. */
export type GoogleDispatchGate = {
  validate: () => Promise<void>
  reserveDispatch: () => Promise<void>
  /** Synchronous check after reservation and immediately before the request. */
  assertDispatch?: () => void
}

export interface GoogleApiDeps {
  /** `GoogleSession.getAccessToken` — refreshes and single-flights on its own. */
  accessToken: () => Promise<string>
  fetch?: typeof globalThis.fetch
  beforeRequest?: () => void
  /** Synchronous invitation binding check: no await may separate it from dispatch. */
  assertRequest?: () => void
}

/** A hung request must not stall a panel with no error and nothing to cancel. */
const REQUEST_TIMEOUT_MS = 20_000

/** Query parameters. An **array value means a repeated key** — see `get`. */
export type GoogleParams = Record<string, string | string[] | undefined>

export class GoogleApi {
  #deps: GoogleApiDeps

  constructor(deps: GoogleApiDeps) {
    this.#deps = deps
  }

  async get<T>(url: string, params: GoogleParams = {}): Promise<T> {
    const query = new URLSearchParams()
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined) continue
      // An array becomes REPEATED keys, not a joined value. Google's list-valued
      // parameters (`metadataHeaders`, …) are repeated-key parameters; the comma
      // form reads as one long value that matches nothing, and the request still
      // returns 200 with the field silently missing.
      if (Array.isArray(v)) for (const item of v) query.append(k, item)
      else query.set(k, v)
    }
    const full = query.size > 0 ? `${url}?${query.toString()}` : url

    let token: string
    try {
      token = await this.#deps.accessToken()
    } catch (err) {
      // A dead grant surfaces here rather than as a 401, because the refresh
      // failed before a request was ever made.
      throw new GoogleApiError(
        'reconnect',
        401,
        err instanceof Error ? err.message : 'not connected to Google',
      )
    }

    this.#deps.assertRequest?.()
    const deadline = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    const readFailed = (error: unknown, readingBody = false): never => {
      this.#deps.assertRequest?.()
      // Fetch rejects with the deadline's reason; aborting an already-started
      // body can instead reject with AbortError. Neither is an HTTP response.
      if (
        deadline.aborted &&
        (error === deadline.reason ||
          (readingBody && error instanceof DOMException && error.name === 'AbortError'))
      ) {
        throw new GoogleResourceTimeoutError(error)
      }
      if (readingBody && error instanceof SyntaxError) throw new GoogleResourceDecodeError(error)
      throw error
    }
    const res = await (this.#deps.fetch ?? globalThis.fetch)(full, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: deadline,
    }).catch((error: unknown) => readFailed(error))

    this.#deps.assertRequest?.()
    if (!res.ok) {
      const error = await classify(res)
      this.#deps.assertRequest?.()
      throw error
    }
    const data = (await res.json().catch((error: unknown) => readFailed(error, true))) as T
    this.#deps.assertRequest?.()
    return data
  }

  /**
   * The shared write path: token, request, and Google's refusal turned into a
   * `GoogleApiError`. Each verb only decides what to do with a success.
   *
   * No query-parameter path, deliberately: every write carries its arguments in
   * the body, bar the literal `?sendUpdates=none` the calendar appends itself.
   */
  async #write(
    method: string,
    url: string,
    body?: unknown,
    validate?: () => Promise<void>,
    ifMatch?: string,
    reserveDispatch?: () => Promise<void>,
    assertDispatch?: () => void,
  ): Promise<Response> {
    let token: string
    try {
      token = await this.#deps.accessToken()
    } catch (err) {
      // A dead grant surfaces here rather than as a 401, because the refresh
      // failed before a request was ever made.
      throw new GoogleApiError(
        'reconnect',
        401,
        err instanceof Error ? err.message : 'not connected to Google',
      )
    }

    this.#deps.beforeRequest?.()
    if (validate) await validate()
    const init: RequestInit = {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(ifMatch === undefined ? {} : { 'If-Match': ifMatch }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }
    if (reserveDispatch) await reserveDispatch()
    this.#deps.assertRequest?.()
    assertDispatch?.()
    let res: Response
    try {
      res = await (this.#deps.fetch ?? globalThis.fetch)(url, {
        ...init,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
    } catch (error) {
      // Do not reclassify a refusal from validation or token minting: no write left Holi.
      if (reserveDispatch || this.#deps.assertRequest) throw new GoogleWriteUncertainError(error)
      throw error
    }

    if (!res.ok) {
      const error = await classify(res)
      const uncertain =
        (reserveDispatch || this.#deps.assertRequest) &&
        (error.status === 408 ||
          error.status >= 500 ||
          (method !== 'PATCH' && this.#deps.assertRequest !== undefined && error.status === 404))
      try {
        this.#deps.assertRequest?.()
      } catch (ownershipError) {
        if (uncertain) throw new GoogleWriteUncertainError(error)
        throw ownershipError
      }
      if (uncertain) throw new GoogleWriteUncertainError(error)
      throw error
    }
    this.#deps.assertRequest?.()
    return res
  }

  /**
   * A write whose answer is not read, e.g. the mail label changes.
   *
   * **Returns nothing, deliberately.** Gmail's write endpoints do not all
   * answer with a body. Reading `res.json()` and letting it throw would report
   * a *completed* archive as failed, which then reverts the UI to a state the
   * mailbox no longer has.
   */
  async post(url: string, body: unknown): Promise<void> {
    const res = await this.#write('POST', url, body)
    // Drained rather than ignored: leaving a body unread holds the connection
    // open. Whether it parses is not this function's business.
    await res.text().catch(() => '')
  }

  /**
   * A partial update: `events.patch`.
   *
   * `PATCH` rather than `PUT`: `events.update` replaces the whole resource, so
   * every field the caller did not think to send comes back blank. Moving an
   * event must not be able to erase its description.
   */
  async patch(
    url: string,
    body: unknown,
    options?: Partial<GoogleDispatchGate> & { ifMatch?: string },
  ): Promise<void> {
    const res = await this.#write(
      'PATCH',
      url,
      body,
      options?.validate,
      options?.ifMatch,
      options?.reserveDispatch,
      options?.assertDispatch,
    )
    await res.text().catch(() => '')
  }

  /** A delete: `events.delete`. Answers 204 with no body. */
  async del(url: string): Promise<void> {
    const res = await this.#write('DELETE', url)
    await res.text().catch(() => '')
  }

  /**
   * A write whose answer is worth reading: `messages.send` and `drafts.create`
   * both return an id.
   *
   * Outcomes are split by what Google said, not by what we could read. A
   * non-2xx throws. A 2xx whose body is empty or unparseable resolves to
   * **`null`**: a success with an unknown id, and no caller may treat it as a
   * failure, because a send Google *accepted*, reported as failed, is a second
   * email to a real person once the caller retries.
   */
  async postJson<T>(url: string, body: unknown, gate?: GoogleDispatchGate): Promise<T | null> {
    const res = await this.#write(
      'POST',
      url,
      body,
      gate?.validate,
      undefined,
      gate?.reserveDispatch,
      gate?.assertDispatch,
    )
    // The catch is the design, not defensiveness: past this line Google has
    // already done the thing.
    const answer = await res.json().catch(() => null)
    this.#deps.assertRequest?.()
    return answer
  }

  /**
   * A replacing write whose answer is worth reading: `drafts.update`.
   *
   * `PUT`, unlike `patch`: a draft is rewritten whole on every save, threading
   * headers included, because a saved draft can be sent from a phone and has
   * to carry them itself.
   *
   * `null` on an unreadable 2xx means the same as it does in `postJson`: it
   * worked, and we could not read what it said.
   */
  async putJson<T>(url: string, body: unknown): Promise<T | null> {
    const res = await this.#write('PUT', url, body)
    return await res.json().catch(() => null)
  }

  /**
   * Any method, its answer read if there is one: `holi google api`, whose URL
   * `passthrough.ts` has already built and judged. JSON comes back parsed, an
   * empty answer (a 204) as `null`, anything else as its text. Read as text
   * first because a 2xx is a done thing whether or not its body parses.
   */
  async request(
    method: string,
    url: string,
    body?: unknown,
    validate?: () => Promise<void>,
  ): Promise<unknown> {
    const res = await this.#write(method, url, body, validate)
    const text = await res.text().catch(() => '')
    this.#deps.assertRequest?.()
    if (text === '') return null
    try {
      return JSON.parse(text) as unknown
    } catch {
      return text
    }
  }

  /**
   * Follow `nextPageToken` until the pages run out.
   *
   * Google paginates *everything*, and the default page size is small. `cap`
   * bounds a pathological loop rather than trusting the server to stop.
   */
  async getAll<T>(
    url: string,
    params: GoogleParams,
    items: (page: { items?: T[]; nextPageToken?: string }) => T[],
    cap = 10,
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
    }
    return all
  }
}

/**
 * Turn Google's refusal into something the UI can act on.
 *
 * The distinction that matters most is 401-vs-403: a 401 means the credential
 * is bad (reconnect), while a 403 usually means the credential is fine and the
 * *scope* or the quota is not. Sending someone to reconnect for a rate limit
 * sends them to fix the wrong thing.
 */
async function classify(res: Response): Promise<GoogleApiError> {
  const body = await res.text().catch(() => '')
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
    return new GoogleApiError('rate-limit', 429, 'Google is rate limiting this request')
  }
  return new GoogleApiError('unknown', res.status, `Google returned ${res.status}: ${body}`)
}

/** Google buries the machine-readable reason a few levels down, and reports it
 *  in two different shapes depending on the API. Try both, guess neither. */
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
