import { lstat, readFile } from 'node:fs/promises'
import {
  buildDailyNoteContent,
  dailyNoteFilename,
  isDailyNote,
  isUntouchedDailyNote,
  vaultRelPath,
} from '@holi/shared'
import { isScratchpadPath } from './scratchpad'
import { scanBackrefs } from './backrefs'
import { renameNote } from './rename'
import { absPathFor, listFiles, removeDocFile, writeAtomic } from './vault-files'

export async function getOrCreateDaily(
  root: string,
  todayIso: string,
): Promise<{ path: string; created: boolean }> {
  const rel = dailyNoteFilename(todayIso)
  const isThere = await lstat(absPathFor(root, vaultRelPath(rel))).then(
    () => true,
    () => false,
  )
  if (isThere) return { path: rel, created: false }
  await writeAtomic(root, vaultRelPath(rel), buildDailyNoteContent(todayIso))
  return { path: rel, created: true }
}

export async function sweepDaily(
  root: string,
  todayIso: string,
): Promise<{ archived: number; deleted: number }> {
  const todayFile = dailyNoteFilename(todayIso)
  let archived = 0
  let deleted = 0
  for (const path of await listFiles(root)) {
    if (path.includes('/') || !path.endsWith('.md') || path === todayFile || isScratchpadPath(path))
      continue
    const text = await readFile(`${root}/${path}`, 'utf8').catch(() => null)
    if (text === null || !isDailyNote(text)) continue
    const untouched = isUntouchedDailyNote(text, path.slice(0, -3))
    if (untouched && (await scanBackrefs(root, path)).length === 0) {
      await removeDocFile(root, vaultRelPath(path))
      deleted += 1
    } else {
      await renameNote(root, path, `journal/${path}`, { share: false })
      archived += 1
    }
  }
  return { archived, deleted }
}
