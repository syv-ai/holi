import {
  inWriteScope,
  takenDestination,
  copyIn,
  leftOutMessage,
  takenMessage,
  type JobsDeps,
  type Jobs,
  type JobResult,
  type Made,
} from './jobs'
import { createHash, randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import { link, lstat, mkdir, mkdtemp, open, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { createInterface } from 'node:readline'
import { isSharedContentPath, vaultRelPath, vaultSandbox, type VaultRelPath } from '@holi/shared'
import { exactPath } from '@holi/shared/path-safety-node'
import {
  CapabilityError,
  joinOwnedProgram,
  spawnOwnedProgram,
  type ManagedOwnedChild,
  UnconfirmedOwnedProgramError,
} from '../../../../main/plugin-api'
import type { SessionSummary } from '../claude/listing'
import type { JobRun, JobsProvider } from '../provider'
import { bounded } from './bounded'
import { createJobReply } from './job-reply'
import { createWindowsJobRecovery } from './windows-job-recovery'

/** @public */

type SpawnJob = (
  bin: string,
  args: string[],
  opts: { cwd: string; env: Record<string, string> },
) => ManagedOwnedChild

const defaultSpawnJob: SpawnJob = (bin, args, { cwd, env }) =>
  spawnOwnedProgram(bin, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })

const hashOf = (data: Buffer): string => createHash('sha256').update(data).digest('hex')

interface VaultPlace {
  cwd: string
  writable: string[]
  readOnly: boolean
}

interface Job {
  id: string
  provider: JobsProvider
  name: string
  startedAt: number
  model?: string
  dir: string | null
  place: VaultPlace | null
  state: string
  made: Made
  child: ManagedOwnedChild | null
  busy: boolean
  retiring?: boolean
  copyController?: AbortController
  finalizing?: boolean
  reply?: string | null
  firstReply?: string | null
  firstOutcome?: 'completed' | 'failed'
  firstMessage?: string
  outcome?: 'completed' | 'failed'
  message?: string
  stopped?: string
  thread?: string
  queue: string[]
  tokens: number
  turnSettled: Promise<void>
  bracketBegin?: Promise<unknown>
  abandonNativeWait?: (failure: unknown) => void
  windowsStopOperation?: Promise<void>
  marker?: string
  pidWrite?: Promise<void>
  finalizationError?: Error
  dropTimer?: ReturnType<typeof setTimeout>
  retirement?: Promise<void>
}

/** @public */
const MAX_COPY_FILES = 200
const MAX_COPY_BYTES = 20 * 1024 * 1024

const newFolders = (write: readonly string[]): string[] =>
  write.filter((p) => p.endsWith('/**')).map((p) => p.slice(0, -3))

async function entriesUnder(dir: string, prefix: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  const out: string[] = []
  for (const entry of entries) {
    const rel = `${prefix}/${entry.name}`
    if (entry.isDirectory()) out.push(...(await entriesUnder(join(dir, entry.name), rel)))
    else out.push(rel)
  }
  return out
}

/** @public */
const collision = (rel: string): string =>
  `Holi did not copy back ${rel}: something else put it in the vault while the agent worked, and Holi never writes over it.`

class CopyBackCancelled extends Error {
  constructor() {
    super('Copy-back was cancelled.')
  }
}

class CopyBackFinalizationError extends Error {}

async function createExclusive(
  abs: string,
  data: Buffer,
  stopped: () => boolean,
): Promise<boolean> {
  await mkdir(dirname(abs), { recursive: true })
  const tmp = join(dirname(abs), `.holi-tmp-${randomBytes(6).toString('hex')}`)
  try {
    await writeFile(tmp, data)
    if (stopped()) throw new CopyBackCancelled()
    await link(tmp, abs)
    return true
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') return false
    throw err
  } finally {
    try {
      await rm(tmp, { force: true })
    } catch (err) {
      throw new CopyBackFinalizationError(`Could not clean up copy-back: ${String(err)}`)
    }
  }
}

const MANIFEST = 'app.yaml'
const isManifest = (rel: string): boolean => rel === MANIFEST || rel.endsWith(`/${MANIFEST}`)

async function filesUnder(dir: string, prefix = ''): Promise<string[]> {
  const entries = await readdir(join(dir, prefix), { withFileTypes: true }).catch(() => [])
  const out: string[] = []
  for (const entry of entries) {
    const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`
    if (entry.isDirectory()) out.push(...(await filesUnder(dir, rel)))
    else if (entry.isFile()) out.push(rel)
  }
  return out
}

async function readRegular(path: string): Promise<Buffer | null> {
  const stat = await lstat(path).catch(() => null)
  if (stat === null || !stat.isFile()) return null
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => null)
  if (handle === null) return null
  try {
    return (await handle.stat()).isFile() ? await handle.readFile() : null
  } finally {
    await handle.close()
  }
}

function lastLine(text: string): string {
  const lines = text.trim().split('\n')
  return lines[lines.length - 1]?.trim().slice(0, 300) ?? ''
}

const MAX_QUEUE = 20

export function createWindowsJobs(deps: JobsDeps): Jobs {
  const log = deps.log ?? ((msg: string) => console.log(`[agent-jobs] ${msg}`))
  const spawnJob = deps.spawn ?? defaultSpawnJob
  const platform = 'win32' as NodeJS.Platform
  const windowsRecovery = platform === 'win32' ? createWindowsJobRecovery(deps.scratchRoot) : null
  const killGraceMs = deps.killGraceMs ?? 2_000
  const keepMs = deps.keepMs ?? 10 * 60_000
  const maxMs = deps.maxMs ?? 30 * 60_000
  const jobs = new Map<string, Job>()
  const managedTurns = new Map<
    string,
    NonNullable<ReturnType<NonNullable<JobsDeps['beginManagedTurn']>>>
  >()
  const bracket = async (id: string, edge: 'begin' | 'end' | 'forget') => {
    if (!deps.beginManagedTurn) return deps.bracket?.(id, edge)
    if (edge === 'begin') managedTurns.set(id, deps.beginManagedTurn(id))
    else {
      const turn = managedTurns.get(id)
      if (edge === 'end') await turn?.end()
      else turn?.forget()
      managedTurns.delete(id)
    }
  }
  let lastPushed = ''

  const summaries = (): SessionSummary[] =>
    [...jobs.values()].map((j) => ({
      id: j.id,
      provider: j.provider.id,
      name: j.name,
      state: j.busy ? 'working' : 'idle',
      startedAt: j.startedAt,
      ...(j.model === undefined ? {} : { model: j.model }),
      ...(j.tokens > 0 ? { usage: { total: j.tokens } } : {}),
      ...(j.busy || j.outcome === undefined ? {} : { outcome: j.outcome }),
      ...(j.busy || j.message === undefined
        ? {}
        : j.outcome === 'failed'
          ? { error: j.message }
          : { message: j.message }),
    }))

  function push(): void {
    const next = summaries()
    const encoded = JSON.stringify(next)
    if (encoded === lastPushed) return
    lastPushed = encoded
    deps.onChange(next)
  }

  async function kill(job: Job, why: string): Promise<void> {
    if (!job.busy) {
      if (job.finalizationError !== undefined) throw job.finalizationError
      return
    }
    if (job.windowsStopOperation !== undefined) return job.windowsStopOperation
    job.stopped ??= why
    job.queue = []
    const settlement = job.turnSettled
    const operation = Promise.resolve().then(async () => {
      signal(job, 'SIGTERM')
      const escalation =
        platform === 'win32' ? undefined : setTimeout(() => signal(job, 'SIGKILL'), killGraceMs)
      try {
        await bounded(settlement, `Finalization of job ${job.id}`, killGraceMs + 5_000)
      } finally {
        clearTimeout(escalation)
      }
    })
    if (platform === 'win32') job.windowsStopOperation = operation
    job.copyController?.abort()
    return operation
  }

  function signal(job: Job, sig: 'SIGTERM' | 'SIGKILL'): void {
    const child = job.child
    if (child === null) return
    try {
      child.kill(sig)
    } catch {}
  }

  async function replaceKnown(
    abs: string,
    rel: VaultRelPath,
    data: Buffer,
    before: string,
    stopped: () => boolean,
  ) {
    const hold = await mkdtemp(join(dirname(abs), '.holi-copy-'))
    const previous = join(hold, 'previous')
    let moved = false
    let keep = false
    try {
      await rename(abs, previous)
      moved = true
      const old = await readRegular(previous)
      if (old === null || hashOf(old) !== before) throw new Error(collision(rel))
      await deps.beforePublish?.(rel)
      const after = await readRegular(previous)
      if (after === null || hashOf(after) !== before) throw new Error(collision(rel))
      if (stopped()) throw new CopyBackCancelled()
      if (!(await createExclusive(abs, data, stopped))) throw new Error(collision(rel))
    } catch (err) {
      if (moved) {
        try {
          await link(previous, abs)
        } catch (restore) {
          if ((restore as NodeJS.ErrnoException).code !== 'EEXIST') {
            keep = true
            throw new CopyBackFinalizationError(
              `${String(err)} Restoration failed: ${String(restore)}. The previous file is preserved at ${relative(deps.vault.root, previous)}.`,
            )
          }
          keep = true
          try {
            const old = await readRegular(previous)
            keep = old === null || hashOf(old) !== before
          } catch (inspect) {
            throw new CopyBackFinalizationError(
              `${String(err)} Could not verify restoration: ${String(inspect)}. The previous file is preserved at ${relative(deps.vault.root, previous)}.`,
            )
          }
        }
      }
      if (keep) {
        throw new CopyBackFinalizationError(
          `${String(err)} The previous file is preserved at ${relative(deps.vault.root, previous)}.`,
        )
      }
      throw err
    } finally {
      if (!keep) {
        try {
          await rm(hold, { recursive: true, force: true })
        } catch (err) {
          throw new CopyBackFinalizationError(`Could not clean up copy-back: ${String(err)}`)
        }
      }
    }
  }

  async function copyBack(
    job: Pick<Job, 'stopped'> & { signal?: AbortSignal },
    dir: string,
    write: readonly string[],
    made: Made,
  ): Promise<{ written: number; skipped: string[] }> {
    const stopped = (): boolean => job.stopped !== undefined || job.signal?.aborted === true
    const skipped: string[] = []
    const allowed: { path: string; rel: VaultRelPath }[] = []
    let bytes = 0
    for (const path of (await filesUnder(dir)).filter((p) => inWriteScope(p, write))) {
      let rel: VaultRelPath
      try {
        rel = vaultRelPath(path)
      } catch {
        skipped.push(path)
        continue
      }
      if (!isSharedContentPath(rel)) {
        skipped.push(rel)
        continue
      }
      const stat = await lstat(join(dir, path)).catch(() => null)
      if (stat === null || !stat.isFile()) {
        skipped.push(rel)
        continue
      }
      bytes += stat.size
      allowed.push({ path, rel })
    }
    if (allowed.length > MAX_COPY_FILES || bytes > MAX_COPY_BYTES) {
      throw new Error(
        `The job wrote more than Holi copies back (${MAX_COPY_FILES} files, ${MAX_COPY_BYTES / 1024 / 1024} MB), so nothing was written.`,
      )
    }
    for (const folder of newFolders(write)) {
      if (!allowed.some(({ rel }) => rel.startsWith(`${folder}/`))) continue
      const theirs = (await entriesUnder(join(deps.vault.root, folder), folder)).filter(
        (rel) => !made.has(rel),
      )
      if (theirs.length > 0) {
        throw new Error(collision(folder))
      }
    }
    const pending: { path: string; rel: VaultRelPath; data: Buffer; hash: string }[] = []
    for (const { path, rel } of allowed) {
      const data = await readRegular(join(dir, path))
      if (data === null) {
        skipped.push(rel)
        continue
      }
      const hash = hashOf(data)
      const before = made.get(rel)
      if (before === hash) continue
      if (before !== undefined) {
        const now = await readRegular(join(deps.vault.root, rel))
        if (now === null || hashOf(now) !== before) {
          throw new Error(
            `Holi did not copy back what the agent wrote: ${rel} changed in the vault since the agent wrote it, and Holi never writes over it.`,
          )
        }
      }
      pending.push({ path, rel, data, hash })
    }
    const ordered = [
      ...pending.filter(({ rel }) => !isManifest(rel)),
      ...pending.filter(({ rel }) => isManifest(rel)),
    ]
    let written = 0
    for (const { rel, data, hash } of ordered) {
      if (stopped()) break
      const abs = await exactPath(deps.vault.root, rel)
      if (abs === null) throw new Error(`Holi could not write ${rel}.`)
      if (stopped()) break
      const before = made.get(rel)
      if (before === undefined) {
        if (stopped()) break
        if (!(await createExclusive(abs, data, stopped))) throw new Error(collision(rel))
      } else {
        const now = await readRegular(abs)
        if (now === null || hashOf(now) !== before) {
          throw new Error(
            `Holi did not copy back what the agent wrote: ${rel} changed in the vault since the agent wrote it, and Holi never writes over it.`,
          )
        }
        await deps.beforeReplace?.(rel)
        if (stopped()) break
        await replaceKnown(abs, rel, data, before, stopped)
      }
      made.set(rel, hash)
      written += 1
      await deps.afterWrite?.(rel)
    }
    return { written, skipped }
  }

  const pidFile = (id: string): string => join(deps.scratchRoot, `${id}.pid`)

  async function retire(job: Job): Promise<void> {
    job.retiring = true
    job.queue = []
    clearTimeout(job.dropTimer)
    if (job.finalizationError !== undefined) throw job.finalizationError
    if (job.retirement === undefined) {
      const retirement = (async () => {
        await job.turnSettled
        if (job.finalizationError !== undefined) throw job.finalizationError
        await job.pidWrite
        await rm(job.state, { recursive: true, force: true })
        if (jobs.get(job.id) === job) jobs.delete(job.id)
        push()
      })()
      job.retirement = retirement
      void retirement.catch(() => {
        if (job.retirement === retirement) job.retirement = undefined
      })
    }
    await job.retirement
  }

  function drop(job: Job): Promise<void> {
    return bounded(retire(job), `Cleanup of job ${job.id}`)
  }

  async function finish(
    job: Job,
    outcome: 'completed' | 'failed',
    message?: string,
  ): Promise<void> {
    job.outcome = outcome
    if (message === undefined) delete job.message
    else job.message = message
    job.child = null
    const cleanups = [
      ...(platform === 'win32'
        ? []
        : [
            (async () => {
              await job.pidWrite
              await rm(pidFile(job.id), { force: true })
            })(),
          ]),
      ...(job.dir === null || job.finalizationError !== undefined
        ? []
        : [
            rm(job.dir, { recursive: true, force: true }),
            rm(job.state, { recursive: true, force: true }),
          ]),
    ]
    const results = await Promise.allSettled(cleanups)
    const errors = results.flatMap((result) =>
      result.status === 'rejected' ? [result.reason] : [],
    )
    if (errors.length > 0) {
      job.finalizationError = new AggregateError(
        [job.finalizationError, ...errors].filter(Boolean),
        `Could not clean up job ${job.id}.`,
      )
      job.outcome = 'failed'
      job.message = job.finalizationError.message
    }
    clearTimeout(job.dropTimer)
    push()
  }

  function runTurn(
    job: Job,
    run: JobRun,
    write: readonly string[],
  ): Promise<{ ok: true } | { ok: false; message: string }> {
    const { id, provider } = job
    job.busy = true
    job.reply = null
    delete job.windowsStopOperation
    clearTimeout(job.dropTimer)
    let admit!: (result: { ok: true } | { ok: false; message: string }) => void
    const admission = new Promise<{ ok: true } | { ok: false; message: string }>((resolve) => {
      admit = resolve
    })
    const revoked = () =>
      closing ||
      deps.activationSignal?.aborted === true ||
      job.retiring ||
      job.stopped !== undefined
    const gone = 'The vault was left before the job started.'
    const refused = async (message: string) => {
      job.finalizing = true
      if (platform === 'win32' || run.resume !== undefined) {
        try {
          await provider.release?.(job.state)
        } catch (err) {
          job.finalizationError = new Error(`Could not release agent state: ${String(err)}`)
        }
      }
      await finish(job, 'failed', message)
      if (run.resume === undefined && job.finalizationError === undefined && job.dir === null)
        await rm(job.state, { recursive: true, force: true })
      await windowsRecovery?.removeMarker(job)
      job.queue = []
      job.busy = false
      job.finalizing = false
      if (run.resume === undefined && job.finalizationError === undefined) jobs.delete(id)
      else scheduleDrop(job)
      admit({ ok: false, message })
      if (job.finalizationError !== undefined) throw job.finalizationError
      push()
    }
    const turn = async () => {
      if (revoked()) return refused(job.stopped ?? gone)
      let command: ReturnType<JobsProvider['capabilities']['jobs']['command']>
      try {
        command = provider.capabilities.jobs.command(run)
      } catch (err) {
        return refused((err as Error).message)
      }
      if (command === null) return refused(provider.notInstalled)
      if (windowsRecovery !== null) {
        push()
        if (revoked()) return refused(job.stopped ?? gone)
        try {
          await windowsRecovery.publishMarker(job)
        } catch (err) {
          return refused(`Could not publish Windows job recovery marker: ${String(err)}`)
        }
      }
      if (revoked()) return refused(job.stopped ?? gone)
      let child: ManagedOwnedChild
      try {
        child = spawnJob(command.bin, command.args, { cwd: run.cwd, env: command.env })
      } catch (err) {
        if (platform === 'win32') {
          throw err instanceof UnconfirmedOwnedProgramError
            ? err
            : new UnconfirmedOwnedProgramError(err)
        }
        return refused(`${provider.label} did not start: ${(err as Error).message}`)
      }
      const joined = joinOwnedProgram(child, platform)
      job.child = child
      if (platform !== 'win32' && child.pid !== undefined) {
        const line = `${child.pid}\n${run.cwd}\n`
        job.pidWrite = mkdir(deps.scratchRoot, { recursive: true }).then(() =>
          writeFile(pidFile(id), line),
        )
        void job.pidWrite.catch(() => {})
      }
      const bracketBegin =
        job.place === null
          ? undefined
          : Promise.resolve()
              .then(() => bracket(id, 'begin'))
              .catch((err) => {
                job.finalizationError ??= new Error(`Could not begin job turn: ${String(err)}`)
              })
      if (bracketBegin !== undefined) job.bracketBegin = bracketBegin

      const reply = createJobReply()
      let completed = false
      let failure: string | null = null
      let error: string | null = null
      let stderr = ''
      const lines = child.stdout === null ? undefined : createInterface({ input: child.stdout })
      lines?.on('error', () => {})
      lines?.on('line', (line) => {
        const event = provider.capabilities.jobs.event(line)
        if (event === null) return
        reply.accept(event)
        if (event.kind === 'thread') {
          job.thread ??= event.id
          log(`${id}: thread ${event.id}`)
        } else if (event.kind === 'turn-completed') {
          completed = true
          if (event.tokens !== undefined) {
            job.tokens = event.tokens
            push()
          }
        } else if (event.kind === 'turn-failed') failure = event.message
        else if (event.kind === 'error') error = event.message
      })
      const collectStderr = (chunk: Buffer) => {
        stderr = (stderr + chunk.toString('utf8')).slice(-4_000)
      }
      child.stderr?.on('data', collectStderr)
      const tooLong = setTimeout(() => {
        void kill(job, 'The job ran too long and was stopped.').catch((err: unknown) => {
          log(`${id}: could not stop: ${String(err)}`)
        })
      }, maxMs)
      tooLong.unref?.()
      admit({ ok: true })
      let result
      try {
        push()
        if (platform === 'win32') {
          const abandoned = new Promise<never>((_, reject) => {
            job.abandonNativeWait = reject
          })
          result = await Promise.race([joined, abandoned])
        } else result = await joined
      } finally {
        delete job.abandonNativeWait
        clearTimeout(tooLong)
        lines?.close()
        lines?.removeAllListeners('line')
        child.stderr?.off('data', collectStderr)
      }
      const { code, signal: sig, error: commandError, ownership } = result
      job.child = null
      await bracketBegin
      let releaseFailure: string | undefined
      try {
        await provider.release?.(job.state)
      } catch (err) {
        releaseFailure = `Could not release agent state: ${String(err)}`
        job.finalizationError = new Error(releaseFailure)
      }
      if (releaseFailure === undefined && job.finalizationError !== undefined) {
        releaseFailure = job.finalizationError.message
      }
      let outcome: 'completed' | 'failed'
      let why: string | undefined
      if (job.stopped !== undefined) {
        outcome = 'failed'
        why = job.stopped
      } else if (releaseFailure !== undefined) {
        outcome = 'failed'
        why = releaseFailure
      } else if (
        completed &&
        failure === null &&
        error === null &&
        commandError === null &&
        code === 0 &&
        ownership !== 'not-started'
      ) {
        outcome = 'completed'
        if (job.dir !== null) {
          try {
            job.copyController = new AbortController()
            const { written, skipped } = await copyBack(
              { ...job, signal: job.copyController.signal },
              job.dir,
              write,
              job.made,
            )
            log(`${id}: done, ${written} file(s) written, ${skipped.length} left out`)
            why = leftOutMessage(skipped) ?? why
          } catch (err) {
            outcome = 'failed'
            why = (err as Error).message
            if (err instanceof CopyBackFinalizationError) {
              job.finalizationError = err instanceof Error ? err : new Error(String(err))
            }
          }
          if (job.stopped !== undefined && job.finalizationError === undefined) {
            outcome = 'failed'
            why = job.stopped
          }
        } else log(`${id}: turn done`)
      } else {
        outcome = 'failed'
        why =
          (platform === 'win32' && commandError !== null
            ? ownership === 'not-started'
              ? `${provider.label} did not start: ${commandError.message}`
              : commandError.message
            : null) ??
          failure ??
          error ??
          (commandError === null
            ? null
            : `${provider.label} did not start: ${commandError.message}`) ??
          (ownership === 'not-started' ? `${provider.label} did not start.` : null) ??
          (sig !== null
            ? `${provider.label} was stopped (${sig}).`
            : `${provider.label} exited with code ${code ?? '?'}${lastLine(stderr) === '' ? '.' : `: ${lastLine(stderr)}`}`)
        log(`${id}: failed: ${why}`)
      }
      job.finalizing = true
      if (job.place !== null) {
        try {
          await bracket(id, 'end')
        } catch (err) {
          job.finalizationError = new Error(`Could not finalize job turn: ${String(err)}`)
        }
      }
      if (job.finalizationError !== undefined) throw job.finalizationError
      await finish(job, outcome, why)
      await windowsRecovery?.removeMarker(job)
      if (job.finalizationError !== undefined) throw job.finalizationError
      if (job.stopped !== undefined) {
        job.outcome = 'failed'
        job.message = job.stopped
      }
      if (ownership === 'not-started') job.queue = []
      job.finalizing = false
      job.busy = false
      if (job.outcome === 'completed') job.reply = reply.output()
      scheduleDrop(job)
      followUp(job)
      if (!job.busy) {
        if (job.firstReply === undefined) {
          job.firstReply = job.outcome === 'completed' ? (job.reply ?? null) : null
          job.firstOutcome = job.outcome ?? 'failed'
          if (job.outcome === 'failed' && job.message !== undefined) job.firstMessage = job.message
        }
        push()
      }
    }
    job.turnSettled = Promise.resolve()
      .then(turn)
      .catch((err: unknown) => {
        const failure = err instanceof Error ? err : new Error(String(err))
        job.finalizationError = failure
        job.outcome = 'failed'
        job.message = failure.message
        job.busy = false
        job.finalizing = false
        job.queue = []
        if (job.firstReply === undefined) {
          job.firstReply = null
          job.firstOutcome = 'failed'
          job.firstMessage = failure.message
        }
        admit({ ok: false, message: failure.message })
        push()
        throw failure
      })
    void job.turnSettled.catch(() => {})
    return admission
  }

  function scheduleDrop(job: Job): void {
    if (closing || job.finalizationError !== undefined || job.retiring) return
    clearTimeout(job.dropTimer)
    job.dropTimer = setTimeout(() => {
      if (jobs.get(job.id) === job) {
        void drop(job).catch((err: unknown) => log(`${job.id}: could not clean up: ${String(err)}`))
      }
    }, keepMs)
    job.dropTimer.unref?.()
  }

  function followUp(job: Job): void {
    const place = job.place
    if (
      closing ||
      job.busy ||
      job.retiring ||
      job.stopped !== undefined ||
      job.finalizationError !== undefined ||
      place === null ||
      job.thread === undefined ||
      job.queue.length === 0
    )
      return
    const text = job.queue.join('\n\n')
    job.queue = []
    void runTurn(
      job,
      {
        cwd: place.cwd,
        root: deps.vault.root,
        prompt: text,
        writable: place.writable,
        readOnly: place.readOnly,
        resume: job.thread,
        state: job.state,
        ...(job.model === undefined ? {} : { model: job.model }),
      },
      [],
    )
  }

  async function placeIn(write: readonly string[]): Promise<VaultPlace | string> {
    const abs: string[] = []
    for (const rel of write) {
      const path = await exactPath(deps.vault.root, rel)
      if (path === null) return `Holi could not make ${rel} writable.`
      await mkdir(path, { recursive: true })
      abs.push(path)
    }
    const [first, ...rest] = abs
    return first === undefined
      ? { cwd: deps.vault.root, writable: [], readOnly: true }
      : { cwd: first, writable: rest, readOnly: false }
  }

  const sweeping = windowsRecovery!.verifyScratch()
  const swept = bounded(sweeping, 'Agent job state sweep')
  void swept.catch(() => {})

  let closing = deps.activationSignal?.aborted === true
  let cancelAdmission!: () => void
  const revokedAdmission = new Promise<void>((resolve) => {
    cancelAdmission = resolve
  })
  const ready = Promise.race([swept, revokedAdmission])
  void ready.catch(() => {})
  function closeAdmission(): void {
    closing = true
    cancelAdmission()
  }
  const starting = new Set<Promise<JobResult>>()
  deps.activationSignal?.addEventListener(
    'abort',
    () => {
      closeAdmission()
      for (const job of jobs.values()) {
        job.queue = []
        clearTimeout(job.dropTimer)
        void kill(job, 'Stopped.').catch((err: unknown) => {
          log(`${job.id}: could not stop: ${String(err)}`)
        })
      }
    },
    { once: true },
  )

  async function begin(spec: Parameters<Jobs['start']>[0], onTurn: () => void): Promise<JobResult> {
    const { provider, name, prompt, system, model, noTools } = spec
    const id = `j${randomBytes(6).toString('hex')}`
    const job: Job = {
      id,
      provider,
      name,
      startedAt: Date.now(),
      ...(model === undefined ? {} : { model }),
      dir: null,
      place: null,
      state: join(deps.scratchRoot, `${id}.agent`),
      made: new Map(),
      child: null,
      busy: false,
      queue: [],
      tokens: 0,
      turnSettled: Promise.resolve(),
    }

    const gone = { ok: false, message: 'The vault was left before the job started.' } as const
    const base = {
      root: deps.vault.root,
      state: job.state,
      ...(model === undefined ? {} : { model }),
    }
    let run: JobRun
    let write: readonly string[]
    let transferred = false
    try {
      await mkdir(job.state, { recursive: true, mode: 0o700 })
      if (closing) return gone
      if ('allow' in spec) {
        const sandbox = vaultSandbox(spec.allow)
        if (!sandbox.ok) return sandbox
        const place = await placeIn(sandbox.write)
        if (typeof place === 'string') return { ok: false, message: place }
        job.place = place
        const where = `The vault is ${deps.vault.root}. Every vault path named here is relative to it.`
        run = {
          ...base,
          cwd: place.cwd,
          prompt: [system, where, prompt].filter((p) => p !== undefined).join('\n\n'),
          writable: place.writable,
          readOnly: place.readOnly,
        }
        write = []
      } else {
        const { scope } = spec
        const taken = await takenDestination(deps.vault.root, scope.write)
        if (taken !== null) return { ok: false, message: takenMessage(taken) }
        if (closing) return gone
        const dir = (job.dir = join(deps.scratchRoot, id))
        await mkdir(dir, { recursive: true })
        if (closing) return gone
        const unread = await copyIn(deps.vault.root, dir, scope.read, job.made)
        if (unread !== null) return { ok: false, message: unread }
        run = {
          ...base,
          cwd: dir,
          noTools,
          readOnly: scope.write.length === 0,
          prompt: system === undefined ? prompt : `${system}\n\n${prompt}`,
        }
        write = scope.write
      }
      if (closing) return gone
      jobs.set(id, job)
      transferred = true
      onTurn()
      const started = await runTurn(job, run, write)
      return started.ok ? { ok: true, sessionId: id } : started
    } finally {
      if (!transferred) {
        await Promise.allSettled(
          [job.state, ...(job.dir === null ? [] : [job.dir])].map((path) =>
            rm(path, { recursive: true, force: true }),
          ),
        )
      }
    }
  }

  let leaving: Promise<void> | undefined
  let rootRetirement: Promise<void> | undefined
  let drained = false

  async function drain(): Promise<void> {
    const all = [...jobs.values()]
    const preparing = Promise.allSettled(starting)
    for (const job of all) {
      job.retiring = true
      job.queue = []
      clearTimeout(job.dropTimer)
    }
    const stopFailures = windowsRecovery?.stopFailures()
    const stopping = Promise.allSettled(
      all.map(async (job) => {
        try {
          await kill(job, 'Stopped.')
        } catch (failure) {
          stopFailures?.record(failure)
          job.abandonNativeWait?.(failure)
          throw failure
        }
      }),
    )
    const hostWork =
      platform === 'win32'
        ? Promise.allSettled(
            all.flatMap((job) => [job.turnSettled, job.bracketBegin, job.retirement]),
          )
        : undefined
    const [stops, [recovery, starts, host]] = await Promise.all([
      stopping,
      Promise.allSettled([
        bounded(sweeping, 'Agent job state sweep'),
        platform === 'win32' ? preparing : bounded(preparing, 'Agent job starts'),
        hostWork,
      ] as const),
    ])
    const failures = stops.flatMap((result) =>
      result.status === 'rejected' ? [result.reason] : [],
    )
    stopFailures?.throwFirst()
    if (failures.length > 0)
      throw new AggregateError(failures, 'One or more agent jobs did not drain.')
    if (recovery.status === 'rejected') throw recovery.reason
    for (const phase of [starts, host]) {
      if (phase.status === 'rejected') throw phase.reason
      const failure = phase.value?.find((result) => result.status === 'rejected')
      if (failure !== undefined) throw failure.reason
    }
    const retired = await Promise.allSettled(all.map(platform === 'win32' ? retire : drop))
    const failure = retired.find((result) => result.status === 'rejected')
    if (failure !== undefined) throw failure.reason
    if (rootRetirement === undefined) {
      const retirement =
        windowsRecovery === null
          ? rm(deps.scratchRoot, { recursive: true, force: true })
          : windowsRecovery.removeEmptyRoot()
      rootRetirement = retirement
      void retirement.catch(() => {
        if (rootRetirement === retirement) rootRetirement = undefined
      })
    }
    if (platform === 'win32') await rootRetirement
    else await bounded(rootRetirement, 'Agent job root cleanup')
    drained = true
    push()
  }

  return {
    sessions: summaries,
    has: (id) => jobs.has(id),
    reply(id, firstTurn = false) {
      const job = jobs.get(id)
      if (firstTurn) return job?.firstReply ?? null
      return job !== undefined &&
        !job.busy &&
        !job.retiring &&
        job.finalizationError === undefined &&
        job.outcome === 'completed'
        ? (job.reply ?? null)
        : null
    },

    firstResult(id) {
      const job = jobs.get(id)
      return job?.firstOutcome === undefined
        ? null
        : {
            outcome: job.firstOutcome,
            ...(job.firstMessage === undefined ? {} : { message: job.firstMessage }),
            reply: job.firstReply ?? null,
          }
    },

    async start(spec) {
      if (closing) return { ok: false, message: 'The vault is closing.' }
      try {
        await ready
      } catch (err) {
        return { ok: false, message: `Could not sweep agent job state: ${String(err)}` }
      }
      if (closing) return { ok: false, message: 'The vault was left before the job started.' }
      const begun = begin(spec, () => starting.delete(begun))
      starting.add(begun)
      try {
        return await begun
      } finally {
        starting.delete(begun)
      }
    },

    message(id, text) {
      const job = jobs.get(id)
      if (
        job === undefined ||
        job.retiring ||
        job.finalizing ||
        job.finalizationError !== undefined ||
        closing
      )
        throw new CapabilityError('UNAVAILABLE', 'That job has ended.')
      if (job.place === null) {
        throw new CapabilityError(
          'UNAVAILABLE',
          'A job in a scratch folder takes no follow-up: it ends with its one turn.',
        )
      }
      if (job.stopped !== undefined) {
        throw new CapabilityError(
          'UNAVAILABLE',
          job.busy ? 'That job is being stopped.' : 'That job has been stopped.',
          'Start a new job instead.',
        )
      }
      if (job.queue.length >= MAX_QUEUE) {
        throw new CapabilityError('UNAVAILABLE', 'That job has too many messages waiting.')
      }
      job.queue.push(text)
      if (job.busy) return
      if (job.thread === undefined) {
        job.queue = []
        throw new CapabilityError('UNAVAILABLE', 'That job never said which thread it was.')
      }
      void followUp(job)
    },

    async stop(id) {
      const job = jobs.get(id)
      if (job === undefined) return { ok: false, message: 'That job has ended.' }
      if (job.busy) await kill(job, 'Stopped.')
      else {
        if (job.finalizationError !== undefined) throw job.finalizationError
        if (platform !== 'win32' || !closing || job.retirement !== undefined) await drop(job)
        push()
      }
      return { ok: true }
    },

    async leave() {
      if (drained) return
      if (leaving === undefined) {
        closeAdmission()
        let resolve!: () => void
        let reject!: (reason: unknown) => void
        leaving = new Promise<void>((res, rej) => {
          resolve = res
          reject = rej
        }).finally(() => {
          leaving = undefined
        })
        void drain().then(resolve, reject)
      }
      await leaving
    },

    copyBack: (dir, write, made, signal) => copyBack({ signal }, dir, write, made),
  }
}
