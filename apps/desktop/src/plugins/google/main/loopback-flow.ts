import { challengeFor, createVerifier, randomState, type RandomBytes } from './pkce'

interface GoogleTokens {
  accessToken: string
  refreshToken: string
  expiresAt: number
  scopes: string[]
  sub: string
  email: string
}

type LoopbackFlowResult =
  | { kind: 'granted'; tokens: GoogleTokens }
  | { kind: 'denied' }
  | { kind: 'cancelled' }
  | { kind: 'timeout' }

export interface LoopbackFlow {
  readonly authUrl: string
  wait(): Promise<LoopbackFlowResult>
  cancel(): void
}

export interface LoopbackServer {
  readonly port: number
  waitForRedirect(): Promise<Record<string, string>>
  close(): void
}

export type Listen = () => Promise<LoopbackServer>

export interface LoopbackFlowDeps {
  clientId: string
  clientSecret?: string
  scopes: string[]
  listen: Listen
  openBrowser: (url: string) => Promise<void>
  fetch?: typeof globalThis.fetch
  now?: () => number
  random?: RandomBytes
  timeoutMs?: number
  setTimer?: (fn: () => void, ms: number) => { cancel: () => void }
}

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
export const TOKEN_URL = 'https://oauth2.googleapis.com/token'

const REQUEST_TIMEOUT_MS = 15_000

const DEFAULT_TIMEOUT_MS = 5 * 60_000

const CLOSE_PAGE = 'Holi is connected. You can close this tab.'

export async function startLoopbackFlow(deps: LoopbackFlowDeps): Promise<LoopbackFlow> {
  const fetchImpl = deps.fetch ?? globalThis.fetch
  const now = deps.now ?? (() => Date.now())
  const setTimer =
    deps.setTimer ??
    ((fn: () => void, ms: number) => {
      const id = setTimeout(fn, ms)
      return { cancel: () => clearTimeout(id) }
    })

  const verifier = createVerifier(deps.random)
  const challenge = challengeFor(verifier)
  const state = randomState(deps.random)

  const server = await deps.listen()
  const redirectUri = `http://127.0.0.1:${server.port}`

  const authUrl = `${AUTH_URL}?${new URLSearchParams({
    client_id: deps.clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: deps.scopes.join(' '),
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
    access_type: 'offline',
    prompt: 'consent',
  }).toString()}`

  await deps.openBrowser(authUrl)

  let settled = false
  let cancelled = false
  let outcome: Promise<LoopbackFlowResult> | null = null
  const stops: Array<() => void> = []

  const finish = <T>(value: T): T => {
    if (!settled) {
      settled = true
      for (const stop of stops) stop()
      server.close()
    }
    return value
  }

  async function run(): Promise<LoopbackFlowResult> {
    if (cancelled) return { kind: 'cancelled' }

    const timeout = new Promise<LoopbackFlowResult>((resolve) => {
      const timer = setTimer(
        () => resolve({ kind: 'timeout' }),
        deps.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      )
      stops.push(() => timer.cancel())
    })
    const abandoned = new Promise<LoopbackFlowResult>((resolve) => {
      stops.push(() => {
        if (cancelled) resolve({ kind: 'cancelled' })
      })
    })

    const params = await Promise.race([
      server.waitForRedirect().then((p) => ({ redirect: p }) as const),
      timeout.then((r) => ({ done: r }) as const),
      abandoned.then((r) => ({ done: r }) as const),
    ])

    if ('done' in params) return finish(params.done)
    const query = params.redirect

    if (query.state !== state) {
      finish(undefined)
      throw new Error(
        'Google returned a mismatched state parameter — the sign-in was not completed',
      )
    }

    if (query.error !== undefined) {
      if (query.error === 'access_denied') return finish({ kind: 'denied' })
      finish(undefined)
      throw new Error(`Google refused the authorization: ${query.error}`)
    }

    const code = query.code
    if (code === undefined) {
      finish(undefined)
      throw new Error('Google returned no authorization code')
    }

    const body = await post(fetchImpl, TOKEN_URL, {
      client_id: deps.clientId,
      ...(deps.clientSecret === undefined ? {} : { client_secret: deps.clientSecret }),
      code,
      code_verifier: verifier,
      grant_type: 'authorization_code',
      redirect_uri: redirectUri,
    })

    const refreshToken = typeof body.refresh_token === 'string' ? body.refresh_token : null
    if (refreshToken === null) {
      finish(undefined)
      throw new Error(
        'Google returned no refresh token — the grant cannot be renewed. ' +
          'This usually means the authorization request omitted access_type=offline / prompt=consent.',
      )
    }

    const { sub, email } = identityFrom(body.id_token)

    return finish({
      kind: 'granted',
      tokens: {
        accessToken: String(body.access_token),
        refreshToken,
        expiresAt: now() + Number(body.expires_in) * 1000,
        scopes: String(body.scope ?? '')
          .split(' ')
          .filter(Boolean),
        sub,
        email,
      },
    })
  }

  return {
    authUrl,
    wait: () => (outcome ??= run()),
    cancel: () => {
      cancelled = true
      if (!settled) {
        settled = true
        for (const stop of stops) stop()
        server.close()
      }
    },
  }
}

function identityFrom(idToken: unknown): { sub: string; email: string } {
  if (typeof idToken !== 'string') throw new Error('Google returned no id_token')
  const payload = idToken.split('.')[1]
  if (payload === undefined) throw new Error('Google returned a malformed id_token')

  const claims: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
  if (claims === null || typeof claims !== 'object') {
    throw new Error('Google returned a malformed id_token')
  }
  const c = claims as Record<string, unknown>
  if (typeof c.sub !== 'string') throw new Error('Google returned an id_token with no subject')
  return { sub: c.sub, email: typeof c.email === 'string' ? c.email : '' }
}

class GoogleHttpError extends Error {
  status: number
  oauthCode?: string
  constructor(status: number, body: string) {
    super(`Google returned ${status}: ${body}`)
    this.name = 'GoogleHttpError'
    this.status = status
    try {
      const parsed: unknown = JSON.parse(body)
      if (
        parsed !== null &&
        typeof parsed === 'object' &&
        'error' in parsed &&
        typeof parsed.error === 'string'
      )
        this.oauthCode = parsed.error
    } catch {}
  }
}

export async function post(
  fetchImpl: typeof globalThis.fetch,
  url: string,
  params: Record<string, string>,
): Promise<Record<string, unknown>> {
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams(params).toString(),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })

  if (!res.ok) throw new GoogleHttpError(res.status, await res.text().catch(() => ''))
  return (await res.json()) as Record<string, unknown>
}

export { CLOSE_PAGE }
