import { accessSync, constants, statSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { commandLine, launchPlan } from '../launch'
import { defaultProbePid, killTree, type PidState, type Taskkill } from '../process-group'

export interface PtyProcess {
  readonly pid: number
  onData(cb: (data: string) => void): void
  onExit(cb: (e: { exitCode: number; signal?: number }) => void): void
  write(data: string): void
  resize(cols: number, rows: number): void
  kill(signal?: string): void
}

/** @public */
export interface SpawnPtyOptions {
  cwd: string
  env: Record<string, string>
  cols?: number
  rows?: number
}

export type SpawnPty = (file: string, args: string[], opts: SpawnPtyOptions) => PtyProcess

function loadNativePty() {
  return require('node-pty') as typeof import('node-pty')
}

function resolveSpawnHelper(): string {
  const { loadNativeModule } = require('node-pty/lib/utils') as {
    loadNativeModule(name: string): { dir: string }
  }
  const unix = require.resolve('node-pty/lib/unixTerminal')
  return resolve(dirname(unix), loadNativeModule('pty').dir, 'spawn-helper')
    .replace('app.asar', 'app.asar.unpacked')
    .replace('node_modules.asar', 'node_modules.asar.unpacked')
}

/** @public */
export function preloadNativePty({
  load = loadNativePty,
  helperPath = resolveSpawnHelper,
  platform = process.platform,
}: {
  load?: () => Pick<typeof import('node-pty'), 'spawn'>
  helperPath?: () => string
  platform?: NodeJS.Platform
} = {}) {
  const { spawn } = load()
  if (typeof spawn !== 'function') throw new Error('node-pty does not export spawn.')
  if (platform === 'darwin') {
    const helper = helperPath()
    try {
      if (!statSync(helper).isFile()) throw new Error('Expected a regular executable file.')
      accessSync(helper, constants.X_OK)
    } catch (cause) {
      throw new Error(
        `node-pty spawn-helper is missing or not executable: ${helper} (${String(cause)})`,
        { cause },
      )
    }
  }
  return (file: string, args: string[], opts: SpawnPtyOptions) => {
    if (platform !== 'win32') {
      const valid = (value: unknown): value is string =>
        typeof value === 'string' && !value.includes('\0')
      if (!valid(file) || !file || !Array.isArray(args) || !Array.from(args).every(valid))
        throw new TypeError('Invalid node-pty command.')
      if (!opts.env || typeof opts.env !== 'object' || Array.isArray(opts.env))
        throw new TypeError('Invalid node-pty environment.')
      for (const key in opts.env) {
        if (!key || key.includes('=') || !valid(key) || !valid(opts.env[key]))
          throw new TypeError('Invalid node-pty environment.')
      }
      if (
        [opts.cols, opts.rows].some(
          (size) => size !== undefined && (!Number.isInteger(size) || size < 0 || size > 0xffff),
        )
      )
        throw new TypeError('Invalid node-pty geometry.')
    }
    const launch = launchPlan(file, args, { env: opts.env, platform })
    const argv = commandLine(launch)
    const env = launch.env ? { ...opts.env, ...launch.env } : opts.env
    const options = { name: 'xterm-256color', ...opts, env }
    if (
      typeof options.cwd !== 'string' ||
      options.cwd.includes('\0') ||
      [options.cols, options.rows].some((size) => size !== undefined && typeof size !== 'number')
    )
      throw new TypeError('Invalid node-pty options.')
    return () => spawn(launch.file, argv, options)
  }
}

export const defaultSpawnPty: SpawnPty & { preload?: typeof preloadNativePty } = Object.assign(
  ((file, args, opts) => preloadNativePty()(file, args, opts)()) satisfies SpawnPty,
  { preload: preloadNativePty },
)

function killPty(
  pty: PtyProcess,
  signal: string,
  platform: NodeJS.Platform = process.platform,
): void {
  if (platform === 'win32') pty.kill()
  else pty.kill(signal)
}

export function signalPty(
  pty: PtyProcess,
  signal: 'SIGTERM' | 'SIGKILL' | 'SIGHUP',
  probePid: (pid: number) => PidState = defaultProbePid,
  platform: NodeJS.Platform = process.platform,
  taskkill?: Taskkill,
): void {
  switch (probePid(pty.pid)) {
    case 'group-leader':
      killTree(
        pty.pid,
        signal,
        platform,
        taskkill,
        platform === 'win32'
          ? () => {
              try {
                killPty(pty, signal, platform)
              } catch {}
            }
          : undefined,
      )
      return
    case 'alive':
      try {
        killPty(pty, signal, platform)
      } catch {}
      return
    case 'gone':
      return
  }
}

export function nativeLoadHint(err: unknown): string | null {
  const text = err instanceof Error ? err.message : String(err)
  if (/node-pty spawn-helper/.test(text)) return text
  if (
    !/node-pty|NODE_MODULE_VERSION|pty\.node|was compiled against|Cannot find module/i.test(text)
  ) {
    return null
  }
  return (
    'The terminal module (node-pty) did not load for this Electron. Rebuild it with ' +
    '`pnpm --filter @holi/desktop run rebuild:natives` and restart Holi.'
  )
}
