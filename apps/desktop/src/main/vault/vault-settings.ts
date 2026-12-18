import { readVaultSettings } from './settings'

export async function readMaxCommittedFileBytes(root: string): Promise<number> {
  return (await readVaultSettings(root)).maxCommittedFileBytes
}
