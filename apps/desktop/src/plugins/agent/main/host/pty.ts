import { AsyncLocalStorage } from 'node:async_hooks'
import {
  defaultSpawnPty,
  launchOwnedWindowsPty,
  posixLaunchNonAdmission,
  preparePosixLaunch,
  signalPty,
  type PosixLaunch,
  type ProcessGroupSupervision,
  type PtyProcess,
  type SpawnPty,
} from '../../../../main/plugin-api'
import { bounded } from './bounded'
import type { FencedOwnership, LaunchOwnership } from './ownership'

interface PtyOwnership {
  cwd: string
  allocate(proof: 'native' | 'explicit'): LaunchOwnership
  fence?: FencedOwnership
}
const ptyOwnership = new AsyncLocalStorage<PtyOwnership>()

export function withPtyOwnership<T>(scope: PtyOwnership, start: () => T): T {
  if (ptyOwnership.getStore()?.fence && ptyOwnership.getStore()?.cwd === scope.cwd) return start()
  return ptyOwnership.run(scope, start)
}

export type { PtyProcess, SpawnPty }

import { defaultProbePid, type PidState } from '../../../../main/plugin-api'
/** @public */
export { defaultProbePid, type PidState }

export interface AgentRuntimeDeps {
  spawnPty?: SpawnPty
  probePid?: (pid: number) => PidState
  platform?: NodeJS.Platform
  taskkill?: (pid: number) => void
  killGraceMs?: number
  killBackstopMs?: number
  superviseGroup?: (pid: number) => ProcessGroupSupervision
  activationSignal?: AbortSignal
  launchWindowsPty?: typeof launchOwnedWindowsPty
}

export interface StartArgs {
  bin: string
  args: string[]
  cwd: string
  env: Record<string, string>
  cols?: number
  rows?: number
}

export interface AgentExit {
  exitCode: number
  signal?: number
  nonAdmission?: true
}

class PtyAdmissionClosed extends Error {
  constructor() {
    super('The vault was left before the terminal opened.')
  }
}

function observeUnixRootExit(pty: PtyProcess, notify: () => void, required: boolean): void {
  const field = Object.getOwnPropertyDescriptor(pty, '_boundClose')
  if (!field?.configurable || field.value !== false) {
    if (required) throw new Error('Unsupported node-pty Unix root-exit interface.')
    return
  }
  let bound = false
  Object.defineProperty(pty, '_boundClose', {
    configurable: true,
    enumerable: field.enumerable ?? false,
    get: () => bound,
    set: (value: boolean) => {
      bound = value
      if (value) notify()
    },
  })
}

export function ptyLaunchCleanup(error: unknown): Promise<unknown> | undefined {
  if (typeof error !== 'object' || error === null || !('cleanupPromise' in error)) return
  const cleanup = error.cleanupPromise
  if (cleanup && typeof (cleanup as PromiseLike<unknown>).then === 'function')
    return Promise.resolve(cleanup)
}

export class AgentRuntime {
  private pty: PtyProcess | null = null
  private windowsLaunch?: ReturnType<typeof launchOwnedWindowsPty>
  private dataCbs: Array<(data: string) => void> = []
  private drainingCbs: Array<(physical?: Promise<void>) => void> = []
  private draining = false
  private exitFailure?: { cause: unknown }
  private exitCbs: Array<(e: AgentExit, signal?: AbortSignal) => void | Promise<void>> = []
  private closedCb?: () => void
  private abandonedCb?: () => void
  private notifyPublicExit?: () => void
  private killTimer: ReturnType<typeof setTimeout> | null = null
  private settlement: Promise<void> | null = null
  private readonly spawnPty: SpawnPty
  private readonly launchWindowsPty: typeof launchOwnedWindowsPty
  private readonly useOwnedWindows: boolean
  private windowsReady?: Promise<void>
  private windowsStopping = false
  private windowsInput: Array<{ data: string; guard?: () => boolean; delivered?: () => void }> = []
  private windowsInputBytes = 0
  private windowsResize?: { cols: number; rows: number; guard?: () => boolean }
  private readonly probePid: (pid: number) => PidState
  private readonly platform: NodeJS.Platform
  private readonly taskkill: ((pid: number) => void) | undefined
  private readonly killGraceMs: number
  private readonly killBackstopMs: number
  private readonly superviseGroup?: (pid: number) => ProcessGroupSupervision
  private readonly activationSignal: AbortSignal | undefined
  private supervision?: ProcessGroupSupervision
  private ownership?: LaunchOwnership
  private fence?: FencedOwnership
  private startupCleanup?: Promise<void>
  private callbackSettlement?: Promise<void>
  private physicalDrain?: Promise<void>
  private exitReported = false
  private outputExpired = false
  private exitBackstop?: ReturnType<typeof setTimeout>

