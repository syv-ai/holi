import { ChildProcess } from 'node:child_process'

export type OwnedCompletion = 'empty' | 'not-started'

export interface ManagedOwnedChild extends ChildProcess {
  readonly ownedCompletion?: Promise<OwnedCompletion>
}

/** @public */
export interface OwnedProgramCleanupLease {
  revoke(): Promise<void>
}

interface RetainedOwnedProgramLease extends OwnedProgramCleanupLease {
  commit(signal?: AbortSignal): Promise<void>
}

export type RetainedExecMetadata =
  | { readonly kind: 'settled'; readonly lease?: RetainedOwnedProgramLease }
  | {
      readonly kind: 'unconfirmed'
      readonly ownership?: 'empty'
      readonly cause: unknown
      readonly lease: OwnedProgramCleanupLease
    }

export class OwnedProgramResourceCleanupError extends Error {
  declare readonly cause: unknown

  constructor(
    cause: unknown,
    readonly lease: OwnedProgramCleanupLease,
  ) {
    super('Could not confirm Windows owned-program resource cleanup after Job zero', { cause })
    this.name = 'OwnedProgramResourceCleanupError'
  }
}

/** @public */
export class UnconfirmedOwnedProgramError extends Error {
  declare readonly cause: unknown

  constructor(
    cause: unknown,
    readonly lease?: OwnedProgramCleanupLease,
    readonly commandError: Error | null = null,
  ) {
    super('Could not confirm Windows owned-program completion', { cause })
    this.name = 'UnconfirmedOwnedProgramError'
  }
}

/** @public */
export interface OwnedProgramResult {
  readonly code: number | null
  readonly signal: NodeJS.Signals | null
  readonly error: Error | null
  readonly ownership: OwnedCompletion | undefined
}

const joins = new WeakMap<ManagedOwnedChild, Promise<OwnedProgramResult>>()
const outputGraceMs = 5000
const ignoreLateError = () => undefined

/** @public */
export function joinOwnedProgram(
  child: ManagedOwnedChild,
  platform: NodeJS.Platform,
): Promise<OwnedProgramResult> {
  const existing = joins.get(child)
  if (existing) return existing

  let resolve!: (result: OwnedProgramResult) => void
  let reject!: (reason: UnconfirmedOwnedProgramError) => void
  const promise = new Promise<OwnedProgramResult>((res, rej) => {
    resolve = res
    reject = rej
  })
  joins.set(child, promise)
  void promise.catch(ignoreLateError)

  if (platform === 'win32') observeWindowsOwnedProgram(child, resolve, reject)
  else {
    let error: Error | null = null
    const detach = observeErrors(child, (failure) => (error ??= failure))
    child.once('close', (code, signal) => {
      detach()
      resolve({ code, signal, error, ownership: undefined })
    })
  }
  return promise
}

type OwnedStatus = Pick<OwnedProgramResult, 'code' | 'signal'>
type WindowsExecChild = ChildProcess & {
  readonly ownedCompletion?: Promise<OwnedCompletion | 'handoff'>
}

interface WindowsExecPolicy {
  statusError(status: OwnedStatus): Error | null
  requestStop(): void
  lease?: OwnedProgramCleanupLease
  handoff?: {
    onOutputEnd(): void
    acknowledged(): boolean
    complete(error: Error | null): void
  }
}

