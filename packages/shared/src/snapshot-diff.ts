import type { VaultSnapshot } from './types'

type Versions = Pick<VaultSnapshot, 'docs' | 'files'>

const versionsIn = (snapshot: Versions, folder: string): Map<string, string> =>
  new Map(
    [...snapshot.docs, ...snapshot.files]
      .filter((file) => file.path.startsWith(`${folder}/`))
      .map((file) => [file.path, file.updatedAt]),
  )

export function filesDiffer(before: Versions, after: Versions, folder: string): boolean {
  const was = versionsIn(before, folder)
  const now = versionsIn(after, folder)
  return was.size !== now.size || [...now].some(([path, version]) => was.get(path) !== version)
}
