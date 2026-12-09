/**
 * Who holds a port on this machine, for the dev preview (docs/features/radar.md,
 * Workflows): whether something answers on it, and which process listens
 * there and in which folder, so a refusal can name it. Read only: Radar
 * never stops a process.
 *
 * No `electron` import: this runs under plain Node.
 */
import { execFile } from 'node:child_process'
import { createConnection } from 'node:net'

/** A process listening on a port. */
export interface PortHolder {
  pid: number
  /** Its command's name, as `lsof` gives it (short). */
  command?: string
  /** Its working folder. */
  cwd?: string
}

/** What Radar reads of this machine's ports. */
export interface PortProbe {
  /** The process listening on `port`; null when none does or it could not
   *  be read. */
  holder(port: number): Promise<PortHolder | null>
  /** Whether something accepts a connection on `port` at localhost, IPv4
   *  or IPv6 (a dev server may listen on one only). */
  answers(port: number): Promise<boolean>
}

/** How long one look may take. */
const LOOK_MS = 3_000

/** How long a connection may take to be accepted. */
const CONNECT_MS = 300

/** `lsof`'s output, or null when it fails or finds nothing (it exits 1). */
const lsof = (args: string[]): Promise<string | null> =>
  new Promise((resolve) => {
    execFile('/usr/sbin/lsof', args, { timeout: LOOK_MS }, (error, stdout) =>
      resolve(error === null ? stdout : null),
    )
  })

/** The fields of `lsof -F` output, the first of each. */
function fields(out: string): Map<string, string> {
  const got = new Map<string, string>()
  for (const line of out.split('\n')) {
    const key = line.slice(0, 1)
    if (key !== '' && !got.has(key)) got.set(key, line.slice(1))
  }
  return got
}

function connects(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ host, port })
    const done = (ok: boolean) => {
      socket.destroy()
      resolve(ok)
    }
    socket.setTimeout(CONNECT_MS)
    socket.once('connect', () => done(true))
    socket.once('timeout', () => done(false))
    socket.once('error', () => done(false))
  })
}

export function portProbe(): PortProbe {
  return {
    async holder(port) {
      const out = await lsof(['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fpc'])
      if (out === null) return null
      const got = fields(out)
      const pid = Number(got.get('p'))
      if (!Number.isInteger(pid) || pid <= 0) return null
      const command = got.get('c')
      const cwdOut = await lsof(['-a', '-p', String(pid), '-d', 'cwd', '-Fn'])
      const cwd = cwdOut === null ? undefined : fields(cwdOut).get('n')
      return {
        pid,
        ...(command === undefined ? {} : { command }),
        ...(cwd === undefined ? {} : { cwd }),
      }
    },
    async answers(port) {
      const both = await Promise.all([connects('127.0.0.1', port), connects('::1', port)])
      return both.some(Boolean)
    },
  }
}
