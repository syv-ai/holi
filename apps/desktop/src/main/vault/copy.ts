import { vaultRelPath } from '@holi/shared'
import { readForChange, refuseLinked, writeAtomic } from './vault-files'

export async function copyNotes(
  root: string,
  copies: { from: string; to: string }[],
): Promise<void> {
  for (const c of copies) await refuseLinked(root, vaultRelPath(c.from))
  for (const c of copies) {
    await writeAtomic(root, vaultRelPath(c.to), await readForChange(root, vaultRelPath(c.from)))
  }
}
