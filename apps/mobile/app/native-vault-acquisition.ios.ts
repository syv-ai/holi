import { knownFolders, path } from '@nativescript/core'
import { nativeIO } from './native-posix.ios'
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
  const rootFor = (remote: string, acquiring: boolean) => {
    const documents = nativeIO.canonical(knownFolders.documents().path)
    if (nativeIO.kind(documents) !== 'directory') throw new Error('Vault directory is unsafe')
    const [owner, repository] = remote.toLowerCase().split('/')
    let current = documents
    const segments = ['vaults', owner, repository]
    for (let index = 0; index < segments.length; index++) {
      const segment = segments[index]!
      const matches = nativeIO.names(current).filter((name) => name.toLowerCase() === segment)
      if (matches.length > 1 || (index === 0 && matches.length && matches[0] !== segment))
        throw new Error('Vault directory is unsafe')
      const next = path.join(current, matches[0] ?? segment)
      const kind = nativeIO.kind(next)
      if (kind === null) {
        if (!acquiring) throw new Error('Vault checkout is missing')
        if (index === segments.length - 1) return next
        nativeIO.mkdir(next)
      } else if (kind !== 'directory') throw new Error('Vault directory is unsafe')
      if (nativeIO.canonical(next) !== next) throw new Error('Vault directory is unsafe')
      if (acquiring && index < segments.length - 1) {
        nativeIO.syncDirectory(next)
        nativeIO.syncDirectory(current)
      }
      current = next
    }
    return current
  }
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
