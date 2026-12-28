import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import {
  appendFile,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  rename,
  rm,
  rmdir,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve as resolvePath } from 'node:path'
import {
  MEMORY_INDEX,
  OS_JUNK_FILES,
  appBundleOf,
  isAppDataPath,
  isLocalOnlyPath,
  isSecretPath,
  isSharedMemoryPath,
  shownPathOrNull,
} from '@holi/shared'
import { toolPath, withPath } from './bin'
import { writeMemoryIndex } from './vault/hooks/memory-index'
import { rawCommitParents, traceHasOnlyManagedBuiltins } from './git-provenance-evidence'

/** @public */
export class GitError extends Error {
  constructor(
    message: string,
    readonly code: number,
    readonly stderr: string,
  ) {
    super(message)
    this.name = 'GitError'
  }
}

/** @public */
export class GitMissingError extends Error {
  constructor(readonly gitPath: string) {
    super(`\`${gitPath}\` was not found. Holi needs the git command-line tool installed.`)
    this.name = 'GitMissingError'
  }
}

export class PullRefusedError extends Error {
  constructor(
    reason: string,
    readonly stderr = '',
  ) {
    super(reason)
    this.name = 'PullRefusedError'
  }
}

const GIT_USAGE_ERROR = 129

const MERGE_TREE_RESULT = /([0-9a-f]{64}|[0-9a-f]{40})\0((?:\d{6} [0-9a-f]+ [123]\t[^\0]+\0)*)\0*$/

const OWN_MERGE = 'refs/worktree/holi-reconcile'

const CONFLICT_MARKER = /^(?:<{7,}|[|]{7,}|={7,}|>{7,})(?: |$)/m

const MOVED_NOTHING =
  /^(?:error: (?:Entry|Updating|Untracked working tree file|Refusing to remove) '|fatal: Unable to create '.+\.lock')/m

type ScratchGit = (args: string[], input?: string) => Promise<string>

type ConflictStages = Map<string, Set<string>>

type MergeStep = (
  command: 'merge' | 'merge-tree' | 'commit-tree',
  args: string[],
  config?: string[],
) => Promise<GitOutcome>

interface ComputedMerge {
  ours: string
  theirs: string
  tree: string
  conflicts: string[]
  stages: string[]
}

interface OwnMerge extends Omit<ComputedMerge, 'stages'> {
  id: string
  inPlace: boolean
  movingBeside: string[] | null
}

interface WorkSince {
  changed: string[]
  inConflicts: string[]
  fromMerge: string[]
  unwritten: string[]
}

class HeadMovedError extends Error {
  readonly locked: string | null

  constructor(stderr: string) {
    super(stderr)
    const lock = /Unable to create '(.+\.lock)'/.exec(stderr)?.[1]
    this.locked =
      lock === undefined
        ? null
        : `Git is locked by ${lock}. Try again in a moment. When it stays and no other git command is running, delete that file.`
  }
}

class GitEvidenceCommandError extends Error {
  constructor(readonly code: number) {
    super('Git evidence command failed.')
  }
}

class GitResourceError extends Error {
  constructor(readonly kind: 'time' | 'output') {
    super(`Historical Git read exceeded its ${kind === 'time' ? 'time' : 'output'} resource limit.`)
    this.name = 'GitResourceError'
  }
}

class GitHistoricalObjectError extends Error {
  constructor() {
    super('Historical Git endpoint must be a full commit or tree object id.')
    this.name = 'GitHistoricalObjectError'
  }
}

export class GitHistoricalPathMissingError extends Error {
  constructor() {
    super('The path is not present at this historical object.')
    this.name = 'GitHistoricalPathMissingError'
  }
}

export interface GitDeps {
  token?: () => string | null
  identity?: { name: string; email: string }
  gitPath?: string
  env?: Record<string, string>
  resolveDefaultBranch?: () => Promise<string | null>
  commitProvenance?: {
    begin(root: string): Promise<unknown> | unknown
    record(ticket: unknown, root: string, oid: string | null): Promise<void>
  }
}

const MAX_BUFFER = 64 * 1024 * 1024

const WINDOWS = process.platform === 'win32'

let askpassPromise: Promise<string> | null = null

/** @public */
export function askpassScript(platform: NodeJS.Platform = process.platform): string {
  if (platform !== 'win32') {
    return '#!/bin/sh\ncase "$1" in *sername*) echo "x-access-token";; *) echo "$HOLI_GIT_TOKEN";; esac\n'
  }
  return '#!/bin/sh\ncase "$1" in [Uu][Ss][Ee][Rr][Nn][Aa][Mm][Ee]*) echo "x-access-token";; *) printf "%s\\n" "$HOLI_GIT_TOKEN";; esac\n'
}

/** @public */
export function ensureAskpass(): Promise<string> {
  askpassPromise ??= (async () => {
    const dir = await mkdtemp(join(tmpdir(), 'holi-git-'))
    const file = join(dir, 'askpass.sh')
    await writeFile(file, askpassScript(), { mode: 0o700 })
    return file
  })()
  return askpassPromise
}

export interface RunOpts extends Pick<GitDeps, 'token' | 'gitPath' | 'env'> {
  input?: string | Buffer
  stdoutEncoding?: 'base64'
  executionBudget?: { maxBuffer: number; timeout: number }
}

export interface RepoStatus {
  branch: string
  defaultBranch: string | null
  ahead: number
  behind: number
  dirty: boolean
  dirtyPaths: string[]
  merging: boolean
  ownMerge?: { id: string; from: string; tree: string; paths: string[]; inPlace: boolean }
  detached: boolean
  unborn: boolean
  syncBlockedReason?: string
  commitBlockedReason?: string
}

export type DefaultBranchPreparation =
  { kind: 'ready'; branch: string } | { kind: 'blocked'; reason: string }

export type PullResult =
  | { kind: 'up-to-date' }
  | { kind: 'merged'; commits: number; from: string; to: string; restored: string[] }
  | {
      kind: 'conflict'
      paths: string[]
      overwrites?: string[]
      localOnly?: string[]
      deletedHere?: string[]
    }

type PushResult =
  | { kind: 'pushed'; commits: number; branch: string }
  | { kind: 'nothing-to-push' }
  | { kind: 'markers'; oid: string; paths: string[] }
  | { kind: 'rejected'; reason: 'permission' | 'non-fast-forward' }

type AbortResult =
  | { kind: 'aborted'; restored?: string[] }
  | { kind: 'no-merge' }
  | { kind: 'busy'; locked: string | null }
  | { kind: 'loses'; paths: string[] }

export interface Commit {
  sha: string
  subject: string
  date: string
  author: string
  added: number
  removed: number
}

export interface RangeFile {
  path: string
  added: number
  removed: number
  status: string
}

export class BranchRefusedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BranchRefusedError'
  }
}

export interface GitRepo {
  readonly root: string
  status(): Promise<RepoStatus>
  prepareDefaultBranch(): Promise<DefaultBranchPreparation>
  refreshDefaultBranch(signal?: AbortSignal): Promise<void>
  head(): Promise<string | null>
  historicalHead(): Promise<
    { kind: 'commit'; sha: string } | { kind: 'unborn' } | { kind: 'unavailable' }
  >
  isAncestor(ancestor: string, descendant: string): Promise<boolean>
  rangeFiles(
    from: string,
    to: string,
    executionBudget?: { maxBuffer: number; timeout: number },
  ): Promise<RangeFile[]>
  log(opts?: { path?: string; folder?: boolean; limit?: number }): Promise<Commit[]>
  revisionChanges(
    from: string,
    to: string,
    path: string,
    seen?: ReadonlyMap<string, string>,
  ): Promise<{
    complete: boolean
    reason: 'ok' | 'history-unavailable' | 'limit'
    changes: { sha: string; path: string }[]
  }>
  show(
    sha: string,
    path: string,
    executionBudget?: { maxBuffer: number; timeout: number },
    stdoutEncoding?: 'base64',
  ): Promise<string>
  receiptMatchesBytes(revision: string, path: string, bytes: Buffer): Promise<boolean>
  commit(sha: string): Promise<Commit | null>
  changedFiles(sha: string): Promise<string[]>
  commitFiles(limit: number): Promise<{ sha: string; files: string[] }[]>
  pull(options?: { signal?: AbortSignal }): Promise<PullResult>
  remerge(options?: {
    signal?: AbortSignal
    mayOpen?: (paths: string[]) => Promise<boolean>
  }): Promise<PullResult>
  push(approvedOid?: string): Promise<PushResult>
  forgetDroppedMerge(): Promise<void>
  lostByAbort(): Promise<string[]>
  abortMerge(agreed: readonly string[]): Promise<AbortResult>
  commitAll(message: string, paths: string[]): Promise<string | null>
  commitFileNoVerify(path: string): Promise<string | null>
  excludeLocally(path: string): Promise<void>
}

/** @public */
export function classifyPushFailure(
  stdout: string,
  stderr: string,
): 'permission' | 'non-fast-forward' | null {
  if (
    /\bpermission to .+ denied|error: 403|returned error: 403|authentication failed|invalid username or token/i.test(
      stderr,
    )
  ) {
    return 'permission'
  }
  const refRejected = stdout.split('\n').some((line) => line.startsWith('!'))
  if (refRejected && /non-fast-forward|fetch first|stale info/i.test(stdout))
    return 'non-fast-forward'
  return null
}

function pathAfter(record: string, n: number): string {
  return record.split(' ').slice(n).join(' ')
}

export interface GitOutcome {
  ok: boolean
  code: number
  stdout: string
  stderr: string
}

async function readGitEvidence(
  cwd: string,
  args: string[],
  opts: RunOpts,
  deadline: number,
): Promise<string> {
  const timeout = deadline - Date.now()
  if (timeout <= 0) throw new GitResourceError('time')
  const result = await runGitOnce(cwd, ['--no-replace-objects', ...args], {
    ...opts,
    env: { ...opts.env, GIT_NO_REPLACE_OBJECTS: '1' },
    executionBudget: { maxBuffer: 65536, timeout },
  })
  if (!result.ok) throw new GitEvidenceCommandError(result.code)

  return result.stdout.trim()
}

