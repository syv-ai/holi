import { open, stat } from 'node:fs/promises'
import { vaultRelPath } from '@holi/shared'
import { exactPath } from '@holi/shared/path-safety-node'
import {
  pruneEmptiedFolder,
  removeDocFile,
  withFileLock,
  withFileLocks,
  writeAtomic,
} from '../../../main/plugin-api'

export async function writeVaultText(
  root: string,
  path: string,
  text: string,
  guard?: () => Promise<boolean>,
): Promise<boolean> {
  const rel = vaultRelPath(path)
  const abs = await exactPath(root, rel)
  if (abs === null) throw new Error(`refused to write ${path}: not a plain vault path`)
  return withFileLock(abs, async () => {
    if (guard !== undefined && !(await guard())) return false
    await writeAtomic(root, rel, text)
    return true
  })
}

export async function vaultFolderExists(root: string, path: string): Promise<boolean> {
  const abs = await exactPath(root, vaultRelPath(path)).catch(() => null)
  if (abs === null) return false
  return stat(abs).then(
    (s) => s.isDirectory(),
    () => false,
  )
}

export async function removeVaultFiles(
  root: string,
  paths: readonly string[],
  folder: string,
  guard?: () => Promise<boolean>,
): Promise<boolean> {
  const rels = paths.map((path) => vaultRelPath(path))
  for (const rel of rels) {
    if ((await exactPath(root, rel)) === null) {
      throw new Error(`refused to remove ${rel}: not a plain vault path`)
    }
  }
  const removed = await withFileLocks(root, rels, async () => {
    if (guard !== undefined && !(await guard())) return false
    for (const rel of rels) await removeDocFile(root, rel)
    return true
  })
  if (removed) await pruneEmptiedFolder(root, vaultRelPath(folder))
  return removed
}

/** @public */
export const HEAD_BYTES = 1024

export async function readVaultHead(
  root: string,
  path: string,
  bytes = HEAD_BYTES,
): Promise<string | null> {
  const abs = await exactPath(root, vaultRelPath(path)).catch(() => null)
  if (abs === null) return null
  const file = await open(abs, 'r').catch(() => null)
  if (file === null) return null
  try {
    const buf = Buffer.alloc(bytes)
    const { bytesRead } = await file.read(buf, 0, bytes, 0)
    return buf.subarray(0, bytesRead).toString('utf8')
  } finally {
    await file.close()
  }
}
