import type { App } from 'electron'
import { join, resolve } from 'node:path'
import { GitHubSession } from './github/session'
import { TokenStore, type SafeStorageLike } from './github/token-store'

const DEMO_SESSION_FILE = 'github-auth.json'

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
  session(): Promise<GitHubSession>
}

export function enterDemoMode(
  app: Pick<App, 'isPackaged' | 'setPath'>,
  env: NodeJS.ProcessEnv = process.env,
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
  app.setPath('userData', profile)
  app.setPath('sessionData', profile)
  return {
    profile,
    bridgePort,
    session: () =>
      GitHubSession.load({
        store: new TokenStore(join(profile, DEMO_SESSION_FILE), PLAINTEXT),
        fetch: offline,
      }),
  }
}
