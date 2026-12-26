import { spawn } from 'node:child_process'
import { accessSync, constants, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, posix, win32 } from 'node:path'

export type Platform = NodeJS.Platform

const pathFor = (platform: Platform): typeof posix => (platform === 'win32' ? win32 : posix)

export const delimiterFor = (platform: Platform = process.platform): string =>
  pathFor(platform).delimiter

const FALLBACK_BIN_DIRS = [
  '/opt/homebrew/bin',
  '/usr/local/bin',
  '.local/bin',
  '.bun/bin',
  '.volta/bin',
  '.npm-global/bin',
  'n/bin',
]

function windowsFallbackDirs(env: NodeJS.ProcessEnv): string[] {
  const home = env.USERPROFILE ?? env.HOME ?? homedir()
  const appData = env.APPDATA ?? win32.join(home, 'AppData', 'Roaming')
  const localAppData = env.LOCALAPPDATA ?? win32.join(home, 'AppData', 'Local')
  const programFiles = env.ProgramFiles ?? 'C:\\Program Files'
  return [
    win32.join(home, '.local', 'bin'),
    win32.join(appData, 'npm'),
    win32.join(home, '.bun', 'bin'),
    win32.join(home, '.volta', 'bin'),
    win32.join(localAppData, 'Volta', 'bin'),
    win32.join(home, 'scoop', 'shims'),
    win32.join(programFiles, 'nodejs'),
  ]
}

/** @public */
export function pathKey(env: NodeJS.ProcessEnv, platform: Platform = process.platform): string {
  if (platform !== 'win32') return 'PATH'
  return Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH'
}

export const VAULT_PLUGIN_COMMANDS_DIR = '.holi/state/commands.local.d'

const VAULT_CLI_DIR = 'vault-cli'
const PLUGIN_COMMANDS_DIR = 'plugin-commands'

export const vaultCliSegments = (remote: string): string[] => [
  VAULT_CLI_DIR,
  ...remote
    .toLowerCase()
    .split('/')
    .map((segment) => Buffer.from(segment, 'utf8').toString('hex')),
]

export const pluginCommandsDir = (binDir: string): string =>
  join(dirname(binDir), PLUGIN_COMMANDS_DIR)

const PLUGIN_COMMANDS_FOLDER = new RegExp(
  `(^|/)(${VAULT_PLUGIN_COMMANDS_DIR.replaceAll('.', '\\.')}|${VAULT_CLI_DIR}/[^/]+/[^/]+/${PLUGIN_COMMANDS_DIR})/?$`,
  'i',
)

const isPluginCommandsFolder = (dir: string, platform: Platform): boolean =>
  PLUGIN_COMMANDS_FOLDER.test(pathFor(platform).normalize(dir).replaceAll('\\', '/'))

function rawPath(env: NodeJS.ProcessEnv, platform: Platform): string {
  if (platform !== 'win32') return env.PATH ?? ''
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === 'PATH' && env[key] !== undefined) return env[key]!
  }
  return ''
}

export function readPath(env: NodeJS.ProcessEnv, platform: Platform = process.platform): string {
  const { delimiter } = pathFor(platform)
  return rawPath(env, platform)
    .split(delimiter)
    .filter((dir) => !isPluginCommandsFolder(dir, platform))
    .join(delimiter)
}

export function withPath<T extends NodeJS.ProcessEnv>(
  env: T,
  value: string,
  platform: Platform = process.platform,
): T {
  const out: NodeJS.ProcessEnv = { ...env }
  const key = pathKey(env, platform)
  if (platform === 'win32') {
    for (const k of Object.keys(out)) if (k.toUpperCase() === 'PATH') delete out[k]
  }
  out[key] = value
  return out as T
}

const RUNNABLE = new Set(['.com', '.exe', '.bat', '.cmd'])
const DEFAULT_PATHEXT = '.COM;.EXE;.BAT;.CMD'

function windowsExtensions(env: NodeJS.ProcessEnv): string[] {
  const raw = Object.entries(env).find(([key]) => key.toUpperCase() === 'PATHEXT')?.[1]
  const listed = (raw ?? DEFAULT_PATHEXT)
    .split(';')
    .map((ext) => ext.trim().toLowerCase())
    .filter((ext) => RUNNABLE.has(ext))
  const exe = listed.filter((ext) => ext === '.exe')
  return [...new Set([...exe, ...listed, ...(listed.length === 0 ? ['.exe', '.cmd'] : [])])]
}