  constructor(deps: AgentRuntimeDeps = {}) {
    this.spawnPty = deps.spawnPty ?? defaultSpawnPty
    this.launchWindowsPty = deps.launchWindowsPty ?? launchOwnedWindowsPty
    this.useOwnedWindows = deps.launchWindowsPty !== undefined || this.spawnPty === defaultSpawnPty
    this.probePid = deps.probePid ?? (deps.spawnPty ? () => 'alive' : defaultProbePid)
    this.platform = deps.platform ?? process.platform
    this.taskkill = deps.taskkill ?? (deps.spawnPty ? () => {} : undefined)
    this.killGraceMs = deps.killGraceMs ?? 2_000
    this.killBackstopMs = deps.killBackstopMs ?? 5_000
    this.superviseGroup = deps.superviseGroup
    this.activationSignal = deps.activationSignal
  }

  get isRunning(): boolean {
    return this.pty !== null || this.windowsLaunch !== undefined
  }

  get pid(): number | null {
    return this.pty?.pid ?? null
  }

  onData(cb: (data: string) => void): void {
    this.dataCbs.push(cb)
  }

  onDraining(cb: (physical?: Promise<void>) => void): void {
    this.drainingCbs.push(cb)
  }

  get failedLaunchCleanup(): Promise<void> | undefined {
    return this.startupCleanup
  }

  onExit(cb: (e: AgentExit, signal?: AbortSignal) => void | Promise<void>): void {
    this.exitCbs.push(cb)
  }

  onClosed(cb: () => void): void {
    this.closedCb = cb
  }

  onExitAbandoned(cb: () => void): void {
    this.abandonedCb = cb
  }

