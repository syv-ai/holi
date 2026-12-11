interface DeviceCode {
  userCode: string
  verificationUri: string
  expiresAt: number
}

export type DeviceFlowResult =
  | { kind: 'granted'; token: string; scopes: string[] }
  | { kind: 'denied' }
  | { kind: 'expired' }
  | { kind: 'cancelled' }

export interface DeviceFlow {
  readonly code: DeviceCode
  wait(): Promise<DeviceFlowResult>
  cancel(): void
}

export interface DeviceFlowDeps {
  clientId: string
  scopes: string[]
  fetch?: typeof globalThis.fetch
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

const DEVICE_CODE_URL = 'https://github.com/login/device/code'
const ACCESS_TOKEN_URL = 'https://github.com/login/oauth/access_token'
const GRANT_TYPE = 'urn:ietf:params:oauth:grant-type:device_code'

const REQUEST_TIMEOUT_MS = 15_000

const SLOW_DOWN_PENALTY_MS = 5_000

export async function startDeviceFlow(deps: DeviceFlowDeps): Promise<DeviceFlow> {
  const fetchImpl = deps.fetch ?? globalThis.fetch
  const now = deps.now ?? (() => Date.now())
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))

  const started = await post(fetchImpl, DEVICE_CODE_URL, {
    client_id: deps.clientId,
    scope: deps.scopes.join(' '),
  }).catch((err: unknown) => {
    if (err instanceof DeviceFlowHttpError && err.status === 404) {
      throw new Error(
        'GitHub returned 404 for the device-code endpoint — the OAuth app most likely ' +
          'does not have the device flow enabled (Settings → Developer settings → ' +
          'OAuth Apps → Enable Device Flow)',
      )
    }
    throw err
  })

  const deviceCode = String(started.device_code)
  const code: DeviceCode = {
    userCode: String(started.user_code),
    verificationUri: String(started.verification_uri),
    expiresAt: now() + Number(started.expires_in) * 1000,
  }

  let intervalMs = Number(started.interval) * 1000
  let cancelled = false
  let outcome: Promise<DeviceFlowResult> | null = null

  async function poll(): Promise<DeviceFlowResult> {
    for (;;) {
      if (cancelled) return { kind: 'cancelled' }
      await sleep(intervalMs)
      if (cancelled) return { kind: 'cancelled' }
      if (now() >= code.expiresAt) return { kind: 'expired' }

      const body = await post(fetchImpl, ACCESS_TOKEN_URL, {
        client_id: deps.clientId,
        device_code: deviceCode,
        grant_type: GRANT_TYPE,
      })

      const error = typeof body.error === 'string' ? body.error : null
      if (error === null) {
        return {
          kind: 'granted',
          token: String(body.access_token),
          scopes: String(body.scope ?? '')
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
        }
      }

      switch (error) {
        case 'authorization_pending':
          break
        case 'slow_down':
          intervalMs =
            typeof body.interval === 'number'
              ? body.interval * 1000
              : intervalMs + SLOW_DOWN_PENALTY_MS
          break
        case 'access_denied':
          return { kind: 'denied' }
        case 'expired_token':
          return { kind: 'expired' }
        default:
          throw new Error(
            `GitHub refused the device grant: ${error}` +
              (typeof body.error_description === 'string' ? ` — ${body.error_description}` : ''),
          )
      }
    }
  }

  return {
    code,
    wait: () => (outcome ??= poll()),
    cancel: () => {
      cancelled = true
    },
  }
}

class DeviceFlowHttpError extends Error {
  status: number
  constructor(status: number, body: string) {
    super(`GitHub returned ${status}: ${body}`)
    this.name = 'DeviceFlowHttpError'
    this.status = status
  }
}

async function post(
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

  if (!res.ok) throw new DeviceFlowHttpError(res.status, await res.text().catch(() => ''))
  return (await res.json()) as Record<string, unknown>
}
