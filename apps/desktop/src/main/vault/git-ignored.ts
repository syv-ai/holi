import { tryGit } from '../git'

export async function ignoredPaths(
  root: string,
  paths: string[],
  onIncomplete?: () => void,
): Promise<string[]> {
  if (paths.length === 0) return []

  const [outcome, tracked] = await Promise.all([
    tryGit(root, ['check-ignore', '--no-index', '-z', '--stdin'], {
      input: `${paths.join('\0')}\0`,
    }).catch(() => null),
    tryGit(root, ['ls-files', '-z'], {}).catch(() => null),
  ])

  if (outcome === null || (outcome.code !== 0 && outcome.code !== 1)) {
    onIncomplete?.()
    return []
  }

  if (tracked === null || !tracked.ok) {
    onIncomplete?.()
    return []
  }
  const indexedOrAncestor = new Set<string>()
  for (const path of tracked.stdout.split('\0').filter((p) => p !== '')) {
    indexedOrAncestor.add(path)
    let parent = path
    while (parent.includes('/')) {
      parent = parent.slice(0, parent.lastIndexOf('/'))
      indexedOrAncestor.add(parent)
    }
  }
  return outcome.stdout.split('\0').filter((p) => p !== '' && !indexedOrAncestor.has(p))
}