  start({ bin, args, cwd, env, cols, rows }: StartArgs): void {
    if (this.pty || this.windowsLaunch) throw new Error('agent session already running')
    if (this.startupCleanup) throw new Error('previous agent launch cleanup has not succeeded')
    if (this.platform === 'win32' && this.useOwnedWindows) {
      this.startWindows({ bin, args, cwd, env, cols, rows })
      return
    }
    if (this.startupCleanup) throw new Error('previous agent launch cleanup has not succeeded')
    let prepared: PosixLaunch | undefined
    let invoked = false
    let preparingLease = false
    const scope = this.platform !== 'win32' ? ptyOwnership.getStore() : undefined
    const ownership = scope?.cwd === cwd ? scope : undefined
    this.fence = this.ownership = ownership?.fence
    this.supervision = undefined
    this.settlement = null
    this.draining = false
    this.exitFailure = undefined
    this.exitReported = false
    this.outputExpired = false
    this.callbackSettlement = undefined
    this.physicalDrain = undefined
    let binding: Promise<ProcessGroupSupervision> | undefined
    const assertAdmission = () => {
      if (this.activationSignal?.aborted) throw new PtyAdmissionClosed()
    }
    try {
      assertAdmission()
      const useLease = this.spawnPty === defaultSpawnPty && this.platform !== 'win32'
      const native = this.spawnPty === defaultSpawnPty ? defaultSpawnPty.preload?.() : undefined
      const preflight = native?.(bin, args, { cwd, env, cols, rows })
      if (ownership && !useLease && !this.superviseGroup)
        throw new Error('An owned PTY adapter must provide explicit physical proof.')
      assertAdmission()
      if (ownership) this.ownership = ownership.allocate(useLease ? 'native' : 'explicit')
      if (useLease) {
        assertAdmission()
        preparingLease = true
        prepared = preparePosixLaunch(bin, args, {
          cwd,
          env: { ...env, PWD: cwd, TERM: 'xterm-256color' },
          ownershipRecordPath: this.ownership?.ownershipRecordPath,
        })
        preparingLease = false
      }
      const executable = prepared?.executable ?? bin
      const argv = prepared?.args ?? args
      const options = { cwd, env: prepared?.options.env ?? env, cols, rows }
      const invoke = prepared ? native?.(executable, argv, options) : preflight
      assertAdmission()
      invoked = true
      const pty = invoke ? invoke() : this.spawnPty(executable, argv, options)
      this.supervision = prepared ? { drain: prepared.drain } : this.superviseGroup?.(pty.pid)
      if (this.supervision && this.platform !== 'win32')
        observeUnixRootExit(
          pty,
          () => {
            if (this.pty === pty) this.settleOwnedExit(pty)
          },
          prepared !== undefined,
        )
      pty.onData((data) => {
        if (this.pty !== pty || this.exitFailure) return
        for (const cb of this.dataCbs) cb(data)
      })
      pty.onExit((e) => {
        if (this.pty !== pty || this.exitReported || this.outputExpired) return
        this.exitReported = true
        if (this.supervision && this.platform !== 'win32') this.settleOwnedExit(pty)
        else this.beginDrain()
        clearTimeout(this.exitBackstop)
        if (this.killTimer) {
          clearTimeout(this.killTimer)
          this.killTimer = null
        }
        this.callbackSettlement = (async () => {
          if (this.physicalDrain) await this.physicalDrain
          if (this.exitFailure) throw this.exitFailure.cause
          const controller = new AbortController()
          const event: AgentExit = { exitCode: e.exitCode, signal: e.signal }
          if (binding) {
            try {
              await binding
            } catch (error) {
              const refusal = posixLaunchNonAdmission(error)
              if (!refusal) throw error
              await refusal.cleanup
              this.ownership?.nonLaunch()
              event.nonAdmission = true
            }
          }
          const finish = (from: number): void | Promise<void> => {
            for (let i = from; i < this.exitCbs.length; i++) {
              const completion = this.exitCbs[i]!(event, controller.signal)
              if (completion !== undefined)
                return completion.then(() => {
                  controller.signal.throwIfAborted()
                  return finish(i + 1)
                })
            }
          }
          const work = finish(0)
          if (work !== undefined) {
            try {
              await bounded(work, `PTY ${pty.pid} exit callbacks`)
            } catch (error) {
              controller.abort(error)
              throw error
            }
          }
          this.ownership?.retire()
          this.pty = null
          this.closedCb?.()
        })().catch((error: unknown) => {
          throw this.rememberExitFailure(error)
        })
        if (this.supervision && this.platform !== 'win32') {
          void this.callbackSettlement.catch(() => {})
        } else this.observeExit(this.callbackSettlement)
        this.notifyPublicExit?.()
      })
      if (prepared) {
        binding = prepared.bind(pty.pid)
        void binding.catch(() => {})
      }
      this.pty = pty
      if (this.platform !== 'win32' && this.activationSignal?.aborted)
        void this.kill().catch(() => {})
    } catch (error) {
      const refusal = preparingLease ? posixLaunchNonAdmission(error) : undefined
      const cleanup = [refusal?.cleanup ?? ptyLaunchCleanup(error)]
      if (prepared) cleanup.push(prepared.cancel(invoked ? 'possibly-launched' : 'unlaunched'))
      else if (invoked && this.supervision)
        cleanup.push(Promise.resolve().then(this.supervision.drain))
      const noLaunch =
        (prepared !== undefined && binding === undefined) ||
        (!invoked && (!preparingLease || refusal !== undefined))
      const finish = () => {
        if (noLaunch) this.ownership?.nonLaunch()
        if (!ownership?.fence) this.ownership?.retire()
      }
      if (cleanup.some((work) => work !== undefined)) {
        this.startupCleanup = Promise.allSettled(cleanup).then((results) => {
          const failures = results.flatMap((r) => (r.status === 'rejected' ? [r.reason] : []))
          if (failures.length > 0)
            throw new AggregateError([error, ...failures], 'PTY launch and cleanup failed.', {
              cause: error,
            })
          finish()
          this.startupCleanup = undefined
        })
        this.observe(this.startupCleanup)
      } else if (!noLaunch && this.ownership) {
        this.startupCleanup = Promise.reject(error)
        this.observe(this.startupCleanup)
      } else if (this.ownership) {
        try {
          finish()
        } catch (failure) {
          this.startupCleanup = Promise.reject(failure)
          this.observe(this.startupCleanup)
        }
      }
      throw error
    }
  }

