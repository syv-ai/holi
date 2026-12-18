import { randomBytes } from 'node:crypto'
import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { AgentProvider, VaultRef } from '../provider'
import {
  copyIn,
  CopyBackCancelled,
  leftOutMessage,
  takenDestination,
  takenMessage,
  type JobScope,
  type Jobs,
  type Made,
} from './jobs'
import { bounded } from './bounded'
import { scratchEntries, type ActivationOwnership } from './ownership'
import { ptyLaunchCleanup, withPtyOwnership } from './pty'
import type { FenceCopy, PtySessions } from './pty-sessions'
import type { Geometry, StartResult } from './sessions'
import type { PresentationLease } from './terminals'

export interface FencedSessionsDeps {
  vault: VaultRef
  scratchRoot: string
  own: Pick<PtySessions, 'start' | 'discard'>
  copyBack: Jobs['copyBack']
  log?: (msg: string) => void
  activationSignal?: AbortSignal
  ownership?: ActivationOwnership
}

export interface FencedSessions {
  start(
    args: Geometry & {
      provider: AgentProvider
      name: string
      prompt: string
      system?: string
      scope: JobScope
    },
    lease: PresentationLease,
  ): Promise<StartResult>
  closing(): Promise<void>
  leave(): Promise<void>
}

export function recoverFencedScratch(ownership: ActivationOwnership, root: string): void {
  ownership.recover('fenced', {
    root,
    consumerId: (entry) => /^([0-9a-f]{12})(?:\.agent)?$/.exec(entry)?.[1],
  })
}

