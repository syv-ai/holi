import { knownFolders, path } from '@nativescript/core'
import { createGitHubCredentials } from './github-credentials'
import { createNativeCredentialStore } from './native-credentials.ios'
import { createNativeVaultSelectionRegistry } from './vault-selection-settings.ios'
import { createManagedWorkingCopyIOS } from './managed-working-copy.ios'
import { createVaultAcquisition } from './vault-acquisition'

export function createNativeVaultAcquisition() {
  const credentials = createGitHubCredentials(createNativeCredentialStore())
  const rootFor = (remote: string) => {
    const separator = remote.indexOf('/')
    const owner = remote.slice(0, separator)
    const repository = remote.slice(separator + 1)
    return path.join(knownFolders.documents().path, 'vaults', owner, repository)
  }
  return createVaultAcquisition({
    registry: createNativeVaultSelectionRegistry(),
    rootFor,
    credential: () => credentials.readToken(),
    workingCopy: (selection, credential) => createManagedWorkingCopyIOS(selection, credential),
  })
}
