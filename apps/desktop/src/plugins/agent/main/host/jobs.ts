import { createHash, randomBytes } from 'node:crypto'
import { constants, linkSync, renameSync } from 'node:fs'
import {
  link,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import {
  RUN_WRITE_TOOLS,
  isHiddenPath,
  isHoliRunRule,
  isSharedContentPath,
  vaultRelPath,
  type VaultRelPath,
} from '@holi/shared'
import { exactPath } from '@holi/shared/path-safety-node'
import { CapabilityError, readableOrNull } from '../../../../main/plugin-api'
import type { SessionSummary } from '../claude/listing'
import type { JobRun, JobsProvider, VaultRef } from '../provider'
import { createWindowsJobs } from './windows-jobs'
import { bounded } from './bounded'
import { jobScratch, type JobFiles, type JobTurnReceipt } from './job-receipts'
import { startJobTurn } from './job-turn'
import type { ActionResult } from './sessions'
import type { ManagedTurn } from './turn-coordinator'

export interface JobScope {
  read: readonly string[]
  write: readonly string[]
}

interface JobSpecBase {
  provider: JobsProvider
  name: string
  prompt: string
  system?: string
  model?: string
  noTools?: boolean
}

type JobSpec = JobSpecBase & ({ scope: JobScope } | { allow: readonly string[] })

export type JobResult = { ok: true; sessionId: string } | { ok: false; message: string }

export interface JobsDeps {
  platform?: NodeJS.Platform
  vault: VaultRef
  scratchRoot: string
  onChange(list: SessionSummary[]): void
  beginManagedTurn?(id: string): ManagedTurn
  bracket?(id: string, edge: 'begin' | 'end' | 'forget'): unknown | Promise<unknown>
  spawn?: NonNullable<Parameters<typeof startJobTurn>[0]['spawn']>
  ownership?: NonNullable<Parameters<typeof jobScratch>[0]['ownership']>
  killGraceMs?: number
  keepMs?: number
  maxMs?: number
  log?: (msg: string) => void
  activationSignal?: AbortSignal
  beforeReplace?: (rel: string) => Promise<void> | void
  beforePublish?: (rel: string) => Promise<void> | void
  afterWrite?: (rel: string) => Promise<void> | void
}

export interface Jobs {
  sessions(): SessionSummary[]
  has(id: string): boolean
  reply(id: string, firstTurn?: boolean): string | null
  firstResult?(
    id: string,
  ): { outcome: 'completed' | 'failed'; message?: string; reply: string | null } | null
  start(spec: JobSpec): Promise<JobResult>
  message(id: string, text: string): void
  stop(id: string): Promise<ActionResult>
  leave(): Promise<void>
  copyBack(
    dir: string,
    write: readonly string[],
    made: Made,
    signal?: AbortSignal,
    deadline?: AbortSignal,
  ): Promise<{ written: number; skipped: string[] }>
}

export type Made = Map<string, string>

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
  files: JobFiles
  turn?: ReturnType<typeof startJobTurn>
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
  exited: Promise<void>
  finalizationError?: Error
  secondaryPhysicalFailure?: { cause: unknown }
  dropTimer?: ReturnType<typeof setTimeout>
  retirement?: Promise<void>
}

/** @public */
export function inWriteScope(rel: string, write: readonly string[]): boolean {
  return write.some((pattern) =>
    pattern.endsWith('/**') ? rel.startsWith(pattern.slice(0, -2)) : rel === pattern,
  )
}

const WRITE_TOOLS = new Set(RUN_WRITE_TOOLS)
const READ_TOOLS = new Set(['Read', 'Glob', 'Grep', 'LS'])

const RULE = /^([A-Za-z]+)(?:\((.*)\))?$/

