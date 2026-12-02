/**
 * Which files someone else changed since this person last looked: the file
 * tree's unread marks (docs/features/file-tree.md).
 *
 * A file turns unread when a pulled commit by someone else touches it, and
 * read again once it is shown. This person's own commits, made here or pulled
 * from another of their machines, never mark it, and neither does a file in
 * view as the pull lands. A rename carries the mark along, whoever made it; a
 * delete drops it.
 */

/** One file a pulled commit touched, as `git log --name-status -M` lists it. */
export type PulledFileChange =
  | { kind: 'changed'; path: string }
  | { kind: 'deleted'; path: string }
  | { kind: 'renamed'; from: string; path: string }

/** A pulled commit: its author's email and the files it touched. */
export interface PulledCommit {
  author: string
  files: readonly PulledFileChange[]
}

/**
 * The unread set after a pull: `commits` in the order they were made, `mine`
 * the emails this person commits with, `shown` the files in view as it landed.
 * Sorted, so a saved set compares by value.
 */
export function unreadAfterPull(
  unread: readonly string[],
  commits: readonly PulledCommit[],
  mine: readonly string[],
  shown: readonly string[],
): string[] {
  const me = new Set(mine.map((email) => email.toLowerCase()))
  const next = new Set(unread)
  for (const commit of commits) {
    const theirs = !me.has(commit.author.toLowerCase())
    for (const change of commit.files) {
      if (change.kind === 'deleted') {
        next.delete(change.path)
        continue
      }
      if (change.kind === 'renamed' && next.delete(change.from)) next.add(change.path)
      if (theirs) next.add(change.path)
    }
  }
  for (const path of shown) next.delete(path)
  return [...next].sort()
}

/** The unread set once `paths` have been shown. */
export function markRead(unread: readonly string[], paths: readonly string[]): string[] {
  if (paths.length === 0) return [...unread]
  const seen = new Set(paths)
  return unread.filter((path) => !seen.has(path))
}

/** Apply local moves and deletions to unread paths without marking edits unread. */
export function reconcileUnread(
  unread: readonly string[],
  changes: readonly PulledFileChange[],
): string[] {
  const moved = new Map(
    changes
      .filter(
        (change): change is Extract<PulledFileChange, { kind: 'renamed' }> =>
          change.kind === 'renamed',
      )
      .map(({ from, path }) => [from, path]),
  )
  const deleted = new Set(
    changes.filter((change) => change.kind === 'deleted').map((change) => change.path),
  )
  return [
    ...new Set(
      unread.flatMap((path) => {
        if (deleted.has(path)) return []
        return [moved.get(path) ?? path]
      }),
    ),
  ].sort()
}

/** Every folder above an unread file: a closed folder shows that something
 *  inside it is unread. The vault root (`''`) is not a folder row. */
export function unreadFolders(unread: Iterable<string>): Set<string> {
  const folders = new Set<string>()
  for (const path of unread) {
    for (let slash = path.lastIndexOf('/'); slash > 0; slash = path.lastIndexOf('/', slash - 1)) {
      const folder = path.slice(0, slash)
      if (folders.has(folder)) break
      folders.add(folder)
    }
  }
  return folders
}
