import { dialog, powerMonitor, shell, type BrowserWindow, type OpenDialogOptions } from 'electron'
import { join } from 'node:path'
import { createGoogleAccounts, type GoogleAccountsManager } from './accounts'
import { GoogleTokenStore } from './token-store'
import { createVaultAccounts } from './vault-accounts'
import { listenLoopback } from './loopback-server'
import { createClientStore } from './credentials'
import type { SafeStorageLike } from './token-store'

export function onGooglePowerResume(listener: () => void): () => void {
  powerMonitor.on('resume', listener)
  return () => powerMonitor.removeListener('resume', listener)
}

export async function chooseLocalMailFiles(window: BrowserWindow | null): Promise<string[] | null> {
  const options: OpenDialogOptions = {
    title: 'Attach files to this message',
    properties: ['openFile', 'multiSelections'],
  }
  if (!window || window.isDestroyed()) throw new Error('The Google file picker is unavailable.')
  const result = await dialog.showOpenDialog(window, options)
  if (window.isDestroyed()) throw new Error('The Google file picker is unavailable.')
  return result.canceled ? null : result.filePaths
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

export function createGoogleAccountsManager(
  userDataDir: string,
  credentials: SafeStorageLike,
): Promise<GoogleAccountsManager> {
  return createGoogleAccounts({
    store: new GoogleTokenStore(join(userDataDir, 'google-auth.enc'), credentials),
    vaults: createVaultAccounts(join(userDataDir, 'google-vault-accounts.json')),
    clients: createClientStore(join(userDataDir, 'google-client.enc'), credentials),
    listen: listenLoopback,
    openBrowser: (url) => shell.openExternal(url),
  })
}
