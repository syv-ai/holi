import { lstat } from 'node:fs/promises'
import { isVaultPath, type VaultRelPath } from '@holi/shared'
import { exactPath } from '@holi/shared/path-safety-node'
import { CapabilityError } from '../../../main/plugin-api'

declare const sent: unique symbol

export type SentDocument = VaultRelPath & { readonly [sent]: true }

const LONGEST_PATH = 4096

const RENAME =
  'send a path relative to the vault with / between folders; a file whose name holds a backslash, or starts with a letter and a colon at the top of the vault, has to be renamed first'

export async function sentDocument(root: string, path: string): Promise<SentDocument> {
  if (path.length > LONGEST_PATH || !isVaultPath(path)) {
    throw new CapabilityError('BAD_REQUEST', 'That is not a path this vault can hold.', RENAME)
  }
  const abs = await exactPath(root, path)
  const info = abs === null ? null : await lstat(abs).catch(() => null)
  if (info?.isFile() !== true) {
    throw new CapabilityError('NOT_FOUND', 'That is not a file in this vault.')
  }
  return path as SentDocument
}
