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
