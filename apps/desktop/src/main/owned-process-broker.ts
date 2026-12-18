import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { addAbortListener } from 'node:events'
import { brokerHostPlan } from './owned-process-broker-host'
import {
  createOwnedProtocol,
  type JobAction,
  type OwnedProcessMessage,
} from './owned-process-protocol'
import { win32Adapter } from './owned-process-win32'
import type { RetainedExecMetadata } from './owned-program-lifetime'
import { resolveBundledWindowsNode } from './windows-node-runtime'

type RetainedOwnedProgramLease = NonNullable<
  Extract<RetainedExecMetadata, { kind: 'settled' }>['lease']
>

interface PreparedJob {
  readonly launchId: string
  readonly secret: Buffer
  readonly parentPid: number
  readonly jobId: string
  readonly commitGuardId: string
}

type BoundJob = PreparedJob & { readonly parentBirth: string }
type AdoptedJob = BoundJob & { readonly jobHandle: string; readonly commitGuardHandle: string }
type Registration = Pick<
  AdoptedJob,
  'jobId' | 'commitGuardId' | 'parentBirth' | 'jobHandle' | 'commitGuardHandle'
>

export function ownedJobLease({
  prepared,
  joinProducer,
  broker = runBroker,
}: {
  prepared?: PreparedJob
  joinProducer: () => Promise<void>
  broker?: typeof runBroker
}) {
  let bound: BoundJob | undefined
  let adopted: AdoptedJob | undefined
  let commit: Promise<void> | undefined
  let revoke: Promise<void> | undefined
  let grantMayBeSent = false
  let committed = false
  let stopped = false
  let handedOff = false
  let empty = false
  const lease: RetainedOwnedProgramLease = {
    commit: (signal) => {
      return (commit ??= Promise.resolve().then(async () => {
        signal?.throwIfAborted()
        if (!handedOff || !adopted || stopped || revoke)
          throw new Error('owned handoff is not available to commit')
        let release: Promise<void> | undefined
        try {
          release = broker(
            adopted,
            'release',
            () => {
              signal?.throwIfAborted()
              if (stopped || revoke) return false
              grantMayBeSent = true
              return true
            },
            () => {
              committed = true
            },
            undefined,
            signal,
          )
          await release
          if (!committed) throw new Error('owned Job broker did not prove native commit')
        } catch (error) {
          if (!committed) {
            const diagnostic = release && brokerFailureDiagnostic(release)
            if (diagnostic) brokerFailureDiagnostics.set(commit!, diagnostic)
            if (grantMayBeSent) void lease.revoke().catch(() => undefined)
            throw error
          }
        } finally {
          grantMayBeSent = false
        }
      }))
    },
    revoke: () => {
      if (revoke) return revoke
      stopped = true
      const ticket = adopted ?? bound
      const action = adopted ? 'revoke' : 'recover'
      revoke = Promise.resolve().then(async () => {
        if (commit) await commit.catch(() => undefined)
        if (committed) throw new Error('owned handoff was already committed')
        if (!empty) await joinProducer()
        if (ticket) {
          const cleanup = broker(ticket, action, () => true)
          try {
            await cleanup
          } catch (error) {
            const diagnostic = brokerFailureDiagnostic(cleanup)
            if (diagnostic) brokerFailureDiagnostics.set(revoke!, diagnostic)
            throw error
          }
        } else if (!empty && !prepared) throw new Error('no registered native Job cleanup handle')
      })
      void revoke.catch(() => undefined)
      return revoke
    },
  }
  return {
    lease,
    get cleanup() {
      return revoke
    },
    bindForAuth(parentBirth: string) {
      if (!prepared || bound || revoke) throw new Error('cannot bind native Job for AUTH')
      bound = { ...prepared, parentBirth }
    },
    get authMayHaveBeenSent() {
      return bound !== undefined
    },
    adopt(value: Registration) {
      if (!bound || adopted || revoke) throw new Error('cannot adopt native Job registration')
      if (
        value.jobId !== bound.jobId ||
        value.commitGuardId !== bound.commitGuardId ||
        value.parentBirth !== bound.parentBirth
      )
        throw new Error('owned Job registration does not match prepared identity')
      adopted = { ...bound, jobHandle: value.jobHandle, commitGuardHandle: value.commitGuardHandle }
    },
    markStop() {
      if (grantMayBeSent || committed) return false
      stopped = true
      return true
    },
    handedOff() {
      handedOff = true
    },
    releaseEmpty() {
      empty = true
      return lease.revoke()
    },
  }
}