  private startWindows(args: StartArgs): void {
    const scope = ptyOwnership.getStore()
    const ownership = scope?.cwd === args.cwd ? scope : undefined
    this.fence = this.ownership = ownership?.fence
    this.draining = false
    this.exitFailure = undefined
    this.exitReported = false
    this.outputExpired = false
    this.callbackSettlement = undefined
    this.physicalDrain = undefined
    this.settlement = null
    this.windowsStopping = false
    this.windowsInput = []
    this.windowsInputBytes = 0
    this.windowsResize = undefined
    if (this.activationSignal?.aborted) throw new PtyAdmissionClosed()
    if (ownership) this.ownership = ownership.allocate('explicit')
    let launch: ReturnType<typeof launchOwnedWindowsPty>
    try {
      launch = this.launchWindowsPty({
        file: args.bin,
        args: args.args,
        cwd: args.cwd,
        env: args.env,
        cols: args.cols ?? 80,
        rows: args.rows ?? 24,
      })
    } catch (error) {
      const cleanup = ptyLaunchCleanup(error)
      this.startupCleanup = cleanup
        ? cleanup.then(() => {
            throw error
          })
        : Promise.reject(error)
      this.observe(this.startupCleanup)
      this.rememberExitFailure(error)
      throw error
    }
    this.windowsLaunch = launch
    this.supervision = { drain: () => launch.stop() }
    const abort = () => {
      void this.kill().catch(() => {})
    }
    this.activationSignal?.addEventListener('abort', abort, { once: true })
    void launch.completion
      .then(
        () => this.activationSignal?.removeEventListener('abort', abort),
        (error: unknown) => {
          this.activationSignal?.removeEventListener('abort', abort)
          const original = this.rememberExitFailure(error)
          this.beginDrain()
          this.settlement ??= Promise.reject(original)
          this.observe(this.settlement)
          for (const cb of this.dataCbs)
            cb(
              '\r\n[Holi] Windows agent cleanup failed; the original session remains retained.\r\n',
            )
        },
      )
      .catch((error: unknown) => {
        this.rememberExitFailure(error)
      })
    const ready: Promise<void> = launch.ready
      .then(async (ownedPty) => {
        if (this.windowsStopping || this.activationSignal?.aborted) {
          this.windowsStopping = true
          this.beginDrain()
        }
        const pty: PtyProcess = {
          pid: ownedPty.pid,
          onData: (cb) => ownedPty.onData(cb),
          onExit: (cb) => ownedPty.onExit(cb),
          write: (data) => ownedPty.write(data),
          resize: (cols, rows) => ownedPty.resize(cols, rows),
          kill: () => {
            void this.kill().catch(() => {})
          },
        }
        this.pty = pty
        pty.onData((data) => {
          if (this.pty === pty && !this.exitFailure) for (const cb of this.dataCbs) cb(data)
        })
        pty.onExit((event) => {
          if (this.pty !== pty) return
          void this.finishWindowsExit(event, launch).catch(() => {})
        })
        if (!this.draining) {
          if (this.windowsResize && (this.windowsResize.guard?.() ?? true))
            pty.resize(this.windowsResize.cols, this.windowsResize.rows)
          const pending = this.windowsInput
          this.windowsInput = []
          this.windowsInputBytes = 0
          for (const item of pending) {
            if (this.draining || item.guard?.() === false) continue
            item.delivered?.()
            pty.write(item.data)
          }
        } else {
          await launch.stop()
          await this.finishWindowsExit({ exitCode: -1 }, launch)
        }
      })
      .catch(async (error: unknown) => {
        try {
          if (this.windowsStopping) {
            await launch.stop()
            await this.finishWindowsExit({ exitCode: -1 }, launch)
            return
          }
          throw error
        } catch (cause) {
          const original = this.rememberExitFailure(cause)
          this.beginDrain()
          this.startupCleanup = ready
          this.settlement ??= ready
          for (const cb of this.dataCbs)
            cb(
              '\r\n[Holi] Windows agent startup failed; its original cleanup remains retained.\r\n',
            )
          try {
            await launch.stop()
          } catch (cleanupError) {
            this.rememberExitFailure(cleanupError)
          }
          throw original
        }
      })
    this.windowsReady = ready
    this.observe(ready)
    if (this.activationSignal?.aborted) abort()
  }

