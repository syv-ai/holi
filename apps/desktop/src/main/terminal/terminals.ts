import { defaultShell, shellTitle } from './default-shell'
import { delimiterFor, nodeFallbackDir, readPath, withPath } from '../bin'
import { JOB_ENV } from '../bridge/env-file'
import { defaultProbePid, type PidState } from '../process-group'
import { defaultSpawnPty, nativeLoadHint, signalPty, type PtyProcess, type SpawnPty } from './pty'
import { defaultIntegrationDir, LAST_ON_PATH, shellLaunch } from './shell-integration'
import {
  createOsc7Scanner,
  gitSummary as defaultGitSummary,
  homeLabel,
  isDirectory as defaultIsDirectory,
  parseOsc7,
  processCwd as defaultProcessCwd,
  type GitSummary,
  type TerminalContext,
} from './terminal-context'

export type { TerminalContext }

export interface TerminalInfo {
  id: string
  title: string
  exitCode: number | null
  context: TerminalContext | null
}

export type TerminalOpened = { ok: true; terminal: TerminalInfo } | { ok: false; message: string }

export type TerminalEvent =
  | { kind: 'data'; remote: string; id: string; data: string }
  | { kind: 'exit'; remote: string; id: string; exitCode: number }
  | { kind: 'context'; remote: string; id: string; context: TerminalContext }

export interface Terminals {
  create(args: { remote: string; root: string; cols: number; rows: number }): TerminalOpened
  list(remote: string): TerminalInfo[]
  replay(remote: string, id: string): string
  write(remote: string, id: string, data: string): void
  resize(remote: string, id: string, cols: number, rows: number): void
  kill(remote: string, id: string): Promise<void>
  closeRemote(remote: string): Promise<void>
  closeAll(): Promise<void>
}

export interface TerminalsDeps {
  send(event: TerminalEvent): void
  runtime(remote: string): object | null
  spawnPty?: SpawnPty
  probePid?: (pid: number) => PidState
  shell?: () => string
  platform?: NodeJS.Platform
  baseEnv?: () => NodeJS.ProcessEnv
  binDir?: () => string | null
  killGraceMs?: number
  integrationDir?: () => string | null
  gitSummary?: (cwd: string) => Promise<GitSummary | null>
  processCwd?: (pid: number) => Promise<string | null>
  isDirectory?: (path: string) => Promise<boolean>
  home?: string
  contextDelayMs?: number
}

const POLL_MIN_INTERVAL_MS = 2_000

const REPLAY_BYTES = 256 * 1024

const DROP_ENV = new Set([
  'ELECTRON_RUN_AS_NODE',
  'ELECTRON_NO_ATTACH_CONSOLE',
  'ELECTRON_ENABLE_LOGGING',
  JOB_ENV,
])

/** @public */
export function shellEnv(
  base: NodeJS.ProcessEnv,
  binDir: string | null,
  platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(base)) {
    const normalized = platform === 'win32' ? key.toUpperCase() : key
    if (value !== undefined && !DROP_ENV.has(key) && normalized !== JOB_ENV) env[key] = value
  }
  env.TERM = 'xterm-256color'
  env.COLORTERM = 'truecolor'
  env.TERM_PROGRAM = 'Holi'
  if (binDir !== null && binDir !== '') {
    const last = nodeFallbackDir(binDir, platform)
    return withPath(
      platform === 'win32' ? env : { ...env, [LAST_ON_PATH]: last },
      [binDir, readPath(env, platform), last]
        .filter((dir) => dir !== '')
        .join(delimiterFor(platform)),
      platform,
    )
  }
  return env
}

interface Live {
  id: string
  remote: string
  title: string
  pty: PtyProcess
  exitCode: number | null
  output: string
  exited: Promise<void>
  cwd: string
  context: TerminalContext | null
  integrated: boolean
  timers: Set<ReturnType<typeof setTimeout>>
  stopping?: Promise<void>
}

