import { createHash } from 'node:crypto'
import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  syncBlocked,
  type Collaborator,
  type LineRange,
  type RecentEntry,
  type SplitFocusContext,
} from '@holi/shared'
import { openRepo, tryGit, type GitRepo } from '../git'
import type { MembersCache } from '../github/members-cache'
import type { SyncState } from '../vault/active-vault'
import { CapabilityError } from './error'

export interface CoreServices {
  syncState(): SyncState | null
  recents(): RecentEntry[]
  members(): Promise<Collaborator[]>
  repo(): GitRepo
  settle(
    path: string,
    revision: string | null,
  ): Promise<{
    commitSha: string | null
    pushed: boolean
    phase: 'complete' | 'commit' | 'push'
    reason: string | null
    revision?: string | null
  }>
}

export interface CoreServicesDeps {
  get(remote: string): {
    remote: string
    root: string
    syncState(): SyncState
    deliverNow(
      path: string,
      verify: () => Promise<boolean>,
      verifyPending?: () => Promise<boolean>,
    ): Promise<boolean>
    heldBack(): { path: string }[]
  } | null
  members: MembersCache
  reports: UiReports
}

export interface UiReport {
  splitFocus?: SplitFocusContext | null
  focusedPath: string | null
  selection: LineRange | null
  openPaths: string[]
  shownPaths: string[]
  recents: RecentEntry[]
}

export interface UiReports {
  set(remote: string, report: UiReport): void
  get(remote: string): UiReport
}

export function createUiReports(): UiReports {
  const byRemote = new Map<string, UiReport>()
  return {
    set: (remote, report) => void byRemote.set(remote, report),
    get: (remote) =>
      byRemote.get(remote) ?? {
        focusedPath: null,
        selection: null,
        openPaths: [],
        shownPaths: [],
        recents: [],
      },
  }
}

