import { Utils } from '@nativescript/core'
import { createGitHubCredentials } from './github-credentials'
import { nativeGitHubHttp } from './github-http.native'
import { createNativeCredentialStore } from './native-credentials.ios'
import { createNativeVaultAcquisition } from './native-vault-acquisition.ios'
import { createShellView } from './shell'
import type { ShellDependencies } from './shell-model'

export function createProductionMobileShell() {
  const clientId = NSBundle.mainBundle.objectForInfoDictionaryKey('HoliGitHubOAuthClientID') as
    string | null
  const credentials = () => createGitHubCredentials(createNativeCredentialStore())
  const acquisition = createNativeVaultAcquisition()
  const deps: ShellDependencies = {
    credentials,
    authOptions: { clientId: clientId ?? '', fetch: nativeGitHubHttp.deviceAuth },
    openUrl: async (url) => Boolean(await Utils.openUrl(url)),
    restoreVault: () => acquisition.restore(),
    openVault: (selection) => acquisition.open(selection),
  }
  return createShellView(deps)
}
