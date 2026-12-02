export type NativeRequest = (options: {
  url: string
  method: 'GET' | 'POST'
  headers: Record<string, string>
  content?: string
  timeout: number
  dontFollowRedirects: true
}) => Promise<{
  statusCode: number
  headers?: Record<string, string | string[]>
  content?: { toJSON(): unknown }
}>

const API = 'https://api.github.com'
const LOGIN = 'https://github.com'
const timeout = 20_000

function permitted(url: string, method: 'GET' | 'POST') {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error('Unsupported GitHub request')
  }
  if (parsed.username || parsed.password || parsed.hash)
    throw new Error('Unsupported GitHub request')
  if (method === 'GET' && parsed.href === `${API}/user/repos?per_page=100&sort=pushed`) return
  if (
    method === 'POST' &&
    parsed.origin === LOGIN &&
    (parsed.pathname === '/login/device/code' || parsed.pathname === '/login/oauth/access_token') &&
    !parsed.search
  )
    return
  throw new Error('Unsupported GitHub request')
}

export function createGitHubHttp(request: NativeRequest) {
  const send = async (
    url: string,
    method: 'GET' | 'POST',
    headers: Record<string, string>,
    body: string | undefined,
    signal: {
      readonly aborted: boolean
      addEventListener(type: 'abort', listener: () => void, options?: { once?: boolean }): void
      removeEventListener(type: 'abort', listener: () => void): void
    },
  ) => {
    permitted(url, method)
    if (signal.aborted) throw new Error('GitHub request cancelled')
    let listener: (() => void) | undefined
    const aborted = new Promise<never>((_, reject) => {
      listener = () => reject(new Error('GitHub request cancelled'))
      signal.addEventListener('abort', listener, { once: true })
    })
    const pending = Promise.resolve().then(() =>
      request({ url, method, headers, content: body, timeout, dontFollowRedirects: true }),
    )
    pending.catch(() => undefined)
    try {
      const response = await Promise.race([pending, aborted])
      if (signal.aborted) throw new Error('GitHub request cancelled')
      const normalized: Record<string, string> = {}
      for (const [key, value] of Object.entries(response.headers ?? {}))
        normalized[key.toLowerCase()] = Array.isArray(value) ? value.join(', ') : value
      const json = async () => {
        if (signal.aborted) throw new Error('GitHub request cancelled')
        if (response.statusCode >= 300 && response.statusCode < 400)
          throw new Error('GitHub redirect refused')
        let value: unknown
        try {
          value = response.content?.toJSON()
        } catch {
          throw new Error('Invalid GitHub response')
        }
        if (signal.aborted) throw new Error('GitHub request cancelled')
        return value
      }
      return {
        status: response.statusCode,
        ok: response.statusCode >= 200 && response.statusCode < 300,
        headers: {
          get: (name: string) => normalized[name.toLowerCase()] ?? null,
          has: (name: string) => name.toLowerCase() in normalized,
        },
        json,
      }
    } catch (error) {
      if (signal.aborted) throw new Error('GitHub request cancelled')
      if (error instanceof Error && error.message === 'GitHub redirect refused') throw error
      throw new Error('GitHub network request failed')
    } finally {
      if (listener) signal.removeEventListener('abort', listener)
    }
  }
  return {
    deviceAuth: (
      url: string,
      init: {
        method: 'POST'
        headers: Record<string, string>
        body: string
        signal: Parameters<typeof send>[4]
      },
    ) => send(url, 'POST', init.headers, init.body, init.signal),
    repositories: (
      url: string,
      init: {
        method: 'GET'
        headers: Record<string, string>
        redirect: 'error'
        signal: Parameters<typeof send>[4]
      },
    ) => send(url, 'GET', init.headers, undefined, init.signal),
  }
}
