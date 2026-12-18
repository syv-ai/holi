import type { FolderClaim, PathClaim } from '@/state/plugin-types'

export interface FolderDocumentClaim {
  claim: PathClaim
  folder: FolderClaim
}

export function folderClaims(claims: readonly PathClaim[]): FolderDocumentClaim[] {
  return claims.flatMap((claim) =>
    claim.folder === undefined ? [] : [{ claim, folder: claim.folder }],
  )
}

export function folderDocumentAt(
  claims: readonly FolderDocumentClaim[],
  path: string,
  has: (path: string) => boolean,
): (FolderDocumentClaim & { ready: boolean }) | null {
  for (const c of claims) {
    if (!c.claim.match(path) || !has(`${path}/${c.folder.entry}`)) continue
    return { ...c, ready: c.folder.ready?.(path, has) ?? true }
  }
  return null
}
