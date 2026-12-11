import { readFile } from 'node:fs/promises'
import { vaultRelPath } from '@holi/shared'
import { absPathFor, writeAtomic } from './vault-files'

export async function copyNotes(
  root: string,
  copies: { from: string; to: string }[],
): Promise<void> {
  for (const c of copies) {
    const text = await readFile(absPathFor(root, vaultRelPath(c.from)), 'utf8')
    await writeAtomic(root, vaultRelPath(c.to), text)
  }
}
