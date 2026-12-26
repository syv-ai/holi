import { normalizeText, vaultRelPath, type Normalizer } from '@holi/shared'
import { readForChange, writeAtomic } from '../vault-files'
import { scratchpadContentPaths } from '../scratchpad'
import type { StagedChanges } from './staged'
import type { TransformResult } from './relink'

export async function normalizeMd(
  root: string,
  staged: StagedChanges,
  normalizers: readonly Normalizer[],
): Promise<TransformResult> {
  const targets = [...staged.added, ...staged.modified, ...staged.renamed.map((r) => r.to)]
  const changed: string[] = []
  const protectedPaths = scratchpadContentPaths(staged.renamed)

  for (const path of [...new Set(targets)].sort()) {
    if (!path.endsWith('.md') || protectedPaths.has(path)) continue
    const rel = vaultRelPath(path)
    const bytes = await readForChange(root, rel).catch(() => null)
    if (bytes === null) continue
    const text = bytes.toString('utf8')

    const next = normalizeText(text, path, normalizers)
    if (next === text) continue
    await writeAtomic(root, rel, next)
    changed.push(path)
  }

  return {
    changed,
    notes: changed.length === 0 ? [] : [`normalize-md: tidied ${changed.length} file(s)`],
  }
}
