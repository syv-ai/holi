import {
  ChildProcess,
  execFile,
  spawn,
  type ExecFileException,
  type SpawnOptions,
} from 'node:child_process'
import { PassThrough } from 'node:stream'
import { readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { win32 } from 'node:path'
import { resolveBin, type Platform } from './bin'
import { ownedLaunchControl, spawnOwnedLaunch } from './owned-process-launch'
import type { PrivateCompletion } from './owned-process-completion'
import {
  observeWindowsOwnedProgram,
  OwnedProgramResourceCleanupError,
  UnconfirmedOwnedProgramError,
  type RetainedExecMetadata,
} from './owned-program-lifetime'
import { resolveBundledWindowsNode } from './windows-node-runtime'

export interface Launch {
  file: string
  args: string[]
  verbatim: boolean
  env?: NodeJS.ProcessEnv
}

const BATCH = /\.(cmd|bat)$/i

function npmShimScript(file: string): string | null {
  try {
    const lines = readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
    const entry = lines
      .pop()
      ?.match(
        /^endLocal & goto #_undefined_# 2>NUL \|\| title %COMSPEC% & "%_prog%"\s+"%dp0%\\([^"\r\n]+)" %\*$/i,
      )
    const header = [
      '@ECHO off',
      'GOTO start',
      ':find_dp0',
      'SET dp0=%~dp0',
      'EXIT /b',
      ':start',
      'SETLOCAL',
      'CALL :find_dp0',
      'IF EXIST "%dp0%\\node.exe" (',
      'SET "_prog=%dp0%\\node.exe"',
      ') ELSE (',
      'SET "_prog=node"',
      'SET PATHEXT=%PATHEXT:;.JS;=;%',
      ')',
    ]
    if (!entry || lines.join('\n').toLowerCase() !== header.join('\n').toLowerCase()) return null
    const script = join(dirname(file), ...entry[1]!.split(/[\\/]/))
    return statSync(script).isFile() ? script : null
  } catch {
    return null
  }
}

function comspec(env: NodeJS.ProcessEnv): string {
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'COMSPEC')
  return (key !== undefined ? env[key] : undefined) ?? 'cmd.exe'
}

export interface LaunchOptions {
  platform?: Platform
  env?: NodeJS.ProcessEnv
  resolve?: (name: string, env: NodeJS.ProcessEnv) => string | null
  bundledWindowsNode?: () => string | null
  electronRuntime?: boolean
  cwd?: string
}

const isBare = (name: string): boolean => !/[\\/]/.test(name)

