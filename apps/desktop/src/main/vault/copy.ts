import { vaultRelPath } from '@holi/shared'
import { readForChange, refuseLinked, writeAtomic } from './vault-files'

export async function copyNotes(
  root: string,
  copies: { from: string; to: string }[],
): Promise<void> {
  for (const c of copies) {
    await refuseLinked(root, vaultRelPath(c.from))
    await refuseLinked(root, vaultRelPath(c.to))
  }
  for (const c of copies) {
    const dest = vaultRelPath(c.to)
    await writeAtomic(root, dest, await readForChange(root, vaultRelPath(c.from)), () =>
      refuseLinked(root, dest),
    )
  }
}
