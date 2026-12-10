import { createNativeVaultRoot } from './native-vault-root.ios'
import { createGitHubCredentials } from './github-credentials'
import { createNativeCredentialStore } from './native-credentials.ios'
import { createNativeVaultSelectionRegistry } from './vault-selection-settings.ios'
import { createManagedWorkingCopyIOS } from './managed-working-copy.ios'
import { createVaultAcquisition } from './vault-acquisition'

type NativeDependencies = {
  registry?: ReturnType<typeof createNativeVaultSelectionRegistry>
  credential?: () => string | null
  workingCopy?: typeof createManagedWorkingCopyIOS
}

export function createNativeVaultAcquisition(overrides: NativeDependencies = {}) {
  const rootFor = createNativeVaultRoot()
  return createVaultAcquisition({
    registry: overrides.registry ?? createNativeVaultSelectionRegistry(),
    rootFor,
    credential:
      overrides.credential ??
      (() => createGitHubCredentials(createNativeCredentialStore()).readToken()),
    workingCopy:
      overrides.workingCopy ??
      ((selection, credential) => createManagedWorkingCopyIOS(selection, credential)),
  })
}