async function pendingNoteMatches(
  root: string,
  path: string,
  revision: string | null,
): Promise<boolean> {
  const file = join(root, path)
  const stat = await lstat(file).catch((error) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (revision === null) {
    if (stat !== null) return false
    const indexed = await tryGit(root, ['--literal-pathspecs', 'ls-files', '-z', '--', path])
    return indexed.ok && indexed.stdout === ''
  }
  if (!stat?.isFile()) return false
  const bytes = await readFile(file)
  if (createHash('sha256').update(bytes).digest('hex') !== revision) return false
  const staged = await tryGit(root, ['cat-file', 'blob', ':' + path])
  if (!staged.ok) return false
  const blob = Buffer.from(staged.stdout)
  return (
    blob.equals(bytes) ||
    blob.equals(Buffer.from(bytes.toString('binary').replace(/\r\n/g, '\n'), 'binary'))
  )
}

export function createCoreServices(
  deps: CoreServicesDeps,
): (remote: string, root: string) => CoreServices {
  return (remote, root) => ({
    syncState: () => {
      const active = deps.get(remote)
      return active?.remote === remote ? active.syncState() : null
    },
    recents: () => deps.reports.get(remote).recents,
    members: () => deps.members.get(remote),
    repo: () => openRepo(root),
    settle: async (path, expectedRevision) => {
      const active = deps.get(remote)
      if (!active || active.remote !== remote || active.root !== root) {
        return { commitSha: null, pushed: false, phase: 'commit', reason: 'vault-not-open' }
      }
      if (syncBlocked(active.syncState())) {
        return { commitSha: null, pushed: false, phase: 'commit', reason: 'sync-blocked' }
      }
      if (active.heldBack().some((file) => file.path === path)) {
        return { commitSha: null, pushed: false, phase: 'commit', reason: 'oversized' }
      }
      let commitSha: string | null = null
      let committedRevision: string | null = null
      let postHookMismatch = false
      let waitFailure: 'vault-not-open' | 'sync-blocked' | 'oversized' | null = null
      try {
        const verify = async () => {
          const stillActive = deps.get(remote)
          if (
            stillActive !== active ||
            stillActive.remote !== remote ||
            stillActive.root !== root
          ) {
            waitFailure = 'vault-not-open'
            return false
          }
          if (syncBlocked(stillActive.syncState())) {
            waitFailure = 'sync-blocked'
            return false
          }
          if (stillActive.heldBack().some((file) => file.path === path)) {
            waitFailure = 'oversized'
            return false
          }
          const head = await tryGit(root, ['rev-parse', 'HEAD'])
          commitSha = head.ok ? head.stdout.trim() : ''
          if (!commitSha) return false
          const current =
            expectedRevision === null
              ? await tryGit(root, ['cat-file', '-e', `HEAD:${path}`])
              : await tryGit(root, ['show', `HEAD:${path}`])
          committedRevision = current.ok
            ? createHash('sha256').update(current.stdout).digest('hex')
            : null
          const worktree =
            expectedRevision === null ? null : await readFile(join(root, path)).catch(() => null)
          const worktreeRevision =
            worktree === null ? null : createHash('sha256').update(worktree).digest('hex')
          const normalizedExpected =
            worktreeRevision === expectedRevision && expectedRevision !== null && worktree !== null
              ? Buffer.from(worktree.toString('binary').replace(/\r\n/g, '\n'), 'binary')
              : null
          const normalizationOnly =
            current.ok &&
            normalizedExpected !== null &&
            Buffer.from(current.stdout).equals(normalizedExpected)
          postHookMismatch =
            expectedRevision === null
              ? current.ok
              : (committedRevision !== expectedRevision || worktreeRevision !== expectedRevision) &&
                !normalizationOnly
          if (deps.get(remote) !== active) {
            waitFailure = 'vault-not-open'
            return false
          }
          return !postHookMismatch
        }
        const delivered = await active.deliverNow(path, verify, () =>
          pendingNoteMatches(root, path, expectedRevision),
        )
        if (postHookMismatch) {
          return {
            commitSha: commitSha || null,
            pushed: false,
            phase: 'commit',
            reason: 'post-hook-mismatch',
            revision: committedRevision,
          }
        }
        if (!delivered || !commitSha) {
          const afterWait = deps.get(remote)
          const reason =
            waitFailure ??
            (afterWait !== active || afterWait.remote !== remote || afterWait.root !== root
              ? 'vault-not-open'
              : (() => {
                  if (syncBlocked(afterWait.syncState())) {
                    return 'sync-blocked'
                  }
                  return afterWait.heldBack().some((file) => file.path === path)
                    ? 'oversized'
                    : null
                })())
          return {
            commitSha: null,
            pushed: false,
            phase: 'commit',
            reason: reason ?? 'no-commit',
          }
        }
        const stillActive = deps.get(remote)
        if (stillActive !== active || stillActive.remote !== remote || stillActive.root !== root) {
          return {
            commitSha,
            pushed: false,
            phase: 'push',
            reason: 'vault-not-open',
            revision: committedRevision,
          }
        }
        const head = await tryGit(root, ['rev-parse', 'HEAD'])
        const status = await openRepo(root).status()
        const target = status.defaultBranch ?? status.branch
        const origin = await tryGit(root, [
          'rev-parse',
          '--verify',
          `refs/remotes/origin/${target}`,
        ])
        const final =
          expectedRevision === null
            ? await tryGit(root, ['cat-file', '-e', `HEAD:${path}`])
            : await tryGit(root, ['show', `HEAD:${path}`])
        const finalRevision = final.ok
          ? createHash('sha256').update(final.stdout).digest('hex')
          : null
        const finalWorktree = await readFile(join(root, path)).catch(() => null)
        const finalWorktreeRevision =
          finalWorktree === null ? null : createHash('sha256').update(finalWorktree).digest('hex')
        if (deps.get(remote) !== active) {
          return {
            commitSha,
            pushed: false,
            phase: 'push',
            reason: 'vault-not-open',
            revision: committedRevision,
          }
        }
        if (
          head.ok &&
          origin.ok &&
          origin.stdout.trim() === head.stdout.trim() &&
          (head.stdout.trim() === commitSha ||
            (await tryGit(root, ['merge-base', '--is-ancestor', commitSha, head.stdout.trim()]))
              .ok) &&
          finalRevision === committedRevision &&
          finalWorktreeRevision === expectedRevision
        ) {
          return {
            commitSha: head.stdout.trim(),
            pushed: true,
            phase: 'complete',
            reason: null,
            revision: expectedRevision,
          }
        }
        return {
          commitSha,
          pushed: false,
          phase: 'push',
          reason: 'not-verified-on-origin',
          revision: expectedRevision,
        }
      } catch (error) {
        return {
          commitSha,
          pushed: false,
          phase: commitSha === null ? 'commit' : 'push',
          reason: error instanceof Error ? error.message : 'commit-failed',
          revision: expectedRevision,
        }
      }
    },
  })
}

export function noCoreServices(): CoreServices {
  const none = (): never => {
    throw new CapabilityError('UNAVAILABLE', 'not available here')
  }
  return {
    syncState: () => null,
    recents: () => [],
    members: async () => none(),
    repo: none,
    settle: async () => ({
      commitSha: null,
      pushed: false,
      phase: 'commit',
      reason: 'vault-not-open',
    }),
  }
}