  private finishWindowsExit(
    event: AgentExit,
    launch: ReturnType<typeof launchOwnedWindowsPty>,
  ): Promise<void> {
    if (this.callbackSettlement) return this.callbackSettlement
    this.exitReported = true
    this.beginDrain()
    this.windowsInput = []
    this.windowsInputBytes = 0
    const work = (async () => {
      if (this.physicalDrain) await this.physicalDrain
      await launch.completion
      if (this.exitFailure) throw this.exitFailure.cause
      const controller = new AbortController()
      const callbacks = async () => {
        for (const cb of this.exitCbs) {
          await cb(event, controller.signal)
          controller.signal.throwIfAborted()
        }
      }
      try {
        await bounded(callbacks(), `PTY ${this.pid ?? 'unavailable'} exit callbacks`)
      } catch (error) {
        controller.abort(error)
        throw error
      }
      this.ownership?.retire()
      this.pty = null
      this.windowsLaunch = undefined
      this.windowsReady = undefined
      this.closedCb?.()
    })().catch((error: unknown) => {
      throw this.rememberExitFailure(error)
    })
    this.callbackSettlement = work
    this.observeExit(work)
    this.notifyPublicExit?.()
    return work
  }

  private failed(error: unknown): void {
    try {
      this.ownership?.fail(error)
    } catch (recordError) {
      console.error('[agent-pty] Could not persist ownership failure:', recordError)
    }
  }

  private observe(work: Promise<void>): void {
    void work.catch((error: unknown) => this.failed(error))
  }

  private rememberExitFailure(error: unknown): unknown {
    if (!this.exitFailure) {
      this.exitFailure = { cause: error }
      this.failed(error)
    } else if (!Object.is(this.exitFailure.cause, error)) {
      console.error('[agent-pty] Additional teardown failure:', error)
    }
    return this.exitFailure.cause
  }

  private observeExit(work: Promise<void>): void {
    void work.catch(() => {
      const notify = this.abandonedCb
      if (!notify || !this.physicalDrain) return
      this.abandonedCb = undefined
      void this.physicalDrain
        .then(notify, () => {})
        .catch((error: unknown) => {
          this.rememberExitFailure(error)
        })
    })
  }

