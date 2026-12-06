import type { NativeFiles } from './native-files'
import { recoverMoves } from './storage-move'
import {
  vaultRelPath,
  isSecretPath,
  isInIgnoredDir,
  shownPathOrNull,
  type VaultRelPath,
} from '@holi/shared/mobile-path-safety'
import type { StorageCheckpointCallback } from './native-files'
import { withVaultLock } from './vault-lock'

export function validateStoragePath(raw: string): VaultRelPath {
  const path = vaultRelPath(raw)
  if (
    isSecretPath(path) ||
    isInIgnoredDir(path) ||
    path.split('/').some((part) => part.startsWith('.holi-storage-')) ||
    !shownPathOrNull(path)
  ) {
    throw new Error('Path is not available to vault storage')
  }
  return path
}

/** Serialize a checkout: reads refuse pending Git recovery; writes recover it before storage. */
export async function withVaultOperation<T>(
  adapter: NativeFiles,
  root: string,
  work: (canonicalRoot: string) => Promise<T>,
  checkpoint?: StorageCheckpointCallback,
  access: 'read' | 'write' = 'write',
): Promise<T> {
  const canonicalRoot = await adapter.canonicalRoot(root)
  return withVaultLock(canonicalRoot, async () => {
    if (access === 'read') {
      if (await adapter.gitRecoveryPending(canonicalRoot))
        throw Object.assign(new Error('Vault Git recovery is pending'), {
          refusal: {
            code: 'recovery-needed',
            message: 'Vault Git recovery is pending',
            recoveryNeeded: true,
          },
        })
    } else {
      await adapter.recoverGit(canonicalRoot)
      // A false success must not expose an unresolved native transaction to storage.
      if (await adapter.gitRecoveryPending(canonicalRoot))
        throw Object.assign(new Error('Vault Git recovery did not finish'), {
          refusal: {
            code: 'recovery-needed',
            message: 'Vault Git recovery did not finish',
            recoveryNeeded: true,
          },
        })
    }
    await recoverMoves(adapter, canonicalRoot, validateStoragePath, checkpoint)
    return work(canonicalRoot)
  })
}
