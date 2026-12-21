import { copyFile, mkdir, stat } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import { keptLocalPath, vaultRelPath } from '@holi/shared'
import { newFilesStartLocal } from './new-files'
import { absPathFor } from './vault-files'
import { exactPath } from '@holi/shared/path-safety-node'

export interface ImportResult {
  imported: string[]
  skipped: { name: string; reason: string }[]
  refused?: string
}

const FOLDER = 'folders are not imported yet'

const REASONS: Record<string, string> = {
  EEXIST: 'a file of that name is here',
  ENOTSUP: FOLDER,
  EISDIR: FOLDER,
  EPERM: FOLDER,
  EACCES: 'no permission to read it',
  ETIMEDOUT: 'not downloaded to this Mac yet',
}

const NO_EXTENSION =
  'new files start local, and a name without an extension cannot carry the .local. marker'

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
  const rule = await newFilesStartLocal(root)
  if ('refused' in rule) return { imported, skipped, refused: rule.refused }
  const { startLocal } = rule
  let folder: string
  try {
    folder = destFolder === '' ? '' : vaultRelPath(destFolder)
  } catch {
    return { imported, skipped, refused: 'the destination folder is unsafe' }
  }
  if (folder !== '' && (await exactPath(root, folder)) === null) {
    return { imported, skipped, refused: 'the destination folder is unavailable or unsafe' }
  }

  for (const source of sources) {
    const given = basename(source)
    if (await isFolder(source)) {
      skipped.push({ name: given, reason: FOLDER })
      continue
    }
    const name = startLocal ? keptLocalPath(given) : given
    if (name === null) {
      skipped.push({ name: given, reason: NO_EXTENSION })
      continue
    }
    const rel = vaultRelPath(folder === '' ? name : `${folder}/${name}`)
    if ((await exactPath(root, rel)) === null) {
      skipped.push({ name: given, reason: 'the destination path is unsafe' })
      continue
    }
    const abs = absPathFor(root, rel)
    await mkdir(dirname(abs), { recursive: true })
    if ((await exactPath(root, rel)) === null) {
      skipped.push({ name: given, reason: 'the destination path is unsafe' })
      continue
    }
    try {
      await copyFile(source, abs, 1)
      imported.push(rel)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      skipped.push({
        name: given,
        reason: code === 'EEXIST' && name !== given ? `${name} is already here` : reasonFor(code),
      })
    }
  }
  return { imported, skipped }
}

function isFolder(source: string): Promise<boolean> {
  return stat(source).then(
    (found) => found.isDirectory(),
    () => false,
  )
}
