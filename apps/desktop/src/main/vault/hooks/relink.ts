import { readFile } from 'node:fs/promises'
import { rewriteWikiLinksMulti, vaultRelPath } from '@holi/shared'
import { followNoteComments } from '../note-comments'
import { scratchpadContentPaths } from '../scratchpad'
import { absPathFor, listFiles, writeAtomic } from '../vault-files'
import type { StagedChanges } from './staged'

export interface TransformResult {
  changed: string[]
  notes: string[]
}

export async function relink(root: string, staged: StagedChanges): Promise<TransformResult> {
  const links = await relinkLinks(root, staged)
  const comments = await followNoteComments(root, staged)
  return {
    changed: [...new Set([...links.changed, ...comments.changed])].sort(),
    notes: [...links.notes, ...comments.notes],
  }
}

async function relinkLinks(root: string, staged: StagedChanges): Promise<TransformResult> {
  if (staged.renamed.length === 0) return { changed: [], notes: [] }

  const map = new Map(staged.renamed.map((r) => [r.from, r.to]))
  const protectedPaths = new Set(scratchpadContentPaths(staged.renamed))
  for (const rename of staged.renamed) if (rename.linked) protectedPaths.add(rename.to)
  const changed: string[] = []

  for (const path of await listFiles(root)) {
    if (!path.endsWith('.md') || protectedPaths.has(path)) continue
    const rel = vaultRelPath(path)
    const text = await readFile(absPathFor(root, rel), 'utf8').catch(() => null)
    if (text === null) continue

    const { text: next, count } = rewriteWikiLinksMulti(text, map)
    if (count === 0) continue
    await writeAtomic(root, rel, next)
    changed.push(path)
  }

  changed.sort()
  const notes =
    changed.length === 0
      ? [`relink: ${map.size} rename(s), no inbound links to fix`]
      : [`relink: rewrote links in ${changed.length} file(s) for ${map.size} rename(s)`]
  return { changed, notes }
}
