import { open, readdir } from 'node:fs/promises'
import {
  keptLocalPath,
  localFaultMessage,
  numberedPath,
  vaultRelPath,
  type VaultRelPath,
} from '@holi/shared'
import { readVaultSettings } from './settings'
import { absPathFor } from './vault-files'
import { exactPath } from '@holi/shared/path-safety-node'

const UNTITLED = 'Untitled.md'

export async function newFilesStartLocal(
  root: string,
): Promise<{ startLocal: boolean } | { refused: string }> {
  const settings = await readVaultSettings(root)
  return settings.localFault === undefined
    ? { startLocal: settings.newFilesStartLocal }
    : { refused: localFaultMessage(settings.localFault) }
}

export async function createDocument(
  root: string,
  folder: string,
  onCreated?: (path: string, version: string) => void,
): Promise<{ path: string } | { refused: string }> {
  const rule = await newFilesStartLocal(root)
  if ('refused' in rule) return rule
  const first = rule.startLocal ? (keptLocalPath(UNTITLED) ?? UNTITLED) : UNTITLED
  let normalizedFolder: VaultRelPath | ''
  try {
    normalizedFolder = folder === '' ? '' : vaultRelPath(folder)
  } catch {
    return { refused: 'the destination folder is unsafe' }
  }
  if (normalizedFolder !== '' && (await exactPath(root, normalizedFolder)) === null) {
    return { refused: 'the destination folder is unavailable or unsafe' }
  }
  const within = normalizedFolder === '' ? '' : `${normalizedFolder}/`
  const directory = normalizedFolder === '' ? root : absPathFor(root, normalizedFolder)
  let entries: string[]
  try {
    entries = await readdir(directory)
  } catch {
    return { refused: 'the destination folder is unavailable' }
  }
  const taken = new Set(entries.map((name) => name.toLowerCase()))
  let n = 1
  for (;;) {
    const path = vaultRelPath(`${within}${numberedPath(first, n)}`)
    if (taken.has(numberedPath(first, n).toLowerCase())) {
      n++
      continue
    }
    const safePath = await exactPath(root, path)
    if (safePath === null) return { refused: 'the destination path is unsafe' }
    try {
      const file = await open(absPathFor(root, path), 'wx')
      const info = await file
        .stat()
        .catch(() => null)
        .finally(() => file.close())
      if (info) onCreated?.(path, info.mtime.toISOString())
      return { path }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        n++
        continue
      }
      throw error
    }
  }
}