async function tryGitObservedOnce(
  cwd: string,
  args: string[],
  opts: RunOpts,
): Promise<{ outcome: GitOutcome; trace: string; complete: boolean }> {
  const gitPath = opts.gitPath ?? 'git'
  const askpass = await ensureAskpass()
  const token = opts.token?.() ?? ''
  const env: NodeJS.ProcessEnv = {
    ...withPath(process.env, toolPath()),
    GIT_TERMINAL_PROMPT: '0',
    GIT_ASKPASS: askpass,
    HOLI_GIT_TOKEN: token,
    LC_ALL: 'C',
    ...opts.env,
    GIT_TRACE2_EVENT: '3',
  }
  if (WINDOWS) env.GCM_INTERACTIVE = 'never'
  return new Promise((resolve, reject) => {
    const child = spawn(gitPath, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe', 'pipe'] })
    const output: Buffer[] = []
    const errors: Buffer[] = []
    const traces: Buffer[] = []
    let outputSize = 0
    let errorSize = 0
    let traceSize = 0
    let traceOverflow = false
    let traceEnded = false
    const append = (target: Buffer[], chunk: Buffer, size: number, limit: number): number => {
      if (size + chunk.length <= limit) target.push(chunk)
      return size + chunk.length
    }
    let stdoutEnded = false
    let stderrEnded = false
    let exited = false
    let finished = false
    let streamsFailed = false
    let outcomeCode = 1
    let drainTimer: NodeJS.Timeout | undefined
    const closeStreams = () => {
      child.stdin!.destroy()
      child.stdout!.destroy()
      child.stderr!.destroy()
      child.stdio[3]!.destroy()
    }
    const finish = (expired = false) => {
      if (finished || !exited) return
      if (!expired && !(stdoutEnded && stderrEnded && traceEnded)) return
      finished = true
      if (drainTimer !== undefined) clearTimeout(drainTimer)
      closeStreams()
      resolve({
        outcome: {
          ok: outcomeCode === 0,
          code: outcomeCode,
          stdout: Buffer.concat(output).toString(),
          stderr: Buffer.concat(errors).toString(),
        },
        trace: Buffer.concat(traces).toString(),
        complete:
          !expired &&
          !streamsFailed &&
          !traceOverflow &&
          outputSize <= MAX_BUFFER &&
          errorSize <= MAX_BUFFER,
      })
    }
    child.stdout!.on('data', (chunk: Buffer) => {
      outputSize = append(output, chunk, outputSize, MAX_BUFFER)
    })
    child.stderr!.on('data', (chunk: Buffer) => {
      errorSize = append(errors, chunk, errorSize, MAX_BUFFER)
    })
    child.stdio[3]!.on('data', (chunk: Buffer) => {
      traceSize += chunk.length
      if (traceSize > 256 * 1024) traceOverflow = true
      else traces.push(Buffer.from(chunk))
    })
    child.stdout!.on('end', () => {
      stdoutEnded = true
      finish()
    })
    child.stderr!.on('end', () => {
      stderrEnded = true
      finish()
    })
    child.stdio[3]!.on('end', () => {
      traceEnded = true
      finish()
    })
    for (const stream of [child.stdout!, child.stderr!, child.stdio[3]!]) {
      stream.on('error', () => {
        streamsFailed = true
      })
    }
    child.stdin!.on('error', () => {})
    child.on('error', (error: NodeJS.ErrnoException) => {
      if (finished) return
      finished = true
      if (drainTimer !== undefined) clearTimeout(drainTimer)
      closeStreams()
      reject(error.code === 'ENOENT' ? new GitMissingError(gitPath) : error)
    })
    child.on('exit', (code, signal) => {
      if (finished) return
      exited = true
      outcomeCode = code ?? (signal ? 1 : 0)
      drainTimer = setTimeout(() => finish(true), 1000)
      finish()
    })
    child.stdin!.end()
  })
}

async function tryGitObserved(
  cwd: string,
  args: string[],
  opts: RunOpts,
): Promise<{ outcome: GitOutcome; trace: string; complete: boolean }> {
  for (let attempt = 1; ; attempt++) {
    const observation = await tryGitObservedOnce(cwd, args, opts)
    if (attempt >= LOCK_ATTEMPTS || !isIndexLockFailure(observation.outcome)) return observation
    await new Promise((resolve) => setTimeout(resolve, LOCK_BACKOFF_MS))
  }
}

function isMissingObject(stderr: string): boolean {
  return /could not get object info|not a valid object name|bad object|path .* does not exist in|path .* exists on disk, but not in/i.test(
    stderr,
  )
}

export async function runGit(cwd: string, args: string[], opts: RunOpts = {}): Promise<string> {
  const result = await tryGit(cwd, args, opts)
  if (!result.ok) throw commandFailed(subcommand(args), result)
  return result.stdout.trim()
}

function subcommand(args: string[]): string | undefined {
  let at = 0
  while (args[at]?.startsWith('-')) at += args[at] === '-c' ? 2 : 1
  return args[at]
}

function commandFailed(command: string | undefined, { code, stderr }: GitOutcome): GitError {
  return new GitError(
    `git ${command} failed (${code}): ${stderr.split('\n')[0] ?? ''}`,
    code,
    stderr,
  )
}

function isIndexLockFailure(outcome: { ok: boolean; stderr: string }): boolean {
  return !outcome.ok && INDEX_LOCK.test(outcome.stderr)
}

export function isIndexLockError(err: unknown): boolean {
  return err instanceof GitError && INDEX_LOCK.test(err.stderr)
}

const INDEX_LOCK = /index\.lock/

const LOCK_ATTEMPTS = 5
const LOCK_BACKOFF_MS = 80

export async function tryGit(cwd: string, args: string[], opts: RunOpts = {}): Promise<GitOutcome> {
  for (let attempt = 1; ; attempt++) {
    const outcome = await runGitOnce(cwd, args, opts)
    if (attempt >= LOCK_ATTEMPTS || !isIndexLockFailure(outcome)) return outcome
    await new Promise((resolve) => setTimeout(resolve, LOCK_BACKOFF_MS))
  }
}

export async function changedBetween(
  root: string,
  from: string,
  to: string,
  pathspec: string,
): Promise<{ was: string; path: string }[]> {
  const raw = await runGit(root, [
    'diff',
    '--name-status',
    '-M',
    '--diff-filter=AMR',
    '-z',
    from,
    to,
    '--',
    pathspec,
  ])
  const fields = raw.split('\0').filter((p) => p !== '')
  const changes: { was: string; path: string }[] = []
  for (let i = 0; i < fields.length;) {
    const status = fields[i++]!
    if (status.startsWith('R')) {
      changes.push({ was: fields[i]!, path: fields[i + 1]! })
      i += 2
    } else {
      changes.push({ was: fields[i]!, path: fields[i]! })
      i += 1
    }
  }
  return changes
}

async function holdingHead<T>(
  cwd: string,
  oid: string,
  opts: RunOpts,
  work: () => Promise<T>,
): Promise<T> {
  const env = { ...process.env, LC_ALL: 'C', ...opts.env }
  const held = spawn(opts.gitPath ?? 'git', ['update-ref', '--stdin'], { cwd, env })
  let stderr = ''
  held.stderr.on('data', (chunk: Buffer) => (stderr += chunk))
  held.stdin.on('error', () => {})
  const ended = new Promise<void>((resolve) => {
    held.once('close', () => resolve())
    held.once('error', () => resolve())
  })
  held.stdin.write(`start\nverify HEAD ${oid}\nprepare\n`)
  await new Promise<void>((resolve, reject) => {
    let stdout = ''
    held.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk
      if (stdout.includes('prepare: ok')) resolve()
    })
    void ended.then(() => reject(new HeadMovedError(stderr)))
  })
  try {
    return await work()
  } finally {
    held.stdin.end('abort\n')
    await ended
  }
}

async function runGitOnce(cwd: string, args: string[], opts: RunOpts): Promise<GitOutcome> {
  const gitPath = opts.gitPath ?? 'git'
  const askpass = await ensureAskpass()
  const token = opts.token?.() ?? ''
  const env: NodeJS.ProcessEnv = {
    ...withPath(process.env, toolPath()),
    GIT_TERMINAL_PROMPT: '0',
    GIT_ASKPASS: askpass,
    HOLI_GIT_TOKEN: token,
    LC_ALL: 'C',
    ...opts.env,
  }
  if (WINDOWS) {
    for (const key of [
      'GIT_TERMINAL_PROMPT',
      'GIT_ASKPASS',
      'HOLI_GIT_TOKEN',
      'LC_ALL',
      'GCM_INTERACTIVE',
    ]) {
      for (const existing of Object.keys(env)) {
        if (existing.toLowerCase() === key.toLowerCase()) delete env[existing]
      }
    }
    Object.assign(env, {
      GIT_TERMINAL_PROMPT: '0',
      GIT_ASKPASS: askpass,
      HOLI_GIT_TOKEN: token,
      LC_ALL: 'C',
      GCM_INTERACTIVE: 'never',
    })
  }
  return new Promise((resolve, reject) => {
    let expired = false
    let outputExceeded = false
    let outputBytes = 0
    let killTimer: NodeJS.Timeout | undefined
    const budgetTimer =
      opts.executionBudget === undefined
        ? undefined
        : setTimeout(() => {
            expired = true
            child.kill('SIGTERM')
            killTimer = setTimeout(() => child.kill('SIGKILL'), 100)
          }, opts.executionBudget.timeout)
    const child = execFile(
      gitPath,
      args,
      {
        cwd,
        encoding: 'buffer',
        maxBuffer: opts.executionBudget?.maxBuffer ?? MAX_BUFFER,
        env,
      },
      (err, stdout, stderr) => {
        if (budgetTimer !== undefined) clearTimeout(budgetTimer)
        if (killTimer !== undefined) clearTimeout(killTimer)
        if (outputExceeded) return reject(new GitResourceError('output'))
        if (expired) return reject(new GitResourceError('time'))
        if (err && (err as NodeJS.ErrnoException).code === 'ENOENT') {
          return reject(new GitMissingError(gitPath))
        }
        if (err && opts.executionBudget !== undefined) {
          const code = (err as NodeJS.ErrnoException).code
          if (code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
            return reject(new GitResourceError('output'))
        }
        const code = err ? (typeof err.code === 'number' ? err.code : -1) : 0
        resolve({
          ok: !err,
          code,
          stdout: stdout.toString(opts.stdoutEncoding),
          stderr: String(stderr),
        })
      },
    )
    if (opts.executionBudget !== undefined) {
      const accountOutput = (chunk: Buffer): void => {
        outputBytes += chunk.length
        if (outputExceeded || outputBytes <= opts.executionBudget!.maxBuffer) return
        outputExceeded = true
        clearTimeout(budgetTimer)
        child.kill('SIGTERM')
        killTimer = setTimeout(() => child.kill('SIGKILL'), 100)
      }
      child.stdout?.on('data', accountOutput)
      child.stderr?.on('data', accountOutput)
    }
    if (opts.input !== undefined) {
      child.stdin?.on('error', () => {})
      child.stdin?.end(opts.input)
    }
  })
}

export function isPrivateCommitPath(path: string): boolean {
  return isLocalOnlyPath(path) || isSecretPath(path)
}

async function unlessAborted<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work
  let stop = (): void => {}
  const aborted = new Promise<never>((_, reject) => {
    stop = () => reject(signal.reason)
    if (signal.aborted) stop()
    else signal.addEventListener('abort', stop, { once: true })
  })
  try {
    return await Promise.race([work, aborted])
  } finally {
    signal.removeEventListener('abort', stop)
  }
}

const isPrivateInAnyCase = (path: string): boolean => isPrivateCommitPath(path.toLowerCase())

