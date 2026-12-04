/**
 * The production wiring: **the only file in `google/` that imports Electron**,
 * for the same reason as `github/electron.ts` (the test suite runs under plain
 * Node).
 */
import {
  app,
  dialog,
  safeStorage,
  shell,
  type BrowserWindow,
  type OpenDialogOptions,
} from 'electron'
import { join } from 'node:path'
import { createGoogleAccounts, type GoogleAccountsManager } from './accounts'
import { GoogleTokenStore } from './token-store'
import { createVaultAccounts } from './vault-accounts'
import { listenLoopback } from './loopback-server'
import { createClientStore } from './credentials'

export function openGoogleExternal(url: string): void {
  void shell
    .openExternal(url)
    .catch((error) =>
      console.warn(`[google] could not open event in the system browser: ${String(error)}`),
    )
}

export async function chooseLocalEventFile(window: BrowserWindow | null): Promise<string | null> {
  const options: OpenDialogOptions = {
    title: 'Choose a file for this Calendar event',
    properties: ['openFile'],
  }
  if (!window || window.isDestroyed()) throw new Error('The Google file picker is unavailable.')
  const result = await dialog.showOpenDialog(window, options)
  if (window.isDestroyed()) throw new Error('The Google file picker is unavailable.')
  return result.canceled ? null : (result.filePaths[0] ?? null)
}

/**
 * Build the Google accounts manager against the real OS keychain and a real
 * loopback listener.
 *
 * Call this **after `app.whenReady()`**: `safeStorage.isEncryptionAvailable()`
 * is not reliable before it.
 */
export function createGoogleAccountsManager(
  userDataDir = app.getPath('userData'),
): Promise<GoogleAccountsManager> {
  return createGoogleAccounts({
    store: new GoogleTokenStore(join(userDataDir, 'google-auth.enc'), safeStorage),
    // Which vault uses which account. Plain JSON beside the tokens.
    vaults: createVaultAccounts(join(userDataDir, 'google-vault-accounts.json')),
    // The person's own OAuth client, when the shipped one will not take them.
    // Keychain-encrypted, as the tokens are.
    clients: createClientStore(join(userDataDir, 'google-client.enc'), safeStorage),
    listen: listenLoopback,
    // The **system** browser, so the consent reuses the user's existing Google
    // session and no credential ever enters the app's web context.
    openBrowser: (url) => shell.openExternal(url),
  })
}
