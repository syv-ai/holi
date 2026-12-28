import { parseSplitFocusContext } from '@holi/shared'
import { realpathSync } from 'node:fs'
import { lstat, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import type { createHtmlPages } from './html-page-lifetime'
import { join } from 'node:path'
import { initTRPC, TRPCError } from '@trpc/server'
import { exactPath, resolveRelative } from '@holi/shared/path-safety-node'
import {
  type MdxExecutionIntent,
  type MdxExecutionRef,
  commentThreads,
  isCommentableNote,
  sameLogin,
  vaultRelPath,
  withIcon,
  ICONS_FILE,
  type VaultEntry,
  type VaultRelPath,
  parseThemePatch,
  RECENTS_CAP,
  type LineRange,
  type RecentEntry,
  VAULT_MARKER_FILE,
  isRemote,
  type CommentAnchor,
  type CommentThread,
  MEMORY_DIR,
  MEMORY_INDEX,
  isHiddenPath,
  isSecretPath,
  SCRATCHPAD_PATH,
  HOLIS_DIR,
  SCHEDULES_DIR,
} from '@holi/shared'
import type { SeedResult } from './vault/seed/types'
import type { OpenVault } from './plugin-host/host'
import { searchBodies, type SearchHit } from './vault/search'
import { CapabilityError, trpcCodeOf } from './capabilities/error'
import { createCapabilityHost, type CapabilityHost } from './capabilities/dispatch'
import { createCapabilityRegistry } from './capabilities/registry'
import { noCoreServices, type UiReport } from './capabilities/services'
import { buildLinkGraph, scanBackrefs, scanBackrefsMany, scanLinks } from './vault/backrefs'
import { fileHistory, type FileHistory } from './vault/file-facts'
import { existingFiles, feedEntries, readActivityLog, type FeedEntry } from './vault/activity-feed'
import { compareRevisions, type RevisionComparison } from './vault/compare-revisions'
import { createSubscriptions, createSeenRevisions, isSeenRevisionPath } from './vault/subscriptions'
import { createUnreadReceipts } from './vault/unread'
import { repositoryPublicationSnapshot } from './managed-commit-provenance'
import { subscriptionChanges } from './vault/subscription-changes'
import { createSubscriptionReceipts } from './vault/subscription-receipts'
import type { createSubscriptionDisplayOwners } from './vault/subscription-display-owners'
import { fileCards, type FileCard } from './vault/file-cards'
import { importFiles } from './vault/import-files'
import { createDocument } from './vault/new-files'
import { exportFiles } from './vault/export-files'
import { moveNotes } from './vault/move'
import { getOrCreateDaily, sweepDaily } from './vault/daily'
import { openRepo, remoteUrl, type Commit } from './git'
import { GitHubApiError, type Contributor, type Repo } from './github/api'
import type { DeviceFlow } from './github/device-flow'
import { createMembersCache, type MembersCache } from './github/members-cache'
import { createCommitAuthors, type CommitAuthors } from './github/commit-authors'
import type { GitHubSession } from './github/session'
import type { MdxTrustStore } from './mdx-trust'
import { canonicalGitHubRemote } from './mdx-trust'
import { createMdxDiagnostics } from './mdx-diagnostics'
import { activateMdxLink } from './mdx-navigation'
import { validateMdxExecutionBounds, type MdxExecutionHost } from './mdx-execution-contract'
import type { MdxConsentStore } from './mdx-consent'
import type { fetchMdxExternalData } from './mdx-external-data'
import type { MdxResources } from './mdx-resources'
import type { ActiveVault, SyncInfo, SyncState, VaultHost } from './vault/active-vault'
import type { ActivityEntry, ActivityLog } from './activity/log'
import type { AppLog, AppLogEntry } from './logs/app-log'
import type { TerminalInfo, TerminalOpened, Terminals } from './terminal/terminals'
import { ensureClone } from './vault/clone'
import {
  absPathFor,
  lockPath,
  pruneEmptiedFolder,
  removeDocFile,
  withFileLock,
  withFileLocks,
  writeAtomic,
} from './vault/vault-files'
import { vaultReadme } from './vault/readme'
import { renameNote } from './vault/rename'
import { UnconfirmedShareError } from './vault/share-guard'
import {
  addReply,
  addThread,
  commentBody,
  readNoteComments,
  setResolved,
  UnreadableComments,
} from './vault/note-comments'
import { scanVault, type ScanClaim, type VaultSnapshot } from './vault/vault-store'
import { holiTheme, readVaultTheme, resetVaultTheme, writeVaultTheme } from './vault/theme'
import { readVaultSettings, writeVaultSettings } from './vault/settings'
import { updateSettingsFile } from './vault/settings-file'
import {
  knownTransforms,
  localDate,
  parsePluginSettingsPatch,
  parseSettingsPatch,
} from '@holi/shared'
import { installedInfos } from './plugin-host/installed'
import type { PreCommitStatus, ResolvedTheme, ResolvedVaultSettings } from '@holi/shared'
import type { VaultPreCommit } from './vault/hooks/pre-commit'
import { repoName, type VaultRegistry } from './vault/registry'
import type { UpdateStatus } from './updates/state'
import type { Updater } from './updates/updater'
import { isReleaseVersion, type ReleaseNotesAnswer } from './updates/release-notes'
import { execFileSync } from 'node:child_process'

const PURPOSE_MAX = 300

function repositoryHead(root: string): string | null {
  try {
    const head = execFileSync(
      'git',
      ['--no-replace-objects', 'rev-parse', '--verify', 'HEAD^{commit}'],
      {
        cwd: root,
        encoding: 'utf8',
        timeout: 250,
        maxBuffer: 65536,
        env: {
          ...process.env,
          GIT_NO_REPLACE_OBJECTS: '1',
          GIT_NO_LAZY_FETCH: '1',
          GIT_TERMINAL_PROMPT: '0',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    ).trim()
    return /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(head) ? head : null
  } catch {
    return null
  }
}

const t = initTRPC.create()

export interface PublicViewer {
  login: string
  name?: string
  avatarUrl?: string
}

export type VaultMembership =
  | { kind: 'gone' }
  | { kind: 'live'; owned: boolean; canAdmin: boolean; accessVia: string | null; others: string[] }

export interface RouterDeps {
  subscriptionDisplayOwners?: Pick<ReturnType<typeof createSubscriptionDisplayOwners>, 'resolve'>
  registry: VaultRegistry
  userData?: string
  openPastedHoliLink?: (
    url: string,
  ) => Promise<{ ok: true } | { ok: false; message: string; detail: string }>
  session: GitHubSession
  mdxTrust?: MdxTrustStore
  mdxConsent?: MdxConsentStore
  mdxExternalFetch?: typeof fetchMdxExternalData
  onMdxResourcesChanged?: (remote: string) => void
  onMdxExecutionFocused?: (remote: string, reference: MdxExecutionRef) => void
  mdxApplicationReady?: () => boolean
  onMdxDiagnosticsInvalidate?: (invalidate: (retireDocument?: boolean) => void) => void
  onMdxDiagnosticsClose?: (close: () => void) => void
  mdxCompiler?: MdxResources
  mdxExecutionHost?: MdxExecutionHost
  htmlPages?: ReturnType<typeof createHtmlPages>
  htmlPageOwner?: () => number | null
  showPath?: (remote: string, path: string, options: { heading?: string }) => void
  host: VaultHost
  seed: (root: string) => Promise<SeedResult>
  plugins: {
    reconcile(vault: OpenVault, why: 'open' | 'settings' | 'snapshot'): Promise<void>
    invalidate(remote?: string): void
    setDisplayed(remote: string | null): void
    syncBackground(): Promise<void>
    failures(remote: string): Record<string, string>
    scanClaimsFor(root: string): Promise<readonly ScanClaim[]>
    editorSaved(remote: string, path: string, kind: 'added' | 'changed', version: string): void
  }
  opened?: (remote: string) => void
  vaultRoot: string
  prepareClone?: (root: string) => Promise<void>
  cloneUrlFor?: (remote: string) => string
  openExternal: (url: string) => Promise<void>
  trashItem: (path: string) => Promise<void>
  showItemInFolder: (path: string) => void
  preCommit?: Pick<VaultPreCommit, 'status' | 'allow' | 'disallow'>
  now?: () => string
  today?: () => string
  capabilities?: CapabilityHost
  members?: MembersCache
  commitAuthors?: CommitAuthors
  reportUi?: (remote: string, report: UiReport) => void
  updates?: Omit<Updater, 'dispose'>
  releaseNotes?: (version: string) => Promise<ReleaseNotesAnswer>
  loginItem?: { get(): boolean; set(open: boolean): void }
  activity?: Pick<ActivityLog, 'entries' | 'clear'>
  logs?: Pick<AppLog, 'entries' | 'clear'>
  terminals?: Terminals
  onCommitAuthors?: (remote: string) => void
}

async function isVaultClone(root: string): Promise<boolean> {
  return readFile(join(root, VAULT_MARKER_FILE), 'utf8').then(
    () => true,
    () => false,
  )
}

type FieldKind = 'string' | 'string?' | 'boolean' | 'boolean?'

type ValueOf<K extends FieldKind> = K extends 'boolean' | 'boolean?' ? boolean : string

type Parsed<T extends Record<string, FieldKind>> = {
  [K in keyof T as T[K] extends `${string}?` ? never : K]: ValueOf<T[K]>
} & {
  [K in keyof T as T[K] extends `${string}?` ? K : never]?: ValueOf<T[K]>
}

function fields<T extends Record<string, FieldKind>>(spec: T) {
  return (raw: unknown): Parsed<T> => {
    if (raw === null || typeof raw !== 'object') throw new Error('input must be an object')
    const input = raw as Record<string, unknown>
    const out: Record<string, unknown> = {}
    for (const [key, kind] of Object.entries(spec)) {
      const value = input[key]
      const wanted = kind.startsWith('boolean') ? 'boolean' : 'string'
      if (value === undefined || value === null) {
        if (kind.endsWith('?')) continue
        throw new Error(`${key} is required`)
      }
      if (typeof value !== wanted) throw new Error(`${key} must be a ${wanted}`)
      out[key] = value
    }
    return out as never
  }
}

function pairsOf(raw: unknown, key: 'moves' | 'folders'): { from: string; to: string }[] {
  if (raw === null || typeof raw !== 'object') throw new Error('input must be an object')
  const arr = (raw as Record<string, unknown>)[key]
  if (!Array.isArray(arr)) throw new Error(`${key} must be an array`)
  return arr.map((p) => {
    if (p === null || typeof p !== 'object') throw new Error(`each ${key} entry must be an object`)
    const { from, to } = p as Record<string, unknown>
    if (typeof from !== 'string' || typeof to !== 'string') {
      throw new Error(`${key} entries need string from and to`)
    }
    return { from, to }
  })
}

function anchorInput(raw: unknown): CommentAnchor {
  if (raw === null || typeof raw !== 'object') throw new Error('anchor must be an object')
  const a = raw as Record<string, unknown>
  const { quote, prefix, suffix, line } = a
  if (typeof quote !== 'string' || quote === '') throw new Error('anchor.quote is required')
  if (typeof prefix !== 'string' || typeof suffix !== 'string') {
    throw new Error('anchor.prefix and anchor.suffix must be strings')
  }
  if (typeof line !== 'number' || !Number.isInteger(line) || line < 1) {
    throw new Error('anchor.line must be a positive integer')
  }
  return { quote, prefix, suffix, line }
}

function movesInput(raw: unknown): {
  remote: string
  moves: { from: string; to: string }[]
  folders: { from: string; to: string }[]
  share?: true
} {
  const folders = (raw as Record<string, unknown>).folders
  return {
    ...fields({ remote: 'string' })(raw),
    ...((raw as Record<string, unknown>).share === true ? { share: true as const } : {}),
    moves: pairsOf(raw, 'moves'),
    folders: folders === undefined ? [] : pairsOf(raw, 'folders'),
  }
}

async function sharingConfirmed<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    if (error instanceof UnconfirmedShareError) {
      throw new TRPCError({ code: 'PRECONDITION_FAILED', message: error.message })
    }
    throw error
  }
}

function lineRange(raw: unknown): LineRange | null {
  if (raw === null || typeof raw !== 'object') return null
  const { startLine, endLine } = raw as Record<string, unknown>
  const line = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 1
  if (!line(startLine) || !line(endLine) || endLine < startLine) return null
  return { startLine, endLine }
}

function stringsOrThrow(value: unknown): string[] {
  if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) {
    throw new Error('sources must be an array of strings')
  }
  return value as string[]
}