export function createFencedSessions(deps: FencedSessionsDeps): FencedSessions {
  const log = deps.log ?? ((msg: string) => console.log(`[agent-fenced] ${msg}`))
  const copies = new Set<Promise<unknown>>()
  const finalizers = new Set<Promise<unknown>>()
  const active = new Set<string>()
  const failedStarts = new Map<string, unknown>()
  const cancellations = new Set<AbortController>()
  const drainErrors = new Set<unknown>()
  let retirement: Promise<void> | undefined
  const swept = (async () => {
    if (!deps.ownership && scratchEntries(deps.scratchRoot).length !== 0)
      throw new Error(`Retaining unlinked fenced scratch: ${deps.scratchRoot}`)
  })().catch((err: unknown) => {
    drainErrors.add(err)
    throw err
  })
  void swept.catch(() => {})

  let generation = 0
  let closing = deps.activationSignal?.aborted === true
  const starting = new Set<Promise<StartResult>>()
  deps.activationSignal?.addEventListener(
    'abort',
    () => {
      closing = true
      generation += 1
      for (const controller of cancellations) controller.abort()
    },
    { once: true },
  )

  async function begin(
    { provider, name, prompt, system, scope, cols, rows }: Parameters<FencedSessions['start']>[0],
    lease: PresentationLease,
  ): Promise<StartResult> {
    if (closing || !lease()) return { ok: false, message: 'The vault is closing.' }
    const blocked = {
      ok: false as const,
      message: 'Previous fenced launch cleanup is unconfirmed.',
      error: new Error('Previous fenced launch cleanup is unconfirmed.'),
      cleanupUnconfirmed: true as const,
    }
    if (failedStarts.size > 0) return blocked
    const began = generation
    const left = (): boolean => generation !== began || !lease()
    const gone = { ok: false as const, message: 'The vault was left before the session started.' }
    await swept
    if (left()) return gone
    const taken = await takenDestination(deps.vault.root, scope.write)
    if (left()) return gone
    if (taken !== null) return { ok: false, message: takenMessage(taken) }
    const id = randomBytes(6).toString('hex')
    const dir = join(deps.scratchRoot, id)
    const state = join(deps.scratchRoot, `${id}.agent`)
    const ownership = deps.ownership?.allocate('fenced', id)
    let firstFailure: { error: unknown } | undefined
    const recordFailure = (error: unknown): unknown => {
      if (firstFailure !== undefined) return firstFailure.error
      firstFailure = { error }
      drainErrors.add(error)
      try {
        ownership?.fail(error)
      } catch (recordError) {
        drainErrors.add(recordError)
      }
      return error
    }
    const controller = new AbortController()
    cancellations.add(controller)
    let sessionId: string | null = null
    const drop = async (signal?: AbortSignal): Promise<void> => {
      signal?.throwIfAborted()
      await rm(dir, { recursive: true, force: true })
      signal?.throwIfAborted()
      await rm(state, { recursive: true, force: true })
      signal?.throwIfAborted()
      cancellations.delete(controller)
      if (sessionId !== null) active.delete(sessionId)
    }
    const discard = async (unlaunched: boolean): Promise<void> => {
      try {
        if (unlaunched) ownership?.nonLaunch()
        await drop()
        ownership?.retire()
      } catch (error) {
        recordFailure(error)
        throw error
      }
    }
    try {
      await mkdir(dir, { recursive: true })
      if (left()) {
        await discard(true)
        return gone
      }
      await mkdir(state, { recursive: true, mode: 0o700 })
      if (left()) {
        await discard(true)
        return gone
      }
    } catch (err) {
      recordFailure(err)
      throw err
    }
    const made: Made = new Map()
    let unread: string | null
    try {
      unread = await copyIn(deps.vault.root, dir, scope.read, made)
    } catch (err) {
      recordFailure(err)
      try {
        await drop()
      } catch (cleanupError) {
        drainErrors.add(cleanupError)
      }
      throw err
    }
    if (unread !== null) {
      await discard(true)
      return { ok: false, message: unread }
    }

    let chain: Promise<unknown> = Promise.resolve()
    const copy = (deadline?: AbortSignal): Promise<FenceCopy> => {
      const next = chain.then(async (): Promise<FenceCopy> => {
        try {
          deadline?.throwIfAborted()
          const { written, skipped } = await deps.copyBack(
            dir,
            scope.write,
            made,
            controller.signal,
            deadline,
          )
          deadline?.throwIfAborted()
          log(`${name}: ${written} file(s) copied back, ${skipped.length} left out`)
          const leftOut = leftOutMessage(skipped)
          return leftOut === undefined ? {} : { leftOut }
        } catch (err) {
          deadline?.throwIfAborted()
          if (err instanceof CopyBackCancelled) return {}
          log(`${name}: ${String(err)}`)
          throw recordFailure(err)
        }
      })
      chain = next
      return next
    }

    function turnEnded(): Promise<FenceCopy> {
      const next = copy()
      copies.add(next)
      void next.then(
        () => copies.delete(next),
        () => copies.delete(next),
      )
      return next
    }

    if (left()) {
      await discard(true)
      return gone
    }
    if (failedStarts.size > 0) {
      await discard(true)
      return blocked
    }
    let launchCleanup: Promise<void> | undefined
    let startFailure: { error: unknown } | undefined
    let started: StartResult
    try {
      const launch = () =>
        deps.own.start(
          provider.id,
          {
            name,
            prompt: system === undefined ? prompt : `${system}\n\n${prompt}`,
            ...(cols === undefined ? {} : { cols }),
            ...(rows === undefined ? {} : { rows }),
            onStartupCleanup: (work) => {
              launchCleanup = work
              failedStarts.set(id, work)
            },
            fence: {
              dir,
              state,
              canLaunch: () => !left() && failedStarts.size === 0,
              turnEnded,
              retire: async (signal) => {
                try {
                  signal?.throwIfAborted()
                  ownership?.settleCaller()
                  await drop(signal)
                } catch (error) {
                  throw recordFailure(signal?.aborted ? signal.reason : error)
                }
              },
              exited: (signal) => {
                const work = (async () => {
                  try {
                    const result = await copy(signal)
                    signal?.throwIfAborted()
                    await provider.release?.(state, signal)
                    signal?.throwIfAborted()
                    return result
                  } catch (error) {
                    throw recordFailure(signal?.aborted ? signal.reason : error)
                  }
                })()
                let abort: (() => void) | undefined
                const cancelled = new Promise<never>((_, reject) => {
                  abort = () => reject(recordFailure(signal?.reason))
                  if (signal?.aborted) abort()
                  else signal?.addEventListener('abort', abort, { once: true })
                })
                const finalizer = Promise.race([work, cancelled]).finally(() => {
                  if (abort !== undefined) signal?.removeEventListener('abort', abort)
                })
                finalizers.add(finalizer)
                void finalizer.then(
                  () => finalizers.delete(finalizer),
                  () => finalizers.delete(finalizer),
                )
                return finalizer
              },
            },
          },
          lease,
        )
      started = await (ownership
        ? withPtyOwnership({ cwd: dir, fence: ownership, allocate: () => ownership }, launch)
        : launch())
    } catch (error) {
      startFailure = { error }
      started = { ok: false, message: String(error) }
      if (launchCleanup === undefined) {
        const cleanup = ptyLaunchCleanup(error)
        if (cleanup !== undefined)
          launchCleanup = cleanup.then(
            () => {},
            (failure: unknown) => {
              throw new AggregateError([error, failure], 'Fenced launch and cleanup failed.', {
                cause: error,
              })
            },
          )
      }
    }
    if (!started.ok) {
      if (launchCleanup !== undefined) {
        failedStarts.set(id, launchCleanup)
        try {
          await launchCleanup
        } catch (error) {
          failedStarts.set(id, error)
          recordFailure(error)
          throw error
        }
      } else if (startFailure !== undefined || started.cleanupUnconfirmed) {
        const error = startFailure ? startFailure.error : new Error(started.message)
        failedStarts.set(id, error)
        recordFailure(error)
        throw error
      }
      await discard(launchCleanup === undefined)
      failedStarts.delete(id)
      if (startFailure !== undefined) throw startFailure.error
    } else {
      sessionId = started.sessionId
      if (cancellations.has(controller)) active.add(sessionId)
      if (left()) {
        await deps.own.discard(sessionId, lease)
        return gone
      }
    }
    return started
  }

  return {
    async start(args, lease) {
      if (closing || !lease()) return { ok: false, message: 'The vault is closing.' }
      const begun = begin(args, lease)
      starting.add(begun)
      try {
        return await begun
      } finally {
        starting.delete(begun)
      }
    },

    async closing() {
      closing = true
      generation += 1
      for (const controller of cancellations) controller.abort()
      await bounded(Promise.allSettled([...starting]), 'Fenced session starts')
    },

    async leave() {
      closing = true
      generation += 1
      for (const controller of cancellations) controller.abort()
      await bounded(Promise.all([...starting]), 'Fenced session starts')
      const work = Promise.allSettled([...copies, ...finalizers])
      await bounded(work, 'Fenced session finalization')
      if (drainErrors.size > 0 || failedStarts.size > 0)
        throw new AggregateError(
          [...new Set([...drainErrors, ...failedStarts.values()])],
          'Fenced session cleanup did not complete.',
        )
      if (active.size > 0) throw new Error(`Fenced PTYs did not exit: ${[...active].join(', ')}`)
      await bounded(swept, 'Fenced startup sweep')
      if (retirement === undefined) {
        const work = rm(deps.scratchRoot, { recursive: true, force: true })
        retirement = work
        void work.catch(() => {
          if (retirement === work) retirement = undefined
        })
      }
      await bounded(retirement, 'Fenced scratch cleanup')
    },
  }
}