export function launchPlan(
  file: string,
  args: readonly string[],
  {
    platform = process.platform,
    env = process.env,
    resolve,
    bundledWindowsNode = resolveBundledWindowsNode,
    electronRuntime = process.versions.electron !== undefined,
    cwd = process.cwd(),
  }: LaunchOptions = {},
): Launch {
  if ([file, ...args].some((value) => value.includes('\0'))) {
    throw new Error('Program paths and arguments cannot contain NUL characters.')
  }
  if (platform !== 'win32') return { file, args: [...args], verbatim: false }
  const look = resolve ?? ((name, e) => resolveBin(name, e, { platform }))
  const target = isBare(file)
    ? (look(file, env) ?? file)
    : win32.isAbsolute(file)
      ? file
      : win32.resolve(cwd, file)
  if (!BATCH.test(target)) return { file: target, args: [...args], verbatim: false }

  const script = npmShimScript(target)
  if (script) {
    const colocatedNode = join(dirname(target), 'node.exe')
    const callerNode = look('node', env)
    const isFile = (path: string): boolean => {
      try {
        return statSync(path).isFile()
      } catch {
        return false
      }
    }
    const bundledNode = electronRuntime ? bundledWindowsNode() : null
    const node = isFile(colocatedNode)
      ? colocatedNode
      : callerNode && /\.(?:exe|com)$/i.test(callerNode)
        ? callerNode
        : electronRuntime
          ? bundledNode
          : process.execPath
    if (!node || (node === bundledNode && !isFile(node))) {
      throw new Error(
        'The bundled Windows Node runtime is missing. Reinstall Holi to use this interactive CLI.',
      )
    }
    const useElectron = node === process.execPath && electronRuntime
    return {
      file: node,
      args: [script, ...args],
      verbatim: false,
      ...(useElectron ? { env: { ELECTRON_RUN_AS_NODE: '1' } } : {}),
    }
  }

  const unsafe = args.find((arg) => /[\x00-\x1f"%!^&|<>]/u.test(arg) || arg.endsWith('\\'))
  if (unsafe !== undefined || /[\x00-\x1f"%!^&|<>]/u.test(target)) {
    throw new Error(
      `Cannot pass this argument safely to batch file ${target}; install a Node-based CLI shim or use an executable instead.`,
    )
  }
  const quote = (value: string) => `"${value}"`
  const line = [quote(target), ...args.map(quote)].join(' ')
  if (line.length + 2 > 8191) {
    throw new Error(
      `Cannot pass this command to batch file ${target}: Windows cmd.exe command limit is 8191 characters.`,
    )
  }
  return { file: comspec(env), args: ['/d', '/s', '/c', `"${line}"`], verbatim: true }
}

export function commandLine(launch: Launch): string | string[] {
  return launch.verbatim ? launch.args.join(' ') : launch.args
}

export function spawnProgram(
  file: string,
  args: readonly string[],
  options: SpawnOptions,
  launch: LaunchOptions = {},
): ChildProcess {
  let plan: Launch
  const platform = launch.platform ?? process.platform
  try {
    plan = launchPlan(file, args, {
      env: options.env ?? process.env,
      cwd: typeof options.cwd === 'string' ? options.cwd : process.cwd(),
      ...launch,
    })
  } catch (failure) {
    if (platform !== 'win32') throw failure
    return failedChild(failure)
  }
  try {
    return spawn(plan.file, plan.args, {
      ...options,
      ...(plan.env ? { env: { ...(options.env ?? process.env), ...plan.env } } : {}),
      ...(platform === 'win32' && options.detached ? { detached: false } : {}),
      ...(plan.verbatim ? { windowsVerbatimArguments: true } : {}),
      ...(platform === 'win32' ? { windowsHide: true } : {}),
    })
  } catch (failure) {
    if (platform !== 'win32') throw failure
    return failedChild(failure)
  }
}

function failedChild(failure: unknown): ChildProcess {
  const child = new ChildProcess()
  const out = new PassThrough()
  const err = new PassThrough()
  const input = new PassThrough()
  input.on('error', () => undefined)
  child.stdin = input
  child.stdout = out
  child.stderr = err
  process.nextTick(() => {
    child.emit('error', failure)
    input.destroy()
    out.end()
    err.end()
    child.emit('close', null, null)
  })
  return child
}

export function execProgram(
  file: string,
  args: readonly string[],
  options: {
    cwd?: string
    env: NodeJS.ProcessEnv
    timeoutMs: number
    maxBuffer: number
    encoding: BufferEncoding
    retainDescendantsOnSuccess?: boolean
  },
  done: (
    err: ExecFileException | null,
    stdout: string,
    stderr: string,
    ownership?: RetainedExecMetadata,
  ) => void,
  launch: LaunchOptions = {},
): ChildProcess {
  let plan: Launch
  try {
    plan = launchPlan(file, args, {
      env: options.env,
      cwd: options.cwd ?? process.cwd(),
      ...launch,
    })
  } catch (failure) {
    const error = failure as ExecFileException
    process.nextTick(() => done(error, '', '', { kind: 'settled' }))
    return new ChildProcess()
  }
  if ((launch.platform ?? process.platform) !== 'win32') {
    try {
      return execFile(
        plan.file,
        plan.args,
        {
          cwd: options.cwd,
          env: plan.env ? { ...options.env, ...plan.env } : options.env,
          maxBuffer: options.maxBuffer,
          encoding: options.encoding,
          windowsHide: true,
          timeout: options.timeoutMs,
        },
        (err, stdout, stderr) => done(err, stdout, stderr, { kind: 'settled' }),
      )
    } catch (error) {
      process.nextTick(() => done(error as ExecFileException, '', '', { kind: 'settled' }))
      return new ChildProcess()
    }
  }
  const retained = options.retainDescendantsOnSuccess === true
  const child = spawnOwnedLaunch(
    plan,
    { cwd: options.cwd, env: options.env, stdio: ['pipe', 'pipe', 'pipe'] },
    process.pid,
    retained,
  )
  joinWindowsExec(child, options, retained, done)
  child.stdin?.end()
  return child
}

function joinWindowsExec(
  child: ChildProcess & { ownedCompletion?: Promise<PrivateCompletion> },
  options: { timeoutMs: number; encoding: BufferEncoding; maxBuffer: number },
  retained: boolean,
  done: (
    err: ExecFileException | null,
    out: string,
    errOut: string,
    ownership: RetainedExecMetadata,
  ) => void,
) {
  const control = ownedLaunchControl(child)
  const outputs = [
    { stream: child.stdout, chunks: [] as string[] },
    { stream: child.stderr, chunks: [] as string[] },
  ]
  const detach: (() => void)[] = []
  let size = 0
  let overflow = false
  let acknowledged = false
  let reported = false
  const timer = setTimeout(() => {
    observer.record(
      Object.assign(new Error(`timed out after ${options.timeoutMs} ms`), {
        code: 'ETIMEDOUT',
        killed: true,
        ...control?.diagnostics(),
      }),
    )
    stop()
  }, options.timeoutMs)

  function complete(error: Error | null, ownership: RetainedExecMetadata) {
    if (reported) return
    reported = true
    clearTimeout(timer)
    for (const remove of detach) remove()
    if (control) {
      control.onReady = undefined
      control.onOutputFailure = undefined
    }
    done(
      error as ExecFileException | null,
      outputs[0]!.chunks.join(''),
      outputs[1]!.chunks.join(''),
      ownership,
    )
  }
  function unconfirmed(failure: UnconfirmedOwnedProgramError) {
    const { cause } = failure
    const lease = failure.lease ?? control?.lease ?? { revoke: () => Promise.reject(cause) }
    complete(failure.commandError ?? failure, { kind: 'unconfirmed', cause, lease })
  }
  function stop() {
    if (reported) return
    try {
      child.kill('SIGKILL')
    } catch {}
  }
  function acknowledge() {
    if (!reported && !acknowledged) acknowledged = control?.acknowledge() === true
  }
  const handoff =
    retained && control
      ? {
          onOutputEnd: acknowledge,
          acknowledged: () => acknowledged,
          complete(error: Error | null) {
            if (!error && !control.stopped) {
              complete(null, { kind: 'settled', lease: control.lease })
              return
            }
            const first = error ?? new Error('owned handoff was stopped before commit')
            void control.lease.revoke().then(
              () => complete(first, { kind: 'settled' }),
              (failure: unknown) =>
                unconfirmed(
                  failure instanceof UnconfirmedOwnedProgramError
                    ? new UnconfirmedOwnedProgramError(
                        failure.cause,
                        failure.lease ?? control.lease,
                        first,
                      )
                    : new UnconfirmedOwnedProgramError(failure, control.lease, first),
                ),
            )
          },
        }
      : undefined
  const observer = observeWindowsOwnedProgram(
    child,
    ({ error, ownership }) => {
      if (!retained || ownership !== 'empty') {
        complete(error, { kind: 'settled' })
        return
      }
      clearTimeout(timer)
      const cleanupFailed = (cause: unknown) => {
        const lease = control?.lease ?? { revoke: () => Promise.reject(cause) }
        complete(error ?? new OwnedProgramResourceCleanupError(cause, lease), {
          kind: 'unconfirmed',
          ownership,
          cause,
          lease,
        })
      }
      const cleanup = control?.resourceCleanup
      if (!cleanup) {
        cleanupFailed(new Error('Retained EMPTY has no resource cleanup receipt'))
        return
      }
      void cleanup.then(() => complete(error, { kind: 'settled' }), cleanupFailed)
    },
    unconfirmed,
    {
      statusError: ({ code, signal }) =>
        signal !== null || (code !== null && code !== 0)
          ? Object.assign(new Error(`command failed with ${signal ?? code}`), {
              code,
              signal,
              killed: signal !== null,
            })
          : null,
      requestStop: stop,
      lease: control?.lease,
      handoff,
    },
  )
  const onOutputFailure = (error: Error) => {
    observer.record(error)
    stop()
  }
  const onReady = () => {
    if (observer.canAcknowledge()) acknowledge()
  }
  if (control) {
    control.onReady = handoff ? onReady : undefined
    control.onOutputFailure = onOutputFailure
  }
  for (const { stream, chunks } of outputs) {
    if (!stream) continue
    stream.setEncoding(options.encoding)
    const collect = (chunk: string) => {
      if (overflow || !chunk.length) return
      size += Math.max(1, Buffer.byteLength(chunk, options.encoding))
      if (size <= options.maxBuffer) chunks.push(chunk)
      else {
        overflow = true
        onOutputFailure(
          Object.assign(new Error('maxBuffer exceeded'), {
            code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER',
          }),
        )
      }
    }
    stream.on('data', collect)
    detach.push(() => stream.off('data', collect))
  }
  if (handoff) onReady()
}