/** @public */
export function vaultSandbox(
  allow: readonly string[],
): { ok: true; write: string[] } | { ok: false; message: string } {
  const write: string[] = []
  for (const raw of allow) {
    const rule = raw.trim()
    const m = RULE.exec(rule)
    const tool = m?.[1] ?? ''
    const arg = m?.[2]?.trim()
    if (READ_TOOLS.has(tool)) continue
    if (isHoliRunRule(rule)) continue
    if (tool === 'Bash' && arg !== undefined && /^holi(\s|:|$)/.test(arg)) {
      return {
        ok: false,
        message: `\`${rule}\` is a Holi command, which Codex's sandbox has no network to reach, so this run did not start. Run it on Claude Code, or leave the rule out.`,
      }
    }
    if (!WRITE_TOOLS.has(tool)) {
      return {
        ok: false,
        message: `\`${rule}\` is not a folder Codex's sandbox can allow, so this run did not start. Its sandbox allows reads and writes to named folders only.`,
      }
    }
    const path = (arg ?? '').replace(/^\.\//, '')
    if (path.startsWith('~')) {
      return {
        ok: false,
        message: `\`${rule}\` names a folder outside the vault, so this run did not start. Name one in the vault, as \`Edit(tilbud/**)\`.`,
      }
    }
    const folder = path.endsWith('/**') ? path.slice(0, -3) : null
    const rel = folder === null || folder.includes('*') ? null : readableOrNull(folder)
    if (rel === null || rel.split('/').some((segment) => segment.startsWith('.'))) {
      return {
        ok: false,
        message: `\`${rule}\` does not name a folder Codex's sandbox can make writable, so this run did not start. Name one, as \`Edit(tilbud/**)\`.`,
      }
    }
    if (!write.includes(rel)) write.push(rel)
  }
  return { ok: true, write }
}

const MAX_COPY_FILES = 200
const MAX_COPY_BYTES = 20 * 1024 * 1024
const SHOWN_SKIPPED = 10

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
export async function takenDestination(
  root: string,
  write: readonly string[],
): Promise<string | null> {
  for (const folder of newFolders(write)) {
    const there = await lstat(join(root, folder)).then(
      () => true,
      () => false,
    )
    if (there) return folder
  }
  return null
}

export const jobMayRead = (rel: string): boolean => !isHiddenPath(rel)

export async function copyIn(
  root: string,
  dir: string,
  read: readonly string[],
  made: Made,
): Promise<string | null> {
  for (const path of read) {
    const abs = jobMayRead(path) ? await exactPath(root, path) : null
    const data =
      abs === null
        ? null
        : await readFile(abs).then(
            async (bytes) => {
              await mkdir(dirname(join(dir, path)), { recursive: true })
              await writeFile(join(dir, path), bytes)
              return bytes
            },
            () => null,
          )
    if (data === null) return `Holi could not read ${path}.`
    made.set(path, hashOf(data))
  }
  return null
}

export const leftOutMessage = (skipped: readonly string[]): string | undefined =>
  skipped.length === 0
    ? undefined
    : `Holi left out what it may not write: ${skipped.slice(0, SHOWN_SKIPPED).join(', ')}${skipped.length > SHOWN_SKIPPED ? ` and ${skipped.length - SHOWN_SKIPPED} more` : ''}.`

const collision = (rel: string): string =>
  `Holi did not copy back ${rel}: something else put it in the vault while the agent worked, and Holi never writes over it.`

export class CopyBackCancelled extends Error {
  constructor() {
    super('Copy-back was cancelled.')
  }
}

class CopyBackFinalizationError extends Error {}

async function withStagedCopy(
  abs: string,
  data: Buffer,
  check: () => void,
  publish: (tmp: string) => void | Promise<void>,
): Promise<void> {
  check()
  await mkdir(dirname(abs), { recursive: true })
  check()
  const tmp = join(dirname(abs), `.holi-tmp-${randomBytes(6).toString('hex')}`)
  try {
    await writeFile(tmp, data)
    check()
    await publish(tmp)
  } finally {
    try {
      await rm(tmp, { force: true })
    } catch (err) {
      throw new CopyBackFinalizationError(`Could not clean up copy-back: ${String(err)}`)
    }
  }
}

function publishCopy(tmp: string, abs: string, rel: string, check: () => void): void {
  check()
  try {
    linkSync(tmp, abs)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw new Error(collision(rel))
    throw err
  }
}

export const takenMessage = (folder: string): string =>
  `${folder} is already in the vault, and Holi never writes over it, so the run did not start.`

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

const MAX_QUEUE = 20

export function createJobs(deps: JobsDeps): Jobs {
  if ((deps.platform ?? process.platform) === 'win32') return createWindowsJobs(deps)
  const log = deps.log ?? ((msg: string) => console.log(`[agent-jobs] ${msg}`))
  const scratch = jobScratch(deps)
  const killGraceMs = deps.killGraceMs ?? 2_000
  const keepMs = deps.keepMs ?? 10 * 60_000
  const maxMs = deps.maxMs ?? 30 * 60_000
  const jobs = new Map<string, Job>()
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

  function rememberFailure(
    job: Job,
    receipt: Pick<JobTurnReceipt, 'fail'>,
    error: unknown,
    phase?: 'physical',
  ): Error {
    if (job.finalizationError === undefined) {
      job.finalizationError = error instanceof Error ? error : new Error(String(error))
      try {
        receipt.fail(error)
      } catch (recordError) {
        log(`${job.id}: could not persist ownership failure: ${String(recordError)}`)
      }
    } else if (error !== job.finalizationError) {
      if (phase === 'physical') job.secondaryPhysicalFailure ??= { cause: error }
      log(`${job.id}: additional finalization failure: ${String(error)}`)
    }
    return job.finalizationError
  }

  function requestStop(job: Job, why: string): void {
    job.stopped ??= why
    job.queue = []
    job.copyController?.abort()
    job.turn?.stop()
  }

  async function kill(job: Job, why: string): Promise<void> {
    if (!job.busy) {
      if (job.finalizationError !== undefined) throw job.finalizationError
      return
    }
    requestStop(job, why)
    await job.exited
  }

  async function replaceKnown(
    abs: string,
    rel: VaultRelPath,
    tmp: string,
    before: string,
    check: () => void,
  ) {
    const hold = await mkdtemp(join(dirname(abs), '.holi-copy-'))
    const previous = join(hold, 'previous')
    let moved = false
    let keep = false
    try {
      check()
      renameSync(abs, previous)
      moved = true
      const old = await readRegular(previous)
      if (old === null || hashOf(old) !== before) throw new Error(collision(rel))
      check()
      await deps.beforePublish?.(rel)
      check()
      const after = await readRegular(previous)
      if (after === null || hashOf(after) !== before) throw new Error(collision(rel))
      publishCopy(tmp, abs, rel, check)
    } catch (err) {
      if (moved) {
        try {
          await link(previous, abs)
        } catch (restore) {
          keep = true
          const failure =
            (restore as NodeJS.ErrnoException).code === 'EEXIST'
              ? ''
              : ` Restoration failed: ${String(restore)}.`
          throw new CopyBackFinalizationError(
            `${String(err)}${failure} The previous file is preserved at ${relative(deps.vault.root, previous)}.`,
            { cause: err },
          )
        }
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
    deadline?: AbortSignal,
  ): Promise<{ written: number; skipped: string[] }> {
    const stopped = (): boolean =>
      job.stopped !== undefined || job.signal?.aborted === true || deadline?.aborted === true
    const check = (): void => {
      deadline?.throwIfAborted()
      if (stopped()) throw new CopyBackCancelled()
    }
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
        await withStagedCopy(abs, data, check, (tmp) => publishCopy(tmp, abs, rel, check))
      } else {
        const now = await readRegular(abs)
        if (now === null || hashOf(now) !== before) {
          throw new Error(
            `Holi did not copy back what the agent wrote: ${rel} changed in the vault since the agent wrote it, and Holi never writes over it.`,
          )
        }
        deadline?.throwIfAborted()
        await deps.beforeReplace?.(rel)
        if (stopped()) break
        await withStagedCopy(abs, data, check, (tmp) => replaceKnown(abs, rel, tmp, before, check))
      }
      made.set(rel, hash)
      written += 1
      deadline?.throwIfAborted()
      await deps.afterWrite?.(rel)
    }
    return { written, skipped }
  }

  async function drop(job: Job): Promise<void> {
    job.retiring = true
    job.queue = []
    clearTimeout(job.dropTimer)
    if (job.finalizationError !== undefined) throw job.finalizationError
    if (job.retirement === undefined) {
      const label = `Cleanup of job ${job.id}`
      const timeoutMs = 5_000
      const deadline = performance.now() + timeoutMs
      const controller = new AbortController()
      const check = () => {
        controller.signal.throwIfAborted()
        if (performance.now() >= deadline)
          throw new Error(`${label} did not finish before teardown timed out.`)
      }
      const retirement = (async () => {
        await job.exited
        check()
        await rm(job.state, { recursive: true, force: true })
        check()
        await job.files.retire(check)
        check()
        if (jobs.get(job.id) === job) jobs.delete(job.id)
        push()
      })()
      job.retirement = bounded(retirement, label, timeoutMs).catch((error: unknown) => {
        controller.abort(error)
        const failure = rememberFailure(job, job.files, error)
        job.outcome = 'failed'
        job.message = failure.message
        push()
        throw failure
      })
    }
    await job.retirement
  }

  function runTurn(
    job: Job,
    run: JobRun,
    write: readonly string[],
  ): { ok: true } | { ok: false; message: string } {
    const { id, provider } = job
    const receipt = job.files.turn()
    job.busy = true
    job.reply = null
    delete job.stopped
    clearTimeout(job.dropTimer)
    let physicalFailed = false
    const fail = (error: unknown, phase?: 'physical') => {
      if (phase === 'physical') physicalFailed = true
      return rememberFailure(job, receipt, error, phase)
    }
    const tooLong = setTimeout(() => {
      void kill(job, 'The job ran too long and was stopped.').catch((error: unknown) =>
        log(`${id}: could not stop: ${String(error)}`),
      )
    }, maxMs)
    tooLong.unref?.()

    let resolveExited!: () => void
    let rejectExited!: (error: unknown) => void
    job.exited = new Promise<void>((resolve, reject) => {
      resolveExited = resolve
      rejectExited = reject
    })
    void job.exited.catch(() => {})
    const began = generation
    const turn = startJobTurn({
      id,
      provider,
      run,
      receipt,
      killGraceMs,
      ...(deps.spawn && { spawn: deps.spawn }),
      rememberFailure: fail,
      onDraining: () => clearTimeout(tooLong),
      progress(event) {
        if (event.kind === 'thread') {
          job.thread ??= event.id
          log(`${id}: thread ${event.id}`)
        } else if (event.tokens !== undefined) {
          job.tokens = event.tokens
          push()
        }
      },
    })
    job.turn = turn
    const revoked = closing || generation !== began || deps.activationSignal?.aborted === true
    const posix = process.platform !== 'win32'
    if (posix && (revoked || job.stopped !== undefined)) requestStop(job, 'Stopped.')
    const bracket = turn.bracket && job.place !== null && !(posix && revoked)
    let managed: ManagedTurn | undefined
    if (bracket && deps.beginManagedTurn !== undefined) {
      try {
        managed = deps.beginManagedTurn(id)
      } catch (error) {
        fail(error)
      }
    }
    const legacyBracket = bracket && deps.beginManagedTurn === undefined
    const bracketBegin = legacyBracket
      ? Promise.resolve()
          .then(() => deps.bracket?.(id, 'begin'))
          .catch(fail)
      : undefined
    void (async () => {
      let safeToForget = false
      try {
        const output = await turn.output.catch((error: unknown) => {
          safeToForget = process.platform !== 'win32' && bracket && !physicalFailed
          throw error
        })
        safeToForget = true
        clearTimeout(tooLong)
        const controller = new AbortController()
        const { signal } = controller
        job.finalizing = true
        const finish = async () => {
          await bracketBegin
          signal.throwIfAborted()
          try {
            await provider.release?.(job.state, signal)
          } catch (error) {
            fail(error)
            signal.throwIfAborted()
          }
          signal.throwIfAborted()
          let outcome: 'completed' | 'failed' = 'failed'
          let why = job.finalizationError?.message ?? job.stopped ?? output.refusal
          if (why === undefined && output.completed) {
            outcome = 'completed'
            if (job.dir !== null) {
              try {
                job.copyController = new AbortController()
                const { written, skipped } = await copyBack(
                  { ...job, signal: job.copyController.signal },
                  job.dir,
                  write,
                  job.made,
                  signal,
                )
                signal.throwIfAborted()
                log(`${id}: done, ${written} file(s) written, ${skipped.length} left out`)
                why = leftOutMessage(skipped)
              } catch (error) {
                if (error instanceof CopyBackFinalizationError) fail(error)
                signal.throwIfAborted()
                outcome = 'failed'
                why = error instanceof Error ? error.message : String(error)
              }
            } else log(`${id}: turn done`)
          } else {
            why ??= output.failure
            log(`${id}: failed: ${why}`)
          }
          if (legacyBracket) {
            try {
              await deps.bracket?.(id, 'end')
            } catch (error) {
              fail(error)
              signal.throwIfAborted()
            }
          }
          signal.throwIfAborted()
          if (job.dir !== null && job.finalizationError === undefined) {
            await rm(job.dir, { recursive: true, force: true })
            signal.throwIfAborted()
            await rm(job.state, { recursive: true, force: true })
          }
          signal.throwIfAborted()
          if (managed !== undefined && job.finalizationError === undefined && !receipt.didNotLaunch)
            await managed.end(signal)
          signal.throwIfAborted()
          return { outcome, why }
        }
        try {
          const { outcome, why } = await bounded(finish(), `Finalization of job ${id}`)
          if (job.finalizationError === undefined) receipt.settle(job.dir !== null)
          job.outcome = job.stopped === undefined ? outcome : 'failed'
          job.message = job.finalizationError?.message ?? job.stopped ?? why
          if (job.outcome === 'completed' && job.finalizationError === undefined) {
            job.reply = output.reply
          }
        } catch (error) {
          controller.abort(fail(error))
        }
      } catch (error) {
        fail(error)
      } finally {
        if (managed !== undefined && safeToForget) {
          try {
            managed.forget()
          } catch (error) {
            fail(error)
          }
        }
        clearTimeout(tooLong)
        job.turn = undefined
        job.copyController = undefined
        job.finalizing = false
        job.busy = false
        if (job.finalizationError !== undefined || job.stopped !== undefined) {
          job.outcome = 'failed'
          job.message = job.finalizationError?.message ?? job.stopped
        }
        if (job.finalizationError !== undefined || turn.refusal !== undefined) job.queue = []
        scheduleDrop(job)
      }
      if (job.finalizationError !== undefined) {
        if (job.firstReply === undefined) {
          job.firstReply = null
          job.firstOutcome = 'failed'
          job.firstMessage = job.finalizationError.message
        }
        push()
        throw job.finalizationError
      }
      followUp(job)
      if (!job.busy) {
        if (job.firstReply === undefined) {
          job.firstReply = job.outcome === 'completed' ? (job.reply ?? null) : null
          job.firstOutcome = job.outcome ?? 'failed'
          if (job.outcome === 'failed' && job.message !== undefined) job.firstMessage = job.message
        }
        push()
      }
    })().then(resolveExited, rejectExited)
    if (turn.refusal !== undefined) return { ok: false, message: turn.refusal }
    push()
    return { ok: true }
  }

  function scheduleDrop(job: Job): void {
    if (job.finalizationError !== undefined || job.retiring) return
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
      job.retiring ||
      job.stopped !== undefined ||
      job.finalizationError !== undefined ||
      place === null ||
      job.thread === undefined ||
      job.queue.length === 0
    )
      return
    delete job.stopped
    job.busy = true
    const text = job.queue.join('\n\n')
    job.queue = []
    runTurn(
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

  const sweeping = scratch.recover().catch((error: unknown) => {
    log(`Could not recover job state: ${String(error)}`)
    throw error
  })
  const swept = bounded(sweeping, 'Agent job state sweep')
  void swept.catch(() => {})

  let generation = 0
  let closing = deps.activationSignal?.aborted === true
  const starting = new Set<Promise<JobResult>>()
  deps.activationSignal?.addEventListener(
    'abort',
    () => {
      closing = true
      generation += 1
      for (const job of jobs.values()) {
        job.queue = []
        const pending = kill(job, 'Stopped.')
        void pending.catch((err: unknown) => log(`${job.id}: could not stop: ${String(err)}`))
      }
    },
    { once: true },
  )

  async function finishRefusal(job: Job, message: string): Promise<JobResult> {
    job.retiring = true
    try {
      job.turn?.stop()
      await job.exited
      await drop(job)
    } catch (err) {
      return { ok: false, message: `${message} Could not finalize job: ${String(err)}` }
    }
    return { ok: false, message }
  }

  async function begin(spec: JobSpec): Promise<JobResult> {
    const { provider, name, prompt, system, model, noTools } = spec
    if (closing) return { ok: false, message: 'The vault is closing.' }
    const began = generation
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
      files: scratch.forJob(id),
      busy: false,
      queue: [],
      tokens: 0,
      exited: Promise.resolve(),
    }

    try {
      await swept
    } catch (err) {
      return { ok: false, message: `Could not sweep agent job state: ${String(err)}` }
    }
    const left = (): boolean => generation !== began
    const gone = 'The vault was left before the job started.'
    if (left()) return { ok: false, message: gone }
    await mkdir(job.state, { recursive: true, mode: 0o700 })
    if ('allow' in spec) {
      const sandbox = vaultSandbox(spec.allow)
      if (!sandbox.ok) {
        await rm(job.state, { recursive: true, force: true }).catch(() => undefined)
        return sandbox
      }
      const place = left() ? gone : await placeIn(sandbox.write)
      if (typeof place === 'string' || left()) {
        await rm(job.state, { recursive: true, force: true }).catch(() => undefined)
        return { ok: false, message: typeof place === 'string' ? place : gone }
      }
      job.place = place
      const where = `The vault is ${deps.vault.root}. Every vault path named here is relative to it.`
      jobs.set(id, job)
      const started = runTurn(
        job,
        {
          cwd: place.cwd,
          root: deps.vault.root,
          prompt: [system, where, prompt].filter((p) => p !== undefined).join('\n\n'),
          writable: place.writable,
          readOnly: place.readOnly,
          state: job.state,
          ...(model === undefined ? {} : { model }),
        },
        [],
      )
      if (!started.ok) return finishRefusal(job, started.message)
      return { ok: true, sessionId: id }
    }

    const { scope } = spec
    const dir = join(deps.scratchRoot, id)
    const fail = async (message: string): Promise<JobResult> => {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined)
      await rm(job.state, { recursive: true, force: true }).catch(() => undefined)
      return { ok: false, message }
    }
    const taken = await takenDestination(deps.vault.root, scope.write)
    if (taken !== null) return fail(takenMessage(taken))
    await mkdir(dir, { recursive: true })
    const unread = await copyIn(deps.vault.root, dir, scope.read, job.made)
    if (unread !== null) return fail(unread)
    if (left()) return fail(gone)
    job.dir = dir
    jobs.set(id, job)
    const started = runTurn(
      job,
      {
        cwd: dir,
        noTools,
        readOnly: scope.write.length === 0,
        root: deps.vault.root,
        prompt: system === undefined ? prompt : `${system}\n\n${prompt}`,
        state: job.state,
        ...(model === undefined ? {} : { model }),
      },
      scope.write,
    )
    if (!started.ok) return finishRefusal(job, started.message)
    return { ok: true, sessionId: id }
  }

  let leaving: Promise<void> | undefined
  let rootRetirement: Promise<void> | undefined
  let drained = false

  async function leave(): Promise<void> {
    closing = true
    generation += 1
    const stopRegistered = () => {
      const all = [...jobs.values()]
      for (const job of all) {
        job.retiring = true
        job.queue = []
        clearTimeout(job.dropTimer)
      }
      const results = Promise.allSettled(all.map((job) => kill(job, 'Stopped.')))
      return { all, results }
    }
    let sweepFailure: { reason: unknown } | undefined
    const joinSweep = () => bounded(sweeping, 'Agent job state sweep')
    if (process.platform === 'win32') await joinSweep()
    const { all, results } = stopRegistered()
    if (process.platform !== 'win32') {
      try {
        await joinSweep()
      } catch (reason) {
        sweepFailure = { reason }
      }
    }
    const failures = (await results).flatMap((result, i) => {
      if (result.status !== 'rejected') return []
      const secondary = all[i]?.secondaryPhysicalFailure
      return secondary ? [result.reason, secondary.cause] : [result.reason]
    })
    if (sweepFailure !== undefined) {
      if (failures.length === 0) throw sweepFailure.reason
      failures.unshift(sweepFailure.reason)
    }
    if (failures.length > 0) {
      throw new AggregateError(failures, 'One or more agent jobs did not drain.')
    }
    await bounded(Promise.all([...starting]), 'Agent job starts')
    await Promise.all(all.map((job) => drop(job)))
    if (rootRetirement === undefined) {
      const retirement = rm(deps.scratchRoot, { recursive: true, force: true })
      rootRetirement = retirement
      void retirement.catch(() => {
        if (rootRetirement === retirement) rootRetirement = undefined
      })
    }
    await bounded(rootRetirement, 'Agent job root cleanup')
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
      const begun = begin(spec)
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
      if (job.busy && job.stopped !== undefined) {
        throw new CapabilityError('UNAVAILABLE', 'That job is being stopped.')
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
        clearTimeout(job.dropTimer)
        await drop(job)
        push()
      }
      return { ok: true }
    },

    async leave() {
      if (drained) return
      if (leaving === undefined) {
        leaving = leave().finally(() => {
          leaving = undefined
        })
      }
      await leaving
    },

    copyBack: (dir, write, made, signal, deadline) =>
      copyBack({ signal }, dir, write, made, deadline),
  }
}
