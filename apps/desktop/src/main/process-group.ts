import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { join } from 'node:path'

export type PidState = 'group-leader' | 'alive' | 'gone'

export const defaultProbePid = (
  pid: number,
  platform: NodeJS.Platform = process.platform,
): PidState => {
  if (!Number.isInteger(pid) || pid <= 1) return 'gone'
  if (platform === 'win32') {
    try {
      process.kill(pid, 0)
      return 'group-leader'
    } catch (err) {
      return (err as NodeJS.ErrnoException).code === 'EPERM' ? 'alive' : 'gone'
    }
  }
  try {
    const pgid = execFileSync('ps', ['-o', 'pgid=', '-p', String(pid)], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    return Number(pgid) === pid ? 'group-leader' : 'alive'
  } catch {
    return 'gone'
  }
}

export type Taskkill = (pid: number, done?: () => void) => void

const defaultTaskkill: Taskkill = (pid, done) => {
  const system = process.env.SystemRoot ?? process.env.windir
  const exe = system === undefined ? 'taskkill' : join(system, 'System32', 'taskkill.exe')
  const child = spawn(exe, ['/PID', String(pid), '/T', '/F'], {
    stdio: 'ignore',
    windowsHide: true,
  })
  child.once('close', () => done?.())
  child.once('error', () => {
    try {
      process.kill(pid)
    } catch {}
    done?.()
  })
}

export function killTree(
  pid: number,
  signal: NodeJS.Signals,
  platform: NodeJS.Platform = process.platform,
  taskkill: Taskkill = defaultTaskkill,
  done?: () => void,
): boolean {
  if (!Number.isInteger(pid) || pid <= 1) return false
  if (platform === 'win32') {
    taskkill(pid, done)
    return true
  }
  try {
    process.kill(-pid, signal)
    return true
  } catch {
    return false
  }
}

export function killChildTree(
  child: Pick<ChildProcess, 'pid' | 'exitCode' | 'signalCode'>,
  signal: NodeJS.Signals,
  platform: NodeJS.Platform = process.platform,
  taskkill?: Taskkill,
): boolean {
  if (child.pid === undefined) return false
  if (platform === 'win32') {
    if (child.exitCode !== null || child.signalCode !== null) return false
    return killTree(child.pid, signal, platform, taskkill)
  }
  const leader = defaultProbePid(child.pid, platform) === 'group-leader'
  if (leader && (child.exitCode !== null || child.signalCode !== null)) return false
  if (!leader && child.exitCode === null && child.signalCode === null) return false
  if (!leader) {
    try {
      const groups = execFileSync('ps', ['-o', 'pgid=', '-A'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      })
      if (!groups.split(/\s+/).includes(String(child.pid))) return false
    } catch {
      return false
    }
  }
  return killTree(child.pid, signal, platform, taskkill)
}
