import { pathBelowRoot, vaultPathIndex, type VaultPathIndex } from '@holi/shared'

export interface PathLink {
  path: string
  start: number
  end: number
}

const CANDIDATE = /(?:\.{0,2}\/)?(?:[\w@.+-]+\/)*[\w@.+-]+\.[A-Za-z0-9]{1,10}/g

const WINDOWS_CANDIDATE =
  /(?:[A-Za-z]:[\\/]|\/[A-Za-z]\/|\.{0,2}[\\/])?(?:[\w@.+-]+[\\/])*[\w@.+-]+\.[A-Za-z0-9]{1,10}/g

const WINDOWS_ROOT = /^[A-Za-z]:[\\/]/

const msysDrive = (path: string): string =>
  path.replace(/^\/([A-Za-z])\//, (_, drive: string) => `${drive.toUpperCase()}:/`)

const MAX_STOPS = 8

const MAY_END_A_NAME = /[ ),;'\]]/

const NOT_IN_A_NAME = /[<>:"|?*]/

const indexes = new WeakMap<ReadonlySet<string>, VaultPathIndex>()

export function windowsIndex(
  paths: ReadonlySet<string>,
  root: string | null,
): VaultPathIndex | undefined {
  if (root === null || !WINDOWS_ROOT.test(root)) return undefined
  let index = indexes.get(paths)
  if (!index) {
    index = vaultPathIndex(paths, 'win32')
    indexes.set(paths, index)
  }
  return index
}

export function vaultLinks(
  line: string,
  has: (path: string) => boolean,
  root: string | null,
  index?: VaultPathIndex,
): PathLink[] {
  const windows = root !== null && WINDOWS_ROOT.test(root)
  const pattern = windows ? WINDOWS_CANDIDATE : CANDIDATE
  const slashed = (text: string): string => (windows ? text.replaceAll('\\', '/') : text)
  const clone = root === null ? null : slashed(root)
  const out: PathLink[] = []
  const resolve = (text: string): string | null => {
    const below = root === null ? null : pathBelowRoot(root, text, windows ? 'win32' : 'posix')
    let path = below ?? (windows ? msysDrive(slashed(text)) : text)
    if (below === null && path.startsWith('./')) path = path.slice(2)
    if (path.startsWith('/') || path.startsWith('../')) return null
    path = (windows && index?.get(path.toLowerCase())) || path
    return has(path) ? path : null
  }
  const rooted: { 0: string; index: number }[] = []
  if (windows && clone !== null) {
    const spelled = (path: string) =>
      path
        .replace(/\/+$/, '')
        .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        .replaceAll('/', '[\\\\/]')
    const top = `(?:${spelled(clone)}|${spelled(`/${clone[0]}${clone.slice(2)}`)})`
    const tail = String.raw`[\\/](?:[\w@.+-]+[\\/])*[\w@.+-]+\.[A-Za-z0-9]{1,10}`
    for (const hit of line.matchAll(new RegExp(`${top}[\\\\/]`, 'gi'))) {
      const from = hit.index + hit[0].length
      const stops: number[] = []
      for (let i = from; stops.length <= MAX_STOPS; i++) {
        if (i >= line.length || NOT_IN_A_NAME.test(line[i]!)) {
          stops.push(i)
          break
        }
        if (MAY_END_A_NAME.test(line[i]!)) stops.push(i)
      }
      const longest = stops
        .reverse()
        .map((stop) => line.slice(hit.index, stop))
        .find((text) => /\.[A-Za-z0-9]{1,10}$/.test(text) && resolve(text) !== null)
      if (longest !== undefined) rooted.push({ 0: longest, index: hit.index })
    }
    for (const m of line.matchAll(new RegExp(top + tail, 'gi'))) {
      if (!rooted.some((r) => r.index === m.index)) rooted.push(m)
    }
  }
  const free = [...line.matchAll(pattern)].filter(
    (m) => !rooted.some((r) => m.index < r.index + r[0].length && r.index < m.index + m[0].length),
  )
  for (const match of [...rooted, ...free].sort((a, b) => a.index - b.index)) {
    const text = match[0]
    const start = match.index
    if (start > 0 && (windows ? /[\w/\\]/ : /[\w/]/).test(line[start - 1]!)) continue
    const path = resolve(text)
    if (path !== null) out.push({ path, start, end: start + text.length })
  }
  return out
}