type CleanupReceipt = Extract<OwnedProcessMessage, { type: 'recovered' }> | { type: 'drained' }

const failurePhases =
  'open-pipes|read-spec|open-parent|validate-parent|open-jobs|send-ready|read-grant|scan-objects|drain-jobs|clear-guard|send-committed|read-observed|send-decision|read-close|close-sources|rescan-objects|send-terminal'
const brokerDiagnostic = new RegExp(
  `^HOLI_BROKER_FAILURE (${failurePhases}) (0|[1-9][0-9]{0,9})\\r?$`,
)
type BrokerFailureDiagnostic = Readonly<{ phase: string; code: number }>
const brokerFailureDiagnostics = new WeakMap<Promise<void>, BrokerFailureDiagnostic>()

/** @public */
export function brokerFailureDiagnostic(
  operation: Promise<void>,
): BrokerFailureDiagnostic | undefined {
  return brokerFailureDiagnostics.get(operation)
}

/** @public */
export function runBroker(
  ticket: BoundJob | AdoptedJob,
  action: JobAction,
  grant: () => boolean,
  committed?: () => void,
  fixture?: {
    transformSource: (source: string) => string
    directory: string
    closed(observation: {
      code: number | null
      signal: NodeJS.Signals | null
      eof: boolean
      receipt: CleanupReceipt | null
    }): void
  },
  admission?: AbortSignal,
): Promise<void> {
  const { jobId, commitGuardId } = ticket
  const binding = { jobId, commitGuardId }
  const launchId = `${ticket.launchId}:${jobId}:${commitGuardId}:${randomUUID()}`
  const protocol = createOwnedProtocol({ launchId, secret: ticket.secret, role: 'parent' })
  const operation = new Promise<void>((resolve, reject) => {
    const nodeImage =
      process.versions.electron === undefined ? process.execPath : resolveBundledWindowsNode()
    if (!nodeImage)
      throw new Error('The bundled Windows Node runtime for the Job broker is missing.')
    const adapter = win32Adapter('RunBroker', process.env, fixture?.transformSource)
    const plan = brokerHostPlan(nodeImage, adapter)
    const child = spawn(plan.file, plan.args, {
      cwd: plan.cwd,
      env: Object.fromEntries(
        Object.entries(adapter.env).filter(([name]) => name.toUpperCase() !== 'NODE_OPTIONS'),
      ),
      detached: true,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    if (!child.stdin || !child.stdout || !child.stderr) {
      let cause: unknown
      child.on('error', (error) => (cause ??= error))
      child.once('close', () => reject(cause ?? new Error('owned Job broker has no pipes')))
      return
    }
    const inputClosed = new Promise<void>((resolve) => child.stdin.once('close', resolve))
    let stage: 'preparing' | 'granted' | 'observing' | 'closing' | 'proved' = 'preparing'
    let closed = false
    let receipt: CleanupReceipt | null = null
    let failure: { cause: unknown } | undefined
    const noProof = new Error('owned Job broker ended without proof')
    let diagnostic: BrokerFailureDiagnostic | undefined
    let line: string | undefined = ''
    let awaitingNativeClose = false
    let timer = setTimeout(() => {
      if (awaitingNativeClose) terminatePreparation()
      else fail(new Error('owned Job broker setup timed out'))
    }, 15_000).unref()
    function terminatePreparation() {
      if (stage !== 'preparing') return
      try {
        child.kill('SIGKILL')
      } catch {}
    }
    function fail(cause: unknown) {
      if (closed || failure) return
      failure = { cause }
      clearTimeout(timer)
      child.stdin.destroy()
      child.stdout.destroy()
      terminatePreparation()
    }
    child.stderr.on('error', () => undefined)
    child.stderr.on('data', (chunk: Buffer) => {
      for (const byte of chunk) {
        if (diagnostic) break
        if (byte === 10) {
          const match = line === undefined ? null : brokerDiagnostic.exec(line)
          if (match && Number(match[2]) <= 0xffffffff)
            diagnostic = { phase: match[1]!, code: Number(match[2]) }
          line = ''
        } else if (line !== undefined) {
          line = byte < 128 && line.length < 80 ? line + String.fromCharCode(byte) : undefined
        }
      }
    })
    child.on('error', fail)
    child.stdin.on('error', fail)
    child.stdout.on('error', fail)
    function nativeEnded(error: Error) {
      if (failure) return
      awaitingNativeClose = true
      failure = { cause: error }
      child.stdin.destroy()
    }
    child.stdout.on('end', () => {
      if (stage !== 'proved') nativeEnded(noProof)
    })
    child.stdout.on('data', (chunk: Buffer) => {
      if (failure) return
      try {
        for (const message of protocol.push(chunk)) {
          if (message.type === 'error') {
            nativeEnded(new Error(`owned Job broker reported ${message.code}`))
            return
          }
          if (
            stage === 'observing' &&
            message.type === 'phase' &&
            message.phase === 'commit-observed' &&
            message.rootPid === null &&
            message.state === 'clear'
          ) {
            committed?.()
            stage = 'closing'
            child.stdin.end(protocol.encode({ type: 'closeSources', ...binding }))
            continue
          }
          if (
            !('jobId' in message) ||
            message.jobId !== jobId ||
            message.commitGuardId !== commitGuardId
          )
            throw new Error('owned Job broker identity mismatch')
          if (stage === 'preparing' && message.type === 'brokerReady') {
            const frame = protocol.encode({ type: 'grant', action, ...binding })
            if (!grant()) throw new Error('owned Job release lost to stop')
            stage = 'granted'
            abortListener?.[Symbol.dispose]()
            if (action !== 'release') child.stdin.end(frame)
            else child.stdin.write(frame)
            clearTimeout(timer)
            timer = setTimeout(
              () => fail(new Error('owned Job broker cleanup timed out')),
              5000,
            ).unref()
          } else if (stage === 'granted' && action === 'release' && message.type === 'committed') {
            stage = 'observing'
            child.stdin.write(protocol.encode({ type: 'acknowledge' }))
          } else if (
            (stage === 'granted' && action === 'revoke' && message.type === 'drained') ||
            (stage === 'granted' &&
              action === 'recover' &&
              message.type === 'recovered' &&
              message.parentPid === ticket.parentPid &&
              message.parentBirth === ticket.parentBirth) ||
            (stage === 'closing' && message.type === 'released')
          ) {
            if (fixture) {
              if (message.type === 'recovered') receipt = message
              if (message.type === 'drained') receipt = { type: message.type }
            }
            stage = 'proved'
          } else throw new Error('unexpected owned Job broker record')
        }
      } catch (error) {
        fail(error)
      }
    })
    child.once('close', (code, signal) => {
      closed = true
      clearTimeout(timer)
      abortListener?.[Symbol.dispose]()
      child.stdin.destroy()
      void inputClosed.then(() => {
        try {
          Object.defineProperty(noProof, 'brokerExit', {
            value: Object.freeze({ code, signal }),
            enumerable: true,
          })
          fixture?.closed({ code, signal, eof: child.stdout.readableEnded, receipt })
          if (failure) throw failure.cause
          protocol.finish()
          if (stage !== 'proved' || code !== 0 || signal !== null || !child.stdout.readableEnded)
            throw new Error('owned Job broker exited without proof')
          resolve()
        } catch (error) {
          if (diagnostic) {
            const metadata = Object.freeze(diagnostic)
            brokerFailureDiagnostics.set(operation, metadata)
            Object.defineProperty(noProof, 'nativeFailure', { value: metadata, enumerable: true })
          }
          reject(failure ? failure.cause : error)
        }
      })
    })
    const abort = () => {
      if (stage === 'preparing') fail(admission!.reason)
    }
    const abortListener = admission && addAbortListener(admission, abort)
    if (admission?.aborted) {
      abort()
      return
    }
    const sendSpec = () => {
      if (failure) return
      child.stdin.write(
        JSON.stringify({
          ...ticket,
          ...(fixture ? { fixtureDirectory: fixture.directory } : {}),
          action,
          launchId,
          secret: ticket.secret.toString('base64'),
        }) + '\n',
      )
    }
    if (child.pid) sendSpec()
    else child.once('spawn', sendSpec)
  })
  return operation
}
