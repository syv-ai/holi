import { isInIgnoredDir, isLocalOnlyPath, isSecretPath, vaultRelPath } from './path-safety'

/** -1 rejects malformed paths, 0 excludes protected paths, 1 authorizes a path. */
export function mobileGitPathPolicy(raw: string): -1 | 0 | 1 {
  let path
  try {
    path = vaultRelPath(raw)
  } catch {
    return -1
  }
  if (path !== raw) return -1

  const folded = path.normalize('NFC').toLocaleLowerCase('en-US')
  if (
    isSecretPath(path) ||
    isLocalOnlyPath(path) ||
    isInIgnoredDir(path) ||
    isSecretPath(folded) ||
    isLocalOnlyPath(folded) ||
    isInIgnoredDir(folded) ||
    path.split('/').some((part) => /^\.holi-storage-/i.test(part))
  )
    return 0
  return 1
}

/**
 * Authorize a complete committed Git tree. Every entry must be a regular file
 * at an included path. Paths that alias on case-insensitive or Unicode-normalizing
 * filesystems, and file/directory prefix conflicts, are rejected.
 */
export function authorizeMobileGitTree(
  entries: readonly { path: string; kind: string }[],
): string[] {
  const names = new Map<string, { raw: string; directory: boolean }>()
  const paths = new Set<string>()
  const authorized: string[] = []

  for (const entry of entries) {
    if (entry.kind !== 'file' || mobileGitPathPolicy(entry.path) !== 1)
      throw new Error('Git tree contains unsupported or protected content')
    if (paths.has(entry.path)) throw new Error('Git tree contains filesystem aliases')
    paths.add(entry.path)

    const parts = entry.path.split('/')
    for (let part = 0; part < parts.length; part++) {
      const prefix = parts.slice(0, part + 1).join('/')
      const key = prefix.normalize('NFD').toLocaleLowerCase('en-US')
      const directory = part < parts.length - 1
      const previous = names.get(key)
      if (previous && (previous.raw !== prefix || previous.directory !== directory))
        throw new Error('Git tree contains filesystem aliases')
      names.set(key, { raw: prefix, directory })
    }
    authorized.push(entry.path)
  }

  return authorized
}
