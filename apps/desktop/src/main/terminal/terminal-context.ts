import { execFile } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { homedir, hostname } from 'node:os'
import { posix, win32 } from 'node:path'

export interface GitSummary {
  branch: string
  files: number
  added: number
  removed: number
}

export interface TerminalContext {
  cwd: string
  label: string
  git: GitSummary | null
}

const OSC7 = '\x1b]7;'
const MAX_OSC = 4096

export function createOsc7Scanner(): (chunk: string) => string[] {
  let carry = ''
  return (chunk) => {
    let text = carry + chunk
    carry = ''
    const found: string[] = []
    for (;;) {
      const start = text.indexOf(OSC7)
      if (start === -1) {
        const esc = text.lastIndexOf('\x1b')
        if (esc !== -1 && OSC7.startsWith(text.slice(esc))) carry = text.slice(esc)
        return found
      }
      const body = start + OSC7.length
      const bel = text.indexOf('\x07', body)
      const st = text.indexOf('\x1b\\', body)
      const end = bel === -1 ? st : st === -1 ? bel : Math.min(bel, st)
      if (end === -1) {
        if (text.length - start <= MAX_OSC) carry = text.slice(start)
        return found
      }
      found.push(text.slice(body, end))
      text = text.slice(end + (end === st ? 2 : 1))
    }
  }
}

function isLocalHost(host: string, local: string): boolean {
  const h = host.toLowerCase()
  const l = local.toLowerCase()
  return h === '' || h === 'localhost' || h === l || h === l.replace(/\.local$/, '')
}

export function parseOsc7(
  payload: string,
  localHost: string = hostname(),
  platform: NodeJS.Platform = process.platform,
): string | null {
  let url: URL
  try {
    url = new URL(payload)
  } catch {
    return null
  }
  if (url.protocol !== 'file:') return null
  if (!isLocalHost(url.hostname, localHost)) return null
  let path: string
  try {
    path = decodeURIComponent(url.pathname)
  } catch {
    return null
  }
  if (path.includes('\0')) return null
  if (platform === 'win32') {
    const drive = /^\/([A-Za-z]):(?=\/|$)/.exec(path) ?? /^\/([A-Za-z])(?=\/|$)/.exec(path)
    if (drive === null) return null
    path = `${drive[1]!.toUpperCase()}:${path.slice(drive[0].length) || '/'}`
  }
  const api = platform === 'win32' ? win32 : posix
  if (!api.isAbsolute(path)) return null
  const clean = api.normalize(path)
  return clean.length > api.parse(clean).root.length && clean.endsWith(api.sep)
    ? clean.slice(0, -1)
    : clean
}

export function homeLabel(
  path: string,
  home: string = homedir(),
  platform: NodeJS.Platform = process.platform,
): string {
  const { sep } = platform === 'win32' ? win32 : posix
  if (home === '' || home === sep) return path
  const same = (a: string, b: string) =>
    platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
  if (same(path, home)) return '~'
  return same(path.slice(0, home.length + 1), home + sep) ? `~${path.slice(home.length)}` : path
}

export async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch {
    return false
  }
}

/** @public */
export function parseLsofCwd(out: string): string | null {
  for (const line of out.split('\n')) {
    if (line.startsWith('n') && line.length > 1) {
      const path = line.slice(1)
      return posix.isAbsolute(path) ? path : null
    }
  }
  return null
}

export type RunFile = (file: string, args: string[], cwd?: string) => Promise<string>

const defaultRun: RunFile = (file, args, cwd) =>
  new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      {
        cwd,
        timeout: 5_000,
        maxBuffer: 16 * 1024 * 1024,
        env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' },
      },
      (err, stdout) => (err ? reject(err) : resolve(stdout)),
    )
  })

export async function processCwd(
  pid: number,
  run: RunFile = defaultRun,
  platform: NodeJS.Platform = process.platform,
): Promise<string | null> {
  if (platform === 'win32') return null
  try {
    return parseLsofCwd(await run('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn']))
  } catch {
    return null
  }
}

/** @public */
export function countStatusV2(out: string): number {
  const fields = out.split('\0')
  let files = 0
  for (let i = 0; i < fields.length; i++) {
    const kind = fields[i]![0]
    if (kind === '1' || kind === 'u' || kind === '?') files++
    else if (kind === '2') {
      files++
      i++
    }
  }
  return files
}

/** @public */
export function sumNumstat(out: string): { added: number; removed: number } {
  let added = 0
  let removed = 0
  const fields = out.split('\0')
  for (let i = 0; i < fields.length; i++) {
    const m = /^(\d+|-)\t(\d+|-)\t(.*)$/s.exec(fields[i]!)
    if (m === null) continue
    if (m[1] !== '-') added += Number(m[1])
    if (m[2] !== '-') removed += Number(m[2])
    if (m[3] === '') i += 2
  }
  return { added, removed }
}

const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'

export async function gitSummary(
  cwd: string,
  run: RunFile = defaultRun,
  git: string = 'git',
): Promise<GitSummary | null> {
  let inside: string
  try {
    inside = (await run(git, ['rev-parse', '--is-inside-work-tree'], cwd)).trim()
  } catch {
    return null
  }
  if (inside !== 'true') return null
  const [branch, status, base] = await Promise.all([
    run(git, ['rev-parse', '--abbrev-ref', 'HEAD'], cwd)
      .then((s) => s.trim())
      .catch(() =>
        run(git, ['symbolic-ref', '--short', 'HEAD'], cwd)
          .then((s) => s.trim())
          .catch(() => 'HEAD'),
      ),
    run(git, ['status', '--porcelain=v2', '-z', '--untracked-files=all'], cwd).catch(() => ''),
    run(git, ['rev-parse', '--verify', '--quiet', 'HEAD'], cwd)
      .then(() => 'HEAD')
      .catch(() => EMPTY_TREE),
  ])
  const numstat = await run(git, ['diff', '--numstat', '-z', base], cwd).catch(() => '')
  return { branch, files: countStatusV2(status), ...sumNumstat(numstat) }
}