export function createTerminals(deps: TerminalsDeps): Terminals {
  const spawn = deps.spawnPty ?? defaultSpawnPty
  const probe = deps.probePid ?? defaultProbePid
  const platform = deps.platform ?? process.platform
  const shell = deps.shell ?? (() => defaultShell(process.env, platform))
  const baseEnv = deps.baseEnv ?? (() => process.env)
  const graceMs = deps.killGraceMs ?? 1_500
  const integrationDir = deps.integrationDir ?? defaultIntegrationDir
  const summarize = deps.gitSummary ?? ((cwd: string) => defaultGitSummary(cwd))
  const askCwd = deps.processCwd ?? ((pid: number) => defaultProcessCwd(pid, undefined, platform))
  const isDirectory = deps.isDirectory ?? defaultIsDirectory
  const delayMs = deps.contextDelayMs ?? 150
  const live = new Map<string, Live>()
  const draining = new Map<string, Live>()
  let counter = 0
  const sealed = new WeakSet<object>()
  let closingAll = false

  const info = (t: Live): TerminalInfo => ({
    id: t.id,
    title: t.title,
    exitCode: t.exitCode,
    context: t.context,
  })

  function later(t: Live, ms: number, fn: () => void): ReturnType<typeof setTimeout> {
    const timer = setTimeout(() => {
      t.timers.delete(timer)
      fn()
    }, ms)
    t.timers.add(timer)
    return timer
  }

  function contextUpdater(t: Live, remote: string): () => void {
    let pending: ReturnType<typeof setTimeout> | null = null
    let running = false
    let again = false
    const read = async () => {
      if (running) {
        again = true
        return
      }
      running = true
      try {
        const cwd = t.cwd
        const git = await summarize(cwd).catch(() => null)
        const next: TerminalContext = { cwd, label: homeLabel(cwd, deps.home, platform), git }
        if (live.get(t.id) !== t) return
        if (JSON.stringify(next) !== JSON.stringify(t.context)) {
          t.context = next
          deps.send({ kind: 'context', remote, id: t.id, context: next })
        }
      } finally {
        running = false
        if (again && live.get(t.id) === t) {
          again = false
          void read()
        }
      }
    }
    return () => {
      if (pending !== null) {
        clearTimeout(pending)
        t.timers.delete(pending)
      }
      pending = later(t, delayMs, () => {
        pending = null
        void read()
      })
    }
  }

  function titleFor(remote: string, name: string): string {
    const taken = new Set([...live.values()].filter((t) => t.remote === remote).map((t) => t.title))
    if (!taken.has(name)) return name
    for (let n = 2; ; n++) if (!taken.has(`${name} ${n}`)) return `${name} ${n}`
  }

  function find(remote: string, id: string): Live | null {
    const t = live.get(id)
    return t !== undefined && t.remote === remote ? t : null
  }

  function stop(t: Live): Promise<void> {
    live.delete(t.id)
    for (const timer of t.timers) clearTimeout(timer)
    t.timers.clear()
    if (t.exitCode !== null) return Promise.resolve()
    if (t.stopping) return t.stopping
    draining.set(t.id, t)
    signalPty(t.pty, 'SIGHUP', probe)
    const timer = setTimeout(() => {
      if (t.exitCode === null) signalPty(t.pty, 'SIGKILL', probe)
    }, graceMs)
    let deadline: ReturnType<typeof setTimeout>
    t.stopping = Promise.race([
      t.exited,
      new Promise<never>((_, reject) => {
        deadline = setTimeout(
          () => reject(new Error(`Terminal ${t.id} in ${t.remote} did not exit`)),
          graceMs + 1_000,
        )
      }),
    ]).finally(() => {
      clearTimeout(timer)
      clearTimeout(deadline!)
      if (t.exitCode !== null) draining.delete(t.id)
      else t.stopping = undefined
    })
    return t.stopping
  }

  return {
    create({ remote, root, cols, rows }) {
      const runtime = deps.runtime(remote)
      if (
        closingAll ||
        runtime === null ||
        sealed.has(runtime) ||
        [...draining.values()].some((terminal) => terminal.remote === remote)
      ) {
        return { ok: false, message: 'Vault is closing' }
      }
      const file = shell()
      let pty: PtyProcess
      try {
        const env = shellEnv(baseEnv(), deps.binDir?.() ?? null, platform)
        const launch = shellLaunch(file, env, integrationDir(), platform)
        pty = spawn(file, launch.args, {
          cwd: root,
          env: { ...env, ...launch.env },
          cols,
          rows,
        })
      } catch (err) {
        console.error('[terminal] spawn failed:', err)
        return {
          ok: false,
          message:
            nativeLoadHint(err) ??
            `Could not start ${file}: ${err instanceof Error ? err.message : String(err)}`,
        }
      }
      counter += 1
      const id = `t${counter}`
      let resolveExit: () => void = () => {}
      const exited = new Promise<void>((r) => (resolveExit = r))
      const t: Live = {
        id,
        remote,
        title: titleFor(remote, shellTitle(file, platform)),
        pty,
        exitCode: null,
        output: '',
        exited,
        cwd: root,
        context: null,
        integrated: false,
        timers: new Set(),
      }
      live.set(id, t)
      const refresh = contextUpdater(t, remote)
      const scan = createOsc7Scanner()
      let reported = 0
      let poll: ReturnType<typeof setTimeout> | null = null
      let lastPoll = 0
      const pollCwd = () => {
        if (poll !== null || t.integrated) return
        const wait = Math.max(delayMs * 3, lastPoll + POLL_MIN_INTERVAL_MS - Date.now())
        poll = later(t, wait, () => {
          poll = null
          lastPoll = Date.now()
          if (t.integrated || t.exitCode !== null) return
          void askCwd(pty.pid).then(async (cwd) => {
            if (cwd !== null && !t.integrated && (await isDirectory(cwd))) t.cwd = cwd
            refresh()
          })
        })
      }
      pty.onData((data) => {
        t.output = (t.output + data).slice(-REPLAY_BYTES)
        if (live.get(id) === t) deps.send({ kind: 'data', remote, id, data })
        for (const payload of scan(data)) {
          const path = parseOsc7(payload, undefined, platform)
          if (path === null) continue
          t.integrated = true
          const seq = ++reported
          void isDirectory(path).then((ok) => {
            if (seq !== reported) return
            if (ok) t.cwd = path
            refresh()
          })
        }
        if (!t.integrated) pollCwd()
      })
      pty.onExit(({ exitCode }) => {
        t.exitCode = exitCode
        if (!live.has(id)) draining.delete(id)
        resolveExit()
        for (const timer of t.timers) clearTimeout(timer)
        t.timers.clear()
        if (live.get(id) === t) deps.send({ kind: 'exit', remote, id, exitCode })
      })
      refresh()
      return { ok: true, terminal: info(t) }
    },

    list: (remote) => [...live.values()].filter((t) => t.remote === remote).map(info),

    replay: (remote, id) => find(remote, id)?.output ?? '',

    write(remote, id, data) {
      const t = find(remote, id)
      if (t !== null && t.exitCode === null) t.pty.write(data)
    },

    resize(remote, id, cols, rows) {
      const t = find(remote, id)
      if (t === null || t.exitCode !== null) return
      try {
        t.pty.resize(Math.max(1, Math.floor(cols)), Math.max(1, Math.floor(rows)))
      } catch {}
    },

    async kill(remote, id) {
      const t = live.get(id) ?? draining.get(id)
      if (t !== undefined && t.remote === remote) await stop(t)
    },

    async closeRemote(remote) {
      const runtime = deps.runtime(remote)
      if (runtime !== null) sealed.add(runtime)
      await Promise.all(
        [...new Set([...live.values(), ...draining.values()])]
          .filter((t) => t.remote === remote)
          .map((t) => stop(t)),
      )
    },

    async closeAll() {
      closingAll = true
      await Promise.all([...new Set([...live.values(), ...draining.values()])].map((t) => stop(t)))
    },
  }
}