function pathsInput(raw: unknown): { remote: string; paths: string[] } {
  const { remote } = fields({ remote: 'string' })(raw)
  return { remote, paths: stringList(raw, 'paths') }
}

function agreedInput(raw: unknown): { remote: string; agreed: string[] } {
  return { ...fields({ remote: 'string' })(raw), agreed: stringList(raw, 'agreed') }
}

function stringList(raw: unknown, key: string): string[] {
  const list = (raw as Record<string, unknown>)[key]
  if (!Array.isArray(list) || list.some((p) => typeof p !== 'string')) {
    throw new Error(`${key} must be an array of strings`)
  }
  return list as string[]
}

function deleteManyInput(raw: unknown): { remote: string; paths: string[]; folders: string[] } {
  const folders = (raw as Record<string, unknown>).folders
  return {
    ...pathsInput(raw),
    folders: folders === undefined ? [] : stringList(raw, 'folders'),
  }
}

const ACTIVITY_LIMIT = 12
const ACTIVITY_FILES = 5
const FEED_COMMITS = 100

export function createRouter(deps: RouterDeps) {
  const now = deps.now ?? (() => new Date().toISOString())
  const today = deps.today ?? (() => localDate(new Date()))
  let vaultOpenRevision = 0
  let completedVaultOpenRevision = 0
  let trustContext: {
    token: string
    accountGeneration: number
    accountId: string
    remote: string
    openRevision: number
    active: ActiveVault
  } | null = null
  let mdxTrustTransition = 0
  let mdxTrustTransitionEpoch = 0
  const cloneUrlFor = deps.cloneUrlFor ?? remoteUrl
  const capabilities =
    deps.capabilities ??
    createCapabilityHost({
      registry: createCapabilityRegistry(),
      rootFor: async (remote) =>
        (await deps.registry.list()).find((e) => e.remote === remote)?.path ?? null,
      get: (remote) => deps.host.get(remote),
      core: noCoreServices,
      pluginEnabled: async () => true,
      claims: (root) => deps.plugins.scanClaimsFor(root),
    })
  const members =
    deps.members ?? createMembersCache((remote) => deps.session.api.collaborators(remote))
  const commitAuthors =
    deps.commitAuthors ?? createCommitAuthors((remote) => deps.session.api.commitAccounts(remote))
  const subscriptions =
    deps.userData === undefined
      ? null
      : createSubscriptions(join(deps.userData, 'subscriptions.json'))
  const seenRevisions =
    deps.userData === undefined
      ? null
      : createSeenRevisions(join(deps.userData, 'subscription-seen.json'))
  const subscriptionReceipts = createSubscriptionReceipts()
  const unreadReceipts = createUnreadReceipts()

  const refreshesVault = t.middleware(async (opts) => {
    const result = await opts.next()
    if (opts.type !== 'mutation') return result
    const raw = (await opts.getRawInput()) as { remote?: unknown } | null
    const active = typeof raw?.remote === 'string' ? deps.host.get(raw.remote) : null
    if (active !== null) {
      await active.refresh().catch((err) => console.error('[router] post-write rescan:', err))
    }
    return result
  })

  const vaultMutation = t.procedure.use(refreshesVault)

  function activeOrThrow(): ActiveVault {
    const active = deps.host.active()
    if (active === null) {
      throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'no vault is open' })
    }
    return active
  }

  function openVaultOrThrow(remote: string): ActiveVault {
    const vault = deps.host.get(remote)
    if (vault === null) {
      throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'This vault is not open.' })
    }
    return vault
  }

  async function addVault(
    remote: string,
    url: string | undefined,
    opts: { requireVault?: boolean; readme?: string } = {},
  ): Promise<VaultSnapshot> {
    const finishTransition = beginMdxTrustTransition()
    try {
      const active = await deps.host.open(
        remote,
        async (coldStart) => {
          if (!coldStart) return
          const { repo, outcome } = await ensureClone({
            root: deps.vaultRoot,
            remote,
            url: url ?? cloneUrlFor(remote),
            deps: { token: () => deps.session.token() },
          })
          if (opts.requireVault && !(await isVaultClone(repo.root))) {
            if (outcome.kind === 'cloned') await rm(repo.root, { recursive: true, force: true })
            throw new Error(
              `${remote} is not a Holi vault. Create a new vault instead of adopting this repo.`,
            )
          }
          await deps.registry.add({
            remote,
            path: repo.root,
            name: repoName(remote),
            lastOpenedAt: now(),
          })
        },
        async (runtime) => {
          deps.plugins.setDisplayed(remote)
          await deps.plugins.reconcile(runtime, 'open')
          deps.opened?.(remote)
        },
      )
      if (opts.readme !== undefined) {
        const status = await active.repo.status()
        if (
          status.syncBlockedReason === undefined &&
          !status.detached &&
          !status.merging &&
          status.defaultBranch !== null &&
          status.branch === status.defaultBranch
        ) {
          await writeFile(join(active.root, 'README.md'), opts.readme, { flag: 'wx' }).catch(
            (err: NodeJS.ErrnoException) => {
              if (err.code !== 'EEXIST') throw err
            },
          )
        }
      }
      return await active.snapshot()
    } finally {
      finishTransition()
    }
  }
  async function rootFor(remote: string): Promise<string> {
    const canonicalRemote = canonicalGitHubRemote(remote)
    const entry = (await deps.registry.list()).find(
      (e) => canonicalGitHubRemote(e.remote) === canonicalRemote,
    )
    if (!entry) throw new TRPCError({ code: 'NOT_FOUND', message: `no such vault: ${remote}` })
    return entry.path
  }

  async function snapshotFor(remote: string): Promise<VaultSnapshot> {
    const active = deps.host.get(remote)
    if (active !== null) return active.snapshot()
    const root = await rootFor(remote)
    return scanVault(root, await deps.plugins.scanClaimsFor(root))
  }

  function safe(path: string): VaultRelPath {
    try {
      return vaultRelPath(path)
    } catch (err) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: (err as Error).message })
    }
  }

  async function guardDocumentLink(root: string, rel: VaultRelPath): Promise<void> {
    if (rel.startsWith(`${HOLIS_DIR}/`) || rel.startsWith(`${SCHEDULES_DIR}/`)) {
      if ((await exactPath(root, rel)) === null)
        throw new TRPCError({ code: 'BAD_REQUEST', message: `unsafe document path: ${rel}` })
      return
    }
    if (rel.toLowerCase() !== SCRATCHPAD_PATH.toLowerCase()) return
    const info = await lstat(join(root, rel)).catch(() => null)
    if (info?.isSymbolicLink()) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'scratchpad path cannot be a symlink' })
    }
  }

  async function onDisk(remote: string, path: string): Promise<string> {
    const root = await rootFor(remote)
    try {
      return await resolveRelative(root, safe(path))
    } catch (err) {
      if (err instanceof TRPCError) throw err
      throw new TRPCError({ code: 'BAD_REQUEST', message: (err as Error).message })
    }
  }

  function publicViewer(): PublicViewer | null {
    const v = deps.session.viewer
    return v === null ? null : { login: v.login, name: v.name, avatarUrl: v.avatarUrl }
  }

  function repoOwner(owner: string | undefined): string | undefined {
    return owner && owner !== deps.session.viewer?.login ? owner : undefined
  }

  async function gh<T>(fn: () => Promise<T>): Promise<T> {
    if (deps.session.token() === null) {
      throw new TRPCError({ code: 'UNAUTHORIZED', message: 'not signed in to GitHub' })
    }
    try {
      return await fn()
    } catch (err) {
      if (!(err instanceof GitHubApiError)) throw err
      throw new TRPCError({
        code: TRPC_CODE[err.kind],
        message: err.ssoUrl ? `${err.message}: ${err.ssoUrl}` : err.message,
      })
    }
  }

  function viewerLogin(): string {
    const login = deps.session.viewer?.login
    if (!login) throw new TRPCError({ code: 'UNAUTHORIZED', message: 'not signed in to GitHub' })
    return login
  }

  function settlementBlockReason(
    status: Awaited<ReturnType<ActiveVault['repo']['status']>>,
    syncState: ReturnType<ActiveVault['syncState']>,
  ): string | null {
    if (status.syncBlockedReason !== undefined) return status.syncBlockedReason
    if (status.detached) return 'HEAD is detached; sync is paused'
    if (status.merging) return 'a Git merge is unfinished; sync is paused'
    if (status.defaultBranch === null)
      return 'the repository default branch is unknown; sync is paused'
    if (status.branch !== status.defaultBranch)
      return `the checkout is on ${status.branch}, not the default branch ${status.defaultBranch}`
    if (syncState.kind === 'paused' && (status.dirty || !syncState.commitFailing))
      return syncState.reason
    if (syncState.kind === 'markers') return 'conflict markers are holding the push'
    if (syncState.kind === 'conflict') return 'a merge conflict is waiting to be resolved'
    if (syncState.kind === 'reconciling') return 'a merge conflict is being reconciled'
    return null
  }

  async function settleVault(
    remote: string,
  ): Promise<{ ahead: number; dirty: boolean; blocked: string | null }> {
    const active = deps.host.get(remote)
    if (active !== null) {
      await active.commitNow()
      await active.pushNow()
      const status = await active.repo.status()
      const syncState = active.syncState()
      return {
        ahead: status.ahead,
        dirty: status.dirty,
        blocked: settlementBlockReason(status, syncState),
      }
    }
    return deps.host.withRuntime(
      remote,
      async () => {},
      async (vault) => {
        await vault.commitNow()
        await vault.pushNow()
        const status = await vault.repo.status()
        const syncState = vault.syncState()
        return {
          ahead: status.ahead,
          dirty: status.dirty,
          blocked: settlementBlockReason(status, syncState),
        }
      },
    )
  }

  async function refuseIfStuck(remote: string): Promise<void> {
    const { ahead, dirty, blocked } = await settleVault(remote)
    if (blocked !== null || ahead > 0 || dirty) {
      throw new TRPCError({
        code: 'PRECONDITION_FAILED',
        message: blocked ?? 'this vault has work that has not reached GitHub',
      })
    }
  }

  async function removeClone(remote: string): Promise<void> {
    const finishTransition = beginMdxTrustTransition()
    try {
      const root = await rootFor(remote)
      await deps.host.remove(remote, () => deps.trashItem(root))
      await deps.plugins.syncBackground()
    } finally {
      finishTransition()
    }
  }

  function safeRemote(remote: string): string {
    if (!isRemote(remote)) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: `not an owner/repo remote: ${remote}` })
    }
    return remote
  }

  let signInFlow: DeviceFlow | null = null

  const auth = t.router({
    status: t.procedure.query(() => ({ viewer: publicViewer() })),

    signIn: t.procedure.mutation(async () => {
      signInFlow = await deps.session.signIn()
      await deps.openExternal(signInFlow.code.verificationUri)
      return signInFlow.code
    }),

    awaitSignIn: t.procedure.mutation(async () => {
      if (signInFlow === null) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'no sign-in in progress' })
      }
      const result = await signInFlow.wait()
      signInFlow = null
      return result.kind === 'granted'
        ? { kind: 'granted' as const, viewer: publicViewer() }
        : { kind: result.kind }
    }),

    cancelSignIn: t.procedure.mutation(() => {
      signInFlow?.cancel()
      return { ok: true as const }
    }),

    signOut: t.procedure.mutation(async () => {
      await deps.session.signOut()
      members.forget()
      commitAuthors.forget()
      return { ok: true as const }
    }),
  })

  const github = t.router({
    repos: t.procedure.query((): Promise<Repo[]> => gh(() => deps.session.api.repos())),

    orgs: t.procedure.query(() => gh(() => deps.session.api.orgs())),

    collaborators: t.procedure.input(fields({ remote: 'string' })).query(({ input }) =>
      gh(async () => {
        const remote = safeRemote(input.remote)
        const [repo, collaborators] = await Promise.all([
          deps.session.api.repo(remote),
          members.get(remote),
        ])
        return { visibility: repo.visibility, collaborators }
      }),
    ),

    fileContributors: t.procedure
      .input(fields({ remote: 'string', path: 'string' }))
      .query(async ({ input }): Promise<Contributor[]> => {
        const remote = safeRemote(input.remote)
        const path = safe(input.path)
        try {
          const found = await gh(() => deps.session.api.fileContributors(remote, path))
          if (found.length > 0) return found
        } catch {}
        const commits = await activeOrThrow()
          .repo.log({ path })
          .catch(() => [])
        const names = [...new Set(commits.map((commit) => commit.author))]
        return names.map((name) => ({ login: null, name, avatarUrl: null }))
      }),
    repoSize: t.procedure.input(fields({ remote: 'string' })).query(({ input }) =>
      gh(async () => ({
        sizeKb: (await deps.session.api.repo(safeRemote(input.remote))).sizeKb,
      })),
    ),

    openCollaboratorSettings: t.procedure
      .input(fields({ remote: 'string' }))
      .mutation(async ({ input }) => {
        members.forget(safeRemote(input.remote))
        await deps.openExternal(`https://github.com/${safeRemote(input.remote)}/settings/access`)
        return { ok: true as const }
      }),

    createRepo: t.procedure
      .input(fields({ name: 'string', owner: 'string?' }))
      .mutation(({ input }): Promise<Repo> =>
        gh(() => deps.session.api.createRepo({ name: input.name, owner: repoOwner(input.owner) })),
      ),
  })

  const vaults = t.router({
    list: t.procedure.query((): Promise<VaultEntry[]> => deps.registry.list()),

    open: t.procedure
      .input(fields({ remote: 'string' }))
      .mutation(async ({ input }): Promise<VaultSnapshot> => {
        const revision = ++vaultOpenRevision
        trustContext = null
        mdxDiagnostics.invalidate()
        deps.mdxCompiler?.invalidate()
        try {
          await deps.host.prepare(input.remote)
          await deps.registry.touch(input.remote, now())
          if (revision !== vaultOpenRevision) return snapshotFor(input.remote)
          const active = await deps.host.open(input.remote, undefined, async (runtime) => {
            if (revision !== vaultOpenRevision) return
            deps.plugins.setDisplayed(input.remote)
            await deps.plugins.reconcile(runtime, 'open')
            if (revision === vaultOpenRevision) deps.opened?.(input.remote)
          })
          if (revision !== vaultOpenRevision) return snapshotFor(input.remote)
          if (revision === vaultOpenRevision) completedVaultOpenRevision = revision
          return active.snapshot()
        } catch (error) {
          if (revision === vaultOpenRevision) completedVaultOpenRevision = revision
          throw error
        }
      }),

    add: t.procedure
      .input(fields({ remote: 'string', url: 'string?' }))
      .mutation(({ input }) =>
        addVault(safeRemote(input.remote), input.url, { requireVault: true }),
      ),

    create: t.procedure
      .input(fields({ name: 'string', owner: 'string?', url: 'string?', purpose: 'string?' }))
      .mutation(async ({ input }): Promise<VaultSnapshot> => {
        const purpose = [...(input.purpose?.trim() ?? '')].slice(0, PURPOSE_MAX).join('')
        const repo = await gh(() =>
          deps.session.api.createRepo({
            name: input.name,
            owner: repoOwner(input.owner),
            ...(purpose === '' ? {} : { description: purpose }),
          }),
        )
        const snapshot = await addVault(repo.remote, input.url, {
          readme: vaultReadme(repoName(repo.remote), purpose),
        })
        const active = deps.host.get(repo.remote)
        if (active !== null) {
          await active.commitNow()
          await active.pushNow()
        }
        await gh(() => deps.session.api.markVault(repo.remote))
        return snapshot
      }),

    snapshot: t.procedure
      .input(fields({ remote: 'string' }))
      .query(({ input }): Promise<VaultSnapshot> => snapshotFor(input.remote)),

    remove: t.procedure.input(fields({ remote: 'string' })).mutation(async ({ input }) => {
      const finishTransition = beginMdxTrustTransition()
      try {
        await deps.host.remove(input.remote)
        await deps.plugins.syncBackground()
      } finally {
        finishTransition()
      }
    }),

    unpushed: t.procedure.query(async (): Promise<{ remote: string; ahead: number }[]> => {
      const out: { remote: string; ahead: number }[] = []
      for (const e of await deps.registry.list()) {
        try {
          const { ahead } = await openRepo(e.path).status()
          if (ahead > 0) out.push({ remote: e.remote, ahead })
        } catch {}
      }
      return out
    }),

    deleteClones: t.procedure.mutation(async (): Promise<{ ok: true }> => {
      const finishTransition = beginMdxTrustTransition()
      try {
        await deps.host.closeAll()
        for (const e of await deps.registry.list()) {
          try {
            await deps.trashItem(e.path)
            await deps.registry.remove(e.remote)
          } catch (err) {
            console.error(`[vaults] could not trash clone ${e.remote}:`, err)
          }
        }
        await deps.plugins.syncBackground()
        return { ok: true as const }
      } finally {
        finishTransition()
      }
    }),

    membership: t.procedure
      .input(fields({ remote: 'string' }))
      .query(({ input }): Promise<VaultMembership> =>
        gh(async () => {
          const remote = safeRemote(input.remote)
          const login = viewerLogin()
          let repo: Repo
          try {
            repo = await deps.session.api.repo(remote)
          } catch (err) {
            if (err instanceof GitHubApiError && err.kind === 'not-found') return { kind: 'gone' }
            throw err
          }
          const owned = repo.owner.kind === 'user' && sameLogin(repo.owner.login, login)
          const [collaborators, direct] = await Promise.all([
            members.get(remote).catch(() => []),
            owned || repo.owner.kind === 'user'
              ? true
              : deps.session.api.isDirectCollaborator(remote, login),
          ])
          return {
            kind: 'live',
            owned,
            canAdmin: repo.canAdmin,
            accessVia: direct ? null : repo.owner.login,
            others: collaborators.map((c) => c.login).filter((l) => !sameLogin(l, login)),
          }
        }),
      ),

    settle: t.procedure
      .input(fields({ remote: 'string' }))
      .mutation(({ input }) => settleVault(safeRemote(input.remote))),

    leave: t.procedure.input(fields({ remote: 'string' })).mutation(({ input }) =>
      gh(async (): Promise<{ accessVia: string | null }> => {
        const remote = safeRemote(input.remote)
        const login = viewerLogin()
        const repo = await deps.session.api.repo(remote)
        if (repo.owner.kind === 'user' && sameLogin(repo.owner.login, login)) {
          throw new TRPCError({
            code: 'FORBIDDEN',
            message: 'you own this vault: delete it instead of leaving',
          })
        }
        await refuseIfStuck(remote)
        const direct =
          repo.owner.kind === 'user' || (await deps.session.api.isDirectCollaborator(remote, login))
        if (direct) {
          await deps.session.api.removeCollaborator(remote, login)
          members.forget(remote)
        }
        await removeClone(remote)
        return { accessVia: direct ? null : repo.owner.login }
      }),
    ),

    openRepoSettings: t.procedure
      .input(fields({ remote: 'string' }))
      .mutation(async ({ input }) => {
        await deps.openExternal(`https://github.com/${safeRemote(input.remote)}/settings`)
        return { ok: true as const }
      }),

    forgetDeleted: t.procedure.input(fields({ remote: 'string' })).mutation(({ input }) =>
      gh(async (): Promise<{ gone: boolean }> => {
        const remote = safeRemote(input.remote)
        try {
          await deps.session.api.repo(remote)
          return { gone: false }
        } catch (err) {
          if (!(err instanceof GitHubApiError) || err.kind !== 'not-found') throw err
        }
        await removeClone(remote)
        return { gone: true }
      }),
    ),

    commitFile: vaultMutation
      .input(fields({ remote: 'string', path: 'string' }))
      .mutation(async ({ input }) => {
        const active = await activeOrThrow()
        if (active.remote !== safeRemote(input.remote)) throw new Error('Vault is no longer active')
        await active.commitHeldBack(safe(input.path))
        return { ok: true as const }
      }),

    keepFileLocal: vaultMutation
      .input(fields({ remote: 'string', path: 'string' }))
      .mutation(async ({ input }) => {
        await openRepo(await rootFor(input.remote)).excludeLocally(safe(input.path))
        return { ok: true as const }
      }),
  })

  async function exists(root: string, rel: VaultRelPath): Promise<boolean> {
    return (await readFile(absPathFor(root, rel), 'utf8').catch(() => null)) !== null
  }

  const files = t.router({
    absolutePath: t.procedure
      .input(fields({ remote: 'string', path: 'string' }))
      .query(({ input }): Promise<string> => onDisk(input.remote, input.path)),

    unread: t.procedure.input(fields({ remote: 'string' })).query(async ({ input }) => {
      if (subscriptions === null || seenRevisions === null)
        throw new TRPCError({
          code: 'INTERNAL_SERVER_ERROR',
          message: 'Subscription unread state is unavailable.',
        })
      const active = activeOrThrow()
      if (active.remote !== input.remote)
        throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'The vault changed.' })
      const { remote, root, repo } = active
      if (!(await subscriptions.hasExplicit(remote)))
        return { paths: [], receipt: null, histories: [] }
      const saved = subscriptions.snapshotNow(remote)
      if (saved === null)
        throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message: 'Subscription state changed or could not be read; retry.',
        })
      if (saved.scopes.length === 0) return { paths: [], receipt: null, histories: [] }
      const accountId = deps.session.viewer?.accountId ?? null
      const accountGeneration = deps.session.generation
      const openRevision = vaultOpenRevision
      const initialPublication = repositoryPublicationSnapshot(root)
      const current = () => {
        const publication = repositoryPublicationSnapshot(root)
        return (
          deps.host.active() === active &&
          active.remote === remote &&
          vaultOpenRevision === openRevision &&
          completedVaultOpenRevision === openRevision &&
          accountId !== null &&
          (deps.session.viewer?.accountId ?? null) === accountId &&
          deps.session.generation === accountGeneration &&
          saved.isCurrent() &&
          initialPublication !== null &&
          publication !== null &&
          JSON.stringify(publication) === JSON.stringify(initialPublication)
        )
      }
      const seen = await seenRevisions.read(remote)
      if (!current())
        throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message: 'The unread view changed; retry.',
        })
      const captured = await Promise.all(
        saved.scopes.map(async (scope) => {
          const result = await subscriptionChanges({
            repo,
            root,
            remote,
            baseline: scope.baseline,
            path: scope.path,
            provenanceFile: join(deps.userData ?? '', 'managed-commit-provenance.json'),
            accountId,
            current,
            currentScope: async () => (await subscriptions.scope(remote, scope.path)) ?? null,
            seen,
          })
          return {
            path: scope.path,
            complete: result.complete,
            history: result.history,
            result,
          }
        }),
      )
      const histories = captured.map(({ path, complete, history }) => ({ path, complete, history }))
      if (!current())
        throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message: 'The unread view changed; retry.',
        })
      const revisions = new Map<string, string>()
      for (const { result } of captured) {
        for (const change of result.changes) {
          if (!isSeenRevisionPath(change.path)) continue
          const prior = revisions.get(change.path)
          const tip = result.tip
          if (tip && (!prior || prior === tip || (await repo.isAncestor(prior, tip))))
            revisions.set(change.path, tip)
        }
      }
      if (!current())
        throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message: 'The unread view changed; retry.',
        })
      const entries = [...revisions].map(([path, revision]) => ({ path, revision }))
      const receipt =
        entries.length === 0
          ? null
          : unreadReceipts.capture({
              remote,
              entries,
              valid: current,
              acknowledge: async (path, revision, valid) => {
                if (!valid()) return false
                let proofHead: string | null = null
                return seenRevisions.acknowledge(
                  remote,
                  path,
                  revision,
                  (ancestor, descendant) => repo.isAncestor(ancestor, descendant),
                  {
                    stillOwned: async () => {
                      if (!valid()) return false
                      const head = await repo.historicalHead()
                      if (head.kind !== 'commit' || !(await repo.isAncestor(revision, head.sha)))
                        return false
                      proofHead = head.sha
                      return valid() && repositoryHead(root) === proofHead
                    },
                    publishOwned: () =>
                      proofHead !== null && valid() && repositoryHead(root) === proofHead,
                  },
                )
              },
            })
      return { paths: entries.map(({ path }) => path), receipt, histories }
    }),

    markRead: t.procedure
      .input(fields({ remote: 'string', path: 'string', receipt: 'string' }))
      .mutation(({ input }) => unreadReceipts.acknowledge(input)),

    reveal: t.procedure
      .input(fields({ remote: 'string', path: 'string' }))
      .mutation(async ({ input }) => {
        deps.showItemInFolder(await onDisk(input.remote, input.path))
        return { ok: true as const }
      }),

    read: t.procedure
      .input(fields({ remote: 'string', path: 'string' }))
      .query(async ({ input }): Promise<Uint8Array> => {
        const abs = absPathFor(await rootFor(input.remote), safe(input.path))
        const buf = await readFile(abs).catch(() => null)
        if (buf === null) throw new TRPCError({ code: 'NOT_FOUND', message: input.path })
        return new Uint8Array(buf)
      }),

    write: vaultMutation
      .input((raw: unknown) => {
        const base = fields({ remote: 'string', path: 'string' })(raw)
        const bytes = (raw as { bytes?: unknown }).bytes
        if (!(bytes instanceof Uint8Array)) throw new Error('bytes must be a Uint8Array')
        return { ...base, bytes }
      })
      .mutation(async ({ input }): Promise<{ updatedAt: string }> => {
        const root = await rootFor(input.remote)
        const rel = safe(input.path)
        mdxDiagnostics.invalidatePath(input.remote, rel)
        await writeAtomic(root, rel, input.bytes)
        const info = await stat(absPathFor(root, rel))
        return { updatedAt: info.mtime.toISOString() }
      }),
  })

  function trustContextCurrent(
    context: {
      accountGeneration: number
      accountId: string
      remote: string
      openRevision: number
      active: ActiveVault
    },
    requestedRemote: string,
  ): boolean {
    return (
      deps.mdxApplicationReady?.() !== false &&
      deps.session.generation === context.accountGeneration &&
      String(deps.session.viewer?.accountId) === context.accountId &&
      context.remote === canonicalGitHubRemote(requestedRemote) &&
      vaultOpenRevision === context.openRevision &&
      completedVaultOpenRevision === context.openRevision &&
      deps.host.active() === context.active &&
      canonicalGitHubRemote(context.active.remote) === canonicalGitHubRemote(requestedRemote)
    )
  }

  const mdxDiagnostics = createMdxDiagnostics({
    context: (token, remote) => {
      const context = trustContext?.token === token ? trustContext : null
      return context && trustContextCurrent(context, remote) ? context : null
    },
    authorize: (identity, remote) =>
      trustContextCurrent(identity as typeof trustContext & {}, remote),
    root: async (remote, identity) => {
      const active = identity.active as ActiveVault
      const [registeredRoot, activeRoot] = await Promise.all([
        rootFor(remote).then(realpath),
        realpath(active.root),
      ])
      if (registeredRoot !== activeRoot) throw new Error('MDX vault root changed')
      return activeRoot
    },
    rootCurrent: (identity, root) => realpathSync((identity.active as ActiveVault).root) === root,
    external: deps.mdxConsent && {
      consent: deps.mdxConsent,
      fetch: deps.mdxExternalFetch,
      changed: deps.onMdxResourcesChanged,
    },
    trusted: (identity) =>
      deps.mdxTrust?.status({ accountId: identity.accountId, remote: identity.remote }) ??
      Promise.resolve(false),
    createResourceOwner: (isCurrent) => deps.mdxCompiler!.createOwner(isCurrent),
    retireResourceOwner: (owner) => deps.mdxCompiler!.retireOwner(owner),
    inspect: (owner, source, signal, format, settings) =>
      deps.mdxCompiler!.inspect(owner, source, signal, format, settings),
    executionHost: deps.mdxExecutionHost,
    focused: deps.onMdxExecutionFocused,
    navigation: async (identity, root, sourcePath, href, live) => {
      try {
        if (!live()) return null
        const active = identity.active as ActiveVault
        const [registeredRoot, activeRoot, trusted] = await Promise.all([
          rootFor(identity.remote).then(realpath),
          realpath(active.root),
          deps.mdxTrust?.status({ accountId: identity.accountId, remote: identity.remote }),
        ])
        if (!trusted || registeredRoot !== root || activeRoot !== root || !live()) return null
        return await activateMdxLink({
          href,
          sourcePath,
          root,
          snapshot: active.snapshot(),
          live,
          showPath: (path, options) => deps.showPath?.(identity.remote, path, options),
          openExternal: deps.openExternal,
        })
      } catch {
        return null
      }
    },
  })
  function beginMdxTrustTransition(): () => void {
    mdxTrustTransition += 1
    mdxTrustTransitionEpoch += 1
    trustContext = null
    mdxDiagnostics.invalidate()
    deps.mdxCompiler?.invalidate()
    let finished = false
    return () => {
      if (finished) return
      finished = true
      mdxTrustTransition -= 1
    }
  }

  deps.session.onGenerationChange(() => mdxDiagnostics.invalidate())
  deps.onMdxDiagnosticsInvalidate?.((retireDocument = true) => {
    mdxTrustTransitionEpoch++
    if (retireDocument) trustContext = null
    mdxDiagnostics.invalidate()
    deps.mdxCompiler?.invalidate()
  })
  deps.onMdxDiagnosticsClose?.(() => mdxDiagnostics.close())

  const executionRef = (raw: unknown): MdxExecutionRef => {
    const value = raw as Partial<Record<keyof MdxExecutionRef, unknown>> | null
    if (
      typeof value?.lease !== 'string' ||
      !/^[a-f0-9]{64}$/.test(value.lease) ||
      typeof value.id !== 'string' ||
      !/^[a-f0-9]{64}$/.test(value.id) ||
      typeof value.generation !== 'number' ||
      !Number.isSafeInteger(value.generation) ||
      value.generation <= 0 ||
      typeof value.epoch !== 'number' ||
      !Number.isSafeInteger(value.epoch) ||
      value.epoch <= 0
    )
      throw new Error('invalid MDX execution reference')
    return { lease: value.lease, id: value.id, generation: value.generation, epoch: value.epoch }
  }

  const mdxTrust = t.router({
    status: t.procedure.input(fields({ remote: 'string' })).query(async ({ input }) => {
      if (mdxTrustTransition > 0 || deps.mdxApplicationReady?.() === false)
        throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'Vault context changed' })
      const viewer = deps.session.viewer
      if (
        !deps.mdxTrust ||
        viewer === null ||
        !Number.isSafeInteger(viewer.accountId) ||
        viewer.accountId <= 0
      )
        return { trusted: false, identityAvailable: false, context: null }
      const remote = canonicalGitHubRemote(input.remote)
      const active = deps.host.active()
      const revision = vaultOpenRevision
      if (
        !active ||
        canonicalGitHubRemote(active.remote) !== remote ||
        completedVaultOpenRevision !== revision
      )
        throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'Vault context changed' })
      const accountGeneration = deps.session.generation
      const accountId = String(viewer.accountId)
      const transitionEpoch = mdxTrustTransitionEpoch
      const current = () =>
        mdxTrustTransition === 0 &&
        mdxTrustTransitionEpoch === transitionEpoch &&
        deps.mdxApplicationReady?.() !== false &&
        deps.session.generation === accountGeneration &&
        deps.session.viewer?.accountId === viewer.accountId &&
        deps.host.active() === active &&
        vaultOpenRevision === revision &&
        completedVaultOpenRevision === revision
      const entry = (await deps.registry.list()).find(
        (vault) => canonicalGitHubRemote(vault.remote) === remote,
      )
      if (!current())
        throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'Vault context changed' })
      if (!entry)
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: 'Vault is not registered on this machine',
        })
      const [registeredRoot, activeRoot] = await Promise.all([
        realpath(entry.path).catch(() => null),
        realpath(active.root).catch(() => null),
      ])
      if (!current() || !registeredRoot || !activeRoot || registeredRoot !== activeRoot)
        throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'Vault context changed' })
      const owner = { accountId, remote }
      const trusted = await deps.mdxTrust.status(owner)
      if (!current())
        throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message: 'Vault or account context changed',
        })
      const token =
        trustContext !== null && trustContextCurrent(trustContext, input.remote)
          ? trustContext.token
          : randomBytes(32).toString('hex')
      trustContext = {
        token,
        accountGeneration,
        accountId,
        remote,
        openRevision: revision,
        active,
      }
      return { trusted, identityAvailable: true, context: token }
    }),
    approve: t.procedure
      .input(fields({ remote: 'string', context: 'string' }))
      .mutation(({ input }) => mutateTrust(input, true)),
    revoke: t.procedure
      .input(fields({ remote: 'string', context: 'string' }))
      .mutation(({ input }) => mutateTrust(input, false)),
    acquireDiagnosticsLease: t.procedure
      .input(fields({ remote: 'string', path: 'string', context: 'string' }))
      .mutation(({ input }) => mdxDiagnostics.acquire(input)),
    cancelCompile: t.procedure
      .input((raw: unknown) => {
        const value = raw as { lease?: unknown; generation?: unknown }
        if (typeof value?.lease !== 'string' || !Number.isSafeInteger(value.generation))
          throw new Error('invalid MDX cancellation')
        return { lease: value.lease, generation: value.generation as number }
      })
      .mutation(({ input }) => mdxDiagnostics.cancel(input)),
    compile: t.procedure
      .input((raw: unknown) => {
        const value = raw as { lease?: unknown; generation?: unknown; source?: unknown }
        if (
          typeof value?.lease !== 'string' ||
          typeof value.source !== 'string' ||
          !Number.isSafeInteger(value.generation)
        )
          throw new Error('invalid MDX compile')
        return { lease: value.lease, generation: value.generation as number, source: value.source }
      })
      .mutation(({ input }) => mdxDiagnostics.compile(input)),
    compileModules: t.procedure
      .input((raw: unknown) => {
        const value = raw as { lease?: unknown; generation?: unknown; source?: unknown }
        if (
          typeof value?.lease !== 'string' ||
          !/^[a-f0-9]{64}$/.test(value.lease) ||
          typeof value.source !== 'string' ||
          value.source.length > 256 * 1024 ||
          !Number.isSafeInteger(value.generation) ||
          (value.generation as number) <= 0
        )
          throw new Error('invalid MDX module compilation')
        return { lease: value.lease, generation: value.generation as number, source: value.source }
      })
      .mutation(({ input }) => mdxDiagnostics.compileModules(input)),
    acquireArtifact: t.procedure
      .input((raw: unknown) => {
        const value = raw as { lease?: unknown; generation?: unknown; id?: unknown }
        if (
          typeof value?.lease !== 'string' ||
          !/^[a-f0-9]{64}$/.test(value.lease) ||
          typeof value.id !== 'string' ||
          !/^[a-f0-9]{64}$/.test(value.id) ||
          !Number.isSafeInteger(value.generation) ||
          (value.generation as number) <= 0
        )
          throw new Error('invalid MDX artifact acquisition')
        return { lease: value.lease, generation: value.generation as number, id: value.id }
      })
      .query(({ input }) => mdxDiagnostics.acquireArtifact(input)),
    presentExecution: t.procedure
      .input((raw: unknown): MdxExecutionIntent => {
        const ref = executionRef(raw)
        const { bounds, theme, revision } = raw as Record<string, unknown>
        if (
          (theme !== 'light' && theme !== 'dark') ||
          typeof revision !== 'number' ||
          !Number.isSafeInteger(revision) ||
          revision <= 0
        )
          throw new Error('invalid MDX execution intent')
        return {
          ...ref,
          revision,
          theme,
          bounds: bounds === null ? null : validateMdxExecutionBounds(bounds),
        }
      })
      .mutation(({ input }) => mdxDiagnostics.presentExecution(input)),
    executionState: t.procedure
      .input(executionRef)
      .query(({ input }) => mdxDiagnostics.executionState(input)),
    releaseDiagnosticsLease: t.procedure
      .input(fields({ lease: 'string' }))
      .mutation(({ input }) => mdxDiagnostics.release(input)),
    externalResources: t.procedure
      .input(fields({ lease: 'string' }))
      .query(({ input }) => mdxDiagnostics.externalResources(input)),
    approveExternalResource: t.procedure
      .input(fields({ lease: 'string', requestId: 'string' }))
      .mutation(({ input }) => mdxDiagnostics.approveExternalResource(input)),
    rejectExternalResource: t.procedure
      .input(fields({ lease: 'string', requestId: 'string' }))
      .mutation(({ input }) => mdxDiagnostics.rejectExternalResource(input)),
    revokeExternalResource: t.procedure
      .input(fields({ lease: 'string', grantId: 'string' }))
      .mutation(({ input }) => mdxDiagnostics.revokeExternalResource(input)),
  })

  async function mutateTrust(
    input: { remote: string; context: string },
    approve: boolean,
  ): Promise<{ trusted: boolean }> {
    const context = trustContext?.token === input.context ? trustContext : null
    if (
      mdxTrustTransition > 0 ||
      !context ||
      !deps.mdxTrust ||
      !trustContextCurrent(context, input.remote)
    )
      throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'MDX trust context changed' })
    const remote = canonicalGitHubRemote(input.remote)
    mdxTrustTransition += 1
    const operationEpoch = ++mdxTrustTransitionEpoch
    trustContext = null
    mdxDiagnostics.invalidate()
    deps.mdxCompiler?.invalidate()
    const stillOwned = () =>
      mdxTrustTransitionEpoch === operationEpoch &&
      deps.session.generation === context.accountGeneration &&
      String(deps.session.viewer?.accountId) === context.accountId &&
      context.remote === remote &&
      deps.host.active() === context.active &&
      vaultOpenRevision === context.openRevision &&
      completedVaultOpenRevision === context.openRevision
    try {
      const registered = (await deps.registry.list()).some(
        (vault) => canonicalGitHubRemote(vault.remote) === remote,
      )
      if (!registered || !stillOwned())
        throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'MDX trust context changed' })
      await (approve ? deps.mdxTrust.approve : deps.mdxTrust.revoke)(
        { accountId: context.accountId, remote },
        stillOwned,
      )
      if (!stillOwned())
        throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'MDX trust context changed' })
      return { trusted: approve }
    } finally {
      mdxTrustTransition -= 1
    }
  }

  const notes = t.router({
    directories: t.procedure.input(pathsInput).query(async ({ input }) => {
      const directories: string[] = []
      for (const path of input.paths) {
        const abs = await onDisk(input.remote, path)
        if ((await stat(abs)).isDirectory()) directories.push(path)
      }
      return directories
    }),

    read: t.procedure
      .input(fields({ remote: 'string', path: 'string' }))
      .query(async ({ input }): Promise<string> => {
        const root = await rootFor(input.remote)
        const rel = safe(input.path)
        await guardDocumentLink(root, rel)
        const abs = absPathFor(root, rel)
        try {
          return await readFile(abs, 'utf8')
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
            throw new TRPCError({ code: 'NOT_FOUND', message: `not found: ${rel}` })
          }
          const code = (error as NodeJS.ErrnoException).code
          throw new TRPCError({
            code: 'INTERNAL_SERVER_ERROR',
            message: `cannot read ${rel}${typeof code === 'string' ? ` (${code})` : ''}`,
            cause: error,
          })
        }
      }),

    search: t.procedure
      .input(fields({ remote: 'string', q: 'string' }))
      .query(async ({ input }): Promise<SearchHit[]> => {
        const q = input.q.trim()
        if (q === '') return []
        const docs = [...(await snapshotFor(input.remote)).docs].sort((a, b) =>
          b.updatedAt.localeCompare(a.updatedAt),
        )
        return searchBodies(
          await rootFor(input.remote),
          docs.map((d) => d.path),
          q,
        )
      }),

    fileCards: t.procedure.input(pathsInput).query(async ({ input }): Promise<FileCard[]> => {
      const root = await rootFor(input.remote)
      const repo = activeOrThrow().repo
      return fileCards(root, input.paths.map(safe), async (path) => {
        const [last] = await repo.log({ path, limit: 1 })
        return last === undefined ? null : { date: last.date, author: last.author }
      })
    }),

    fileHistory: t.procedure
      .input(fields({ path: 'string' }))
      .query(async ({ input }): Promise<FileHistory | null> =>
        fileHistory(await activeOrThrow().repo.log({ path: safe(input.path) })),
      ),

    setIcon: vaultMutation
      .input(fields({ remote: 'string', path: 'string', emoji: 'string?' }))
      .mutation(async ({ input }) => {
        await updateSettingsFile(await rootFor(input.remote), ICONS_FILE, (text) =>
          withIcon(text, input.path, input.emoji ?? null),
        )
        return { ok: true as const }
      }),

    write: vaultMutation
      .input(
        fields({
          remote: 'string',
          path: 'string',
          text: 'string',
          editor: 'boolean?',
          mustExist: 'boolean?',
          expectedText: 'string?',
        }),
      )
      .mutation(async ({ input }) => {
        const root = await rootFor(input.remote)
        const rel = safe(input.path)
        await withFileLock(await lockPath(root, rel), async () => {
          await guardDocumentLink(root, rel)
          mdxDiagnostics.invalidatePath(input.remote, rel)
          const assertCurrent = async () => {
            await guardDocumentLink(root, rel)
            if (input.mustExist) {
              try {
                await lstat(absPathFor(root, rel))
              } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
                throw new TRPCError({
                  code: 'NOT_FOUND',
                  message: `document no longer exists; not recreated: ${rel}`,
                })
              }
            }
            if (input.expectedText !== undefined) {
              const current = await readFile(absPathFor(root, rel), 'utf8').catch(
                (error: unknown) => {
                  if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
                  throw error
                },
              )
              if (current !== input.expectedText)
                throw new TRPCError({ code: 'CONFLICT', message: `document changed: ${rel}` })
            }
          }
          if (!input.editor) return writeAtomic(root, rel, input.text, assertCurrent)
          await writeAtomic(
            root,
            rel,
            input.text,
            assertCurrent,
            undefined,
            undefined,
            (kind, version) => {
              deps.plugins.editorSaved(input.remote, rel, kind, version)
            },
          )
        })
        return { ok: true as const }
      }),

    createDocument: vaultMutation
      .input(fields({ remote: 'string', folder: 'string' }))
      .mutation(async ({ input }): Promise<{ path: string } | { refused: string }> => {
        const root = await rootFor(input.remote)
        return createDocument(
          root,
          input.folder === '' ? '' : safe(input.folder),
          (path, version) => {
            deps.plugins.editorSaved(input.remote, path, 'added', version)
          },
        )
      }),

    delete: vaultMutation
      .input(fields({ remote: 'string', path: 'string' }))
      .mutation(async ({ input }) => {
        const root = await rootFor(input.remote)
        const rel = safe(input.path)
        mdxDiagnostics.invalidatePath(input.remote, rel)
        await withFileLocks(root, [rel], () => removeDocFile(root, rel))
        return { ok: true as const }
      }),

    backrefs: t.procedure
      .input(fields({ remote: 'string', path: 'string' }))
      .query(async ({ input }): Promise<{ path: string; count: number }[]> => {
        return scanBackrefs(await rootFor(input.remote), safe(input.path))
      }),

    links: t.procedure
      .input(fields({ remote: 'string', path: 'string' }))
      .query(async ({ input }) => scanLinks(await rootFor(input.remote), safe(input.path))),

    graph: t.procedure
      .input(fields({ remote: 'string', hidden: 'boolean' }))
      .query(async ({ input }) => {
        const root = await rootFor(input.remote)
        const memoryEnabled = (await readVaultSettings(root)).agentMemory
        return buildLinkGraph(
          root,
          (p) =>
            p !== MEMORY_INDEX &&
            (memoryEnabled || !p.startsWith(`${MEMORY_DIR}/`)) &&
            (input.hidden || !isHiddenPath(p) || p.startsWith(`${MEMORY_DIR}/`)),
        )
      }),

    rename: vaultMutation
      .input(
        fields({
          remote: 'string',
          from: 'string',
          to: 'string',
          localLinksOnly: 'boolean?',
          share: 'boolean?',
        }),
      )
      .mutation(async ({ input }): Promise<{ rewritten: { path: string; count: number }[] }> => {
        const root = await rootFor(input.remote)
        const from = safe(input.from)
        const to = safe(input.to)
        if (await exists(root, to)) {
          throw new TRPCError({ code: 'CONFLICT', message: `already exists: ${to}` })
        }
        mdxDiagnostics.invalidatePath(input.remote, from)
        mdxDiagnostics.invalidatePath(input.remote, to)
        return sharingConfirmed(() =>
          renameNote(root, from, to, {
            share: input.share === true,
            localLinksOnly: input.localLinksOnly === true,
          }),
        )
      }),

    move: vaultMutation
      .input(movesInput)
      .mutation(async ({ input }): Promise<{ rewritten: { path: string; count: number }[] }> => {
        const root = await rootFor(input.remote)
        const fromSet = new Set(input.moves.map((m) => m.from))
        for (const m of input.moves) {
          safe(m.from)
          const to = safe(m.to)
          if (!fromSet.has(m.to) && (await exists(root, to))) {
            throw new TRPCError({ code: 'CONFLICT', message: `already exists: ${m.to}` })
          }
        }
        const movedSources = input.moves.map((move) => ({
          from: safe(move.from),
          to: safe(move.to),
        }))
        for (const { from, to } of movedSources) {
          mdxDiagnostics.invalidatePath(input.remote, from)
          mdxDiagnostics.invalidatePath(input.remote, to)
        }
        for (const folder of input.folders) {
          mdxDiagnostics.invalidatePath(input.remote, safe(folder.from))
          mdxDiagnostics.invalidatePath(input.remote, safe(folder.to))
        }
        const { rewritten } = await sharingConfirmed(() =>
          moveNotes(root, input.moves, {
            share: input.share === true,
            folders: input.folders.map((f) => ({ from: safe(f.from), to: safe(f.to) })),
          }),
        )
        return { rewritten }
      }),

    deleteMany: vaultMutation.input(deleteManyInput).mutation(async ({ input }) => {
      const root = await rootFor(input.remote)
      const rels = input.paths.map((p) => safe(p))
      for (const rel of rels) mdxDiagnostics.invalidatePath(input.remote, rel)
      for (const folder of input.folders) mdxDiagnostics.invalidatePath(input.remote, safe(folder))
      await withFileLocks(root, rels, async () => {
        for (const rel of rels) await removeDocFile(root, rel)
      })
      for (const f of input.folders) await pruneEmptiedFolder(root, safe(f))
      return { ok: true as const }
    }),

    importFiles: vaultMutation
      .input((raw: unknown) => ({
        ...fields({ remote: 'string', folder: 'string' })(raw),
        sources: stringsOrThrow((raw as { sources?: unknown }).sources),
      }))
      .mutation(async ({ input }) => {
        const root = await rootFor(input.remote)
        const folder = input.folder === '' ? '' : safe(input.folder)
        return importFiles(root, input.sources, folder)
      }),

    exportFiles: vaultMutation
      .input((raw: unknown) => ({
        ...fields({ remote: 'string', dest: 'string' })(raw),
        paths: stringsOrThrow((raw as { paths?: unknown }).paths),
      }))
      .mutation(async ({ input }) => {
        const root = await rootFor(input.remote)
        return exportFiles(root, input.paths.map(safe), input.dest)
      }),

    backrefsMany: t.procedure
      .input(pathsInput)
      .query(async ({ input }): Promise<{ path: string; count: number }[]> => {
        return scanBackrefsMany(
          await rootFor(input.remote),
          input.paths.map((p) => safe(p)),
        )
      }),

    getOrCreateDaily: vaultMutation
      .input(fields({ remote: 'string' }))
      .mutation(async ({ input }): Promise<{ path: string; created: boolean }> => {
        return getOrCreateDaily(await rootFor(input.remote), today())
      }),

    sweepDaily: vaultMutation
      .input(fields({ remote: 'string' }))
      .mutation(async ({ input }): Promise<{ archived: number; deleted: number }> => {
        return sweepDaily(await rootFor(input.remote), today())
      }),
  })

  const sync = t.router({
    state: t.procedure.query((): SyncState => activeOrThrow().syncState()),

    info: t.procedure.query(
      async (): Promise<
        | (SyncInfo & {
            remote: string
            branch: string
            defaultBranch: string | null
            dirty: boolean
            ahead: number
            behind: number
          })
        | null
      > => {
        const active = deps.host.active()
        if (active === null) return null
        const status = await active.repo.status().catch(() => null)
        if (status === null) return null
        return {
          remote: active.remote,
          branch: status.branch,
          defaultBranch: status.defaultBranch,
          dirty: status.dirty,
          ahead: status.ahead,
          behind: status.behind,
          ...active.syncInfo(),
        }
      },
    ),

    now: t.procedure.mutation(async () => {
      await activeOrThrow().syncNow()
      return { ok: true as const }
    }),

    commitNow: t.procedure.mutation(() => activeOrThrow().commitNow()),

    pushNow: t.procedure.mutation(async () => {
      await activeOrThrow().pushNow()
      return { ok: true as const }
    }),

    reconcile: t.procedure
      .input(fields({ remote: 'string' }))
      .mutation(({ input }) => openVaultOrThrow(input.remote).reconcile()),

    waitForTurn: t.procedure
      .input(fields({ remote: 'string', turn: 'string' }))
      .query(({ input }) => openVaultOrThrow(input.remote).waitForTurn(input.turn)),

    retry: t.procedure
      .input(fields({ remote: 'string' }))
      .mutation(async ({ input }): Promise<SyncState> => {
        const vault = openVaultOrThrow(input.remote)
        await vault.retry()
        return vault.syncState()
      }),

    pushAnyway: t.procedure
      .input(fields({ remote: 'string', oid: 'string' }))
      .mutation(({ input }) => openVaultOrThrow(input.remote).pushAnyway(input.oid)),

    lostByAbandon: t.procedure
      .input(fields({ remote: 'string' }))
      .query(({ input }) => openVaultOrThrow(input.remote).lostByAbandon()),

    abandon: t.procedure
      .input(agreedInput)
      .mutation(({ input }) => openVaultOrThrow(input.remote).abandon(input.agreed)),
  })

  const HISTORY_LIMIT = 200
  async function commentNote(remote: string, path: string): Promise<{ root: string; rel: string }> {
    const rel = safe(path)
    const root = await rootFor(remote)
    if (!isCommentableNote(rel, await deps.plugins.scanClaimsFor(root))) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: `${rel} takes no comments` })
    }
    return { root, rel }
  }

  function commentText(raw: string): string {
    const body = commentBody(raw)
    if (typeof body !== 'string')
      throw new TRPCError({ code: 'BAD_REQUEST', message: body.refused })
    return body
  }

  const noThread = (thread: string) =>
    new TRPCError({ code: 'NOT_FOUND', message: `no thread ${thread}` })

  const comments = t.router({
    list: t.procedure
      .input(fields({ remote: 'string', path: 'string' }))
      .query(async ({ input }): Promise<CommentThread[]> => {
        const { root, rel } = await commentNote(input.remote, input.path)
        try {
          return commentThreads(await readNoteComments(root, rel))
        } catch (err) {
          if (!(err instanceof UnreadableComments)) throw err
          throw new TRPCError({ code: 'UNPROCESSABLE_CONTENT', message: err.message })
        }
      }),

    add: vaultMutation
      .input((raw) => ({
        ...fields({ remote: 'string', path: 'string', body: 'string' })(raw),
        anchor: anchorInput((raw as Record<string, unknown>).anchor),
      }))
      .mutation(async ({ input }) => {
        const { root, rel } = await commentNote(input.remote, input.path)
        const author = { login: viewerLogin(), agent: false }
        const thread = await addThread(root, rel, input.anchor, author, commentText(input.body))
        return { thread }
      }),

    reply: vaultMutation
      .input(fields({ remote: 'string', path: 'string', thread: 'string', body: 'string' }))
      .mutation(async ({ input }) => {
        const { root, rel } = await commentNote(input.remote, input.path)
        const author = { login: viewerLogin(), agent: false }
        if (!(await addReply(root, rel, input.thread, author, commentText(input.body)))) {
          throw noThread(input.thread)
        }
        return { ok: true as const }
      }),

    setResolved: vaultMutation
      .input(fields({ remote: 'string', path: 'string', thread: 'string', resolved: 'boolean' }))
      .mutation(async ({ input }) => {
        const { root, rel } = await commentNote(input.remote, input.path)
        if (!(await setResolved(root, rel, input.thread, input.resolved, viewerLogin()))) {
          throw noThread(input.thread)
        }
        return { ok: true as const }
      }),
  })

  const history = t.router({
    list: t.procedure
      .input(fields({ path: 'string' }))
      .query(async ({ input }): Promise<Commit[]> => {
        const repo = activeOrThrow().repo
        const path = safe(input.path)
        const folder = await stat(join(repo.root, path)).then(
          (s) => s.isDirectory(),
          () => false,
        )
        return repo.log({ path, folder, limit: HISTORY_LIMIT })
      }),

    log: t.procedure.query((): Promise<Commit[]> =>
      activeOrThrow().repo.log({ limit: HISTORY_LIMIT }),
    ),

    commit: t.procedure
      .input(fields({ sha: 'string' }))
      .query(async ({ input }): Promise<Commit | null> => {
        if (!/^[0-9a-f]{4,64}$/i.test(input.sha)) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'Invalid commit SHA' })
        }
        return activeOrThrow().repo.commit(input.sha)
      }),

    activity: t.procedure.query(
      async (): Promise<{ commit: Commit; files: string[]; total: number }[]> => {
        const repo = activeOrThrow().repo
        const commits = await repo.log({ limit: ACTIVITY_LIMIT })
        return Promise.all(
          commits.map(async (commit) => {
            const files = await repo.changedFiles(commit.sha).catch(() => [])
            return { commit, files: files.slice(0, ACTIVITY_FILES), total: files.length }
          }),
        )
      },
    ),

    feed: t.procedure.query(async (): Promise<FeedEntry[]> => {
      const active = activeOrThrow()
      const { remote, repo } = active
      const commits = await readActivityLog(repo.root, FEED_COMMITS)
      if (deps.session.token() !== null) {
        const wanted = commits.flatMap((c) => c.people.map((p) => ({ sha: c.sha, email: p.email })))
        void commitAuthors.learn(remote, wanted).then((learned) => {
          if (learned) deps.onCommitAuthors?.(remote)
        })
      }
      const present = await existingFiles(
        repo.root,
        commits.flatMap((c) => c.files.map((f) => f.path)),
      )
      return feedEntries(
        commits,
        (sha, email) => commitAuthors.identify(remote, sha, email),
        (path) => present.has(path),
      )
    }),

    changed: t.procedure
      .input(fields({ sha: 'string' }))
      .query(({ input }): Promise<string[]> => activeOrThrow().repo.changedFiles(input.sha)),

    fileDiff: t.procedure
      .input(fields({ path: 'string', sha: 'string' }))
      .query(async ({ input }): Promise<{ before: string; after: string }> => {
        const repo = activeOrThrow().repo
        const rel = safe(input.path)
        const after = await repo.show(input.sha, rel).catch(() => '')
        const before = await repo.show(`${input.sha}^`, rel).catch(() => '')
        return { before, after }
      }),

    compareRevisions: t.procedure
      .input(fields({ remote: 'string', path: 'string', before: 'string', after: 'string' }))
      .query(
        async ({
          input,
        }): Promise<RevisionComparison | { kind: 'unavailable'; reason: 'stale' }> => {
          if (
            !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(input.before) ||
            !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(input.after)
          ) {
            throw new TRPCError({ code: 'BAD_REQUEST', message: 'Invalid commit object id' })
          }
          const active = activeOrThrow()
          if (active.remote !== input.remote) throw new TRPCError({ code: 'PRECONDITION_FAILED' })
          const rel = safe(input.path)
          if (isSecretPath(rel))
            throw new TRPCError({ code: 'BAD_REQUEST', message: 'Secret paths cannot be compared' })
          const accountGeneration = deps.session.generation
          const accountId = String(deps.session.viewer?.accountId)
          const openRevision = vaultOpenRevision
          const transitionEpoch = mdxTrustTransitionEpoch
          const root = active.repo.root
          if (mdxTrustTransition > 0 || completedVaultOpenRevision !== openRevision)
            return { kind: 'unavailable', reason: 'stale' }
          const result = await compareRevisions(root, rel, input.before, input.after)
          if (
            mdxTrustTransition > 0 ||
            mdxTrustTransitionEpoch !== transitionEpoch ||
            deps.session.generation !== accountGeneration ||
            String(deps.session.viewer?.accountId) !== accountId ||
            deps.host.active() !== active ||
            active.remote !== input.remote ||
            active.repo.root !== root ||
            vaultOpenRevision !== openRevision ||
            completedVaultOpenRevision !== openRevision
          )
            return { kind: 'unavailable', reason: 'stale' }
          return result
        },
      ),

    restore: vaultMutation
      .input(fields({ remote: 'string', path: 'string', sha: 'string' }))
      .mutation(async ({ input }) => {
        const root = await rootFor(input.remote)
        const rel = safe(input.path)
        const text = await activeOrThrow().repo.show(input.sha, rel)
        mdxDiagnostics.invalidatePath(input.remote, rel)
        await writeAtomic(root, rel, text)
        await activeOrThrow().commitNow()
        return { ok: true as const }
      }),
  })

  const theme = t.router({
    read: t.procedure
      .input(fields({ remote: 'string' }))
      .query(({ input }): Promise<ResolvedTheme> => rootFor(input.remote).then(readVaultTheme)),

    holi: t.procedure.query(() => holiTheme()),

    write: t.procedure
      .input(fields({ remote: 'string', layer: 'string', patchJson: 'string' }))
      .mutation(async ({ input }) => {
        const layer = input.layer === 'local' ? 'local' : 'committed'
        const { patch, warnings } = parseThemePatch(input.patchJson)
        await writeVaultTheme(await rootFor(input.remote), layer, patch)
        return { ok: true as const, warnings }
      }),

    reset: t.procedure
      .input(fields({ remote: 'string', mode: 'string' }))
      .mutation(async ({ input }) => {
        if (input.mode !== 'light' && input.mode !== 'dark') {
          throw new TRPCError({ code: 'BAD_REQUEST', message: `no such mode: ${input.mode}` })
        }
        await resetVaultTheme(await rootFor(input.remote), input.mode)
        return { ok: true as const }
      }),
  })

  const settings = t.router({
    read: t.procedure
      .input(fields({ remote: 'string' }))
      .query(({ input }): Promise<ResolvedVaultSettings> =>
        rootFor(input.remote).then(readVaultSettings),
      ),

    pluginFailures: t.procedure
      .input(fields({ remote: 'string' }))
      .query(({ input }): Record<string, string> => deps.plugins.failures(input.remote)),

    write: t.procedure
      .input(fields({ remote: 'string', committedJson: 'string?', localJson: 'string?' }))
      .mutation(async ({ input }) => {
        const known = installedInfos()
        const transforms = knownTransforms(known)
        const parse = (json: string | null, target: 'committed' | 'local') => {
          const app = parseSettingsPatch(json, transforms, target)
          const plugins = parsePluginSettingsPatch(json, known)
          return {
            patch: { ...app.patch, ...plugins.patch },
            warnings: [...app.warnings, ...plugins.warnings],
          }
        }
        const committed = parse(input.committedJson ?? null, 'committed')
        const local = parse(input.localJson ?? null, 'local')
        const root = await rootFor(input.remote)
        await writeVaultSettings(root, { committed: committed.patch, local: local.patch })
        if ('plugins' in committed.patch || 'plugins' in local.patch) {
          deps.plugins.invalidate(input.remote)
          const active = deps.host.get(input.remote)
          if (active !== null) {
            await deps.plugins.reconcile(active, 'settings')
          } else {
            await deps.seed(root)
          }
          if (active !== null) {
            await active.refresh().catch((err) => console.error('[router] rescan:', err))
          }
        }
        return { ok: true as const, warnings: [...committed.warnings, ...local.warnings] }
      }),

    preCommit: t.procedure
      .input(fields({ remote: 'string' }))
      .query(async ({ input }): Promise<PreCommitStatus | null> => {
        if (deps.preCommit === undefined) return null
        return deps.preCommit.status(input.remote, await rootFor(input.remote))
      }),

    allowPreCommit: t.procedure
      .input(fields({ remote: 'string', hash: 'string' }))
      .mutation(async ({ input }) => {
        if (deps.preCommit === undefined) return { ok: false as const }
        const ok = await deps.preCommit.allow(input.remote, await rootFor(input.remote), input.hash)
        return { ok }
      }),

    disallowPreCommit: t.procedure
      .input(fields({ remote: 'string' }))
      .mutation(async ({ input }) => {
        await deps.preCommit?.disallow(input.remote)
        return { ok: true as const }
      }),
  })

  const ui = t.router({
    report: t.procedure
      .input((raw: unknown): UiReport & { remote: string } => {
        const { remote } = fields({ remote: 'string' })(raw)
        const r = raw as {
          splitFocus?: unknown
          focusedPath?: unknown
          selection?: unknown
          openPaths?: unknown
          shownPaths?: unknown
          recents?: unknown
        }
        const strings = (v: unknown) =>
          Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
        const recents = (Array.isArray(r.recents) ? r.recents : [])
          .filter(
            (e): e is RecentEntry =>
              e !== null &&
              typeof e === 'object' &&
              typeof (e as RecentEntry).kind === 'string' &&
              typeof (e as RecentEntry).key === 'string',
          )
          .slice(0, RECENTS_CAP)
          .map(({ kind, key, id }) => (typeof id === 'string' ? { kind, key, id } : { kind, key }))
        const focusedPath = typeof r.focusedPath === 'string' ? r.focusedPath : null
        return {
          remote,
          splitFocus: parseSplitFocusContext(r.splitFocus),
          focusedPath,
          selection: focusedPath === null ? null : lineRange(r.selection),
          openPaths: strings(r.openPaths),
          shownPaths: strings(r.shownPaths),
          recents,
        }
      })
      .mutation(({ input }) => {
        const { remote, ...report } = input
        deps.reportUi?.(remote, report)
      }),
  })

  const cap = t.router({
    names: t.procedure
      .input(fields({ remote: 'string' }))
      .query(async ({ input }): Promise<string[]> => {
        try {
          return await capabilities.names(input.remote, 'ui')
        } catch (err) {
          if (err instanceof CapabilityError) {
            throw new TRPCError({ code: 'NOT_FOUND', message: err.message })
          }
          throw err
        }
      }),

    run: t.procedure
      .input(fields({ remote: 'string', name: 'string', paramsJson: 'string?' }))
      .mutation(async ({ input }): Promise<unknown> => {
        let params: unknown
        try {
          params = input.paramsJson === undefined ? undefined : JSON.parse(input.paramsJson)
        } catch {
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'params are not JSON' })
        }
        try {
          const result = await capabilities.dispatch({
            door: 'ui',
            remote: input.remote,
            name: input.name,
            params,
          })
          return result.value
        } catch (err) {
          if (err instanceof CapabilityError) {
            throw new TRPCError({
              code: trpcCodeOf(err.code),
              message:
                err.next && !err.message.includes(err.next)
                  ? err.message + '\n' + err.next
                  : err.message,
            })
          }
          throw err
        }
      }),
  })

  const unsupported = (): UpdateStatus => ({
    supported: false,
    channel: 'stable',
    enabled: false,
    version: '',
    state: 'idle',
    availableVersion: null,
    percent: null,
    lastCheckAt: null,
    checkStartedAt: null,
    lastError: null,
  })
  const updates = t.router({
    status: t.procedure.query((): UpdateStatus => deps.updates?.status() ?? unsupported()),
    check: t.procedure.mutation(
      async (): Promise<UpdateStatus> => (await deps.updates?.check()) ?? unsupported(),
    ),
    download: t.procedure.mutation(
      async (): Promise<UpdateStatus> => (await deps.updates?.download()) ?? unsupported(),
    ),
    install: t.procedure.mutation(async () => (await deps.updates?.install()) ?? false),
    setChannel: t.procedure
      .input((raw: unknown): { channel: 'stable' | 'dev' } => {
        const channel = (raw as { channel?: unknown } | null)?.channel
        if (channel !== 'stable' && channel !== 'dev') throw new TRPCError({ code: 'BAD_REQUEST' })
        return { channel }
      })
      .mutation(
        async ({ input }): Promise<UpdateStatus> =>
          (await deps.updates?.setChannel(input.channel)) ?? unsupported(),
      ),
    setEnabled: t.procedure
      .input(fields({ enabled: 'boolean' }))
      .mutation(
        async ({ input }): Promise<UpdateStatus> =>
          (await deps.updates?.setEnabled(input.enabled)) ?? unsupported(),
      ),
    notes: t.procedure
      .input(fields({ version: 'string' }))
      .query(async ({ input }): Promise<ReleaseNotesAnswer> => {
        if (!isReleaseVersion(input.version)) throw new TRPCError({ code: 'BAD_REQUEST' })
        return (await deps.releaseNotes?.(input.version)) ?? { kind: 'none' }
      }),
  })

  const activity = t.router({
    entries: t.procedure.query((): ActivityEntry[] => deps.activity?.entries() ?? []),
    clear: t.procedure.mutation(() => {
      deps.activity?.clear()
      return { ok: true as const }
    }),
  })

  const logs = t.router({
    entries: t.procedure.query((): AppLogEntry[] => deps.logs?.entries() ?? []),
    clear: t.procedure.mutation(() => {
      deps.logs?.clear()
      return { ok: true as const }
    }),
  })

  const terminalInput = (raw: unknown) => fields({ remote: 'string', id: 'string' })(raw)
  const sizeOf = (raw: unknown): { cols: number; rows: number } => {
    const { cols, rows } = (raw ?? {}) as Record<string, unknown>
    const ok = (n: unknown): n is number =>
      typeof n === 'number' && Number.isInteger(n) && n > 0 && n < 10_000
    if (!ok(cols) || !ok(rows)) throw new Error('cols and rows must be positive integers')
    return { cols, rows }
  }
  const terminalsOrThrow = (): Terminals => {
    if (deps.terminals === undefined) throw new TRPCError({ code: 'PRECONDITION_FAILED' })
    return deps.terminals
  }
  const terminal = t.router({
    list: t.procedure
      .input(fields({ remote: 'string' }))
      .query(({ input }): TerminalInfo[] => deps.terminals?.list(input.remote) ?? []),
    create: t.procedure
      .input((raw: unknown) => ({ ...fields({ remote: 'string' })(raw), ...sizeOf(raw) }))
      .mutation(({ input }): TerminalOpened => {
        const active = deps.host.get(input.remote)
        if (active === null) {
          return { ok: false, message: 'That vault is not open.' }
        }
        return terminalsOrThrow().create({
          remote: active.remote,
          root: active.root,
          cols: input.cols,
          rows: input.rows,
        })
      }),
    replay: t.procedure
      .input(terminalInput)
      .query(({ input }): string => deps.terminals?.replay(input.remote, input.id) ?? ''),
    write: t.procedure
      .input((raw: unknown) => {
        const base = terminalInput(raw)
        const data = (raw as Record<string, unknown>).data
        if (typeof data !== 'string' || data.length > 1_000_000) throw new Error('bad data')
        return { ...base, data }
      })
      .mutation(({ input }) => {
        deps.terminals?.write(input.remote, input.id, input.data)
        return { ok: true as const }
      }),
    resize: t.procedure
      .input((raw: unknown) => ({ ...terminalInput(raw), ...sizeOf(raw) }))
      .mutation(({ input }) => {
        deps.terminals?.resize(input.remote, input.id, input.cols, input.rows)
        return { ok: true as const }
      }),
    kill: t.procedure.input(terminalInput).mutation(async ({ input }) => {
      await deps.terminals?.kill(input.remote, input.id)
      return { ok: true as const }
    }),
  })

  const app = t.router({
    loginItem: t.procedure.query((): { openAtLogin: boolean } => ({
      openAtLogin: deps.loginItem?.get() ?? false,
    })),
    setLoginItem: t.procedure
      .input(fields({ openAtLogin: 'boolean' }))
      .mutation(({ input }): { openAtLogin: boolean } => {
        deps.loginItem?.set(input.openAtLogin)
        return { openAtLogin: deps.loginItem?.get() ?? false }
      }),
  })

  async function captureDisplay<T extends { receipt: string | null; revision: string | null }>(
    input: { remote: string; path: string; ownerToken?: string },
    capture: (args: Parameters<typeof subscriptionReceipts.capture>[0]) => Promise<T>,
  ) {
    if (subscriptions === null)
      throw new TRPCError({
        code: 'INTERNAL_SERVER_ERROR',
        message: 'Subscriptions are unavailable.',
      })
    const active = activeOrThrow()
    if (active.remote !== input.remote)
      throw new TRPCError({
        code: 'PRECONDITION_FAILED',
        message: 'The vault changed; retry in the active vault.',
      })
    const ownerGuard =
      input.ownerToken === undefined
        ? undefined
        : (deps.subscriptionDisplayOwners?.resolve(input.ownerToken, {
            remote: active.remote,
            root: active.root,
            path: input.path,
          }) ?? null)
    if (ownerGuard === null)
      throw new TRPCError({
        code: 'PRECONDITION_FAILED',
        message: 'The display owner is invalid or expired.',
      })
    const accountId = deps.session.viewer?.accountId ?? null
    const accountGeneration = deps.session.generation
    const openRevision = vaultOpenRevision
    const scopeSnapshot = subscriptions.coveringScopeNow(active.remote, input.path)
    const scope = scopeSnapshot?.scope ?? null
    const checkpoint = await seenRevisions?.get(active.remote, input.path)
    const priorSeen = checkpoint?.seen ?? null
    const captured = await capture({
      repo: active.repo,
      root: active.root,
      remote: active.remote,
      path: input.path,
      scope,
      valid: () =>
        (ownerGuard === undefined || ownerGuard()) &&
        deps.host.active() === active &&
        vaultOpenRevision === openRevision &&
        completedVaultOpenRevision === openRevision &&
        accountId !== null &&
        (deps.session.viewer?.accountId ?? null) === accountId &&
        deps.session.generation === accountGeneration &&
        scopeSnapshot?.isCurrent() === true,
    })
    const currentSeen = await seenRevisions?.get(active.remote, input.path)
    if (
      (ownerGuard !== undefined && !ownerGuard()) ||
      (currentSeen?.seen ?? null) !== priorSeen ||
      !scopeSnapshot?.isCurrent() ||
      deps.host.active() !== active ||
      vaultOpenRevision !== openRevision ||
      completedVaultOpenRevision !== openRevision ||
      accountId === null ||
      (deps.session.viewer?.accountId ?? null) !== accountId ||
      deps.session.generation !== accountGeneration
    )
      return { ...captured, receipt: null, revision: null, priorSeen: null }
    return { ...captured, priorSeen: captured.revision === null ? null : priorSeen }
  }

  function htmlContext(remote: string, path: string) {
    const active = activeOrThrow()
    const owner = deps.htmlPageOwner?.()
    if (!deps.htmlPages || owner == null || active.remote !== remote || !deps.session.viewer)
      throw new TRPCError({
        code: 'PRECONDITION_FAILED',
        message: 'The HTML document context changed.',
      })
    return { owner, remote, root: active.root, path: vaultRelPath(path) }
  }

  return t.router({
    htmlPages: t.router({
      acquire: t.procedure
        .input(fields({ remote: 'string', path: 'string' }))
        .mutation(({ input }) => {
          const context = htmlContext(input.remote, input.path)
          const active = deps.host.active()
          const generation = deps.session.generation
          const openRevision = vaultOpenRevision
          return deps.htmlPages!.acquire(
            context,
            () =>
              deps.host.active() === active &&
              deps.session.generation === generation &&
              deps.session.viewer !== null &&
              vaultOpenRevision === openRevision &&
              completedVaultOpenRevision === openRevision &&
              deps.htmlPageOwner?.() === context.owner,
          )
        }),
      state: t.procedure
        .input(fields({ remote: 'string', path: 'string', nonce: 'string' }))
        .query(({ input }) => ({
          fingerprint: deps.htmlPages!.status(input.nonce, htmlContext(input.remote, input.path)),
        })),
      release: t.procedure.input(fields({ nonce: 'string' })).mutation(({ input }) => {
        deps.htmlPages?.release(input.nonce)
        return { ok: true as const }
      }),
    }),
    holiLinks: t.router({
      openPasted: t.procedure.input(fields({ url: 'string' })).mutation(({ input }) =>
        deps.openPastedHoliLink === undefined
          ? Promise.resolve({
              ok: false as const,
              message: 'This link cannot be opened.',
              detail: 'Link opening is unavailable.',
            })
          : deps.openPastedHoliLink(input.url),
      ),
    }),
    auth,
    github,
    vaults,
    notes,
    mdxTrust,
    comments,
    files,
    sync,
    history,
    subscriptions: t.router({
      list: t.procedure
        .input(fields({ remote: 'string', paths: 'string' }))
        .query(async ({ input }) => {
          if (subscriptions === null)
            throw new TRPCError({
              code: 'INTERNAL_SERVER_ERROR',
              message: 'Subscriptions are unavailable.',
            })
          const active = activeOrThrow()
          if (active.remote !== input.remote)
            throw new TRPCError({
              code: 'PRECONDITION_FAILED',
              message: 'The vault changed; retry in the active vault.',
            })
          const { remote, root } = active
          let paths: unknown
          try {
            paths = JSON.parse(input.paths)
          } catch {
            throw new TRPCError({ code: 'BAD_REQUEST', message: 'Invalid subscription paths.' })
          }
          if (!Array.isArray(paths) || paths.some((path) => typeof path !== 'string'))
            throw new TRPCError({ code: 'BAD_REQUEST', message: 'Invalid subscription paths.' })
          return subscriptions.list(remote, root, paths)
        }),
      readForDisplay: t.procedure
        .input((raw: unknown): { remote: string; path: string; mdxExecution?: MdxExecutionRef } => {
          const input = fields({ remote: 'string', path: 'string' })(raw)
          const reference = (raw as Record<string, unknown>).mdxExecution
          return reference === undefined
            ? input
            : { ...input, mdxExecution: executionRef(reference) }
        })
        .query(({ input }) =>
          captureDisplay(
            input,
            input.mdxExecution === undefined
              ? subscriptionReceipts.capture
              : async (args) => {
                  const evidence = mdxDiagnostics.displayedExecution(input.mdxExecution!)
                  if (
                    evidence.remote !== args.remote ||
                    evidence.path !== args.path ||
                    evidence.root !== realpathSync(args.root)
                  )
                    throw new TRPCError({
                      code: 'PRECONDITION_FAILED',
                      message: 'The MDX presentation context changed.',
                    })
                  const captured = await subscriptionReceipts.capture({
                    ...args,
                    valid: () => args.valid() && evidence.current(),
                  })
                  return captured.text === evidence.source
                    ? captured
                    : { ...captured, receipt: null, revision: null }
                },
          ),
        ),
      fingerprintForDisplay: t.procedure
        .input((raw) => {
          const parsed = fields({
            remote: 'string',
            path: 'string',
            publication: 'string?',
            ownerToken: 'string?',
          })(raw)
          if ((raw as Record<string, unknown>).ownerToken === null)
            throw new Error('ownerToken must be a string')
          return parsed
        })
        .query(async ({ input }) => {
          const { fingerprint, receipt, revision } = await captureDisplay(
            input,
            input.publication === undefined
              ? subscriptionReceipts.captureFingerprint
              : async (args) => {
                  const context = htmlContext(input.remote, input.path)
                  const nonce = input.publication!
                  const fingerprint = deps.htmlPages!.status(nonce, context)
                  const captured = await subscriptionReceipts.captureFingerprint({
                    ...args,
                    valid: () =>
                      args.valid() &&
                      fingerprint !== null &&
                      deps.htmlPages!.status(nonce, context) === fingerprint,
                  })
                  return captured.fingerprint === fingerprint
                    ? captured
                    : { ...captured, receipt: null, revision: null }
                },
          )
          return { fingerprint, receipt, revision }
        }),
      acknowledgeDisplay: t.procedure
        .input(fields({ remote: 'string', path: 'string', receipt: 'string' }))
        .mutation(async ({ input }) => {
          if (subscriptions === null || seenRevisions === null)
            throw new TRPCError({
              code: 'INTERNAL_SERVER_ERROR',
              message: 'Subscriptions are unavailable.',
            })
          const active = activeOrThrow()
          if (active.remote !== input.remote)
            throw new TRPCError({
              code: 'PRECONDITION_FAILED',
              message: 'The vault changed; retry in the active vault.',
            })
          const accountId = deps.session.viewer?.accountId ?? null
          const accountGeneration = deps.session.generation
          const scope = subscriptions.coveringScopeNow(active.remote, input.path)?.scope ?? null
          if (scope === null)
            throw new TRPCError({
              code: 'NOT_FOUND',
              message: 'This path is not explicitly subscribed.',
            })
          const consumed = subscriptionReceipts.consume(input.receipt, {
            remote: active.remote,
            root: active.root,
            path: input.path,
            scope: JSON.stringify(scope),
          })
          if (consumed === null)
            throw new TRPCError({
              code: 'PRECONDITION_FAILED',
              message: 'The display receipt is invalid or expired.',
            })
          const nowActive = deps.host.active()
          if (
            nowActive !== active ||
            (deps.session.viewer?.accountId ?? null) !== accountId ||
            deps.session.generation !== accountGeneration ||
            JSON.stringify(subscriptions.coveringScopeNow(active.remote, input.path)?.scope) !==
              JSON.stringify(scope)
          )
            throw new TRPCError({
              code: 'PRECONDITION_FAILED',
              message: 'The vault, account, or subscription changed; retry in the active vault.',
            })
          let proofHead: string | null = null
          return seenRevisions.acknowledge(
            active.remote,
            input.path,
            consumed.revision,
            async (ancestor, descendant) => {
              return active.repo.isAncestor(ancestor, descendant)
            },
            {
              stillOwned: async () => {
                if (!consumed.valid()) return false
                const head = await active.repo.historicalHead()
                if (head.kind !== 'commit') return false
                const validatedHead = repositoryHead(active.root)
                if (validatedHead === null || validatedHead !== head.sha) return false
                if (!(await active.repo.isAncestor(consumed.revision, validatedHead))) return false
                proofHead = validatedHead
                return consumed.valid() && repositoryHead(active.root) === validatedHead
              },
              publishOwned: () =>
                proofHead !== null && consumed.valid() && repositoryHead(active.root) === proofHead,
            },
          )
        }),
      changes: t.procedure
        .input(fields({ remote: 'string', path: 'string' }))
        .query(async ({ input }) => {
          if (subscriptions === null)
            throw new TRPCError({
              code: 'INTERNAL_SERVER_ERROR',
              message: 'Subscriptions are unavailable.',
            })
          const active = activeOrThrow()
          if (active.remote !== input.remote)
            throw new TRPCError({
              code: 'PRECONDITION_FAILED',
              message: 'The vault changed; retry in the active vault.',
            })
          const { remote, root, repo } = active
          const scope = await subscriptions.scope(remote, input.path)
          if (scope === null)
            throw new TRPCError({
              code: 'NOT_FOUND',
              message: 'This path is not explicitly subscribed.',
            })
          const accountId = deps.session.viewer?.accountId ?? null
          const accountGeneration = deps.session.generation
          const seen = seenRevisions === null ? new Map() : await seenRevisions.read(remote)
          return subscriptionChanges({
            repo,
            root,
            remote,
            baseline: scope.baseline,
            path: scope.path,
            provenanceFile: join(deps.userData ?? '', 'managed-commit-provenance.json'),
            accountId,
            current: () => {
              const current = deps.host.active()
              return (
                current === active &&
                current.remote === remote &&
                current.root === root &&
                (deps.session.viewer?.accountId ?? null) === accountId &&
                deps.session.generation === accountGeneration
              )
            },
            currentScope: () => subscriptions.scope(remote, scope.path),
            seen,
          })
        }),
      set: t.procedure
        .input(fields({ remote: 'string', path: 'string', enabled: 'boolean' }))
        .mutation(async ({ input }) => {
          if (subscriptions === null)
            throw new TRPCError({
              code: 'INTERNAL_SERVER_ERROR',
              message: 'Subscriptions are unavailable.',
            })
          const active = activeOrThrow()
          if (active.remote !== input.remote)
            throw new TRPCError({
              code: 'PRECONDITION_FAILED',
              message: 'The vault changed; retry in the active vault.',
            })
          const { remote, root, repo } = active
          return subscriptions.set(remote, root, input.path, input.enabled, () => repo.head())
        }),
    }),
    theme,
    settings,
    ui,
    cap,
    updates,
    app,
    activity,
    logs,
    terminal,
  })
}

const TRPC_CODE = {
  unauthorized: 'UNAUTHORIZED',
  forbidden: 'FORBIDDEN',
  'saml-required': 'FORBIDDEN',
  'rate-limited': 'TOO_MANY_REQUESTS',
  'not-found': 'NOT_FOUND',
  other: 'INTERNAL_SERVER_ERROR',
} as const satisfies Record<GitHubApiError['kind'], TRPCError['code']>

export type AppRouter = ReturnType<typeof createRouter>
