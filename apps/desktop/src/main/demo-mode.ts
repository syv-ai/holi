/**
 * Demo mode: the seam `pnpm demo` records PR videos through
 * (apps/desktop/scripts/demo/). An unpackaged Holi started with
 * `HOLI_DEMO_PROFILE=<dir>` takes `<dir>` as its whole profile and is signed in
 * from a plaintext session file there, offline. A packaged build ignores the
 * variable, so a shipped Holi has no way into it.
 *
 * Nothing else changes: whatever asks GitHub gets the error it gets with the
 * wifi off, never a 401, so the session stays signed in and every caller
 * degrades the way it already does offline. The updater needs no switch: it
 * only runs packaged.
 *
 * Imports no Electron, so the guard is tested under plain Node.
 */
import type { App } from 'electron'
import { join, resolve } from 'node:path'
import { GitHubSession } from './github/session'
import { TokenStore, type SafeStorageLike } from './github/token-store'

/** The session file in the demo profile, beside `vaults.json`. */
const DEMO_SESSION_FILE = 'github-auth.json'

/** No keychain: the demo token is a dummy string, written by the profile builder. */
const PLAINTEXT: SafeStorageLike = {
  isEncryptionAvailable: () => true,
  encryptString: (plain) => Buffer.from(plain, 'utf8'),
  decryptString: (stored) => stored.toString('utf8'),
}

/** What `fetch` does offline: reject, which no caller reads as a sign-out. */
const offline: typeof globalThis.fetch = async () => {
  throw new TypeError('fetch failed: Holi demo mode is offline')
}

export interface DemoMode {
  /** The profile directory: `userData` and `sessionData` both. */
  readonly profile: string
  readonly bridgePort: number | null
  /** The signed-in session, read from the profile and never online. */
  session(): Promise<GitHubSession>
}

/**
 * Switches to the demo profile when the build is unpackaged and
 * `HOLI_DEMO_PROFILE` names one; otherwise does nothing and returns null.
 * Call it before anything reads `userData`, the single-instance lock included:
 * that lock lives in `userData`, so a demo runs beside a person's own Holi.
 */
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
