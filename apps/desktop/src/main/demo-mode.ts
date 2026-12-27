import type { App, Shell, WebRequest } from 'electron'
import { join, resolve } from 'node:path'
import { GitHubSession } from './github/session'
import { TokenStore, type SafeStorageLike } from './github/token-store'

const DEMO_SESSION_FILE = 'github-auth.json'

const GOOGLE_HOSTS = ['google.com', 'googleapis.com', 'gstatic.com', 'googleusercontent.com']

const PLAINTEXT: SafeStorageLike = {
  isEncryptionAvailable: () => true,
  encryptString: (plain) => Buffer.from(plain, 'utf8'),
  decryptString: (stored) => stored.toString('utf8'),
}

const offline: typeof globalThis.fetch = async () => {
  throw new TypeError('fetch failed: Holi demo mode is offline')
}

export interface DemoMode {
  readonly profile: string
  readonly bridgePort: number | null
  readonly credentials: SafeStorageLike
  session(): Promise<GitHubSession>
  keepRendererOffGoogle(webRequest: Pick<WebRequest, 'onBeforeSendHeaders'>): void
  stubExternal(shell: Pick<Shell, 'openExternal'>): void
  externalUrls(): readonly string[]
}

export function enterDemoMode(
  app: Pick<App, 'isPackaged' | 'setPath'>,
  env: NodeJS.ProcessEnv = process.env,
  global: { fetch: typeof globalThis.fetch } = globalThis,
): DemoMode | null {
  const dir = env['HOLI_DEMO_PROFILE']
  if (app.isPackaged || !dir) return null
  const profile = resolve(dir)
  const requestedPort = env['HOLI_DEMO_BRIDGE_PORT']
  const bridgePort = requestedPort === undefined ? null : Number(requestedPort)
  if (
    bridgePort !== null &&
    (!Number.isSafeInteger(bridgePort) || bridgePort < 1 || bridgePort > 65535)
  ) {
    throw new Error('HOLI_DEMO_BRIDGE_PORT must be an integer from 1 to 65535')
  }
  const google = googleStandIn(env['HOLI_DEMO_GOOGLE'])
  env['GIT_AUTHOR_NAME'] = 'Ada Holm'
  env['GIT_AUTHOR_EMAIL'] = 'ada@syv.ai'
  env['GIT_COMMITTER_NAME'] = 'Ada Holm'
  env['GIT_COMMITTER_EMAIL'] = 'ada@syv.ai'
  app.setPath('userData', profile)
  app.setPath('sessionData', profile)
  global.fetch = answerGoogleFrom(google, global.fetch)
  const external: string[] = []
  return {
    profile,
    bridgePort,
    credentials: PLAINTEXT,
    session: () =>
      GitHubSession.load({
        store: new TokenStore(join(profile, DEMO_SESSION_FILE), PLAINTEXT),
        fetch: offline,
      }),
    keepRendererOffGoogle: (webRequest) =>
      webRequest.onBeforeSendHeaders(
        { urls: GOOGLE_HOSTS.flatMap((host) => [`*://${host}/*`, `*://*.${host}/*`]) },
        (_details, callback) => callback({ cancel: true }),
      ),
    stubExternal: (shell) => {
      shell.openExternal = async (url) => {
        external.push(url)
      }
    },
    externalUrls: () => [...external],
  }
}

function googleStandIn(value: string | undefined): URL | null {
  if (value === undefined) return null
  const url = URL.canParse(value) ? new URL(value) : null
  if (url === null || url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.port === '')
    throw new Error('HOLI_DEMO_GOOGLE must be http://127.0.0.1:<port>')
  return url
}

const isGoogle = (host: string) =>
  GOOGLE_HOSTS.some((google) => host === google || host.endsWith(`.${google}`))

function answerGoogleFrom(
  standIn: URL | null,
  fetch: typeof globalThis.fetch,
): typeof globalThis.fetch {
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input)
    const host = url.hostname.replace(/\.+$/, '')
    if (!isGoogle(host)) return fetch(input, init)
    if (standIn === null) return offline(input, init)
    const local = new URL(`/${host}${url.pathname}${url.search}`, standIn)
    return fetch(new Request(local, new Request(input, init)))
  }
}