function isExecutable(path: string, platform: Platform): boolean {
  try {
    if (platform === 'win32') return statSync(path).isFile()
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

function fallbackDirs(env: NodeJS.ProcessEnv, platform: Platform): string[] {
  if (platform === 'win32') return windowsFallbackDirs(env)
  const home = env.HOME ?? homedir()
  return FALLBACK_BIN_DIRS.map((dir) => (dir.startsWith('/') ? dir : posix.join(home, dir)))
}

let loginPath: string[] = []

const LOGIN_SHELL_TIMEOUT_MS = 5_000
const MARK = '__HOLI_LOGIN_PATH__'

type RunShell = (shell: string, args: string[]) => Promise<string>

const runShell: RunShell = (shell, args) =>
  new Promise((resolve) => {
    let out = ''
    let settled = false
    let leaderExited = false
    const child = spawn(shell, args, {
      detached: true,
      stdio: ['ignore', 'pipe', 'ignore'],
      env: { ...process.env, PATH: toolPath(), HOLI_RESOLVING_ENVIRONMENT: '1' },
    })
    const done = (): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (!leaderExited) {
        try {
          if (child.pid !== undefined) process.kill(-child.pid, 'SIGKILL')
        } catch {}
      }
      resolve(out)
    }
    const timer = setTimeout(done, LOGIN_SHELL_TIMEOUT_MS)
    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      out = (out + chunk).slice(-64 * 1024)
    })
    child.on('error', done)
    child.on('exit', () => {
      leaderExited = true
    })
    child.on('close', done)
  })

export async function loadLoginPath(
  env: NodeJS.ProcessEnv = process.env,
  run: RunShell = runShell,
  platform: Platform = process.platform,
): Promise<void> {
  const shell = env.SHELL
  if (platform === 'win32' || !shell) return
  try {
    const out = await run(shell, ['-ilc', `printf '${MARK}%s${MARK}' "$PATH"`])
    const parts = out.split(MARK)
    const path = parts.length >= 3 ? parts[1] : undefined
    if (path !== undefined)
      loginPath = readPath({ PATH: path }, platform)
        .split(':')
        .filter((dir) => dir.startsWith('/'))
  } catch {}
}

export function toolPath(
  env: NodeJS.ProcessEnv = process.env,
  platform: Platform = process.platform,
): string {
  const { delimiter } = pathFor(platform)
  const dirs = [
    ...loginPath,
    ...readPath(env, platform).split(delimiter),
    ...fallbackDirs(env, platform),
  ]
  const seen = new Set<string>()
  const unique: string[] = []
  for (const dir of dirs) {
    if (dir === '') continue
    const id = platform === 'win32' ? dir.toLowerCase().replace(/[\\/]+$/, '') : dir
    if (seen.has(id)) continue
    seen.add(id)
    unique.push(dir)
  }
  return unique.join(delimiter)
}

export interface ResolveOptions {
  platform?: Platform
  isFile?: (path: string) => boolean
}

export function resolveBin(
  name: string,
  env: NodeJS.ProcessEnv = process.env,
  { platform = process.platform, isFile }: ResolveOptions = {},
): string | null {
  const path = pathFor(platform)
  const is = isFile ?? ((candidate: string) => isExecutable(candidate, platform))
  const names =
    platform === 'win32'
      ? RUNNABLE.has(path.extname(name).toLowerCase())
        ? [name]
        : windowsExtensions(env).map((ext) => name + ext)
      : [name]
  for (const dir of toolPath(env, platform).split(path.delimiter)) {
    for (const candidate of names) {
      const full = path.join(dir, candidate)
      if (is(full)) return full
    }
  }
  return null
}

export function isRunnable(
  path: string,
  { platform = process.platform, isFile }: ResolveOptions = {},
): boolean {
  const is = isFile ?? ((candidate: string) => isExecutable(candidate, platform))
  if (platform === 'win32' && !RUNNABLE.has(win32.extname(path).toLowerCase())) return false
  return is(path)
}

export function nodeFallbackDir(binDir: string, platform: Platform = process.platform): string {
  return pathFor(platform).join(binDir, 'fallback')
}
