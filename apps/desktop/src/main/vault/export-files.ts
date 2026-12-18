import { cp, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { freeCopyPath, vaultRelPath } from '@holi/shared'
import { absPathFor } from './vault-files'
import { reasonFor } from './import-files'

export interface ExportResult {
  landed: { from: string; to: string }[]
  failed: { name: string; reason: string }[]
}

async function exists(abs: string): Promise<boolean> {
  try {
    await stat(abs)
    return true
  } catch {
    return false
  }
}

async function freeNameIn(destDir: string, name: string): Promise<string> {
  const taken = new Set<string>()
  let candidate = join(destDir, name)
  for (let guard = 0; guard < 1000; guard++) {
    if (!(await exists(candidate))) return candidate
    taken.add(candidate)
    candidate = freeCopyPath((p) => taken.has(p), join(destDir, name))
  }
  return candidate
}

export async function exportFiles(
  root: string,
  targets: string[],
  destDir: string,
): Promise<ExportResult> {
  const landed: { from: string; to: string }[] = []
  const failed: { name: string; reason: string }[] = []

  for (const target of targets) {
    const source = absPathFor(root, vaultRelPath(target))
    const name = basename(target)
    try {
      const to = await freeNameIn(destDir, name)
      await cp(source, to, { recursive: true })
      landed.push({ from: target, to })
    } catch (err) {
      failed.push({ name, reason: reasonFor((err as NodeJS.ErrnoException).code) })
    }
  }
  return { landed, failed }
}
