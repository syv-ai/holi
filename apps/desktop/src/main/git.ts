import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type { Dirent } from 'node:fs'
import {
  appendFile,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  MEMORY_INDEX,
  appBundleOf,
  isAppDataPath,
  isLocalOnlyPath,
  isSecretPath,
  isSharedMemoryPath,
  shownPathOrNull,
} from '@holi/shared'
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
  constructor(reason: string) {
    super(reason)
    this.name = 'PullRefusedError'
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
  executionBudget?: { maxBuffer: number; timeout: number }
  encoding?: 'latin1'
}

export interface RepoStatus {
  branch: string
  defaultBranch: string | null
  ahead: number
  behind: number
  dirty: boolean
  dirtyPaths: string[]
  merging: boolean
  halfMoved: boolean
  detached: boolean
  unborn: boolean
  syncBlockedReason?: string
  commitBlockedReason?: string
}

export type DefaultBranchPreparation =
  { kind: 'ready'; branch: string } | { kind: 'blocked'; reason: string }

export type PullResult =
  | { kind: 'up-to-date' }
  | { kind: 'merged'; commits: number; from: string; to: string }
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
  | { kind: 'rejected'; reason: 'permission' | 'non-fast-forward' }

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
  refreshDefaultBranch(): Promise<void>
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
  ): Promise<string>
  receiptMatchesBytes(revision: string, path: string, bytes: Buffer): Promise<boolean>
  commit(sha: string): Promise<Commit | null>
  changedFiles(sha: string): Promise<string[]>
  commitFiles(limit: number): Promise<{ sha: string; files: string[] }[]>
  pull(): Promise<PullResult>
  remerge(): Promise<PullResult>
  push(): Promise<PushResult>
  abortMerge(): Promise<void>
  settleMove(): Promise<void>
  stopMoving(): Promise<void>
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
    ...process.env,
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
  if (!result.ok) {
    throw new GitError(
      `git ${args[0]} failed (${result.code}): ${result.stderr.split('\n')[0] ?? ''}`,
      result.code,
      result.stderr,
    )
  }
  return result.stdout.trim()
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

