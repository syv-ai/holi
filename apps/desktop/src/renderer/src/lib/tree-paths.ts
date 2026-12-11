import { pathBelowRoot, type VaultPathIndex } from '@holi/shared'

export const basename = (path: string): string => path.slice(path.lastIndexOf('/') + 1)

export const parentOf = (path: string): string => {
  const slash = path.lastIndexOf('/')
  return slash === -1 ? '' : path.slice(0, slash)
}

export const joinPath = (parent: string, name: string): string =>
  parent ? `${parent}/${name}` : name

const WINDOWS_PATH = /^(?:[A-Za-z]:[\\/]|\\\\)/

export const isWindowsPath = (path: string): boolean => WINDOWS_PATH.test(path)

export const sourceName = (source: string): string =>
  WINDOWS_PATH.test(source)
    ? source.slice(Math.max(source.lastIndexOf('\\'), source.lastIndexOf('/')) + 1)
    : basename(source)

export const sourceInside = (
  root: string,
  source: string,
  index?: VaultPathIndex,
): string | null => {
  const windows = WINDOWS_PATH.test(source)
  const rel = pathBelowRoot(root, source, windows ? 'win32' : 'posix')
  if (rel === null) return null
  return (windows && index?.get(rel.toLowerCase())) || rel
}

export const expandToFiles = (docPaths: string[], source: string): string[] =>
  docPaths.filter((p) => p === source || p.startsWith(`${source}/`))

export const remapUnder = (
  docPaths: string[],
  source: string,
  dest: string,
): { from: string; to: string }[] =>
  expandToFiles(docPaths, source).map((from) => ({ from, to: dest + from.slice(source.length) }))
