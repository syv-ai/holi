import { posix, win32 } from 'node:path'
import { resolveBin } from '../bin'

export function defaultShell(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  find: (name: string) => string | null = (name) => resolveBin(name, env, { platform }),
): string {
  if (platform !== 'win32') return env.SHELL || '/bin/zsh'
  if (env.SHELL && /^(?:[A-Za-z]:[\\/]|\\\\)/.test(env.SHELL)) return env.SHELL
  const pwsh = find('pwsh')
  if (pwsh !== null) return pwsh
  const system = env.SystemRoot || env.windir || 'C:\\Windows'
  return win32.join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
}

export function shellTitle(shell: string, platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32'
    ? win32.basename(shell).replace(/\.(exe|cmd|bat)$/i, '')
    : posix.basename(shell)
}