export function observeWindowsOwnedProgram(
  child: WindowsExecChild,
  complete: (result: OwnedProgramResult) => void,
  reject: (reason: UnconfirmedOwnedProgramError) => void,
  exec?: WindowsExecPolicy,
) {
  let ownership: OwnedCompletion | 'handoff' | undefined
  let status: OwnedStatus | undefined
  let closed = false
  let error: Error | null = null
  let finished = false
  let deadline: NodeJS.Timeout | undefined
  const outputs = (
    [
      ['stdout', child.stdout],
      ['stderr', child.stderr],
    ] as const
  ).map(([name, stream]) => ({
    name,
    stream,
    ended: !stream,
    settled: !stream,
    awaitingClose: false,
  }))
  const detach: (() => void)[] = []
  const record = (failure: Error) => {
    if (!finished) error ??= failure
  }
  const canAcknowledge = () => !finished && !error && outputs.every(({ ended }) => ended)
  const finish = () => {
    finished = true
    clearTimeout(deadline)
    for (const remove of detach) remove()
  }
  const advance = () => {
    if (finished || !status || !ownership || outputs.some(({ settled }) => !settled)) return
    if (ownership === 'not-started' && !closed) return
    finish()
    if (ownership === 'handoff') {
      exec!.handoff!.complete(error)
      return
    }
    const commandStatus = ownership === 'not-started' ? { code: null, signal: null } : status
    complete({ ...commandStatus, error, ownership })
  }
  const unconfirmed = (cause: unknown, invalid = false) => {
    if (finished) return
    const original = cause instanceof UnconfirmedOwnedProgramError ? cause : undefined
    const commandError = error ?? original?.commandError ?? null
    const lease = original ? original.lease : exec?.lease
    const failure =
      original && original.commandError === commandError && original.lease === lease
        ? original
        : new UnconfirmedOwnedProgramError(original ? original.cause : cause, lease, commandError)
    finish()
    if (invalid) exec?.requestStop()
    reject(failure)
  }
  const boundOutput = () => {
    if (finished || deadline || outputs.every(({ settled }) => settled)) return
    deadline = setTimeout(() => {
      for (const output of outputs) {
        if (output.settled) continue
        record(new Error(`Owned program ${output.name} did not settle within ${outputGraceMs} ms`))
        output.awaitingClose = true
        output.stream?.destroy()
      }
    }, outputGraceMs).unref()
  }

  const kill = child.kill
  const ownKill: ChildProcess['kill'] = function (this: ChildProcess, signal) {
    if (signal === 0) return ChildProcess.prototype.kill.call(this, 0)
    const result = kill.call(this, signal)
    boundOutput()
    return result
  }
  child.kill = ownKill
  detach.push(() => {
    if (child.kill === ownKill) child.kill = kill
  })

  detach.push(
    observeErrors(child, (failure, fromChild) => {
      record(failure)
      if (!fromChild) exec?.requestStop()
    }),
  )
  const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
    if (!status) {
      status = { code, signal }
      const failure = exec?.statusError(status)
      if (failure) record(failure)
    }
    boundOutput()
    advance()
  }
  const onClose = (code: number | null, signal: NodeJS.Signals | null) => {
    closed = true
    onExit(code, signal)
  }
  child.once('exit', onExit)
  child.once('close', onClose)
  detach.push(
    () => child.off('exit', onExit),
    () => child.off('close', onClose),
  )
  if (child.exitCode != null || child.signalCode != null)
    onExit(child.exitCode ?? null, child.signalCode ?? null)

  for (const output of outputs) {
    const { name, stream } = output
    if (!stream) continue
    const end = () => {
      output.ended = true
      if (!output.awaitingClose) output.settled = true
      if (canAcknowledge()) exec?.handoff?.onOutputEnd()
      advance()
    }
    const close = () => {
      if (!output.settled && !stream.readableEnded) {
        record(new Error(`Owned program ${name} closed before end`))
        if (ownership === undefined) exec?.requestStop()
      }
      output.settled = true
      if (stream.readableEnded && !output.ended) {
        output.ended = true
        if (canAcknowledge()) exec?.handoff?.onOutputEnd()
      }
      advance()
    }
    stream.once('end', end)
    stream.once('close', close)
    detach.push(
      () => stream.off('end', end),
      () => stream.off('close', close),
    )
    if (stream.closed) close()
    else if (stream.readableEnded) end()
  }

  try {
    const receipt: unknown = child.ownedCompletion
    if (receipt == null)
      throw new TypeError('Windows owned program has no authenticated ownership completion')
    if (typeof receipt !== 'object' && typeof receipt !== 'function')
      throw new TypeError('Invalid Windows ownership receipt container')
    void Promise.resolve<unknown>(receipt).then((value) => {
      if (
        value !== 'empty' &&
        value !== 'not-started' &&
        !(value === 'handoff' && exec?.handoff?.acknowledged())
      ) {
        unconfirmed(
          new TypeError('Invalid receipt for Windows owned program', { cause: value }),
          true,
        )
        return
      }
      ownership = value
      boundOutput()
      advance()
    }, unconfirmed)
  } catch (cause) {
    queueMicrotask(() => unconfirmed(cause, true))
  }
  return { record, canAcknowledge }
}

function observeErrors(child: ChildProcess, onError: (error: Error, fromChild: boolean) => void) {
  const detach: (() => void)[] = []
  for (const source of new Set([child, child.stdin, child.stdout, child.stderr])) {
    if (!source) continue
    const record = (error: Error) => onError(error, source === child)
    source.on('error', record)
    detach.push(() => {
      source.off('error', record)
      source.on('error', ignoreLateError)
    })
    if ('errored' in source && source.errored) record(source.errored)
  }
  return () => {
    for (const remove of detach) remove()
  }
}
