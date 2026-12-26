import { isLocalOnlyPath, rewriteWikiLinks, vaultRelPath } from '@holi/shared'
import { scanBackrefs } from './backrefs'
import { isScratchpadPath } from './scratchpad'
import { refuseUnconfirmedShare } from './share-guard'
import { oneMoveAtATime, relinkNote } from './move'
import { moveNoteComments } from './note-comments'
import { moveDocFile, refuseLinked, withFileLocks } from './vault-files'

export async function renameNote(
  root: string,
  from: string,
  to: string,
  { share, localLinksOnly = false }: { share: boolean; localLinksOnly?: boolean },
): Promise<{ rewritten: { path: string; count: number }[] }> {
  return oneMoveAtATime(async () => {
    await refuseUnconfirmedShare(root, share, [{ from, to }])
    await refuseLinked(root, vaultRelPath(from))
    await refuseLinked(root, vaultRelPath(to))
    return renameNow(root, from, to, localLinksOnly)
  })
}

async function renameNow(
  root: string,
  from: string,
  to: string,
  localLinksOnly: boolean,
): Promise<{ rewritten: { path: string; count: number }[] }> {
  const referrers = (await scanBackrefs(root, from)).filter(
    (ref) => !isScratchpadPath(ref.path) && (!localLinksOnly || isLocalOnlyPath(ref.path)),
  )
  for (const ref of referrers) {
    await relinkNote(root, ref.path, (text) => rewriteWikiLinks(text, from, to))
  }
  const names = [vaultRelPath(from), vaultRelPath(to)] as const
  await withFileLocks(root, names, () => moveDocFile(root, ...names))
  await moveNoteComments(root, [{ from, to }])
  return { rewritten: referrers }
}
