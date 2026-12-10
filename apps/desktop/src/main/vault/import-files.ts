import { copyFile, mkdir } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import { vaultRelPath } from '@holi/shared'
import { absPathFor } from './vault-files'

export interface ImportResult {
  imported: string[]
  skipped: { name: string; reason: string }[]
}

const REASONS: Record<string, string> = {
  EEXIST: 'a file of that name is here',
  ENOTSUP: 'folders are not imported yet',
  EISDIR: 'folders are not imported yet',
  EPERM: 'folders are not imported yet',
  EACCES: 'no permission to read it',
  ETIMEDOUT: 'not downloaded to this Mac yet',
}

export function reasonFor(code: string | undefined): string {
  const known = REASONS[code ?? '']
  if (known !== undefined) return known
  return code ? `could not be copied (${code})` : 'could not be copied'
}

export async function importFiles(
  root: string,
  sources: string[],
  destFolder: string,
): Promise<ImportResult> {
  const imported: string[] = []
  const skipped: { name: string; reason: string }[] = []

  for (const source of sources) {
    const name = basename(source)
    const rel = vaultRelPath(destFolder === '' ? name : `${destFolder}/${name}`)
    const abs = absPathFor(root, rel)
    await mkdir(dirname(abs), { recursive: true })
    try {
      await copyFile(source, abs, 1)
      imported.push(rel)
    } catch (err) {
      skipped.push({ name, reason: reasonFor((err as NodeJS.ErrnoException).code) })
    }
  }
  return { imported, skipped }
}