export function openRepo(root: string, deps: GitDeps = {}): GitRepo {
  const opts: RunOpts = { token: deps.token, gitPath: deps.gitPath, env: deps.env }
  const takenAwayFile = () => gitFile('holi-taken-away.json')
  let takenAway: Promise<string[]> | null = null
  let recoveryRecorded = false

  async function identityArgs(): Promise<string[]> {
    const configured = await runGit(root, ['config', '--get', 'user.email'], opts).catch(() => '')
    if (configured !== '') return []
    const who = deps.identity ?? { name: 'Holi', email: 'holi@localhost' }
    return ['-c', `user.name=${who.name}`, '-c', `user.email=${who.email}`]
  }

  async function pull({ signal }: { signal?: AbortSignal } = {}): Promise<PullResult> {
    return mergeRemote(
      mergeThenMove(async ({ conflicts }) => ({ kind: 'conflict', paths: conflicts })),
      signal,
    )
  }

  async function remerge({
    signal,
    mayOpen,
  }: Parameters<GitRepo['remerge']>[0] = {}): Promise<PullResult> {
    return mergeRemote(
      mergeThenMove(async (merge) => {
        if (mayOpen && !(await mayOpen(merge.conflicts)))
          return { kind: 'conflict', paths: merge.conflicts }
        return openInTree(merge)
      }),
      signal,
    )
  }

  async function operationBlocked(): Promise<boolean> {
    return (await gitOperationOpen()) || (await ownMerge()) !== null
  }

  async function gitOperationOpen(): Promise<boolean> {
    if ((await runGit(root, ['ls-files', '-u', '-z'], opts).catch(() => '')) !== '') return true
    const markers = [
      'MERGE_HEAD',
      'CHERRY_PICK_HEAD',
      'REVERT_HEAD',
      'rebase-merge',
      'rebase-apply',
      'sequencer',
    ].flatMap((marker) => ['--git-path', marker])
    const paths = await runGit(root, ['rev-parse', ...markers], opts).catch(() => '')
    const found = await Promise.all(
      paths.split('\n').map((path) =>
        lstat(join(root, path)).then(
          () => path !== '',
          () => false,
        ),
      ),
    )
    return found.includes(true)
  }

  async function requireLocalDefaultBranch(): Promise<void> {
    const s = await status()
    if (
      s.defaultBranch === null ||
      s.branch !== s.defaultBranch ||
      s.detached ||
      (await operationBlocked())
    )
      throw new BranchRefusedError('Local saves require the cached verified default branch.')
  }

  async function ignoreFileProblem(): Promise<string | null> {
    const file = join(root, '.gitignore')
    try {
      const entry = await lstat(file)
      if (entry.isSymbolicLink()) return '.gitignore is a link, which git does not follow'
      if (!entry.isFile()) return '.gitignore is not a file'
      await (await open(file)).close()
      return null
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      return '.gitignore cannot be opened'
    }
  }

  function uncommittedReason(problem: string): string {
    return `${problem}, so changes stay uncommitted until .gitignore is a readable file with your ignore rules`
  }

  async function requireUsableIgnoreFile(): Promise<void> {
    const problem = await ignoreFileProblem()
    if (problem !== null) throw new BranchRefusedError(uncommittedReason(problem))
  }

  const bootstrapConfig = 'holi.emptyRemoteBootstrap'

  async function emptyRemoteBootstrap(branch: string): Promise<boolean> {
    return (
      (await runGit(root, ['config', '--get', bootstrapConfig], opts).catch(() => '')) === branch
    )
  }

  async function verifiedDefault({
    refresh,
    signal,
  }: {
    refresh: boolean
    signal?: AbortSignal
  }): Promise<{ branch: string; oid: string | null; fresh: boolean } | null> {
    const remote = (args: string[]) => {
      signal?.throwIfAborted()
      return unlessAborted(tryGit(root, args, opts), signal)
    }
    let authority: string | null = null
    let resolverRejected = false
    if (deps.resolveDefaultBranch) {
      try {
        authority = await unlessAborted(deps.resolveDefaultBranch(), signal)
      } catch {
        signal?.throwIfAborted()
        resolverRejected = true
      }
    } else {
      const advertised = await remote(['ls-remote', '--symref', 'origin', 'HEAD'])
      if (!advertised.ok) resolverRejected = true
      else authority = /^ref: refs\/heads\/(.+)\tHEAD$/m.exec(advertised.stdout)?.[1] ?? null
    }
    if (resolverRejected) {
      const branch = await cachedDefaultBranch()
      const current = await currentBranch()
      if (branch === null || branch !== current) return null
      const tip = await tryGit(
        root,
        ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${branch}^{commit}`],
        opts,
      )
      return { branch, oid: tip.ok ? tip.stdout.trim() : null, fresh: false }
    }
    if (authority !== null && (await validBranchName(root, authority, opts))) {
      const cached = await cachedDefaultBranch()
      if (cached !== null && cached !== authority)
        await runGit(root, ['symbolic-ref', '--delete', 'refs/remotes/origin/HEAD'], opts).catch(
          () => '',
        )
    }
    if (authority === null || !(await validBranchName(root, authority, opts))) {
      await runGit(root, ['symbolic-ref', '--delete', 'refs/remotes/origin/HEAD'], opts).catch(
        () => '',
      )
      return null
    }
    const advertisedHead = await remote(['ls-remote', '--symref', 'origin', 'HEAD'])
    if (!advertisedHead.ok) return null
    const remoteDefault = /^ref: refs\/heads\/(.+)\tHEAD$/m.exec(advertisedHead.stdout)?.[1] ?? null
    if (remoteDefault !== authority) {
      const refs = await remote(['ls-remote', 'origin'])
      if (remoteDefault !== null || !refs.ok || refs.stdout.trim() !== '') {
        await runGit(root, ['symbolic-ref', '--delete', 'refs/remotes/origin/HEAD'], opts).catch(
          () => '',
        )
        return null
      }
    }
    const advertised = await remote(['ls-remote', 'origin', `refs/heads/${authority}`])
    if (!advertised.ok) return null
    const advertisedText = advertised.stdout.trim()
    const line = advertisedText === '' ? [] : advertisedText.split('\t')
    const oid =
      line.length === 2 &&
      line[1] === `refs/heads/${authority}` &&
      /^[0-9a-f]{40,64}$/i.test(line[0]!)
        ? line[0]!
        : null
    if (advertisedText !== '' && oid === null) return null
    await runGit(
      root,
      ['symbolic-ref', 'refs/remotes/origin/HEAD', `refs/remotes/origin/${authority}`],
      opts,
    ).catch(() => '')
    if (refresh && oid !== null) {
      const fetched = await remote([
        'fetch',
        '--no-tags',
        'origin',
        `+refs/heads/${authority}:refs/remotes/origin/${authority}`,
      ])
      if (!fetched.ok) return null
      const refreshed = await remote(['ls-remote', 'origin', `refs/heads/${authority}`])
      if (!refreshed.ok || refreshed.stdout.trim() !== advertisedText) return null
    }
    if (oid === null) return { branch: authority, oid: null, fresh: true }
    const localTip = await tryGit(
      root,
      ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${authority}^{commit}`],
      opts,
    )
    if (!localTip.ok || localTip.stdout.trim() !== oid) return null
    return { branch: authority, oid, fresh: true }
  }

  async function requireDefaultBranch(signal?: AbortSignal): Promise<{
    branch: string
    oid: string
    remoteOid: string
  }> {
    const verified = await verifiedDefault({ refresh: true, signal })
    const branch = await currentBranch()
    const s = await status()
    if (
      verified === null ||
      !verified.fresh ||
      branch !== verified.branch ||
      s.detached ||
      (await operationBlocked())
    )
      throw new BranchRefusedError(
        'Sync is paused until this vault is on its verified default branch.',
      )
    const headOid = await head()
    if (headOid === null && verified.oid !== null)
      throw new BranchRefusedError('The verified default branch has no commit.')
    if (verified.oid === null && headOid !== null) {
      const tracked = await tryGit(
        root,
        ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${verified.branch}^{commit}`],
        opts,
      )
      if (tracked.ok || !(await emptyRemoteBootstrap(verified.branch)))
        throw new BranchRefusedError('Local history cannot initialize an empty default.')
    }
    if (headOid === null && branch !== verified.branch)
      throw new BranchRefusedError('The empty default branch is not checked out.')
    return { branch: verified.branch, oid: headOid ?? '', remoteOid: verified.oid ?? '' }
  }

  async function mergeRemote(
    bringIn: (
      branch: string,
      runStep: MergeStep,
      before: string,
    ) => Promise<PullResult | { restored: string[] }>,
    signal?: AbortSignal,
  ): Promise<PullResult> {
    const recorder = deps.commitProvenance
    let ticket: unknown = null
    if (recorder !== undefined) {
      try {
        ticket = await recorder.begin(root)
      } catch (error) {
        console.error('[git] merge provenance capture failed:', error)
      }
    }
    const marker = ticket === null ? null : `holi-managed-merge:${randomUUID()}`
    let beforeHead: string | null = null
    let beforeReflog: string | null = null
    let exactMerge: string | null = null
    let provenanceFinished = false
    const finishProvenance = async (oid: string | null) => {
      if (recorder === undefined || ticket === null || provenanceFinished) return
      provenanceFinished = true
      try {
        await recorder.record(ticket, root, oid)
      } catch (error) {
        console.error('[git] merge provenance write failed:', error)
      }
    }
    try {
      await putBackTaken()
      await unstageLocalFiles()
      signal?.throwIfAborted()
      await unlessAborted(runGit(root, ['fetch', 'origin'], opts), signal)
      signal?.throwIfAborted()
      const verified = await requireDefaultBranch(signal)
      signal?.throwIfAborted()
      const target = `origin/${verified.branch}`

      const before = await runGit(root, ['rev-parse', 'HEAD'], opts)
      let evidenceDeadline = Date.now() + 1000
      const boundedMergeEvidence = (args: string[]) =>
        readGitEvidence(root, args, opts, evidenceDeadline)
      let targetOid: string | null = null
      if (marker !== null) {
        beforeHead = before
        const observations = await Promise.allSettled([
          boundedMergeEvidence(['rev-parse', '--verify', target]),
          boundedMergeEvidence(['reflog', 'show', '-n1', '--format=%H%x00%gs', 'HEAD']),
        ])
        const [targetResult, reflogResult] = observations
        if (targetResult.status === 'fulfilled') targetOid = targetResult.value
        else console.error('[git] merge target evidence unavailable:', targetResult.reason)
        if (reflogResult.status === 'fulfilled') beforeReflog = reflogResult.value
        else console.error('[git] merge reflog anchor unavailable:', reflogResult.reason)
      }
      const incoming = await runGit(root, ['rev-list', '--count', `HEAD..${target}`], opts)
      if (incoming === '0') return { kind: 'up-to-date' }

      const mergeOpts: RunOpts =
        marker === null ? opts : { ...opts, env: { ...opts.env, GIT_REFLOG_ACTION: marker } }
      let traceComplete = true
      const runStep: MergeStep = async (command, args, config = []) => {
        const argv = [...config, command, ...args]
        if (marker === null) return tryGit(root, argv, mergeOpts)
        const { outcome, trace, complete } = await tryGitObserved(root, argv, mergeOpts)
        traceComplete &&= complete && traceHasOnlyManagedBuiltins(trace, command, outcome.code)
        return outcome
      }
      const brought = await bringIn(verified.branch, runStep, before)
      if ('kind' in brought) return brought
      if (!traceComplete) console.error('[git] merge execution observation unavailable')

      const after = await runGit(root, ['rev-parse', 'HEAD'], opts)
      if (marker !== null && beforeReflog !== null && traceComplete) {
        try {
          evidenceDeadline = Date.now() + 1000
          const evidence = boundedMergeEvidence
          const [mergeHeadResult, currentHead, reflog, rawResult, typeResult] =
            await Promise.allSettled([
              evidence(['rev-parse', '--verify', '--quiet', 'MERGE_HEAD']),
              evidence(['rev-parse', '--verify', 'HEAD']),
              evidence(['reflog', 'show', '-n2', '--format=%H%x00%gs', 'HEAD']),
              evidence(['cat-file', '-p', after]),
              evidence(['cat-file', '-t', after]),
            ])
          if (mergeHeadResult.status === 'fulfilled')
            throw new Error('Merge state remains active after settlement')
          if (
            !(mergeHeadResult.reason instanceof GitEvidenceCommandError) ||
            mergeHeadResult.reason.code !== 1
          )
            throw mergeHeadResult.reason
          if (currentHead.status === 'rejected') throw currentHead.reason
          if (currentHead.value !== after)
            throw new Error('HEAD changed during merge evidence collection')
          if (reflog.status === 'rejected') throw reflog.reason
          const entries = reflog.value.split('\n').filter(Boolean)
          if (entries.length !== 2 || entries[1] !== beforeReflog)
            throw new Error('Ambiguous merge reflog interval')
          const [oid, action] = entries[0]!.split('\0')
          if (oid !== after || !action?.startsWith(`${marker}:`))
            throw new Error('Missing merge invocation marker')
          if (rawResult.status === 'rejected') throw rawResult.reason
          if (typeResult.status === 'rejected') throw typeResult.reason
          const parents = rawCommitParents(rawResult.value)
          if (
            typeResult.value !== 'commit' ||
            parents.length !== 2 ||
            targetOid === null ||
            parents[0] !== beforeHead ||
            parents[1] !== targetOid
          )
            throw new Error('Commit is not the exact managed merge')
          exactMerge = oid
        } catch (error) {
          console.error('[git] merge reflog evidence unavailable:', error)
        }
      }
      await finishProvenance(exactMerge)
      return {
        kind: 'merged',
        commits: Number(await runGit(root, ['rev-list', '--count', `${before}..${after}`], opts)),
        from: before,
        to: after,
        restored: brought.restored,
      }
    } finally {
      await finishProvenance(null)
    }
  }

  function mergeThenMove(onConflict: (merge: ComputedMerge) => Promise<PullResult>) {
    return (branch: string, runStep: MergeStep, before: string) =>
      computeAndMove(branch, runStep, before, onConflict)
  }

  async function computeAndMove(
    branch: string,
    runStep: MergeStep,
    before: string,
    onConflict: (merge: ComputedMerge) => Promise<PullResult>,
  ): Promise<PullResult | { restored: string[] }> {
    const target = `origin/${branch}`
    const incoming = await runGit(root, ['rev-parse', target], opts)
    const bothSides = `${before}...${incoming}`
    const nothingMoved = async () =>
      (await currentBranch()) === branch &&
      (await runGit(root, ['rev-parse', 'HEAD', target], opts)) === `${before}\n${incoming}`

    const shared = await tryGit(root, ['merge-base', before, incoming], opts)
    if (shared.code === 1)
      throw new PullRefusedError(
        'cannot pull: the vault on this computer and the repository on GitHub have no history in common',
      )
    if (!shared.ok) throw commandFailed('merge-base', shared)
    let next = incoming
    if (shared.stdout.trim() !== before) {
      const arriving = await arrivingIn(bothSides)
      const merge = await computeMerge(before, incoming, arriving, runStep)
      const { tree, conflicts } = merge
      if (conflicts.length > 0) {
        if (!(await nothingMoved())) return { kind: 'conflict', paths: [] }
        const finalPaths = [...new Set([...(await arrivingIn(`${before}..${tree}`)), ...conflicts])]
        const { localOnly, deletedHere, deleted } = await lostToMerge(finalPaths)
        const overwrites = (await dirtyIncoming(bothSides)).filter(
          (path) => !(deleted.has(path) && isPrivateInAnyCase(path)),
        )
        const inTheWay = overwrites.length + localOnly.length + deletedHere.length > 0
        return inTheWay
          ? { kind: 'conflict', paths: conflicts, overwrites, localOnly, deletedHere }
          : onConflict(merge)
      }
      next = await commitTree(
        [tree, '-p', before, '-p', incoming, '-m', `Merge remote-tracking branch '${target}'`],
        runStep,
      )
    }

    const range = `${before}..${next}`
    const arriving = await arrivingIn(range)
    const lost = await lostToMerge(arriving)
    const alreadyHere = await localFilesAlreadyHere(next, arriving)
    const localOnly = lost.localOnly.filter((path) => !alreadyHere.has(path))
    const { deletedHere, restored } = lost
    if (localOnly.length + deletedHere.length > 0)
      return { kind: 'conflict', paths: [], localOnly, deletedHere }
    const keepsIgnored = !lost.replaces || (await ignoreFileProblem()) !== null
    const changing = await listPaths(['diff', '--name-only', '--no-renames', '-z', range])
    if (!(await nothingMoved())) return { kind: 'conflict', paths: [] }
    const takenPaths = changing.filter((path) => !lost.deleted.has(path))
    await keepTakenAway(takenPaths, next)
    if (alreadyHere.size > 0) {
      const input = [...alreadyHere.values()].join('\0')
      await runGit(root, ['update-index', '-z', '--index-info'], { ...opts, input })
    }
    const moved = await runStep(
      'merge',
      ['--ff-only', ...(keepsIgnored ? ['--no-overwrite-ignore'] : []), next],
      ['-c', 'merge.autoStash=false'],
    )
    if (moved.ok) {
      await keepTakenAway([])
      return { restored }
    }
    await unstage([...alreadyHere.keys()])
    await putBackTaken()
    if (moved.code === GIT_USAGE_ERROR) throw commandFailed('merge', moved)
    if (isIndexLockFailure(moved)) return { kind: 'conflict', paths: [] }
    const sameNow = await localFilesAlreadyHere(next, arriving)
    const overwrites = (await dirtyIncoming(range)).filter((path) => !sameNow.has(path))
    return { kind: 'conflict', paths: [], overwrites }
  }

  async function localFilesAlreadyHere(
    commit: string,
    arriving: string[],
  ): Promise<Map<string, string>> {
    const local = arriving.filter(isPrivateInAnyCase)
    const found = new Map<string, string>()
    if (local.length === 0) return found
    const tree = ['--literal-pathspecs', 'ls-tree', '-z', commit, '--', ...local]
    for (const entry of await listPaths(tree)) {
      const tab = entry.indexOf('\t')
      const path = entry.slice(tab + 1)
      const hash = ['hash-object', `--path=${path}`, '--', join(root, path)]
      const here = await tryGit(root, hash, opts)
      if (here.ok && here.stdout.trim() === entry.slice(0, tab).split(' ')[2])
        found.set(path, entry)
    }
    return found
  }

  function filesTakenAway(): Promise<string[]> {
    takenAway ??= readTakenAway().catch((error) => {
      takenAway = null
      throw error
    })
    return takenAway
  }

  async function readTakenAway(): Promise<string[]> {
    const file = await takenAwayFile()
    let names: unknown
    try {
      names = JSON.parse(await readFile(file, 'utf8'))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    }
    recoveryRecorded = true
    const paths = (value: unknown): value is string[] =>
      Array.isArray(value) && value.every((name) => typeof name === 'string')
    if (paths(names)) return names
    if (
      typeof names === 'object' &&
      names !== null &&
      'target' in names &&
      typeof names.target === 'string' &&
      'paths' in names &&
      paths(names.paths)
    ) {
      const head = await runGit(root, ['rev-parse', 'HEAD'], opts)
      if (head === names.target) return []
      const candidates = new Set(names.paths)
      return (await missingFromHead()).filter((path) => candidates.has(path))
    }
    console.error(
      '[git] the list of files to put back is unreadable; every missing file is put back',
    )
    return missingFromHead()
  }

  async function keepTakenAway(names: string[], target?: string): Promise<void> {
    const file = await takenAwayFile()
    try {
      if (!names.length) await rm(file, { force: true })
      else {
        const temp = file + '.' + randomUUID()
        const record = target ? { target, paths: names } : names
        try {
          await writeFile(temp, JSON.stringify(record), { flag: 'wx' })
          await rename(temp, file)
        } finally {
          await rm(temp, { force: true })
        }
      }
    } catch (error) {
      throw new PullRefusedError(`Cannot save pull recovery information: ${String(error)}`)
    }
    recoveryRecorded = names.length > 0
    takenAway = Promise.resolve(names)
  }

  async function missingFromHead(): Promise<string[]> {
    return listPaths(['diff', '--name-only', '--no-renames', '--diff-filter=D', '-z', 'HEAD'])
  }

  async function putBackTaken(): Promise<void> {
    const taken = new Set(await filesTakenAway())
    if (taken.size === 0) {
      if (recoveryRecorded) await keepTakenAway([])
      return
    }
    const stillMissing = async () => (await missingFromHead()).filter((path) => taken.has(path))
    const missing = await stillMissing()
    if (missing.length > 0 && !(await operationBlocked())) {
      await unstage(missing)
      await copyFromIndex(missing).catch((error) => console.error('[git] put back failed:', error))
    }
    await keepTakenAway(missing.length === 0 ? [] : await stillMissing())
    const reason = await takenAwayReason()
    if (reason !== null) throw new PullRefusedError(reason)
  }

  async function unstageLocalFiles(): Promise<void> {
    const staged = await listPaths([
      'diff',
      '--cached',
      '--name-only',
      '--no-renames',
      '--diff-filter=d',
      '-z',
    ])
    const local = staged.filter(isPrivateInAnyCase)
    if (local.length > 0 && !(await operationBlocked())) await unstage(local)
  }

  async function unstage(paths: string[]): Promise<void> {
    if (paths.length === 0) return
    const args = ['reset', '-q', '--pathspec-from-file=-', '--pathspec-file-nul', 'HEAD']
    await tryGit(root, ['--literal-pathspecs', ...args], { ...opts, input: paths.join('\0') })
  }

  async function copyFromIndex(paths: string[]): Promise<void> {
    const scratch = await mkdtemp(join(tmpdir(), 'holi-put-back-'))
    try {
      const written = await tryGit(
        root,
        ['checkout-index', '-z', '--stdin', `--prefix=${scratch}/`],
        { ...opts, input: paths.join('\0') },
      )
      for (const path of written.ok ? paths : []) {
        await rmdir(join(root, path)).catch(() => {})
        if ((await inThePlaceOf(path)) !== null) continue
        await cp(join(scratch, path), join(root, path), {
          force: false,
          mode: constants.COPYFILE_EXCL,
          recursive: true,
          verbatimSymlinks: true,
        }).catch((error) => console.error('[git] a file could not be put back:', error))
      }
    } finally {
      await rm(scratch, { recursive: true, force: true })
    }
  }

  async function inThePlaceOf(path: string): Promise<string | null> {
    const parts = path.split('/')
    for (let depth = 1; depth <= parts.length; depth++) {
      const place = parts.slice(0, depth).join('/')
      const entry = await lstat(join(root, place)).catch(() => null)
      if (entry === null) return null
      if (depth === parts.length) return entry.isDirectory() ? `${place}/` : null
      if (!entry.isDirectory()) return place
    }
    return null
  }

  async function takenAwayReason(): Promise<string | null> {
    const taken = await filesTakenAway()
    if (taken.length === 0) return null
    const places = (await Promise.all(taken.map(inThePlaceOf))).filter((place) => place !== null)
    const advice =
      places.length === 0
        ? ''
        : `. In their place now: ${[...new Set(places)].join(', ')}. Move that out of the vault to go on`
    return `a pull stopped halfway and could not put these files back, so changes stay uncommitted until it can: ${taken.join(', ')}${advice}`
  }

  async function requireNothingTakenAway(): Promise<void> {
    const reason = await takenAwayReason()
    if (reason !== null) throw new BranchRefusedError(reason)
  }

  function directoryRenamesFor(arriving: string[]): string[] {
    return arriving.some(isPrivateInAnyCase) ? ['-c', 'merge.directoryRenames=false'] : []
  }

  async function computeMerge(
    ours: string,
    theirs: string,
    arriving: string[],
    runStep: MergeStep,
  ): Promise<ComputedMerge> {
    const args = ['--write-tree', '-z', '--no-messages', 'HEAD', theirs]
    const merged = await runStep('merge-tree', args, directoryRenamesFor(arriving))
    if (merged.code === GIT_USAGE_ERROR)
      throw new PullRefusedError(
        'Git 2.38 or newer is needed to merge. Update git on this computer to resume sync',
      )
    const result = MERGE_TREE_RESULT.exec(merged.stdout)
    if (merged.code > 1 || result === null) throw mergeFailed('merge-tree', merged)
    const entries = (result[2] ?? '').split('\0').filter((entry) => entry !== '')
    const settled = await settleInTree(result[1] ?? '', stagesOf(entries))
    const open = new Set(settled.conflicts)
    return { ours, theirs, ...settled, stages: entries.filter((entry) => open.has(pathOf(entry))) }
  }

  function mergeFailed(command: string, outcome: GitOutcome): PullRefusedError {
    const { message, stderr } = commandFailed(command, outcome)
    return new PullRefusedError(`cannot merge: ${message}`, stderr)
  }

  async function commitTree(args: string[], runStep: MergeStep): Promise<string> {
    const signs = await tryGit(root, ['config', '--type=bool', '--get', 'commit.gpgSign'], opts)
    const signing = signs.stdout.trim() === 'true' ? ['-S'] : []
    const commit = await runStep('commit-tree', [...signing, ...args], await identityArgs())
    if (!commit.ok) throw mergeFailed('commit-tree', commit)
    return commit.stdout.trim()
  }

  async function settleInTree(
    tree: string,
    stages: ConflictStages,
  ): Promise<{ tree: string; conflicts: string[] }> {
    const conflicts: string[] = []
    for (const [path, s] of stages) {
      if (!keepsChangeOverDelete(path, s) || !(await isBlobIn(tree, path))) conflicts.push(path)
    }
    const memories = conflicts.filter(isSharedMemoryPath)
    if (!conflicts.includes(MEMORY_INDEX) || memories.some((path) => path !== MEMORY_INDEX))
      return { tree, conflicts }
    return {
      tree: await withMemoryIndex(tree),
      conflicts: conflicts.filter((path) => path !== MEMORY_INDEX),
    }
  }

  async function isBlobIn(tree: string, path: string): Promise<boolean> {
    const args = ['--literal-pathspecs', 'ls-tree', '-z', tree, '--', path]
    return (await runGit(root, args, opts)).split(' ')[1] === 'blob'
  }

  async function withMemoryIndex(tree: string): Promise<string> {
    const scratch = await mkdtemp(join(tmpdir(), 'holi-merge-'))
    try {
      const files = join(scratch, 'files')
      const git = (args: string[], input?: string) =>
        runGit(root, args, {
          ...opts,
          env: { ...opts.env, GIT_INDEX_FILE: join(scratch, 'index') },
          input,
        })
      await git(['read-tree', tree])
      const memories = await git(['ls-files', '-z', '--', dirname(MEMORY_INDEX)])
      await git(['checkout-index', '-z', '--stdin', `--prefix=${files}/`], memories)
      await writeMemoryIndex(files)
      const blob = await git([
        'hash-object',
        '-w',
        `--path=${MEMORY_INDEX}`,
        join(files, MEMORY_INDEX),
      ])
      await git([
        'update-index',
        '--add',
        '--replace',
        '--cacheinfo',
        `100644,${blob},${MEMORY_INDEX}`,
      ])
      return await git(['write-tree'])
    } finally {
      await rm(scratch, { recursive: true, force: true })
    }
  }

  async function gitFile(name: string): Promise<string> {
    return resolvePath(root, await runGit(root, ['rev-parse', '--git-path', name], opts))
  }

  async function openInTree(merge: ComputedMerge): Promise<PullResult> {
    const { ours, theirs, tree, conflicts, stages } = merge
    const problem = await ignoreFileProblem()
    if (problem !== null)
      throw new PullRefusedError(
        `cannot reconcile: ${problem}. Make it a readable file with your ignore rules first`,
      )
    const refs = await tryGit(root, ['config', '--get', 'extensions.refStorage'], opts)
    if (refs.stdout.trim().toLowerCase() === 'reftable')
      throw new PullRefusedError(
        'cannot reconcile: this clone keeps its git references as a reftable, which Holi cannot open a merge in. Settle the conflict with git in a terminal',
      )
    const branch = await currentBranch()
    const opening = { ours, theirs, tree, conflicts, id: randomUUID() }
    try {
      return await holdingHead(root, ours, opts, async () => {
        if (await operationBlocked()) return { kind: 'conflict', paths: [] }
        const moving = new Set(await namesBetween(ours, tree))
        const deletedHere = (await missingFromHead()).filter(
          (path) => moving.has(path) && !isPrivateInAnyCase(path),
        )
        if (deletedHere.length > 0) return { kind: 'conflict', paths: conflicts, deletedHere }
        await recordOwnMerge(opening, [])
        await tryGit(root, ['update-index', '-q', '--refresh'], opts)
        let step = await tryGit(root, ['read-tree', '-m', '-u', ours, tree], opts)
        const refused = !step.ok && MOVED_NOTHING.test(step.stderr)
        if (step.ok) {
          const cleared = conflicts.map((path) => `0 ${'0'.repeat(ours.length)}\t${path}`)
          const input = [...cleared, ...stages].join('\0')
          step = await tryGit(root, ['update-index', '-z', '--index-info'], { ...opts, input })
        }
        if (step.ok) {
          const message = `Merge remote-tracking branch 'origin/${branch}'\n`
          await writeFile(await gitFile('MERGE_MSG'), message)
          await writeFile(await gitFile('MERGE_MODE'), '')
          await writeFile(await gitFile('MERGE_HEAD'), `${theirs}\n`)
          await recordOwnMerge(opening, null).catch((error) =>
            console.error('[git] the opened merge was not marked as whole:', error),
          )
          return { kind: 'conflict', paths: conflicts }
        }
        const restored = refused
          ? await runGit(root, ['update-ref', '-d', OWN_MERGE], opts).then(() => [])
          : await withScratchIndex(async (git) => {
              const halfway = { ...opening, inPlace: false, movingBeside: [] }
              const { changed, unwritten } = await workSince(halfway, ours, git)
              await takeBack(halfway, ours, changed, unwritten, git)
              return unwritten
            })
        const failed = mergeFailed('read-tree', step)
        if (restored.length > 0)
          throw new PullRefusedError(
            `${failed.message}. Put back whole: ${restored.join(', ')}`,
            failed.stderr,
          )
        const overwrites = await dirtyIncoming(`${ours}...${theirs}`)
        if (overwrites.length > 0) return { kind: 'conflict', paths: conflicts, overwrites }
        throw failed
      })
    } catch (error) {
      if (error instanceof HeadMovedError) {
        if (error.locked !== null) throw new PullRefusedError(error.locked)
        return { kind: 'conflict', paths: [] }
      }
      if (error instanceof GitError) throw new PullRefusedError(error.message, error.stderr)
      throw error
    }
  }

  async function recordOwnMerge(
    merge: Omit<OwnMerge, 'inPlace' | 'movingBeside'>,
    movingBeside: string[] | null,
  ): Promise<void> {
    const { ours, theirs, tree, conflicts, id } = merge
    const args = ['commit-tree', tree, '-p', ours, '-p', theirs]
    const input = JSON.stringify({ id, conflicts, movingBeside })
    const oid = await runGit(root, [...(await identityArgs()), ...args], { ...opts, input })
    await runGit(root, ['update-ref', OWN_MERGE, oid], opts)
  }

  async function ownMerge(): Promise<OwnMerge | null> {
    const recorded = await tryGit(root, ['rev-parse', '--verify', '--quiet', OWN_MERGE], opts)
    if (recorded.code === 1) return null
    if (!recorded.ok) throw commandFailed('rev-parse', recorded)
    const oid = recorded.stdout.trim()
    const raw = await runGit(root, ['cat-file', 'commit', oid], opts)
    const [ours = '', theirs = ''] = rawCommitParents(raw)
    const merging = (await readFile(await gitFile('MERGE_HEAD'), 'utf8').catch(() => '')).trim()
    if (merging !== '' && merging !== theirs) return null
    const inPlace = merging === theirs
    if (!inPlace) {
      const current = await runGit(root, ['rev-parse', 'HEAD'], opts)
      if ((await isAncestor(theirs, current)) && (await isAncestor(ours, current))) {
        await tryGit(root, ['update-ref', '-d', OWN_MERGE, oid], opts)
        return null
      }
    }
    const tree = raw.slice('tree '.length, raw.indexOf('\n'))
    const kept = JSON.parse(raw.slice(raw.indexOf('\n\n'))) as Pick<
      OwnMerge,
      'id' | 'conflicts' | 'movingBeside'
    >
    return { ours, theirs, tree, inPlace, ...kept }
  }

  async function onOwnMerge<T>(
    work: (merge: OwnMerge, head: string, git: ScratchGit) => Promise<T>,
  ): Promise<T | { kind: 'no-merge' } | { kind: 'busy'; locked: string | null }> {
    const head = await runGit(root, ['rev-parse', 'HEAD'], opts)
    const attempt = () =>
      withScratchIndex(async (git) => {
        const merge = await ownMerge()
        return merge === null ? { kind: 'no-merge' as const } : work(merge, head, git)
      })
    try {
      return await holdingHead(root, head, opts, () => attempt().catch(attempt))
    } catch (error) {
      if (error instanceof HeadMovedError) return { kind: 'busy', locked: error.locked }
      throw error
    }
  }

  async function lostByAbort(): Promise<string[]> {
    const merge = await ownMerge()
    if (merge === null) return []
    const current = await runGit(root, ['rev-parse', 'HEAD'], opts)
    return withScratchIndex(async (git) => (await workSince(merge, current, git)).inConflicts)
  }

  async function abortMerge(agreed: readonly string[]): Promise<AbortResult> {
    return onOwnMerge(async (merge, head, git): Promise<AbortResult> => {
      const { changed, inConflicts, unwritten } = await workSince(merge, head, git)
      if (inConflicts.some((path) => !agreed.includes(path)))
        return { kind: 'loses', paths: inConflicts }
      const discarded = new Set(inConflicts)
      const leave = changed.filter((path) => !discarded.has(path))
      await takeBack(merge, head, leave, unwritten, git)
      return { kind: 'aborted', ...(unwritten.length === 0 ? {} : { restored: unwritten }) }
    })
  }

  async function forgetDroppedMerge(): Promise<void> {
    await onOwnMerge(async (merge, head, git) => {
      if (merge.inPlace) return
      const { changed, inConflicts, fromMerge, unwritten } = await workSince(merge, head, git)
      const texts = inConflicts.map((path) => readFile(join(root, path), 'utf8').catch(() => ''))
      const marked = (await Promise.all(texts)).some((text) => CONFLICT_MARKER.test(text))
      if (fromMerge.length + unwritten.length === 0 && !marked)
        await takeBack(merge, head, changed, unwritten, git)
    })
  }

  async function withScratchIndex<T>(work: (git: ScratchGit) => Promise<T>): Promise<T> {
    const scratch = await mkdtemp(join(tmpdir(), 'holi-merge-'))
    const env = { ...opts.env, GIT_INDEX_FILE: join(scratch, 'index') }
    try {
      return await work((args, input) => runGit(root, args, { ...opts, env, input }))
    } finally {
      await rm(scratch, { recursive: true, force: true })
    }
  }

  async function namesBetween(from: string, to: string): Promise<string[]> {
    return listPaths(['diff', '--name-only', '--no-renames', '-z', from, to])
  }

  async function touchedBy({ ours, tree, conflicts }: OwnMerge): Promise<string[]> {
    return [...new Set([...(await namesBetween(ours, tree)), ...conflicts])]
  }

  async function workSince(merge: OwnMerge, head: string, git: ScratchGit): Promise<WorkSince> {
    const { tree, conflicts, inPlace, movingBeside } = merge
    const brought = await touchedBy(merge)
    const folders = await Promise.all(
      brought.map((path) =>
        lstat(join(root, path)).then(
          (entry) => entry.isDirectory(),
          () => false,
        ),
      ),
    )
    const files = brought.filter((_, index) => !folders[index])
    await git(['read-tree', head])
    await git(['update-index', '-z', '--add', '--remove', '--replace', '--stdin'], files.join('\0'))
    const here = await git(['write-tree'])
    const notMerged = new Set(await namesBetween(tree, here))
    const notHead = await namesBetween(head, here)
    const changed: string[] = []
    const unwritten: string[] = []
    for (const path of notHead.filter((name) => notMerged.has(name))) {
      const byGit =
        !inPlace &&
        movingBeside !== null &&
        !movingBeside.includes(path) &&
        (await isUnwritten(path, [head, tree]))
      ;(byGit ? unwritten : changed).push(path)
    }
    return {
      changed,
      unwritten,
      inConflicts: (head === merge.ours ? changed : notHead).filter((path) =>
        conflicts.includes(path),
      ),
      fromMerge: notHead.filter((path) => !notMerged.has(path)),
    }
  }

  async function isUnwritten(path: string, versions: string[]): Promise<boolean> {
    const entry = await lstat(join(root, path)).catch(() => null)
    if (entry === null) return true
    if (!entry.isFile()) return false
    if (entry.size === 0) return true
    const here = await readFile(join(root, path))
    for (const version of versions) {
      const blob = ['rev-parse', '--verify', '--quiet', `${version}:${path}`]
      const oid = await tryGit(root, blob, opts)
      if (!oid.ok) continue
      const whole = await gitBytes(['cat-file', '--filters', `--path=${path}`, oid.stdout.trim()])
      if (whole.length > here.length && whole.subarray(0, here.length).equals(here)) return true
    }
    return false
  }

  async function gitBytes(args: string[]): Promise<Buffer> {
    const env = { ...process.env, LC_ALL: 'C', ...opts.env }
    return new Promise((resolve, reject) => {
      execFile(
        opts.gitPath ?? 'git',
        args,
        { cwd: root, env, encoding: 'buffer', maxBuffer: MAX_BUFFER },
        (error, stdout, stderr) =>
          error === null
            ? resolve(stdout)
            : reject(
                commandFailed(args[0], { ok: false, code: 1, stdout: '', stderr: `${stderr}` }),
              ),
      )
    })
  }

  async function takeBack(
    merge: OwnMerge,
    head: string,
    leave: string[],
    broken: string[],
    git: ScratchGit,
  ): Promise<void> {
    const brought = new Set(await touchedBy(merge))
    const staged = async (against: string) =>
      new Set(
        await listPaths([
          'diff',
          '--cached',
          '--no-renames',
          '--diff-filter=AMT',
          '--name-only',
          '-z',
          against,
        ]),
      )
    const outsideHead = await staged(head)
    const outsideMerge = await staged(merge.tree)
    const dirty = await listPaths(['diff', '--name-only', '--no-renames', '-z'])
    const unique = dirty.find(
      (path) => brought.has(path) && outsideHead.has(path) && outsideMerge.has(path),
    )
    if (unique !== undefined)
      throw new Error(`Save the staged version of ${unique} before abandoning the merge.`)
    await recordOwnMerge(merge, leave)
    await runGit(root, ['merge', '--quit'], opts)
    if (leave.length > 0) {
      const args = ['--literal-pathspecs', 'ls-tree', '-z', head, '--', ...leave]
      const cleared = leave.map((path) => `0 ${'0'.repeat(head.length)}\t${path}`)
      const input = [...cleared, ...(await listPaths(args))].join('\0')
      await git(['update-index', '-z', '--index-info'], input)
    }
    try {
      await git(['read-tree', '-m', '-u', await git(['write-tree']), head])
    } catch (error) {
      let movingBeside = leave
      if (error instanceof GitError && MOVED_NOTHING.test(error.stderr)) {
        movingBeside = (await touchedBy(merge)).filter((path) => !broken.includes(path))
        await recordOwnMerge(merge, movingBeside)
      }
      throw await leftHalfway({ ...merge, inPlace: false, movingBeside }, head, error)
    }
    if (brought.size > 0)
      await runGit(
        root,
        [
          '--literal-pathspecs',
          'reset',
          '-q',
          head,
          '--pathspec-from-file=-',
          '--pathspec-file-nul',
        ],
        { ...opts, input: [...brought].join('\0') },
      )
    await tryGit(root, ['update-index', '-q', '--refresh'], opts)
    const untouched = new Set(leave)
    const missing = async () =>
      (await missingFromHead()).filter((path) => brought.has(path) && !untouched.has(path))
    const gone = await missing()
    if (gone.length > 0) {
      await copyFromIndex(gone)
      const stillGone = await missing()
      if (stillGone.length > 0) throw await notPutBack(merge, stillGone, '')
    }
    await runGit(root, ['update-ref', '-d', OWN_MERGE], opts)
  }

  async function leftHalfway(merge: OwnMerge, head: string, error: unknown): Promise<unknown> {
    if (!(error instanceof GitError)) return error
    const work = await withScratchIndex((git) => workSince(merge, head, git)).catch(() => null)
    if (work === null) return error
    const { unwritten, fromMerge } = work
    return notPutBack(merge, unwritten.length > 0 ? unwritten : fromMerge, error.stderr)
  }

  async function notPutBack(
    merge: OwnMerge,
    paths: string[],
    stderr: string,
  ): Promise<PullRefusedError> {
    const brought = new Set(await touchedBy(merge))
    const missing = (await missingFromHead()).filter((path) => brought.has(path))
    const found = await Promise.all(missing.map(inThePlaceOf))
    const places = [...new Set(found.filter((place) => place !== null))]
    if (places.length > 0)
      return new PullRefusedError(
        `In the way of a file from before the merge: ${places.join(', ')}. Move that out of the vault, then abandon again`,
      )
    const names = paths.length === 0 ? 'every file' : paths.slice(0, 3).join(', ')
    const more = paths.length > 3 ? ` and ${paths.length - 3} more` : ''
    const said = /^(?:error|fatal): (.+)$/m.exec(stderr)?.[1] ?? 'still missing'
    return new PullRefusedError(
      `Git could not put back ${names}${more}: ${said}. The merge is left halfway, and nothing is committed until it is out`,
    )
  }

  function keepsChangeOverDelete(path: string, stages: Set<string>): boolean {
    if (path === MEMORY_INDEX) return false
    const bundle = appBundleOf(path)
    if (bundle !== null && isAppDataPath(path.slice(bundle.length + 1))) return false
    return stages.has('1') && stages.has('2') !== stages.has('3')
  }

  async function listPaths(args: string[]): Promise<string[]> {
    const result = await tryGit(root, args, opts)
    if (!result.ok) throw new GitError('Cannot list merge paths', result.code, result.stderr)
    return result.stdout.split('\0').filter((path) => path !== '')
  }

  async function arrivingIn(range: string): Promise<string[]> {
    return listPaths(['diff', '--name-only', '--no-renames', '--diff-filter=d', '-z', range])
  }

  async function lostToMerge(arriving: string[]): Promise<{
    localOnly: string[]
    deletedHere: string[]
    restored: string[]
    deleted: Set<string>
    replaces: boolean
  }> {
    const deleted = new Set(await missingFromHead())
    const restored = arriving.filter((path) => deleted.has(path) && isPrivateInAnyCase(path))
    const deletedHere = arriving.filter((path) => deleted.has(path) && !isPrivateInAnyCase(path))
    const inTheWay = await untrackedInTheWay(arriving)
    const ignored = await ignoredInTheWay(inTheWay)
    const localOnly = inTheWay.filter(
      (path) => isPrivateInAnyCase(path) || (ignored.has(path) && !isOsJunk(path)),
    )
    return { localOnly, deletedHere, restored, deleted, replaces: inTheWay.length > 0 }
  }

  async function ignoredInTheWay(paths: string[]): Promise<Set<string>> {
    if (paths.length === 0) return new Set()
    const result = await tryGit(root, ['check-ignore', '--no-index', '-z', '--stdin'], {
      ...opts,
      input: paths.map((path) => './' + path + '\0').join(''),
    })
    if (!result.ok && result.code !== 1)
      throw new PullRefusedError(
        'cannot pull: git could not check which files are ignored: ' + paths.join(', '),
        result.stderr,
      )
    return new Set(result.stdout.split('\0').map((path) => path.slice(2)))
  }

  function isOsJunk(path: string): boolean {
    return OS_JUNK_FILES.includes(path.slice(path.lastIndexOf('/') + 1))
  }

  async function untrackedInTheWay(arriving: string[]): Promise<string[]> {
    const found = new Set<string>()
    const kinds = new Map<string, 'folder' | 'file' | 'nothing'>()
    const kindOf = async (path: string) => {
      const kind =
        kinds.get(path) ??
        (await lstat(join(root, path)).then(
          (entry) => (entry.isDirectory() ? 'folder' : 'file'),
          (error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return 'nothing'
            throw error
          },
        ))
      kinds.set(path, kind)
      return kind
    }
    for (const path of arriving) {
      const parts = path.split('/')
      for (let depth = 1; depth <= parts.length; depth++) {
        const place = parts.slice(0, depth).join('/')
        const kind = await kindOf(place)
        if (kind === 'nothing') break
        if (kind === 'file') {
          found.add(place)
          break
        }
        if (depth < parts.length) continue
        for (const file of await filesUnder(place)) found.add(file)
      }
    }
    if (found.size === 0) return []
    const fold = await pathFolder()
    const tracked = new Set((await listPaths(['ls-files', '-z'])).map(fold))
    return [...found].filter((path) => !tracked.has(fold(path)))
  }

  async function filesUnder(folder: string): Promise<string[]> {
    const entries = await readdir(join(root, folder), { withFileTypes: true })
    const nested = entries.map((entry) => {
      const path = `${folder}/${entry.name}`
      return entry.isDirectory() ? filesUnder(path) : [path]
    })
    return (await Promise.all(nested)).flat()
  }

  async function pathFolder(): Promise<(path: string) => string> {
    const args = ['config', '--type=bool', '--get', 'core.ignoreCase']
    const ignoresCase = (await tryGit(root, args, opts)).stdout.trim() === 'true'
    return ignoresCase ? (path) => path.normalize('NFC').toLowerCase() : (path) => path
  }

  async function dirtyIncoming(range: string): Promise<string[]> {
    const fold = await pathFolder()
    const changed = ['diff', '--name-only', '--no-renames', '-z', range]
    const incoming = new Set((await listPaths(changed).catch(() => [])).map(fold))
    const dirty = await status()
      .then((s) => s.dirtyPaths)
      .catch(() => [])
    return dirty.filter((p) => incoming.has(fold(p)))
  }

  function pathOf(entry: string): string {
    return entry.slice(entry.indexOf('\t') + 1)
  }

  function stagesOf(entries: string[]): ConflictStages {
    const stages: ConflictStages = new Map()
    for (const entry of entries) {
      const path = pathOf(entry)
      const stage = entry.slice(0, entry.indexOf('\t')).split(' ')[2] ?? ''
      stages.set(path, (stages.get(path) ?? new Set()).add(stage))
    }
    return stages
  }

  async function log(
    o: { path?: string; folder?: boolean; limit?: number } = {},
  ): Promise<Commit[]> {
    const args = ['--literal-pathspecs', 'log', '--numstat', '--format=%x1e%H%x1f%s%x1f%aI%x1f%an']
    if (o.limit !== undefined) args.push(`-n${o.limit}`)
    if (o.path !== undefined && o.folder === true) args.push('--', o.path)
    else if (o.path !== undefined) args.push('--raw', '--follow', '--', o.path)

    const raw = await runGit(root, args, opts).catch(() => '')

    const commits = raw
      .split('\x1e')
      .filter((record) => record.trim() !== '')
      .map((record) => {
        const [header = '', ...lines] = record.split('\n')
        const [sha = '', subject = '', date = '', author = ''] = header.split('\x1f')
        const raws = lines.filter((line) => line.startsWith(':'))
        const stats = lines.filter((line) => !line.startsWith(':'))
        const copied = raws.some((line) => line.split('\t')[0]?.split(' ').at(-1)?.startsWith('C'))

        let added = 0
        let removed = 0
        for (const line of stats) {
          const [a, r] = line.split('\t')
          if (a === undefined || r === undefined) continue
          added += Number(a) || 0
          removed += Number(r) || 0
        }

        return { commit: { sha: sha.trim(), subject, date, author, added, removed }, copied }
      })

    const birth = commits.findIndex((c) => c.copied)
    return (birth === -1 ? commits : commits.slice(0, birth + 1)).map((c) => c.commit)
  }

  async function revisionChanges(
    from: string,
    to: string,
    path: string,
    seen?: ReadonlyMap<string, string>,
  ) {
    const incomplete = (reason: 'history-unavailable' | 'limit') => ({
      complete: false,
      reason,
      changes: [] as { sha: string; path: string }[],
    })
    if (
      !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(from) ||
      !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(to)
    )
      return incomplete('history-unavailable')
    const started = Date.now()
    const deadline = started + 5000
    const outputLimit = 8 * 1024 * 1024
    let outputBytes = 0
    const git = async (args: string[], input?: string): Promise<GitOutcome> => {
      const timeout = deadline - Date.now()
      const remainingOutput = outputLimit - outputBytes
      if (timeout <= 0) throw new GitResourceError('time')
      if (remainingOutput <= 0) throw new GitResourceError('output')
      const result = await runGitOnce(
        root,
        ['--no-replace-objects', '--literal-pathspecs', ...args],
        {
          ...opts,
          input,
          env: {
            ...opts.env,
            GIT_NO_REPLACE_OBJECTS: '1',
            GIT_NO_LAZY_FETCH: '1',
            GIT_TERMINAL_PROMPT: '0',
          },
          executionBudget: {
            maxBuffer: remainingOutput,
            timeout,
          },
        },
      )
      outputBytes += Buffer.byteLength(result.stdout) + Buffer.byteLength(result.stderr)
      return result
    }
    try {
      const base = await git(['cat-file', '-e', `${from}^{commit}`])
      const tip = await git(['cat-file', '-e', `${to}^{commit}`])
      const shallow = await git(['rev-parse', '--is-shallow-repository'])
      if (!base.ok || !tip.ok || !shallow.ok || shallow.stdout.trim() !== 'false')
        return incomplete('history-unavailable')
      const ancestry = await git(['merge-base', '--is-ancestor', from, to])
      if (!ancestry.ok) return incomplete('history-unavailable')
      const list = await git(['rev-list', '--topo-order', '--parents', to, `^${from}`, '--'])
      if (!list.ok) return incomplete('history-unavailable')
      const graph = new Map<string, string[]>()
      const addGraph = (text: string) => {
        for (const line of text.split('\n')) {
          if (!line) continue
          const [sha, ...parents] = line.split(' ')
          if (
            !sha ||
            ![sha, ...parents].every((oid) => /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(oid))
          )
            throw new GitHistoricalObjectError()
          graph.set(sha, parents)
        }
      }
      addGraph(list.stdout)
      const commits = new Set(graph.keys())
      const args = [
        'diff-tree',
        '--stdin',
        '--raw',
        '-z',
        '--no-renames',
        '--no-ext-diff',
        '-m',
        '-r',
        '--root',
      ]
      if (path !== '') args.push('--', path)
      const result = await git(args, [...commits].map((commit) => `${commit}\n`).join(''))
      if (!result.ok) return incomplete('history-unavailable')
      const pairs = new Map<string, { sha: string; path: string }>()
      const records = result.stdout.split('\0')
      let sha = ''
      for (let i = 0; i < records.length;) {
        if (Date.now() >= deadline) throw new GitResourceError('time')
        const header = records[i++]!
        if (!header) continue
        if (commits.has(header)) {
          sha = header
          continue
        }
        const fields = header.match(/^:(\d{6}) (\d{6}) [0-9a-f]+ [0-9a-f]+ [AMDT]$/)
        const changed = records[i++]
        if (!sha || !fields || !changed) return incomplete('history-unavailable')
        if ([fields[1], fields[2]].some((mode) => mode === '120000' || mode === '160000')) continue
        pairs.set(`${sha}\0${changed}`, { sha, path: changed })
      }
      const checkpoints = new Set<string>()
      for (const change of pairs.values()) {
        const checkpoint = seen?.get(change.path)
        if (checkpoint !== undefined) checkpoints.add(checkpoint)
      }
      if ([...checkpoints].some((checkpoint) => !graph.has(checkpoint))) {
        const earlier = await git(['rev-list', '--topo-order', '--parents', from, '--'])
        if (!earlier.ok) return incomplete('history-unavailable')
        addGraph(earlier.stdout)
      }
      const covered = new Set<string>()
      for (const checkpoint of checkpoints) {
        if (!graph.has(checkpoint)) return incomplete('history-unavailable')
        const visited = new Set<string>()
        const pending = [checkpoint]
        while (pending.length) {
          if (Date.now() >= deadline) throw new GitResourceError('time')
          const ancestor = pending.pop()!
          if (visited.has(ancestor)) continue
          visited.add(ancestor)
          for (const parent of graph.get(ancestor) ?? []) pending.push(parent)
        }
        for (const [key, change] of pairs) {
          if (seen?.get(change.path) === checkpoint && visited.has(change.sha)) covered.add(key)
        }
      }
      const changes = [...pairs].filter(([key]) => !covered.has(key)).map(([, change]) => change)
      if (Date.now() >= deadline) throw new GitResourceError('time')
      return { complete: true, reason: 'ok' as const, changes }
    } catch (error) {
      if (error instanceof GitResourceError) return incomplete('limit')
      return incomplete('history-unavailable')
    }
  }

  async function show(
    sha: string,
    path: string,
    executionBudget?: { maxBuffer: number; timeout: number },
    stdoutEncoding?: 'base64',
  ): Promise<string> {
    const readOpts = { ...opts, ...(executionBudget === undefined ? {} : { executionBudget }) }
    if (executionBudget !== undefined) {
      if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(sha)) throw new GitHistoricalObjectError()
      const endpoint = await tryGit(root, ['cat-file', '-t', sha], readOpts)
      if (!endpoint.ok) {
        if (isMissingObject(endpoint.stderr)) return ''
        throw new GitError(
          `git cat-file failed (${endpoint.code}): ${endpoint.stderr}`,
          endpoint.code,
          endpoint.stderr,
        )
      }
      if (!['commit', 'tree'].includes(endpoint.stdout.trim())) throw new GitHistoricalObjectError()
      const pathType = await tryGit(root, ['cat-file', '-t', `${sha}:${path}`], readOpts)
      if (!pathType.ok) {
        if (isMissingObject(pathType.stderr)) throw new GitHistoricalPathMissingError()
        throw new GitError(
          `git cat-file failed (${pathType.code}): ${pathType.stderr}`,
          pathType.code,
          pathType.stderr,
        )
      }
      if (pathType.stdout.trim() !== 'blob') throw new GitHistoricalPathMissingError()
    }
    const res = await tryGit(root, ['show', '--end-of-options', `${sha}:${path}`], {
      ...readOpts,
      stdoutEncoding,
    })
    if (!res.ok) {
      throw new GitError(
        `git show ${sha}:${path} failed (${res.code}): ${res.stderr.split('\n')[0] ?? ''}`,
        res.code,
        res.stderr,
      )
    }
    return res.stdout
  }

  async function receiptMatchesBytes(
    revision: string,
    path: string,
    bytes: Buffer,
  ): Promise<boolean> {
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(revision)) return false
    if (
      path === '' ||
      path.startsWith('/') ||
      path.includes('\\') ||
      path.split('/').some((part) => !part || part === '.' || part === '..')
    )
      return false
    const deadline = Date.now() + 5000
    let remaining = 8 * 1024 * 1024
    const env = {
      ...opts.env,
      GIT_NO_REPLACE_OBJECTS: '1',
      GIT_NO_LAZY_FETCH: '1',
      GIT_TERMINAL_PROMPT: '0',
    }
    const run = async (args: string[], input?: Buffer) => {
      const timeout = deadline - Date.now()
      if (timeout <= 0) throw new GitResourceError('time')
      const result = await runGitOnce(root, args, {
        ...opts,
        input,
        env,
        executionBudget: { maxBuffer: remaining, timeout },
      })
      remaining -= Buffer.byteLength(result.stdout) + Buffer.byteLength(result.stderr)
      if (remaining < 0) throw new GitResourceError('output')
      return result
    }
    try {
      const endpoint = await run(['--no-replace-objects', 'cat-file', '-e', `${revision}^{commit}`])
      if (!endpoint.ok) return false
      const tree = await run([
        '--no-replace-objects',
        '--literal-pathspecs',
        'ls-tree',
        '-z',
        revision,
        '--',
        path,
      ])
      if (!tree.ok) return false
      const record = tree.stdout.split('\0').find((entry) => entry.endsWith(`\t${path}`))
      if (record === undefined) return false
      const match = /^(100644|100755) blob ([0-9a-f]{40,64})\t/.exec(record)
      if (!match) return false
      const blob = await run(
        ['--no-replace-objects', 'hash-object', '--no-filters', '--stdin'],
        bytes,
      )
      return blob.ok && blob.stdout.trim().toLowerCase() === match[2]!.toLowerCase()
    } catch {
      return false
    }
  }

  async function commit(sha: string): Promise<Commit | null> {
    if (!/^[0-9a-f]{4,64}$/i.test(sha)) throw new Error('Invalid commit SHA')
    const resolved = await tryGit(
      root,
      ['rev-parse', '--verify', '--end-of-options', `${sha}^{commit}`],
      opts,
    )
    if (!resolved.ok || !/^[0-9a-f]{40,64}$/i.test(resolved.stdout.trim())) return null
    const fullSha = resolved.stdout.trim()
    const raw = await runGit(
      root,
      ['log', '--no-walk', '--numstat', '--format=%H%x1f%s%x1f%aI%x1f%an', fullSha],
      opts,
    )
    const [header = '', ...stats] = raw.split('\n')
    if (!header) return null
    const [actualSha = '', subject = '', date = '', author = ''] = header.split('\x1f')
    if (actualSha.toLowerCase() !== fullSha.toLowerCase()) return null
    let added = 0
    let removed = 0
    for (const line of stats) {
      const [a, r] = line.split('\t')
      if (a !== undefined && r !== undefined) {
        added += Number(a) || 0
        removed += Number(r) || 0
      }
    }
    return { sha: actualSha, subject, date, author, added, removed }
  }

  async function changedFiles(sha: string): Promise<string[]> {
    if (!/^[0-9a-f]{40,64}$/i.test(sha)) throw new Error('Invalid commit SHA')
    const result = await tryGit(
      root,
      ['diff-tree', '--no-commit-id', '--name-only', '-z', '-r', '--root', sha],
      opts,
    )
    if (!result.ok) {
      throw new GitError(
        `git diff-tree failed (${result.code}): ${result.stderr.split('\n')[0] ?? ''}`,
        result.code,
        result.stderr,
      )
    }
    return result.stdout.split('\0').filter((path) => path !== '')
  }

  async function commitFiles(limit: number): Promise<{ sha: string; files: string[] }[]> {
    const raw = await runGit(
      root,
      ['log', `-n${limit}`, '-z', '--name-only', '--format=%x1e%H'],
      opts,
    ).catch(() => '')
    return raw
      .split('\x1e')
      .filter((record) => record !== '')
      .map((record) => {
        const [sha = '', ...rest] = record.split('\0')
        const files = rest.map((p) => p.replace(/^\n/, '')).filter((p) => p !== '')
        return { sha: sha.trim(), files }
      })
  }

  async function probeHead(readOpts: RunOpts): Promise<{
    kind: 'commit' | 'unborn' | 'unavailable'
    sha?: string
    ref: GitOutcome
  }> {
    const budget = readOpts.executionBudget
    const deadline = budget === undefined ? undefined : Date.now() + budget.timeout
    let outputRemaining = budget?.maxBuffer
    const run = async (args: string[]): Promise<GitOutcome> => {
      let commandOpts = readOpts
      if (budget !== undefined) {
        const timeout = (deadline ?? 0) - Date.now()
        if (timeout <= 0) throw new GitResourceError('time')
        commandOpts = {
          ...readOpts,
          executionBudget: {
            timeout,
            maxBuffer: Math.max(1, outputRemaining ?? budget.maxBuffer),
          },
        }
      }
      const result = await tryGit(root, args, commandOpts)
      if (outputRemaining !== undefined) {
        outputRemaining -= Buffer.byteLength(result.stdout) + Buffer.byteLength(result.stderr)
        if (outputRemaining < 0) throw new GitResourceError('output')
      }
      return result
    }

    const ref = await run(['rev-parse', '--verify', 'HEAD'])
    if (ref.ok) {
      const sha = ref.stdout.trim()
      if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(sha)) return { kind: 'unavailable', ref }
      const object = await run(['cat-file', '-e', `${sha}^{commit}`])
      return object.ok ? { kind: 'commit', sha, ref } : { kind: 'unavailable', ref }
    }

    const symbolic = await run(['symbolic-ref', '--quiet', 'HEAD'])
    const workTree = await run(['rev-parse', '--is-inside-work-tree'])
    if (!symbolic.ok || !workTree.ok || workTree.stdout.trim() !== 'true')
      return { kind: 'unavailable', ref }
    const branch = symbolic.stdout.trim()
    if (!/^refs\/heads\/[^\s]+$/.test(branch)) return { kind: 'unavailable', ref }
    const valid = await run(['check-ref-format', branch])
    const refExists = await run(['show-ref', '--verify', '--quiet', branch])
    return valid.ok && !refExists.ok && refExists.code === 1
      ? { kind: 'unborn', ref }
      : { kind: 'unavailable', ref }
  }

  async function historicalHead(): Promise<
    { kind: 'commit'; sha: string } | { kind: 'unborn' } | { kind: 'unavailable' }
  > {
    try {
      const result = await probeHead({
        ...opts,
        env: {
          ...opts.env,
          GIT_NO_REPLACE_OBJECTS: '1',
          GIT_NO_LAZY_FETCH: '1',
          GIT_TERMINAL_PROMPT: '0',
        },
        executionBudget: { maxBuffer: 65536, timeout: 1000 },
      })
      return result.kind === 'commit' ? { kind: 'commit', sha: result.sha! } : { kind: result.kind }
    } catch {
      return { kind: 'unavailable' }
    }
  }

  async function isAncestor(ancestor: string, descendant: string): Promise<boolean> {
    if (
      !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(ancestor) ||
      !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(descendant)
    ) {
      throw new GitHistoricalObjectError()
    }
    const deadline = Date.now() + 1000
    const verify = async (sha: string) => {
      const type = await readGitEvidence(
        root,
        ['cat-file', '-t', sha],
        {
          ...opts,
          env: { ...opts.env, GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' },
        },
        deadline,
      )
      if (type !== 'commit') throw new GitEvidenceCommandError(1)
    }
    await verify(ancestor)
    await verify(descendant)
    try {
      await readGitEvidence(
        root,
        ['merge-base', '--is-ancestor', ancestor, descendant],
        {
          ...opts,
          env: { ...opts.env, GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' },
        },
        deadline,
      )
      return true
    } catch (error) {
      if (error instanceof GitEvidenceCommandError && error.code === 1) return false
      throw error
    }
  }

  async function head(): Promise<string | null> {
    const result = await probeHead(opts)
    if (result.kind === 'commit') return result.sha!
    if (result.kind === 'unborn') return null
    if (result.ref.ok) {
      throw new GitError(
        'Could not read repository HEAD.',
        1,
        'HEAD does not name an available commit.',
      )
    }
    throw new GitError('Could not read repository HEAD.', result.ref.code, result.ref.stderr)
  }

  async function gitObjectType(id: string, readOpts: RunOpts): Promise<'commit' | 'tree' | null> {
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(id)) return null
    const result = await tryGit(root, ['cat-file', '-t', id], readOpts)
    if (!result.ok) return null
    const type = result.stdout.trim()
    return type === 'commit' || type === 'tree' ? type : null
  }

  async function rangeFiles(
    from: string,
    to: string,
    executionBudget?: { maxBuffer: number; timeout: number },
  ): Promise<RangeFile[]> {
    const readOpts = { ...opts, ...(executionBudget === undefined ? {} : { executionBudget }) }
    const fromType = await gitObjectType(from, readOpts)
    const toType = await gitObjectType(to, readOpts)
    if (fromType === null || toType === null) return []
    const range = `${from}..${to}`
    const stat = await tryGit(
      root,
      ['diff', '--numstat', '-z', '--no-color', '-M', range],
      readOpts,
    )
    const names = await tryGit(
      root,
      ['diff', '--name-status', '-z', '--no-color', '-M', range],
      readOpts,
    )
    if (!stat.ok || !names.ok) return []

    const counts = new Map<string, { added: number; removed: number }>()
    const statFields = stat.stdout.split('\0')
    for (let i = 0; i < statFields.length; i++) {
      const field = statFields[i]
      if (field === undefined || field === '') continue
      const first = field.indexOf('\t')
      const second = field.indexOf('\t', first + 1)
      if (first < 0 || second < 0) continue
      const addedText = field.slice(0, first)
      const removedText = field.slice(first + 1, second)
      const added = addedText === '-' ? 0 : Number(addedText)
      const removed = removedText === '-' ? 0 : Number(removedText)
      let path = field.slice(second + 1)
      if (path === '') {
        i += 2
        path = statFields[i] ?? ''
      }
      if (path !== '') counts.set(path, { added, removed })
    }

    const out: RangeFile[] = []
    const nameFields = names.stdout.split('\0')
    for (let i = 0; i < nameFields.length; i++) {
      const status = nameFields[i]
      if (status === undefined || status === '') continue
      const renamed = status.startsWith('R') || status.startsWith('C')
      const oldPath = renamed ? (nameFields[i + 1] ?? '') : ''
      const path = nameFields[renamed ? i + 2 : i + 1] ?? ''
      i += renamed ? 2 : 1
      if (path === '') continue
      const shown = shownPathOrNull(path)
      if (shown === null || (renamed && shownPathOrNull(oldPath) === null)) continue
      const count = counts.get(path) ?? { added: 0, removed: 0 }
      out.push({ path: shown, status, added: count.added, removed: count.removed })
    }
    return out
  }

  async function markedFiles(oid: string, remoteOid: string): Promise<string[]> {
    const range = remoteOid === '' ? oid : remoteOid + '..' + oid
    const merges = await runGit(root, ['rev-list', '--merges', range], opts)
    const candidates = new Set<string>()
    for (const merge of merges.split('\n').filter(Boolean)) {
      const combined = await listPaths([
        'diff-tree',
        '-r',
        '-c',
        '--no-commit-id',
        '--no-renames',
        '--name-only',
        '-z',
        merge,
      ])
      if (combined.length === 0) continue
      const moved = new Map<string, string>()
      if (merge !== oid) {
        const renames = await listPaths([
          'diff',
          '-M',
          '--diff-filter=R',
          '--name-status',
          '-z',
          merge,
          oid,
          '--',
        ])
        for (let i = 0; i < renames.length; i += 3) moved.set(renames[i + 1]!, renames[i + 2]!)
      }
      for (const path of combined) candidates.add(moved.get(path) ?? path)
    }
    const paths = [...candidates]
    const marked: string[] = []
    for (let i = 0; i < paths.length; i += 64) {
      const result = await tryGit(
        root,
        [
          '--literal-pathspecs',
          'grep',
          '--no-color',
          '--extended-regexp',
          '-I',
          '-l',
          '-z',
          '-e',
          '^<<<<<<<',
          '--and',
          '--not',
          '-e',
          '^<<<<<<< local\r?$',
          oid,
          '--',
          ...paths.slice(i, i + 64),
        ],
        opts,
      )
      if (!result.ok && result.code !== 1) throw commandFailed('grep', result)
      for (const entry of result.stdout.split('\0')) {
        if (entry) marked.push(entry.slice(oid.length + 1))
      }
    }
    return marked
  }

  async function push(approvedOid?: string): Promise<PushResult> {
    const verified = await requireDefaultBranch()
    const { branch, oid, remoteOid } = verified
    if (oid === '') return { kind: 'nothing-to-push' }
    const waiting =
      remoteOid === ''
        ? Number(await runGit(root, ['rev-list', '--count', oid], opts))
        : Number(await runGit(root, ['rev-list', '--count', `${remoteOid}..${oid}`], opts))
    if (waiting === 0) return { kind: 'nothing-to-push' }
    if (approvedOid !== oid) {
      const paths = await markedFiles(oid, remoteOid)
      if (paths.length > 0) return { kind: 'markers', oid, paths }
    }
    const upstream = await runGit(
      root,
      ['for-each-ref', '--format=%(upstream)', `refs/heads/${branch}`],
      opts,
    ).catch(() => '')
    const liveBranch = await currentBranch()
    const liveHead = await head()
    const latestDefault = await tryGit(root, ['ls-remote', 'origin', `refs/heads/${branch}`], opts)
    const latestLine = latestDefault.stdout.trim()
    const latestOid = latestLine === '' ? '' : latestLine.split('\t')[0]
    if (
      liveBranch !== branch ||
      liveHead !== oid ||
      (await operationBlocked()) ||
      !latestDefault.ok ||
      latestOid !== remoteOid
    )
      throw new BranchRefusedError('The default branch changed before publication.')
    const res = await tryGit(
      root,
      [
        'push',
        '--porcelain',
        ...(upstream === '' ? ['-u'] : []),
        'origin',
        `${oid}:refs/heads/${branch}`,
      ],
      opts,
    )
    if (res.ok) {
      if (upstream === '')
        await runGit(root, ['branch', '--set-upstream-to', `origin/${branch}`, branch], opts).catch(
          () => '',
        )
      await runGit(root, ['config', '--unset-all', bootstrapConfig], opts).catch(() => '')
      return { kind: 'pushed', commits: waiting, branch }
    }
    const reason = classifyPushFailure(res.stdout, res.stderr)
    if (reason !== null) return { kind: 'rejected', reason }
    throw new GitError(
      `git push failed (${res.code}): ${res.stderr.split('\n')[0] ?? ''}`,
      res.code,
      res.stderr,
    )
  }

  async function commitWithProvenance(args: string[]): Promise<string> {
    const recorder = deps.commitProvenance
    let ticket: unknown = null
    if (recorder !== undefined) {
      try {
        ticket = await recorder.begin(root)
      } catch (error) {
        console.error('[git] commit provenance capture failed:', error)
      }
    }
    let marker: string | null = null
    let before: string[] | null = null
    let beforeHead: string | null = null
    let deadline = Date.now() + 1000
    const evidence = (command: string[]) => readGitEvidence(root, command, opts, deadline)
    const probe = async (command: string[]) => {
      try {
        await evidence(command)
        return { ok: true }
      } catch {
        return { ok: false }
      }
    }
    const mergeHeadExists = async (): Promise<boolean> => {
      try {
        await evidence(['rev-parse', '--verify', '--quiet', 'MERGE_HEAD'])
        return true
      } catch (error) {
        if (error instanceof GitEvidenceCommandError && error.code === 1) return false
        throw error
      }
    }
    if (recorder !== undefined && ticket !== null) {
      marker = `holi-managed-commit:${randomUUID()}`
      try {
        if (!(await mergeHeadExists())) {
          const head = await probe(['rev-parse', '--verify', 'HEAD'])
          beforeHead = head.ok ? await evidence(['rev-parse', '--verify', 'HEAD']) : null
          before =
            beforeHead === null
              ? []
              : (await evidence(['reflog', 'show', '-n1', '--format=%H%x00%gs', 'HEAD']))
                  .split('\n')
                  .filter(Boolean)
          if (beforeHead !== null && before.length !== 1) throw new Error('Missing reflog anchor')
        }
      } catch (error) {
        before = null
        console.error('[git] commit reflog anchor unavailable:', error)
      }
    }
    await runGit(root, args, {
      ...opts,
      ...(marker === null ? {} : { env: { ...opts.env, GIT_REFLOG_ACTION: marker } }),
    })
    let exactOid: string | null = null
    if (marker !== null && before !== null) {
      deadline = Date.now() + 1000
      try {
        const after = (await evidence(['reflog', 'show', '-n2', '--format=%H%x00%gs', 'HEAD']))
          .split('\n')
          .filter(Boolean)
        if (after.length !== before.length + 1 || (before.length === 1 && after[1] !== before[0]))
          throw new Error('Missing or ambiguous commit reflog interval')
        const [oid, action] = after[0]!.split('\0')
        if (
          !oid ||
          !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(oid) ||
          !action?.startsWith(`${marker}:`)
        )
          throw new Error('Missing invocation marker')
        const type = await evidence(['cat-file', '-t', oid])
        const object = await evidence(['cat-file', '-p', oid])
        const headers = object.slice(0, object.indexOf('\n\n')).split('\n')
        const parents = rawCommitParents(object)
        if (
          type !== 'commit' ||
          !/^tree (?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(headers[0]!) ||
          parents.length > 1 ||
          (parents[0] ?? null) !== beforeHead ||
          (await mergeHeadExists())
        )
          throw new Error('Commit object is not the managed non-merge invocation')
        exactOid = oid
      } catch (error) {
        console.error('[git] commit reflog evidence unavailable:', error)
      }
    }
    if (recorder !== undefined && ticket !== null) {
      try {
        await recorder.record(ticket, root, exactOid)
      } catch (error) {
        console.error('[git] commit provenance write failed:', error)
      }
    }
    return runGit(root, ['rev-parse', 'HEAD'], opts)
  }

  async function commitAll(message: string, paths: string[]): Promise<string | null> {
    if (paths.length === 0) return null
    await requireLocalDefaultBranch()
    await requireUsableIgnoreFile()
    await requireNothingTakenAway()
    const staged = (await runGit(root, ['diff', '--cached', '--name-only', '-z'], opts))
      .split('\0')
      .filter(Boolean)
    if (staged.some(isPrivateCommitPath))
      throw new BranchRefusedError('Local or secret files are already staged; commit was refused.')
    const safePaths = paths.filter((path) => !isPrivateCommitPath(path))
    if (safePaths.length === 0) return null
    const indexed = new Set(
      (
        await runGit(root, ['--literal-pathspecs', 'ls-files', '-z', '--', ...safePaths], opts)
      ).split('\0'),
    )
    const present = await Promise.all(
      safePaths.map((p) =>
        lstat(join(root, p)).then(
          () => true,
          () => false,
        ),
      ),
    )
    const toAdd = safePaths.filter((p, i) => present[i] || indexed.has(p))
    if (toAdd.length > 0)
      await runGit(root, ['--literal-pathspecs', 'add', '-A', '--', ...toAdd], opts)
    if ((await tryGit(root, ['diff', '--cached', '--quiet'], opts)).ok) return null
    return commitWithProvenance([...(await identityArgs()), 'commit', '-m', message])
  }

  async function commitFileNoVerify(path: string): Promise<string | null> {
    await requireLocalDefaultBranch()
    await requireNothingTakenAway()
    if (isPrivateCommitPath(path))
      throw new BranchRefusedError('Local or secret files cannot be committed by Holi.')
    const staged = (await runGit(root, ['diff', '--cached', '--name-only', '-z'], opts))
      .split('\0')
      .filter(Boolean)
    if (staged.some(isPrivateCommitPath))
      throw new BranchRefusedError('Local or secret files are already staged; commit was refused.')
    if (!(await status()).dirtyPaths.includes(path)) return null
    await runGit(root, ['--literal-pathspecs', 'add', '-A', '--', path], opts)
    return commitWithProvenance([
      '--literal-pathspecs',
      ...(await identityArgs()),
      'commit',
      '--only',
      '--no-verify',
      '-m',
      `Add ${path}`,
      '--',
      path,
    ])
  }

  async function excludeLocally(path: string): Promise<void> {
    const tracked = await tryGit(
      root,
      ['--literal-pathspecs', 'ls-files', '--error-unmatch', '--', path],
      opts,
    )
    if (tracked.ok) throw new Error('A tracked file cannot be kept local')
    const excludeFile = join(root, '.git', 'info', 'exclude')
    await mkdir(dirname(excludeFile), { recursive: true })
    const literal = path.replace(/[\\*?[\]]/g, '\\$&').replace(/ $/, '\\ ')
    await appendFile(excludeFile, `/${literal}\n`, 'utf8')
  }

  async function status(): Promise<RepoStatus> {
    const raw = await runGit(
      root,
      ['status', '--porcelain=v2', '--branch', '--untracked-files=all', '-z'],
      opts,
    )

    let branch = ''
    let ahead = 0
    let behind = 0
    let detached = false
    let unborn = false
    const dirtyPaths: string[] = []

    const records = raw.split('\0')
    for (let i = 0; i < records.length; i++) {
      const record = records[i]!
      if (record === '') continue
      if (!record.startsWith('# ')) {
        const kind = record[0]
        if (kind === '1') dirtyPaths.push(pathAfter(record, 8))
        else if (kind === '2') {
          dirtyPaths.push(pathAfter(record, 9))
          i++
        } else if (kind === 'u') dirtyPaths.push(pathAfter(record, 10))
        else if (kind === '?') dirtyPaths.push(pathAfter(record, 1))
        continue
      }
      const [key, ...rest] = record.slice(2).split(' ')
      const value = rest.join(' ')
      if (key === 'branch.oid') {
        unborn = value === '(initial)'
      } else if (key === 'branch.head') {
        if (value === '(detached)') detached = true
        else branch = value
      }
    }

    if (branch === '') {
      branch = await runGit(root, ['rev-parse', '--abbrev-ref', 'HEAD'], opts).catch(() => '')
      if (branch === 'HEAD' || branch === '') {
        branch =
          (await runGit(root, ['symbolic-ref', '--short', 'HEAD'], opts).catch(() => '')) || branch
      }
    }

    if (!unborn && !detached && branch !== '') {
      const target = `refs/remotes/origin/${branch}`
      const exists = await tryGit(root, ['rev-parse', '--verify', '--quiet', target], opts)
      if (exists.ok) {
        const counts = await runGit(
          root,
          ['rev-list', '--left-right', '--count', `HEAD...${target}`],
          opts,
        ).catch(() => '0 0')
        const [local = '0', remote = '0'] = counts.split(/\s+/)
        ahead = Number(local)
        behind = Number(remote)
      } else {
        ahead = Number(
          await runGit(
            root,
            ['rev-list', '--count', 'HEAD', '--not', '--remotes=origin'],
            opts,
          ).catch(() => '0'),
        )
        behind = 0
      }
    }

    const cachedDefault = await cachedDefaultBranch()
    const own = await ownMerge()
    const operationBlockedNow = own !== null || (await gitOperationOpen())
    const ignoreProblem = await ignoreFileProblem()
    const commitBlockedReason =
      (await takenAwayReason()) ??
      (ignoreProblem === null ? undefined : uncommittedReason(ignoreProblem))
    return {
      branch,
      defaultBranch: cachedDefault,
      ahead,
      behind,
      dirty: dirtyPaths.length > 0,
      dirtyPaths,
      merging: await isMerging(),
      ...(own === null
        ? {}
        : {
            ownMerge: {
              id: own.id,
              from: own.ours,
              tree: own.tree,
              paths: own.conflicts,
              inPlace: own.inPlace,
            },
          }),
      detached,
      unborn,
      ...(cachedDefault === null
        ? { syncBlockedReason: 'The repository default branch is not cached.' }
        : branch !== cachedDefault
          ? { syncBlockedReason: `Switch to ${cachedDefault} to resume sync.` }
          : operationBlockedNow
            ? { syncBlockedReason: 'Finish or abort the in-progress Git operation before syncing.' }
            : {}),
      ...(commitBlockedReason === undefined ? {} : { commitBlockedReason }),
    }
  }

  async function currentBranch(): Promise<string | null> {
    const name = await runGit(root, ['symbolic-ref', '--quiet', '--short', 'HEAD'], opts).catch(
      () => '',
    )
    return name === '' ? null : name
  }

  async function cachedDefaultBranch(): Promise<string | null> {
    const ref = await runGit(
      root,
      ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'],
      opts,
    ).catch(() => '')
    const match = /^refs\/remotes\/origin\/(.+)$/.exec(ref)
    if (!match || !(await validBranchName(root, match[1]!, opts))) return null
    return match[1]!
  }

  async function refreshDefaultBranch(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted()
    await verifiedDefault({ refresh: true, signal })
  }

  async function prepareDefaultBranch(): Promise<DefaultBranchPreparation> {
    const block = (reason: string): DefaultBranchPreparation => ({ kind: 'blocked', reason })
    let before = await status()
    if (before.detached) return block('Sync is paused while HEAD is detached.')
    if (await operationBlocked())
      return block('Finish or abort the in-progress Git operation before syncing.')
    const authority = await verifiedDefault({ refresh: true })
    if (authority === null) return block('The repository default branch could not be verified.')
    const live = await status()
    if (
      live.branch !== before.branch ||
      live.detached ||
      live.dirty ||
      live.dirtyPaths.length > 0 ||
      (await operationBlocked())
    )
      return block('The checkout changed during default-branch preparation.')
    before = live
    if (before.branch === authority.branch) {
      if (
        authority.oid === null &&
        before.unborn &&
        !before.dirty &&
        before.dirtyPaths.length === 0
      )
        await runGit(root, ['config', bootstrapConfig, authority.branch], opts)
      return { kind: 'ready', branch: authority.branch }
    }
    before = await status()
    if (before.detached || (await operationBlocked()))
      return block('The checkout changed during default-branch preparation.')
    if (before.dirty || before.dirtyPaths.length > 0)
      return block('Commit or keep local changes before changing branches.')
    if (!(await tryGit(root, ['diff', '--cached', '--quiet'], opts)).ok)
      return block('The index is not clean.')
    if ((await runGit(root, ['ls-files', '-u', '-z'], opts)).length > 0)
      return block('Resolve unmerged index entries before changing branches.')
    const current = await currentBranch()
    if (current !== before.branch)
      return block('The checkout changed during default-branch preparation.')
    const destinationRef = `refs/heads/${authority.branch}`
    const destination = await tryGit(
      root,
      ['rev-parse', '--verify', '--quiet', `${destinationRef}^{commit}`],
      opts,
    )
    const currentHead = await head()
    if (authority.oid === null) {
      if (currentHead !== null || destination.ok || !before.unborn)
        return block('The remote default is empty but local history cannot be adopted safely.')
      const final = await status()
      if (
        final.dirty ||
        final.dirtyPaths.length ||
        (await operationBlocked()) ||
        (await currentBranch()) !== current
      )
        return block('The checkout changed during default-branch preparation.')
      await runGit(root, ['symbolic-ref', 'HEAD', destinationRef], opts)
      await runGit(root, ['config', bootstrapConfig, authority.branch], opts)
      return { kind: 'ready', branch: authority.branch }
    }
    if (currentHead === null) {
      return block('The default branch has history that cannot be safely adopted.')
    } else if (
      !(await tryGit(root, ['merge-base', '--is-ancestor', currentHead, authority.oid], opts)).ok
    ) {
      return block('The current branch has history outside the verified default branch.')
    }
    if (
      destination.ok &&
      !(
        await tryGit(
          root,
          ['merge-base', '--is-ancestor', destination.stdout.trim(), authority.oid],
          opts,
        )
      ).ok
    )
      return block('The local default branch has divergent or unpublished history.')
    const ignored = (
      await runGit(root, ['ls-files', '--others', '--ignored', '--exclude-standard', '-z'], opts)
    )
      .split('\0')
      .filter(Boolean)
    const targetPaths = (
      await runGit(root, ['ls-tree', '-r', '--name-only', '-z', authority.oid], opts)
    )
      .split('\0')
      .filter(Boolean)
    const ignoredPaths = new Set(ignored)
    const targetPathSet = new Set(targetPaths)
    const collision = (path: string, paths: Set<string>) => {
      let parent = path
      while (parent.includes('/')) {
        parent = parent.slice(0, parent.lastIndexOf('/'))
        if (paths.has(parent)) return true
      }
      return false
    }
    if (
      ignored.some((path) => targetPathSet.has(path) || collision(path, targetPathSet)) ||
      targetPaths.some((path) => collision(path, ignoredPaths))
    )
      return block('The default branch would overwrite ignored local files.')
    const final = await status()
    if (
      final.detached ||
      final.dirty ||
      final.dirtyPaths.length ||
      (await operationBlocked()) ||
      (await currentBranch()) !== current
    )
      return block('The checkout changed during default-branch preparation.')
    if (destination.ok) {
      if (
        !(
          await tryGit(
            root,
            ['switch', '--no-guess', '--no-overwrite-ignore', authority.branch],
            opts,
          )
        ).ok
      )
        return block('The default branch could not be checked out without overwriting local files.')
    } else if (
      !(
        await tryGit(
          root,
          [
            'switch',
            '--no-guess',
            '--no-overwrite-ignore',
            '-c',
            authority.branch,
            `refs/remotes/origin/${authority.branch}`,
          ],
          opts,
        )
      ).ok
    )
      return block('The default branch could not be checked out without overwriting local files.')
    return { kind: 'ready', branch: authority.branch }
  }

  async function isMerging(): Promise<boolean> {
    const out = await runGit(root, ['rev-parse', '--verify', '--quiet', 'MERGE_HEAD'], opts).catch(
      () => '',
    )
    return out !== ''
  }

  return {
    root,
    status,
    prepareDefaultBranch,
    refreshDefaultBranch,
    log,
    show,
    receiptMatchesBytes,
    changedFiles,
    commit,
    commitFiles,
    head,
    historicalHead,
    isAncestor,
    rangeFiles,
    revisionChanges,
    commitAll,
    commitFileNoVerify,
    excludeLocally,
    pull,
    remerge,
    push,
    forgetDroppedMerge,
    lostByAbort,
    abortMerge,
  }
}

async function validBranchName(cwd: string, name: string, opts: RunOpts = {}): Promise<boolean> {
  if (name === '' || name === '@' || name.startsWith('-') || name.length > 200) return false
  const res = await tryGit(cwd, ['check-ref-format', '--branch', name], opts)
  return res.ok && res.stdout.trim() === name
}

export function remoteUrl(remote: string): string {
  return `https://github.com/${remote}.git`
}

export async function cloneRepo(
  args: { url: string; dest: string },
  deps: GitDeps = {},
): Promise<GitRepo> {
  const { url, dest } = args

  const existing = await readdir(dest).catch(() => null)
  if (existing !== null && existing.length > 0) {
    throw new Error(`${dest} is not empty — refusing to clone over it`)
  }

  await mkdir(dirname(dest), { recursive: true })
  await runGit(dirname(dest), ['clone', '--config', 'core.autocrlf=false', url, dest], {
    token: deps.token,
    gitPath: deps.gitPath,
    env: deps.env,
  })
  return openRepo(dest, deps)
}