async function runGitOnce(cwd: string, args: string[], opts: RunOpts): Promise<GitOutcome> {
  const gitPath = opts.gitPath ?? 'git'
  const askpass = await ensureAskpass()
  const token = opts.token?.() ?? ''
  const env: NodeJS.ProcessEnv = {
    ...process.env,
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
        maxBuffer: opts.executionBudget?.maxBuffer ?? MAX_BUFFER,
        env,
        encoding: opts.encoding ?? 'utf8',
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
        const code = err ? ((err as { code?: number }).code ?? 1) : 0
        resolve({ ok: !err, code, stdout: String(stdout), stderr: String(stderr) })
      },
    )
    if (opts.executionBudget !== undefined) {
      const accountOutput = (chunk: Buffer): void => {
        outputBytes += Buffer.byteLength(String(chunk))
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

const GIT_USAGE_ERROR = 129

const MERGE_TREE_RESULT = /([0-9a-f]{64}|[0-9a-f]{40})\0((?:\d{6} [0-9a-f]+ [123]\t[^\0]+\0)*)\0*$/

interface MergedTree {
  tree: string
  conflicts: Map<string, string[]>
}

interface TreeEntry {
  mode: string
  oid: string
}

interface TreeChange {
  path: string
  from: TreeEntry | null
  to: TreeEntry | null
}

interface Move {
  from: string
  to: string
  branch: string
  incoming: string | null
  conflicts: string[]
}

const MOVE_FILE = 'holi-move'
const OPEN_MERGE_FILE = 'holi-merge'
const HALF_MOVED = 'A pull stopped halfway. Holi puts the files back and pulls again'
const STOP_WAIT_MS = 10_000
const SUBMODULE = '160000'
const LINK = '120000'

const movingRoots = new Map<string, Promise<unknown>>()

function indexLine(path: string, entry: TreeEntry | null, oidLength: number): string {
  return entry === null
    ? `0 ${'0'.repeat(oidLength)}\t${path}\0`
    : `${entry.mode} ${entry.oid}\t${path}\0`
}

function sameVersion(a: TreeEntry | null, b: TreeEntry | null): boolean {
  return a?.oid === b?.oid
}

function named(paths: string[]): string {
  return paths.length <= 5
    ? paths.join(', ')
    : `${paths.slice(0, 5).join(', ')} and ${paths.length - 5} more`
}

function withAncestors(path: string): string[] {
  const parts = path.split('/')
  return parts.map((_, i) => parts.slice(0, i + 1).join('/'))
}

type MergeStep = (
  command: 'merge-tree' | 'commit-tree' | 'merge',
  args: string[],
  config?: string[],
) => Promise<GitOutcome>

function stepFailed(command: string, outcome: GitOutcome): GitError {
  return new GitError(
    `git ${command} failed (${outcome.code}): ${outcome.stderr.split('\n')[0] ?? ''}`,
    outcome.code,
    outcome.stderr,
  )
}

export function isPrivateCommitPath(path: string): boolean {
  return isLocalOnlyPath(path) || isSecretPath(path)
}

const isPrivateInAnyCase = (path: string): boolean => isPrivateCommitPath(path.toLowerCase())

export function openRepo(root: string, deps: GitDeps = {}): GitRepo {
  const opts: RunOpts = { token: deps.token, gitPath: deps.gitPath, env: deps.env }
  let stopped = false
  let gitDir: string | null = null

  async function identityArgs(): Promise<string[]> {
    const configured = await runGit(root, ['config', '--get', 'user.email'], opts).catch(() => '')
    if (configured !== '') return []
    const who = deps.identity ?? { name: 'Holi', email: 'holi@localhost' }
    return ['-c', `user.name=${who.name}`, '-c', `user.email=${who.email}`]
  }

  async function pull(): Promise<PullResult> {
    return mergeRemote({ leaveConflicts: false })
  }

  async function remerge(): Promise<PullResult> {
    return mergeRemote({ leaveConflicts: true })
  }

  async function gitOperationOpen(): Promise<boolean> {
    if ((await runGit(root, ['ls-files', '-u', '-z'], opts).catch(() => '')) !== '') return true
    for (const marker of [
      'MERGE_HEAD',
      'CHERRY_PICK_HEAD',
      'REVERT_HEAD',
      'rebase-merge',
      'rebase-apply',
      'sequencer',
    ]) {
      if (
        await gitFile(marker)
          .then(lstat)
          .then(
            () => true,
            () => false,
          )
      )
        return true
    }
    return false
  }

  async function operationBlocked(): Promise<boolean> {
    return (await isHalfMoved()) || (await gitOperationOpen())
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
  }: {
    refresh: boolean
  }): Promise<{ branch: string; oid: string | null; fresh: boolean } | null> {
    let authority: string | null = null
    let resolverRejected = false
    if (deps.resolveDefaultBranch) {
      try {
        authority = await deps.resolveDefaultBranch()
      } catch {
        resolverRejected = true
      }
    } else {
      const advertised = await tryGit(root, ['ls-remote', '--symref', 'origin', 'HEAD'], opts)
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
    const advertisedHead = await tryGit(root, ['ls-remote', '--symref', 'origin', 'HEAD'], opts)
    if (!advertisedHead.ok) return null
    const remoteDefault = /^ref: refs\/heads\/(.+)\tHEAD$/m.exec(advertisedHead.stdout)?.[1] ?? null
    if (remoteDefault !== authority) {
      const refs = await tryGit(root, ['ls-remote', 'origin'], opts)
      if (remoteDefault !== null || !refs.ok || refs.stdout.trim() !== '') {
        await runGit(root, ['symbolic-ref', '--delete', 'refs/remotes/origin/HEAD'], opts).catch(
          () => '',
        )
        return null
      }
    }
    const advertised = await tryGit(root, ['ls-remote', 'origin', `refs/heads/${authority}`], opts)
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
      const fetched = await tryGit(
        root,
        [
          'fetch',
          '--no-tags',
          'origin',
          `+refs/heads/${authority}:refs/remotes/origin/${authority}`,
        ],
        opts,
      )
      if (!fetched.ok) return null
      const refreshed = await tryGit(root, ['ls-remote', 'origin', `refs/heads/${authority}`], opts)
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

  async function requireDefaultBranch(): Promise<{
    branch: string
    oid: string
    remoteOid: string
  }> {
    const verified = await verifiedDefault({ refresh: true })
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

  async function mergeRemote({ leaveConflicts }: { leaveConflicts: boolean }): Promise<PullResult> {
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
      await settleMove()
      await runGit(root, ['fetch', 'origin'], opts)
      const verified = await requireDefaultBranch()
      const target = `origin/${verified.branch}`

      const [before, incoming] = await endpoints(target)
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
      const [own, theirs] = (
        await runGit(root, ['rev-list', '--left-right', '--count', `${before}...${incoming}`], opts)
      ).split(/\s+/)
      if (theirs === '0') return { kind: 'up-to-date' }

      const mergeOpts: RunOpts =
        marker === null ? opts : { ...opts, env: { ...opts.env, GIT_REFLOG_ACTION: marker } }
      let traceComplete = true
      const runStep: MergeStep = async (command, commandArgs, config = []) => {
        const args = [...config, command, ...commandArgs]
        if (marker === null) return tryGit(root, args, mergeOpts)
        const { outcome, trace, complete } = await tryGitObserved(root, args, mergeOpts)
        traceComplete &&= complete && traceHasOnlyManagedBuiltins(trace, command, outcome.code)
        return outcome
      }
      let next = incoming
      if (own !== '0') {
        const message = `Merge remote-tracking branch '${target}'`
        if (!(await shareHistory(before, incoming))) {
          throw new PullRefusedError(
            'cannot pull: the vault on this computer and the repository on GitHub have no history in common',
          )
        }
        const merged = await settleOneAnswerConflicts(await mergeTrees(target, runStep))
        const [headNow, targetNow] = await endpoints(target)
        if (headNow !== before || targetNow !== incoming) return { kind: 'conflict', paths: [] }
        const paths = [...merged.conflicts.keys()]
        if (paths.length > 0) {
          if (!leaveConflicts) return { kind: 'conflict', paths }
          const refusal = await openMerge(merged, {
            from: before,
            to: merged.tree,
            branch: verified.branch,
            incoming,
            conflicts: paths,
            message,
          })
          return refusal ?? { kind: 'conflict', paths }
        }
        next = await commitTree(merged.tree, [before, incoming], message, runStep)
      }
      const refusal = await moveTree(
        { from: before, to: next, branch: verified.branch, incoming: null, conflicts: [] },
        async ({ replaces }) => {
          const moved = await runStep(
            'merge',
            ['--ff-only', ...(replaces ? [] : ['--no-overwrite-ignore']), next],
            ['-c', 'merge.autoStash=false'],
          )
          if (moved.code === GIT_USAGE_ERROR) throw stepFailed('merge', moved)
          return moved
        },
      )
      if (refusal !== null) return refusal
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
      }
    } finally {
      await finishProvenance(null)
    }
  }

  async function endpoints(target: string): Promise<[string, string]> {
    const [local = '', remote = ''] = (
      await runGit(root, ['rev-parse', 'HEAD', target], opts)
    ).split('\n')
    return [local, remote]
  }

  async function mergeTrees(target: string, runStep: MergeStep): Promise<MergedTree> {
    const args = ['--write-tree', '-z', '--no-messages', 'HEAD', target]
    const outcome = await runStep('merge-tree', args)
    if (outcome.code === GIT_USAGE_ERROR) {
      throw new PullRefusedError(
        'Git 2.38 or newer is needed to merge. Update git on this computer to resume sync',
      )
    }
    const result = MERGE_TREE_RESULT.exec(outcome.stdout)
    if (outcome.code > 1 || result === null) throw stepFailed('merge-tree', outcome)
    const [, tree = '', entries = ''] = result
    const conflicts = new Map<string, string[]>()
    for (const entry of entries.split('\0').filter((e) => e !== '')) {
      const path = entry.slice(entry.indexOf('\t') + 1)
      conflicts.set(path, [...(conflicts.get(path) ?? []), entry])
    }
    return { tree, conflicts }
  }

  async function commitTree(
    tree: string,
    parents: string[],
    message: string,
    runStep: MergeStep,
  ): Promise<string> {
    const signs = await runGit(root, ['config', '--type=bool', '--get', 'commit.gpgSign'], opts)
      .then((value) => value === 'true')
      .catch(() => false)
    const outcome = await runStep(
      'commit-tree',
      [
        tree,
        ...parents.flatMap((parent) => ['-p', parent]),
        ...(signs ? ['-S'] : []),
        '-m',
        message,
      ],
      await identityArgs(),
    )
    if (!outcome.ok) {
      throw stepFailed('commit-tree', outcome)
    }
    return outcome.stdout.trim()
  }

  async function gitFile(name: string): Promise<string> {
    gitDir ??= await runGit(root, ['rev-parse', '--absolute-git-dir'], opts)
    return join(gitDir, name)
  }

  async function writeGitFile(name: string, text: string): Promise<void> {
    const file = await gitFile(name)
    const written = await open(`${file}.holi`, 'w')
    try {
      await written.writeFile(text)
      await written.sync()
    } finally {
      await written.close()
    }
    await rename(`${file}.holi`, file)
  }

  async function removeGitFile(name: string): Promise<void> {
    await rm(await gitFile(name), { force: true })
  }

  async function listGit(args: string[], on: RunOpts): Promise<string[]> {
    const listed = await tryGit(root, args, on)
    if (!listed.ok) throw stepFailed(args[0]!, listed)
    return listed.stdout.split('\0').filter(Boolean)
  }

  function treeEntry(line: string): TreeEntry & { path: string } {
    const tab = line.indexOf('\t')
    const [mode = '', , oid = ''] = line.slice(0, tab).split(' ')
    return { mode, oid, path: line.slice(tab + 1) }
  }

  async function shareHistory(a: string, b: string): Promise<boolean> {
    return (await tryGit(root, ['merge-base', a, b], opts)).code !== 1
  }

  async function openMerge(
    merged: MergedTree,
    { message, ...move }: Move & { incoming: string; message: string },
  ): Promise<PullResult | null> {
    const staged = await listGit(['diff', '--cached', '--name-only', '-z'], opts)
    if (staged.length > 0) {
      throw new PullRefusedError(
        `cannot reconcile while files are staged in git: ${named(staged)}. Unstage them with "git restore --staged ."`,
      )
    }
    return moveTree(move, () =>
      withScratch(async (scratch) => {
        const index = join(scratch, 'index')
        await copyFile(await gitFile('index'), index)
        await writeGitFile('MERGE_MSG', `${message}\n`)
        await writeGitFile('MERGE_MODE', '')
        const oidLength = move.incoming.length
        const lines = [
          ...(await treeChanges(move.from, move.to)).map((c) => indexLine(c.path, c.to, oidLength)),
          ...[...merged.conflicts].flatMap(([path, stages]) => [
            indexLine(path, null, oidLength),
            ...stages.map((stage) => `${stage}\0`),
          ]),
        ]
        await setIndex(lines, opts)
        await writeGitFile('MERGE_HEAD', `${move.incoming}\n`)
        const moved = await tryGit(root, ['read-tree', '-m', '-u', move.from, move.to], {
          ...opts,
          env: { ...opts.env, GIT_INDEX_FILE: index },
        })
        if (moved.ok) await refreshIndex(opts)
        return moved
      }),
    )
  }

  async function moveTree(
    move: Move,
    act: (disk: { replaces: boolean }) => Promise<GitOutcome>,
  ): Promise<PullResult | null> {
    if (stopped || movingRoots.has(root)) return { kind: 'conflict', paths: [] }
    const run = carryMove(move, act)
    movingRoots.set(root, run)
    try {
      return await run
    } finally {
      movingRoots.delete(root)
    }
  }

  async function carryMove(
    move: Move,
    act: (disk: { replaces: boolean }) => Promise<GitOutcome>,
  ): Promise<PullResult | null> {
    if ((await head()) !== move.from || (await currentBranch()) !== move.branch)
      return { kind: 'conflict', paths: [] }
    const changes = await treeChanges(move.from, move.to)
    const arriving = changes.filter((change) => change.to !== null).map((change) => change.path)
    let replaces = false
    const refusal = async (): Promise<PullResult | null> => {
      const lost = await lostToMerge(arriving)
      replaces = lost.replaces
      if (lost.localOnly.length + lost.deletedHere.length > 0) {
        const { localOnly, deletedHere } = lost
        return { kind: 'conflict', paths: [], localOnly, deletedHere }
      }
      if (await fits(move)) return null
      return { kind: 'conflict', paths: [], overwrites: await dirtyAmong(changes) }
    }
    const refusedBefore = await refusal()
    if (refusedBefore !== null) return refusedBefore

    await writeGitFile(MOVE_FILE, JSON.stringify(move))
    let failure: unknown = null
    let gitSays = ''
    try {
      const outcome = await act({ replaces })
      gitSays = outcome.stderr.split('\n')[0]!.replace(/^(?:error|fatal): /, '')
      if (outcome.ok) {
        if (move.incoming === null) await removeGitFile(MOVE_FILE)
        else await rename(await gitFile(MOVE_FILE), await gitFile(OPEN_MERGE_FILE))
        return null
      }
    } catch (error) {
      failure = error
    }
    const unmoved = await withDiskEntries(changes, move.from, async (onDisk) =>
      changes
        .filter(({ path, to }) => !sameVersion(onDisk.get(path) ?? null, to))
        .map((change) => change.path),
    ).catch((): string[] => [])
    await settleMove()
    if (failure !== null) throw failure
    const refusedSince = await refusal()
    if (refusedSince !== null) return refusedSince
    if (unmoved.length === 0 || unmoved.length === changes.length)
      throw new PullRefusedError(`cannot pull: ${gitSays || 'git stopped without a reason'}`)
    throw new PullRefusedError(
      `cannot pull: these files could not be replaced: ${named(unmoved)}. Close them in other programs, unlock them, or free up disk space`,
    )
  }

  async function fits(move: Move): Promise<boolean> {
    await refreshIndex(opts)
    return (await tryGit(root, ['read-tree', '-n', '-m', '-u', move.from, move.to], opts)).ok
  }

  async function refreshIndex(on: RunOpts): Promise<void> {
    await tryGit(root, ['update-index', '-q', '--refresh'], on)
  }

  async function setIndex(lines: string[], on: RunOpts): Promise<void> {
    await runGit(root, ['update-index', '-z', '--index-info'], { ...on, input: lines.join('') })
  }

  async function withScratch<T>(use: (scratch: string) => Promise<T>): Promise<T> {
    const scratch = await mkdtemp(join(tmpdir(), 'holi-merge-'))
    try {
      return await use(scratch)
    } finally {
      await rm(scratch, { recursive: true, force: true })
    }
  }

  async function treeChanges(from: string, to: string): Promise<TreeChange[]> {
    const fields = await listGit(
      ['diff-tree', '-r', '-z', '--raw', '--no-renames', '--no-abbrev', from, to],
      opts,
    )
    const changes: TreeChange[] = []
    for (let i = 0; i + 1 < fields.length; i += 2) {
      const [fromMode = '', toMode = '', fromOid = '', toOid = ''] = fields[i]!.slice(1).split(' ')
      changes.push({
        path: fields[i + 1]!,
        from: fromMode === '000000' ? null : { mode: fromMode, oid: fromOid },
        to: toMode === '000000' ? null : { mode: toMode, oid: toOid },
      })
    }
    return changes
  }

  async function lostToMerge(
    arriving: string[],
  ): Promise<{ localOnly: string[]; deletedHere: string[]; replaces: boolean }> {
    const deleted = new Set(
      await listGit(['diff', '--name-only', '--no-renames', '--diff-filter=D', '-z', 'HEAD'], opts),
    )
    const deletedHere = arriving.filter((path) => deleted.has(path) && !isPrivateInAnyCase(path))
    const inTheWay = await untrackedInTheWay(arriving)
    const localOnly =
      (await ignoreFileProblem()) === null ? inTheWay.filter(isPrivateInAnyCase) : inTheWay
    return { localOnly, deletedHere, replaces: inTheWay.length > 0 }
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
      const places = withAncestors(path)
      for (const place of places) {
        const kind = await kindOf(place)
        if (kind === 'nothing') break
        if (kind === 'file') {
          found.add(place)
          break
        }
        if (place !== path) continue
        for (const file of await filesUnder(place)) found.add(file)
      }
    }
    if (found.size === 0) return []
    const fold = await pathFolder()
    const tracked = new Set((await listGit(['ls-files', '-z'], opts)).map(fold))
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

  async function ignoresCase(): Promise<boolean> {
    return (
      (await runGit(root, ['config', '--type=bool', '--get', 'core.ignoreCase'], opts).catch(
        () => '',
      )) === 'true'
    )
  }

  async function pathFolder(): Promise<(path: string) => string> {
    return (await ignoresCase())
      ? (path) => path.normalize('NFC').toLowerCase()
      : (path) => path.normalize('NFC')
  }

  async function dirtyAmong(changes: TreeChange[]): Promise<string[]> {
    const fold = await pathFolder()
    const changed = new Set(changes.map((c) => fold(c.path)))
    const above = new Set([...changed].flatMap(withAncestors))
    const { dirtyPaths } = await status()
    return dirtyPaths.filter((path) => {
      const folded = fold(path)
      return above.has(folded) || withAncestors(folded).some((parent) => changed.has(parent))
    })
  }

  async function isHalfMoved(): Promise<boolean> {
    return lstat(await gitFile(MOVE_FILE)).then(
      () => true,
      () => false,
    )
  }

  async function reopenMove(): Promise<boolean> {
    const file = await gitFile(OPEN_MERGE_FILE)
    const text = await readFile(file, 'utf8').catch(() => null)
    if (text === null) return false
    const { from, incoming } = JSON.parse(text) as Move
    const merging = await tryGit(root, ['rev-parse', '--verify', '--quiet', 'MERGE_HEAD'], opts)
    if (merging.stdout.trim() !== incoming || (await head()) !== from) return false
    await rename(file, await gitFile(MOVE_FILE))
    return true
  }

  async function settleMove({ discardConflicts = false } = {}): Promise<void> {
    if (!(await isHalfMoved())) return
    const move = JSON.parse(await readFile(await gitFile(MOVE_FILE), 'utf8')) as Move
    const current = await head()
    if (current === null) throw new PullRefusedError(HALF_MOVED)
    const undoing = current === move.from
    const changes = await treeChanges(move.from, move.to)
    const conflicts = new Set(move.conflicts)
    const settled = new Map(
      (await listGit(['ls-tree', '-r', '-z', '--full-tree', current], opts))
        .map(treeEntry)
        .map(({ path, ...entry }) => [path, entry]),
    )
    const oidLength = current.length
    await withDiskEntries(changes, current, async (onDisk, scratchOpts) => {
      const edited: TreeChange[] = []
      for (const change of changes) {
        const here = onDisk.get(change.path) ?? null
        const untouched =
          here === null ||
          sameVersion(here, change.from) ||
          sameVersion(here, change.to) ||
          (discardConflicts && conflicts.has(change.path)) ||
          (await isCutShort(change, here))
        if (!untouched) edited.push(change)
      }
      const markers = undoing ? edited.filter((c) => conflicts.has(c.path)) : []
      if (markers.length > 0) {
        throw new PullRefusedError(
          `a pull stopped halfway, and these files changed since: ${named(markers.map((c) => c.path))}. Move your copy out of the vault, and Holi puts the rest back`,
        )
      }
      await setIndex(
        edited.map((c) => indexLine(c.path, settled.get(c.path) ?? null, oidLength)),
        scratchOpts,
      )
      const halfway = await runGit(root, ['write-tree'], scratchOpts)
      const back = await tryGit(root, ['read-tree', '-m', '-u', halfway, current], scratchOpts)
      if (!back.ok) {
        const wrong = (await treeChanges(halfway, current)).map((c) => c.path)
        throw new PullRefusedError(
          `a pull stopped halfway, and these files cannot be put back yet: ${named(wrong)}. Close them in other programs, unlock them, or free up disk space`,
        )
      }
    })
    if (undoing && move.incoming !== null) {
      for (const name of ['MERGE_HEAD', 'MERGE_MODE', 'MERGE_MSG']) await removeGitFile(name)
    }
    await setIndex(
      [...new Set([...changes.map((c) => c.path), ...conflicts])].map((path) =>
        indexLine(path, settled.get(path) ?? null, oidLength),
      ),
      opts,
    )
    await refreshIndex(opts)
    await removeGitFile(MOVE_FILE)
  }

  async function withDiskEntries<T>(
    changes: TreeChange[],
    base: string,
    use: (onDisk: Map<string, TreeEntry>, scratchOpts: RunOpts) => Promise<T>,
  ): Promise<T> {
    return withScratch(async (scratch) => {
      const scratchOpts: RunOpts = {
        ...opts,
        env: { ...opts.env, GIT_INDEX_FILE: join(scratch, 'index') },
      }
      const paths = changes
        .filter((c) => c.from?.mode !== SUBMODULE && c.to?.mode !== SUBMODULE)
        .map((c) => c.path)
      const present = await presentOnDisk(paths)
      await runGit(root, ['read-tree', base], scratchOpts)
      await setIndex(
        paths.map((path) => indexLine(path, null, base.length)),
        scratchOpts,
      )
      await runGit(root, ['update-index', '--add', '--replace', '-z', '--stdin'], {
        ...scratchOpts,
        input: present.map((path) => `${path}\0`).join(''),
      })
      const onDiskTree = await runGit(root, ['write-tree'], scratchOpts)
      const wanted = new Set(present)
      const onDisk = new Map(
        (await listGit(['ls-tree', '-r', '-z', '--full-tree', onDiskTree], scratchOpts))
          .map(treeEntry)
          .filter(({ path }) => wanted.has(path))
          .map(({ path, ...entry }) => [path, entry]),
      )
      return use(onDisk, scratchOpts)
    })
  }

  async function presentOnDisk(paths: string[]): Promise<string[]> {
    const fold = await pathFolder()
    const wanted = new Set(paths)
    const folders = new Map<string, Promise<Map<string, Dirent>>>()
    const list = (folder: string) => {
      const known = folders.get(folder)
      if (known !== undefined) return known
      const reading = readdir(join(root, folder), { withFileTypes: true }).then((entries) => {
        const names = new Map(entries.map((entry) => [fold(entry.name), entry]))
        for (const entry of entries) names.set(entry.name.normalize('NFC'), entry)
        return names
      })
      folders.set(folder, reading)
      return reading
    }
    const present: string[] = []
    for (const path of paths) {
      const parts = path.split('/')
      let actual = ''
      for (const [i, part] of parts.entries()) {
        const names = await list(actual)
        const entry = names.get(part.normalize('NFC')) ?? names.get(fold(part))
        if (entry === undefined) break
        actual = actual === '' ? entry.name : `${actual}/${entry.name}`
        if (i < parts.length - 1) {
          if (entry.isDirectory()) continue
          break
        }
        const belongsToAnother =
          actual.normalize('NFC') !== path.normalize('NFC') && wanted.has(actual)
        if (!entry.isDirectory() && !belongsToAnother) present.push(path)
      }
    }
    return present
  }

  async function isCutShort({ path, from, to }: TreeChange, onDisk: TreeEntry): Promise<boolean> {
    if (onDisk.mode === LINK) return false
    const here = await readFile(join(root, path), 'latin1').catch(() => null)
    if (here === null) return false
    for (const entry of [from, to]) {
      if (entry === null || entry.mode === SUBMODULE) continue
      const whole = await tryGit(root, ['cat-file', '--filters', `--path=${path}`, entry.oid], {
        ...opts,
        encoding: 'latin1',
      })
      if (whole.ok && whole.stdout.startsWith(here)) return true
    }
    return false
  }

  async function stopMoving(): Promise<void> {
    stopped = true
    const running = movingRoots.get(root)
    if (running === undefined) return
    let timer: NodeJS.Timeout | undefined
    await Promise.race([
      running.catch(() => {}),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, STOP_WAIT_MS)
      }),
    ])
    clearTimeout(timer)
  }

  async function settleOneAnswerConflicts(merged: MergedTree): Promise<MergedTree> {
    const conflicts = new Map(merged.conflicts)
    for (const [path, entries] of merged.conflicts) {
      if (keepsChangeOverDelete(path, entries) && (await isFileInTree(merged.tree, path)))
        conflicts.delete(path)
    }
    const memoryConflicts = [...conflicts.keys()].filter(isSharedMemoryPath)
    if (!conflicts.has(MEMORY_INDEX) || memoryConflicts.some((path) => path !== MEMORY_INDEX))
      return { tree: merged.tree, conflicts }
    conflicts.delete(MEMORY_INDEX)
    return { tree: await withMemoryIndex(merged.tree), conflicts }
  }

  async function withMemoryIndex(tree: string): Promise<string> {
    const scratch = await mkdtemp(join(tmpdir(), 'holi-merge-'))
    try {
      const scratchOpts: RunOpts = {
        ...opts,
        env: { ...opts.env, GIT_INDEX_FILE: join(scratch, 'index') },
      }
      const files = join(scratch, 'files')
      await runGit(root, ['read-tree', tree], scratchOpts)
      const memories = await runGit(
        root,
        ['ls-files', '-z', '--', dirname(MEMORY_INDEX)],
        scratchOpts,
      )
      await runGit(root, ['checkout-index', '-z', '--stdin', `--prefix=${files}/`], {
        ...scratchOpts,
        input: memories,
      })
      await writeMemoryIndex(files)
      const blob = await runGit(
        root,
        ['hash-object', '-w', `--path=${MEMORY_INDEX}`, join(files, MEMORY_INDEX)],
        opts,
      )
      await runGit(
        root,
        ['update-index', '--add', '--replace', '--cacheinfo', `100644,${blob},${MEMORY_INDEX}`],
        scratchOpts,
      )
      return await runGit(root, ['write-tree'], scratchOpts)
    } finally {
      await rm(scratch, { recursive: true, force: true })
    }
  }

  function keepsChangeOverDelete(path: string, entries: string[]): boolean {
    const stages = new Set(entries.map((entry) => entry.slice(0, entry.indexOf('\t')).at(-1)))
    if (path === MEMORY_INDEX) return false
    const bundle = appBundleOf(path)
    if (bundle !== null && isAppDataPath(path.slice(bundle.length + 1))) return false
    return stages.has('1') && stages.has('2') !== stages.has('3')
  }

  async function isFileInTree(tree: string, path: string): Promise<boolean> {
    const entry = await runGit(
      root,
      ['--literal-pathspecs', 'ls-tree', '-z', tree, '--', path],
      opts,
    )
    return entry.split(' ')[1] === 'blob'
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
    const res = await tryGit(root, ['show', '--end-of-options', `${sha}:${path}`], readOpts)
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

  async function abortMerge(): Promise<void> {
    if ((await isHalfMoved()) || (await reopenMove())) return settleMove({ discardConflicts: true })
    if (await isMerging()) await runGit(root, ['merge', '--abort'], opts)
  }

  async function push(): Promise<PushResult> {
    const verified = await requireDefaultBranch()
    const { branch, oid, remoteOid } = verified
    if (oid === '') return { kind: 'nothing-to-push' }
    const waiting =
      remoteOid === ''
        ? Number(await runGit(root, ['rev-list', '--count', oid], opts))
        : Number(await runGit(root, ['rev-list', '--count', `${remoteOid}..${oid}`], opts))
    if (waiting === 0) return { kind: 'nothing-to-push' }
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
    const newlyStaged = toAdd.filter((path) => !staged.includes(path))
    try {
      if (toAdd.length > 0)
        await runGit(root, ['--literal-pathspecs', 'add', '-A', '--', ...toAdd], opts)
      if ((await tryGit(root, ['diff', '--cached', '--quiet'], opts)).ok) return null
      return await commitWithProvenance([...(await identityArgs()), 'commit', '-m', message])
    } catch (error) {
      await unstage(newlyStaged)
      throw error
    }
  }

  async function unstage(paths: string[]): Promise<void> {
    if (paths.length === 0) return
    const reset = await tryGit(root, ['--literal-pathspecs', 'reset', '-q', '--', ...paths], opts)
    if (!reset.ok) console.error('[git] unstaging after a failed commit:', reset.stderr)
  }

  async function commitFileNoVerify(path: string): Promise<string | null> {
    await requireLocalDefaultBranch()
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
    const moving = movingRoots.has(root)
    const operationBlockedNow = !moving && (await gitOperationOpen())
    const halfMoved = !moving && (await isHalfMoved())
    const ignoreProblem = await ignoreFileProblem()
    return {
      branch,
      defaultBranch: cachedDefault,
      ahead,
      behind,
      dirty: dirtyPaths.length > 0,
      dirtyPaths,
      merging: await isMerging(),
      halfMoved,
      detached,
      unborn,
      ...(cachedDefault === null
        ? { syncBlockedReason: 'The repository default branch is not cached.' }
        : branch !== cachedDefault
          ? { syncBlockedReason: `Switch to ${cachedDefault} to resume sync.` }
          : halfMoved
            ? { syncBlockedReason: HALF_MOVED }
            : operationBlockedNow
              ? {
                  syncBlockedReason:
                    'Finish or abort the in-progress Git operation before syncing.',
                }
              : {}),
      ...(ignoreProblem === null ? {} : { commitBlockedReason: uncommittedReason(ignoreProblem) }),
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

  async function refreshDefaultBranch(): Promise<void> {
    await verifiedDefault({ refresh: true })
  }

  async function prepareDefaultBranch(): Promise<DefaultBranchPreparation> {
    const block = (reason: string): DefaultBranchPreparation => ({ kind: 'blocked', reason })
    if (!movingRoots.has(root)) {
      await settleMove().catch((error: unknown) =>
        console.error('[git] a pull that stopped halfway could not be undone:', error),
      )
    }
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
    abortMerge,
    settleMove: () => settleMove(),
    stopMoving,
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
