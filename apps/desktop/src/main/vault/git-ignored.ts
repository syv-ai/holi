import { tryGit } from '../git'

const spellings = (path: string): string[] =>
  process.platform === 'darwin' ? [path, path.normalize('NFC')] : [path]

export async function trackedPaths(root: string): Promise<ReadonlySet<string> | null> {
  const listed = await tryGit(root, ['ls-files', '-z'], {}).catch(() => null)
  if (listed === null || !listed.ok) return null
  const indexedOrAncestor = new Set<string>()
  for (const path of listed.stdout.split('\0').filter((p) => p !== '')) {
    indexedOrAncestor.add(path)
    let parent = path
    while (parent.includes('/')) {
      parent = parent.slice(0, parent.lastIndexOf('/'))
      indexedOrAncestor.add(parent)
    }
  }
  return indexedOrAncestor
}

export async function ignoredPaths(
  root: string,
  paths: string[],
  onIncomplete?: () => void,
  tracked?: ReturnType<typeof trackedPaths>,
): Promise<string[]> {
  if (paths.length === 0) return []

  const [outcome, indexedOrAncestor] = await Promise.all([
    tryGit(root, ['check-ignore', '--no-index', '-z', '--stdin'], {
      input: `${[...new Set(paths.flatMap(spellings))].join('\0')}\0`,
    }).catch(() => null),
    tracked ?? trackedPaths(root),
  ])

  if (outcome === null || (outcome.code !== 0 && outcome.code !== 1)) {
    onIncomplete?.()
    return []
  }

  if (indexedOrAncestor === null) {
    onIncomplete?.()
    return []
  }
  const ignored = new Set(outcome.stdout.split('\0'))
  return paths.filter((path) => {
    const spelled = spellings(path)
    return spelled.some((p) => ignored.has(p)) && !spelled.some((p) => indexedOrAncestor.has(p))
  })
}