  private beginDrain(): void {
    if (this.draining) return
    this.draining = true
    try {
      this.fence?.beginCallerFinalization()
    } catch (error) {
      this.rememberExitFailure(error)
    }
    if (this.supervision) {
      try {
        this.physicalDrain = this.supervision.drain().catch((error: unknown) => {
          throw this.rememberExitFailure(error)
        })
      } catch (error) {
        this.physicalDrain = Promise.reject(this.rememberExitFailure(error))
      }
      void this.physicalDrain.catch(() => {})
    }
    for (const cb of this.drainingCbs) {
      try {
        cb(this.physicalDrain)
      } catch (error) {
        this.rememberExitFailure(error)
      }
    }
  }

  write(data: string, guard?: () => boolean, delivered?: () => void): void {
    if (guard?.() === false) return
    if (this.windowsLaunch && !this.pty) {
      if (this.draining) return
      this.windowsInputBytes += Buffer.byteLength(data)
      if (this.windowsInputBytes > 1024 * 1024) {
        const error = new Error('Pending Windows PTY input exceeded its bound')
        this.rememberExitFailure(error)
        void this.kill().catch(() => {})
        throw error
      }
      this.windowsInput.push({ data, guard, delivered })
      return
    }
    if (this.pty) {
      delivered?.()
      this.pty.write(data)
    }
  }

  resize(cols: number, rows: number, guard?: () => boolean): void {
    if (guard?.() === false) return
    const next = { cols: Math.max(1, Math.floor(cols)), rows: Math.max(1, Math.floor(rows)), guard }
    if (this.windowsLaunch && !this.pty) {
      if (!this.draining) this.windowsResize = next
      return
    }
    this.pty?.resize(next.cols, next.rows)
  }

  kill(): Promise<void> {
    if (this.startupCleanup) return this.startupCleanup
    if (this.windowsLaunch) {
      if (this.settlement) return this.settlement
      const launch = this.windowsLaunch
      const ready = this.windowsReady
      this.windowsStopping = true
      this.beginDrain()
      const pending = Promise.resolve().then(async () => {
        await ready
        await launch.stop()
        await this.finishWindowsExit({ exitCode: -1 }, launch)
      })
      this.settlement = pending
      this.observeExit(pending)
      return pending
    }
    if (this.settlement !== null) return this.settlement
    if (this.callbackSettlement) return this.callbackSettlement
    const pty = this.pty
    if (!pty) return Promise.resolve()
    if (this.supervision) return this.settleOwnedExit(pty)
    this.beginDrain()
    const pending = this.waitForExit(pty)
    this.settlement = pending
    this.observeExit(pending)
    return pending
  }

  private settleOwnedExit(pty: PtyProcess): Promise<void> {
    if (this.settlement !== null) return this.settlement
    const pending = Promise.resolve().then(() => this.waitForExit(pty))
    this.settlement = pending
    this.observeExit(pending)
    this.beginDrain()
    return pending
  }

  private async waitForExit(pty: PtyProcess): Promise<void> {
    if (this.physicalDrain) await this.physicalDrain
    if (this.callbackSettlement) return this.callbackSettlement

    const exited = new Promise<void>((resolve, reject) => {
      this.notifyPublicExit = resolve
      this.exitBackstop = setTimeout(() => {
        const error = new Error(
          `PTY ${pty.pid} did not report process exit before teardown timed out.`,
        )
        if (this.supervision) this.outputExpired = true
        reject(this.supervision || this.exitFailure ? this.rememberExitFailure(error) : error)
      }, this.killBackstopMs)
    })
    try {
      if (!this.supervision) {
        this.signal(pty, 'SIGTERM')
        if (!this.exitReported) {
          this.killTimer = setTimeout(() => {
            this.killTimer = null
            if (this.pty === pty) this.signal(pty, 'SIGKILL')
          }, this.killGraceMs)
        }
      }
      await exited
    } finally {
      clearTimeout(this.exitBackstop)
      this.notifyPublicExit = undefined
    }
    return this.callbackSettlement
  }

  private signal(pty: PtyProcess, signal: 'SIGTERM' | 'SIGKILL'): void {
    if (this.pty !== pty || this.exitReported) return

    signalPty(pty, signal, this.probePid, this.platform, this.taskkill)
  }
}
