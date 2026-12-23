import { lstat } from 'node:fs/promises'
import { isVaultPath, isWholeIdentifier } from '@holi/shared'
import { exactPath } from '@holi/shared/path-safety-node'
import { CapabilityError } from '../../../main/plugin-api'

export async function sentDocument(root: string, path: string): Promise<void> {
  if (!isWholeIdentifier(path) || !isVaultPath(path)) {
    throw new CapabilityError('BAD_REQUEST', 'That is not the path of a document in this vault.')
  }
  const abs = await exactPath(root, path)
  const info = abs === null ? null : await lstat(abs).catch(() => null)
  if (info?.isFile() !== true) {
    throw new CapabilityError('NOT_FOUND', `${path} is not a file in this vault.`)
  }
}
