import { tryGit } from '../git'

const spellings = (path: string): string[] =>
  process.platform === 'darwin' ? [path, path.normalize('NFC')] : [path]

export async function ignoredPaths(
  root: string,
  paths: string[],
  onIncomplete?: () => void,
): Promise<string[]> {
  if (paths.length === 0) return []

  const [outcome, tracked] = await Promise.all([
    tryGit(root, ['check-ignore', '--no-index', '-z', '--stdin'], {
      input: `${[...new Set(paths.flatMap(spellings))].join('\0')}\0`,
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
  const ignored = new Set(outcome.stdout.split('\0'))
  return paths.filter((path) => {
    const spelled = spellings(path)
    return spelled.some((p) => ignored.has(p)) && !spelled.some((p) => indexedOrAncestor.has(p))
  })
}
