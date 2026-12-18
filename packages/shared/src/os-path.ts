export type PathPlatform = 'win32' | 'posix'

const msysDrive = (path: string): string =>
  path.replace(/^\/([A-Za-z])(?=\/|$)/, (_, drive: string) => `${drive.toUpperCase()}:`)

const slashed = (path: string, platform: PathPlatform): string =>
  platform === 'win32' ? msysDrive(path).replaceAll('\\', '/') : path

const folded = (name: string, platform: PathPlatform): string =>
  platform === 'win32' ? name.toLowerCase() : name

export function pathBelowRoot(root: string, osPath: string, platform: PathPlatform): string | null {
  const top = `${slashed(root, platform).replace(/\/+$/, '')}/`
  const here = slashed(osPath, platform)
  if (!folded(here, platform).startsWith(folded(top, platform))) return null
  return here.length > top.length ? here.slice(top.length) : null
}

export type VaultPathIndex = ReadonlyMap<string, string>

export function vaultPathIndex(paths: Iterable<string>, platform: PathPlatform): VaultPathIndex {
  const index = new Map<string, string>()
  for (const path of paths) {
    const key = folded(path, platform)
    if (!index.has(key)) index.set(key, path)
  }
  return index
}

export function resolveVaultPath(
  root: string,
  osPath: string,
  index: VaultPathIndex,
  platform: PathPlatform,
): string | null {
  const rel = pathBelowRoot(root, osPath, platform)
  if (rel === null || rel.startsWith('/')) return null
  return index.get(folded(rel, platform)) ?? null
}
