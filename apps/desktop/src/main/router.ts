/**
 * The router: main's typed API, and the seam the renderer calls over IPC.
 * Documents are identified by vault-relative path.
 *
 * There is deliberately **no authorization here**, and there must never be one:
 * with no server, a check running on the machine of the person it restricts is
 * theatre. GitHub decides what leaves, at push time (docs/features/auth.md).
 */
import { realpathSync } from 'node:fs'
import { lstat, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { initTRPC, TRPCError } from '@trpc/server'
import { resolveRelative } from '@holi/shared/path-safety-node'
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
import { fileCards, type FileCard } from './vault/file-cards'
import { copyNotes } from './vault/copy'
import { importFiles } from './vault/import-files'
import { exportFiles } from './vault/export-files'
import { moveNotes } from './vault/move'
import { getOrCreateDaily, sweepDaily } from './vault/daily'
import {
  BranchRefusedError,
  openRepo,
  remoteUrl,
  validBranchName,
  type BranchList,
  type Commit,
} from './git'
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
import { prepareManagedClone } from './vault/prepare-clone'
import {
  absPathFor,
  carryFolder,
  lockPath,
  pruneEmptiedFolder,
  removeDocFile,
  withFileLock,
  withFileLocks,
  writeAtomic,
} from './vault/vault-files'
import { vaultReadme } from './vault/readme'
import { renameNote } from './vault/rename'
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

/** The longest answer to "What is this vault for?", as the onboarding field caps it. */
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

/**
 * What the renderer is allowed to know about who is signed in, and nothing
 * beyond it.
 *
 * Hand-written rather than `Omit<StoredAuth, 'token'>`, because an `Omit` would
 * silently re-include whatever gets added to `StoredAuth` later. `accountId` is
 * absent on purpose too: it is our identity key, not the renderer's, and it has
 * no use for it.
 */
export interface PublicViewer {
  login: string
  name?: string
  avatarUrl?: string
}

/**
 * Where you stand on a vault's GitHub repo, for leaving and deleting it.
 * `gone`: GitHub no longer shows it to you. `accessVia` names the organization
 * your access comes through when it is not yours to drop; `others` are the
 * other collaborators, whom a delete takes it from too.
 */
export type VaultMembership =
  | { kind: 'gone' }
  | { kind: 'live'; owned: boolean; canAdmin: boolean; accessVia: string | null; others: string[] }

export interface RouterDeps {
  registry: VaultRegistry
  /** Electron userData for machine-local subscription state. */
  userData?: string
  /** The shared main-side Holi link validation/opener, used by paste. */
  openPastedHoliLink?: (
    url: string,
  ) => Promise<{ ok: true } | { ok: false; message: string; detail: string }>
  session: GitHubSession
  /** The one machine-local MDX trust store, composed by main. */
  mdxTrust?: MdxTrustStore
  mdxConsent?: MdxConsentStore
  mdxExternalFetch?: typeof fetchMdxExternalData
  onMdxResourcesChanged?: (remote: string) => void
  onMdxExecutionFocused?: (remote: string, reference: MdxExecutionRef) => void
  mdxApplicationReady?: () => boolean
  /** Main invalidates view leases and trust contexts when its document retires. */
  onMdxDiagnosticsInvalidate?: (invalidate: (retireDocument?: boolean) => void) => void
  /** Main permanently closes view leases when the app quits. */
  onMdxDiagnosticsClose?: (close: () => void) => void
  mdxCompiler?: MdxResources
  mdxExecutionHost?: MdxExecutionHost
  showPath?: (remote: string, path: string, options: { heading?: string }) => void
  /** Which vault is open, and everything running behind it. */
  host: VaultHost
  /**
   * Write what a vault must have (`vault/seed/seed.ts`), over the seed
   * contributions the composition root assembled. Run before a vault goes
   * live, on add and on every open.
   */
  seed: (root: string) => Promise<SeedResult>
  /**
   * Start the plugins the vault at `root` enables (`plugin-host/host.ts`).
   * Run after the seed on add and open, and after a write to its plugins.
   * `opened` activates them in the vault once it is open. `scanClaimsFor`
   * is what the scanner claims in the vault at `root`. `syncBackground`
   * looks again at what runs across vaults, after a vault leaves the registry.
   */
  plugins: {
    reconcile(vault: OpenVault, why: 'open' | 'settings' | 'snapshot'): Promise<void>
    invalidate(remote?: string): void
    setDisplayed(remote: string | null): void
    syncBackground(): Promise<void>
    failures(remote: string): Record<string, string>
    scanClaimsFor(root: string): Promise<readonly ScanClaim[]>
  }
  /**
   * The vault `remote` finished opening: seeded, opened and its plugins
   * started. What has to follow the whole open starts here, such as the skills
   * update on open (`vault/seed/update-on-open.ts`). Not awaited.
   */
  opened?: (remote: string) => void
  /** The managed root clones live under — `~/Holi` in the app, a tmpdir in
   *  tests. Passed in rather than read from `vaultRoot()` here so the router
   *  has no ambient dependency on the environment. */
  vaultRoot: string
  /** Clone preparation, injectable for router tests that use non-Git fixture roots. */
  prepareClone?: (root: string) => Promise<void>
  /**
   * Where to clone a remote *from*. Defaults to its credential-free GitHub URL.
   *
   * A seam rather than a constant because the URL is not always derivable from
   * `owner/repo`: a GitHub Enterprise host is a different origin, and a local
   * bare repo is how the sync engine is exercised without a token at all.
   */
  cloneUrlFor?: (remote: string) => string
  /**
   * Electron's `shell.openExternal`, injected rather than imported so this
   * module keeps typechecking and testing under plain Node.
   *
   * Sign-in opens `github.com/login/device` in the **system** browser, so the
   * grant reuses the user's existing GitHub session and no credential enters
   * the app's web context; sharing deep-links to the repo's collaborator
   * settings, because Holi does not implement invitation.
   */
  openExternal: (url: string) => Promise<void>
  /**
   * Move a directory to the OS trash (Electron's `shell.trashItem`), injected
   * for the same reason as `openExternal`.
   *
   * Sign-out's "also delete local clones" uses this rather than a hard `rm`, on
   * purpose: a clone removed by mistake is recoverable from the trash. A
   * destructive account action should be undoable.
   */
  trashItem: (path: string) => Promise<void>
  /**
   * Show a file in the system's file manager (Electron's
   * `shell.showItemInFolder`), injected for the same reason as `openExternal`.
   * Handed only a path `files.reveal` resolved inside the vault.
   */
  showItemInFolder: (path: string) => void
  /** The vault's own `.pre-commit-config.yaml`: its status here, and this
   *  person's allowance (`vault/hooks/pre-commit.ts`). Absent in tests that do
   *  not reach it. */
  preCommit?: Pick<VaultPreCommit, 'status' | 'allow' | 'disallow'>
  /** Wall-clock, injected so `lastOpenedAt` is testable. */
  now?: () => string
  /**
   * Today, **local**, as `YYYY-MM-DD` — the frame a recurrence rolls against.
   *
   * Separate from `now()` rather than sliced off it: `now()` is a UTC instant,
   * and for anyone west of Greenwich its date reads as yesterday for part of the
   * evening. The machine's local time is the only frame there is.
   */
  today?: () => string
  /**
   * The capability host the composition root built over its registry, shared
   * with the CLI door (`capabilities/dispatch.ts`); `cap.run` and `cap.names`
   * go through it. Optional so a test router builds without it; absent, every
   * method is "no such method".
   */
  capabilities?: CapabilityHost
  /** The collaborator lists the capability services read too, so Settings
   *  and an app share one. Optional: absent, the router keeps its own. */
  members?: MembersCache
  /** The accounts behind commit emails, shared with a task mention's author.
   *  Optional: absent, the router keeps its own. */
  commitAuthors?: CommitAuthors
  /** Where the renderer's report of what the person is looking at lands (the
   *  agent's focus file, the bridge's recents). Optional like the rest:
   *  absent, a report is dropped. */
  reportUi?: (remote: string, report: UiReport) => void
  /** Updating Holi itself (`updates/updater.ts`). Optional: absent, as in
   *  tests, the app reads as a build that cannot update. */
  updates?: Omit<Updater, 'dispose'>
  /** A release's notes from its GitHub release (`updates/release-notes.ts`).
   *  Optional: absent, as in tests, no release has any. */
  releaseNotes?: (version: string) => Promise<ReleaseNotesAnswer>
  /** Whether Holi opens at login, this machine's login item. Optional: absent,
   *  as in tests, it reads as off and cannot be set. */
  loginItem?: { get(): boolean; set(open: boolean): void }
  /** The activity log the bottom panel's Output shows (`activity/log.ts`).
   *  Optional: absent, as in tests, it reads as empty. */
  activity?: Pick<ActivityLog, 'entries' | 'clear'>
  /** Everything Holi prints, for the bottom panel's Logs (`logs/app-log.ts`).
   *  Optional: absent, as in tests, it reads as empty. */
  logs?: Pick<AppLog, 'entries' | 'clear'>
  /** The bottom panel's shells (`terminal/terminals.ts`). Optional: absent,
   *  a terminal cannot be opened. */
  terminals?: Terminals
  /** GitHub named the account behind more of `remote`'s commits: the activity
   *  feed reads differently now. Optional: absent, nobody is told. */
  onCommitAuthors?: (remote: string) => void
}

/** Whether a clone carries the `.holi/vault` marker — i.e. it is a Holi vault
 * rather than an arbitrary repo. The durable on-disk twin of the `holi-vault`
 * GitHub topic (github/api.ts). Its EXISTENCE is the whole signal; the one line
 * inside is a format version nothing branches on yet. */
async function isVaultClone(root: string): Promise<boolean> {
  return readFile(join(root, VAULT_MARKER_FILE), 'utf8').then(
    () => true,
    () => false,
  )
}

/** A tiny validator, so the router keeps its input contract without pulling in a
 * schema library for four shapes. Each one throws on anything it did not ask
 * for; tRPC turns that into a BAD_REQUEST. */
type FieldKind = 'string' | 'string?' | 'boolean' | 'boolean?'

/** What a spec entry produces once parsed. */
type ValueOf<K extends FieldKind> = K extends 'boolean' | 'boolean?' ? boolean : string

type Parsed<T extends Record<string, FieldKind>> = {
  [K in keyof T as T[K] extends `${string}?` ? never : K]: ValueOf<T[K]>
} & {
  // Genuinely optional, not "required and possibly undefined". tRPC infers a
  // procedure's input from this type, so the difference is whether a caller may
  // omit the key at all — and every optional field here is one a caller omits.
  [K in keyof T as T[K] extends `${string}?` ? K : never]?: ValueOf<T[K]>
}

/**
 * Booleans are **checked, never coerced**: a coerced `"false"` reads as true,
 * which is how a calendar silently switches back on.
 */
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

/** Batch inputs the `fields` helper cannot express. Each throws on a
 *  bad shape; tRPC turns that into a BAD_REQUEST. The RETURN type is the client's
 *  input contract (tRPC infers it), so the keys here are what callers pass. */
function pairsOf(
  raw: unknown,
  key: 'moves' | 'copies' | 'folders',
): { from: string; to: string }[] {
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

/** A comment's anchor as the panel sends it: the passage and its context. */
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
} {
  const folders = (raw as Record<string, unknown>).folders
  return {
    ...fields({ remote: 'string' })(raw),
    moves: pairsOf(raw, 'moves'),
    folders: folders === undefined ? [] : pairsOf(raw, 'folders'),
  }
}

function copiesInput(raw: unknown): { remote: string; copies: { from: string; to: string }[] } {
  return { ...fields({ remote: 'string' })(raw), copies: pairsOf(raw, 'copies') }
}

/** A selection's lines, 1-based and inclusive, or null for anything else. */
function lineRange(raw: unknown): LineRange | null {
  if (raw === null || typeof raw !== 'object') return null
  const { startLine, endLine } = raw as Record<string, unknown>
  const line = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 1
  if (!line(startLine) || !line(endLine) || endLine < startLine) return null
  return { startLine, endLine }
}

/** A list of strings from an untrusted input. Shared by the drop-import, whose
 *  sources are absolute OS paths rather than vault paths and so cannot ride
 *  `pathsInput`'s vault-relative contract. */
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

function stringList(raw: unknown, key: string): string[] {
  const list = (raw as Record<string, unknown>)[key]
  if (!Array.isArray(list) || list.some((p) => typeof p !== 'string')) {
    throw new Error(`${key} must be an array of strings`)
  }
  return list as string[]
}

/** `pathsInput`, plus the folders the delete was aimed at (optional). */
function deleteManyInput(raw: unknown): { remote: string; paths: string[]; folders: string[] } {
  const folders = (raw as Record<string, unknown>).folders
  return {
    ...pathsInput(raw),
    folders: folders === undefined ? [] : stringList(raw, 'folders'),
  }
}

/** Home's feed: this many commits, and this many of each one's files. */
const ACTIVITY_LIMIT = 12
const ACTIVITY_FILES = 5
/** Commits the activity popover reads: a day or two of a busy vault. */
const FEED_COMMITS = 100

export function createRouter(deps: RouterDeps) {
  const now = deps.now ?? (() => new Date().toISOString())
  const today = deps.today ?? (() => localDate(new Date()))
  let vaultOpenRevision = 0
  let completedVaultOpenRevision = 0
  // One token per live ownership context, shared by split source views. Never
  // retain every status request or references to a growing set of old vaults.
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

  /**
   * A write must be visible to the very next read.
   *
   * `vaults.snapshot` answers from `ActiveVault`'s cache, and the filesystem
   * watcher is only a *hint* that genuinely drops `add` events on macOS, so a
   * create-then-re-read would race a debounce the renderer cannot see.
   *
   * Rescanning here rather than in `vaults.snapshot` keeps the read cheap: a
   * read is answered from memory, and a *write* is what invalidates it. A
   * middleware, so the next write procedure gets it without remembering to.
   *
   * It refreshes even when the mutation failed, on purpose. "Already exists" is
   * precisely the case where the caller's picture of the vault is wrong, so that
   * is the worst possible moment to skip the resync.
   */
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

  /** Every procedure that writes into a vault. Use this rather than
   *  `t.procedure` so the cache cannot be left behind — see `refreshesVault`. */
  const vaultMutation = t.procedure.use(refreshesVault)

  /** The open vault, or a refusal. Every `sync.*` procedure goes through here so
   *  "nothing is open" is one message rather than a null dereference. */
  function activeOrThrow(): ActiveVault {
    const active = deps.host.active()
    if (active === null) {
      throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'no vault is open' })
    }
    return active
  }

  /**
   * Clone-or-adopt, seed, register, open. The order matters at both ends:
   * nothing is registered until the clone is really there (a half-registered
   * vault is one the switcher can never open), and the seed runs before the
   * vault goes live so the `.gitignore` is in place before any commit can be.
   */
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
          // Validate before any preparation or seed side effects. A rejected clone
          // is never entered into the registry.
          if (opts.requireVault && !(await isVaultClone(repo.root))) {
            if (outcome.kind === 'cloned') await rm(repo.root, { recursive: true, force: true })
            throw new Error(
              `${remote} is not a Holi vault. Create a new vault instead of adopting this repo.`,
            )
          }
          await (deps.prepareClone ?? prepareManagedClone)(repo.root)
          await deps.seed(repo.root)
          // A new vault's README, beside the seed so it lands in the first commit.
          // Not a once-seed file: it is written from this vault's own answer. Never
          // over one that is already there (`wx`).
          if (opts.readme !== undefined) {
            await writeFile(join(repo.root, 'README.md'), opts.readme, { flag: 'wx' }).catch(
              (err: NodeJS.ErrnoException) => {
                if (err.code !== 'EEXIST') throw err
              },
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
      return await active.snapshot()
    } finally {
      finishTransition()
    }
  }
  /** remote -> the clone's root on this machine. Every path-taking procedure
   * goes through here, so an unknown vault fails once, in one place. */
  async function rootFor(remote: string): Promise<string> {
    const canonicalRemote = canonicalGitHubRemote(remote)
    const entry = (await deps.registry.list()).find(
      (e) => canonicalGitHubRemote(e.remote) === canonicalRemote,
    )
    if (!entry) throw new TRPCError({ code: 'NOT_FOUND', message: `no such vault: ${remote}` })
    return entry.path
  }

  /** The vault's contents: the live cache when the vault asked about is the open
   * one — a second walk could only disagree with what the renderer already has —
   * and a fresh scan otherwise. */
  async function snapshotFor(remote: string): Promise<VaultSnapshot> {
    const active = deps.host.get(remote)
    if (active !== null) return active.snapshot()
    const root = await rootFor(remote)
    return scanVault(root, await deps.plugins.scanClaimsFor(root))
  }

  /** Every path from the renderer or the agent re-validates here. This is the
   * only thing between an input and the user's filesystem (architecture §8). */
  function safe(path: string): VaultRelPath {
    try {
      return vaultRelPath(path)
    } catch (err) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: (err as Error).message })
    }
  }

  /** Refuse a planted scratchpad link rather than reading through it or
   * replacing it with the atomic writer. Missing leaves remain valid writes. */
  async function guardScratchpadLink(root: string, rel: VaultRelPath): Promise<void> {
    if (rel.toLowerCase() !== SCRATCHPAD_PATH.toLowerCase()) return
    const info = await lstat(join(root, rel)).catch(() => null)
    if (info?.isSymbolicLink()) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'scratchpad path cannot be a symlink' })
    }
  }

  /** `path` on this machine: canonicalised, proven inside the vault, in the
   * platform's own separators. Only main builds one; the renderer asks. */
  async function onDisk(remote: string, path: string): Promise<string> {
    const root = await rootFor(remote)
    try {
      return await resolveRelative(root, safe(path))
    } catch (err) {
      if (err instanceof TRPCError) throw err
      throw new TRPCError({ code: 'BAD_REQUEST', message: (err as Error).message })
    }
  }

  /** The renderer-facing projection of the session. */
  function publicViewer(): PublicViewer | null {
    const v = deps.session.viewer
    return v === null ? null : { login: v.login, name: v.name, avatarUrl: v.avatarUrl }
  }

  /**
   * Which `owner` to hand `createRepo`. GitHub can only create a repo under the
   * signed-in user (`POST /user/repos`, no owner) or an org they belong to
   * (`POST /orgs/{org}/repos`) — there is no "create under another user". So an
   * owner that IS the viewer must collapse to `undefined`; otherwise the org
   * endpoint 404s on the personal-account name, which is exactly what the
   * onboarding owner picker sends by default.
   */
  function repoOwner(owner: string | undefined): string | undefined {
    return owner && owner !== deps.session.viewer?.login ? owner : undefined
  }

  /**
   * Every GitHub call goes through here, so the mapping from *which kind of no*
   * to what the renderer is told lives in one place.
   *
   * The SSO URL rides in the message because it is advice for a human: a
   * `FORBIDDEN` with no URL is a dead end.
   */
  async function gh<T>(fn: () => Promise<T>): Promise<T> {
    // Refuse before the request rather than sending an unauthenticated one and
    // letting a 401 arrive at the same place by accident.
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

  /** The signed-in login. `gh` has already refused a missing token, and a
   *  token is only ever stored with its viewer. */
  function viewerLogin(): string {
    const login = deps.session.viewer?.login
    if (!login) throw new TRPCError({ code: 'UNAUTHORIZED', message: 'not signed in to GitHub' })
    return login
  }

  /**
   * Commit and push `remote`, then report what is still only here.
   *
   * The open vault goes through its own loop, which knows how to recover from
   * a rejected push. Any other vault was flushed when it was closed, so a dirty
   * tree there is someone's edit made outside Holi: it counts as stuck rather
   * than being committed from here, where its pre-commit hook has no endpoint.
   */
  async function settleVault(remote: string): Promise<{ ahead: number; dirty: boolean }> {
    const active = deps.host.get(remote)
    if (active !== null) {
      await active.commitNow()
      await active.pushNow()
      const { ahead, dirty } = await active.repo.status()
      return { ahead, dirty }
    }
    const repo = openRepo(await rootFor(remote), { token: () => deps.session.token() })
    let status = await repo.status()
    if (status.ahead > 0 && !status.dirty) {
      try {
        let pushed = await repo.push()
        if (pushed.kind === 'rejected' && pushed.reason === 'non-fast-forward') {
          if ((await repo.pull()).kind !== 'conflict') pushed = await repo.push()
        }
      } catch (err) {
        // Offline, or the remote is gone: the status below says what is left.
        console.error(`[vaults] could not push ${remote}:`, err)
      }
      status = await repo.status()
    }
    return { ahead: status.ahead, dirty: status.dirty }
  }

  /** The guard on every removal that could lose work: settle, and refuse if
   *  anything is still only on this machine. The dialog settles first and says
   *  so; this is the backstop. */
  async function refuseIfStuck(remote: string): Promise<void> {
    const { ahead, dirty } = await settleVault(remote)
    if (ahead > 0 || dirty) {
      throw new TRPCError({
        code: 'PRECONDITION_FAILED',
        message: 'this vault has work that has not reached GitHub',
      })
    }
  }

  /**
   * One vault's clone to the OS Trash, and out of the registry: sign-out's
   * `deleteClones`, for one vault. Closed first when it is the open one, so no
   * watcher or timer fires into a moved tree. Trash before unregister, so a
   * clone that will not move stays listed rather than orphaned.
   */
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

  /** The remote is interpolated into a URL, so it is validated before it is. */
  function safeRemote(remote: string): string {
    if (!isRemote(remote)) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: `not an owner/repo remote: ${remote}` })
    }
    return remote
  }

  /**
   * The sign-in in progress.
   *
   * The device flow is two-phase — a code to show, then a grant that lands
   * later — and a tRPC procedure returns once. So `signIn` stashes the flow and
   * `awaitSignIn` waits on it: the renderer paints the code immediately and
   * long-polls for the verdict, rather than polling `auth.status` and guessing
   * when to stop.
   */
  let signInFlow: DeviceFlow | null = null

  const auth = t.router({
    status: t.procedure.query(() => ({ viewer: publicViewer() })),

    signIn: t.procedure.mutation(async () => {
      signInFlow = await deps.session.signIn()
      // The URI GitHub returned, never a hardcoded one — the code on screen
      // belongs to whatever it said.
      await deps.openExternal(signInFlow.code.verificationUri)
      return signInFlow.code
    }),

    awaitSignIn: t.procedure.mutation(async () => {
      if (signInFlow === null) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'no sign-in in progress' })
      }
      const result = await signInFlow.wait()
      signInFlow = null
      // The token stops here. The renderer gets the identity and nothing else.
      return result.kind === 'granted'
        ? { kind: 'granted' as const, viewer: publicViewer() }
        : { kind: result.kind }
    }),

    cancelSignIn: t.procedure.mutation(() => {
      signInFlow?.cancel()
      return { ok: true as const }
    }),

    signOut: t.procedure.mutation(async () => {
      // The keychain entry goes, the clones stay. Removing one is a separate,
      // deliberate act: `deleteClones`, or leaving or deleting a vault.
      await deps.session.signOut()
      // Another account may see other members, or none.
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
        // Visibility arrives *with* the members rather than from a second call
        // the UI could forget to make: a vault silently becoming public is the
        // highest-severity thing that can happen to it, and this panel is the
        // only surface that would ever show it.
        // The list is cached; the visibility never is.
        const [repo, collaborators] = await Promise.all([
          deps.session.api.repo(remote),
          members.get(remote),
        ])
        return { visibility: repo.visibility, collaborators }
      }),
    ),

    /**
     * Who has written a file, for the document header. GitHub's answer where
     * it has one (accounts and avatars); offline, signed out, or for commits
     * not pushed yet, the local log's author names.
     */
    fileContributors: t.procedure
      .input(fields({ remote: 'string', path: 'string' }))
      .query(async ({ input }): Promise<Contributor[]> => {
        const remote = safeRemote(input.remote)
        const path = safe(input.path)
        try {
          const found = await gh(() => deps.session.api.fileContributors(remote, path))
          if (found.length > 0) return found
        } catch {
          // Fall through to the local history.
        }
        const commits = await activeOrThrow()
          .repo.log({ path })
          .catch(() => [])
        const names = [...new Set(commits.map((commit) => commit.author))]
        return names.map((name) => ({ login: null, name, avatarUrl: null }))
      }),
    /** What the vault's repo weighs on GitHub, for its usage reading. */
    repoSize: t.procedure.input(fields({ remote: 'string' })).query(({ input }) =>
      gh(async () => ({
        sizeKb: (await deps.session.api.repo(safeRemote(input.remote))).sizeKb,
      })),
    ),

    openCollaboratorSettings: t.procedure
      .input(fields({ remote: 'string' }))
      .mutation(async ({ input }) => {
        // Holi does not implement invitation; it points at the flow that does.
        // Settings is about to change who is in it: whatever list is read
        // after this asks GitHub rather than the cache. An invite shows once
        // accepted, so it can still take a cache lifetime to appear.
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
        // Opening is what starts the watcher and the sync loop — the snapshot
        // is a by-product, and comes from the vault that is now live rather
        // than from a second read that could already disagree with it.
        try {
          const root = await rootFor(input.remote)
          /**
           * Seed on **open**, not only on clone, for what an open may still
           * do: create a missing once-file and merge `.claude/settings.json`.
           * Skills and hooks are written only at creation.
           *
           * Before `host.open`, for `addVault`'s reason: nothing can be committed
           * ahead of the `.gitignore`.
           */
          await deps.host.prepare(input.remote, async (coldStart) => {
            if (coldStart) await (deps.prepareClone ?? prepareManagedClone)(root)
            await deps.seed(root)
          })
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
          // A failed open still settles this activation attempt. Leaving its
          // revision permanently incomplete would fence reads from the still-
          // active vault until another successful open.
          if (revision === vaultOpenRevision) completedVaultOpenRevision = revision
          throw error
        }
      }),

    add: t.procedure
      .input(fields({ remote: 'string', url: 'string?' }))
      // Clone the chosen repo into the managed root and open it, but only if it
      // is already a vault (see `addVault`'s `requireVault`).
      .mutation(({ input }) =>
        addVault(safeRemote(input.remote), input.url, { requireVault: true }),
      ),

    create: t.procedure
      .input(fields({ name: 'string', owner: 'string?', url: 'string?', purpose: 'string?' }))
      // A private repo, seeded, committed, pushed, opened. `purpose` is the
      // answer to "What is this vault for?": the README's paragraph and the
      // repo's description on GitHub.
      .mutation(async ({ input }): Promise<VaultSnapshot> => {
        // The renderer caps the answer; this caps a raw call the same way.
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
        // The seed is the repo's first commit, and it has to leave the machine:
        // a "vault" that exists only locally is not one anybody can be invited
        // to. A brand-new repo should not wait out the coalesce timer to become
        // shareable, so kick the push explicitly.
        const active = deps.host.get(repo.remote)
        if (active !== null) {
          await active.commitNow()
          await active.pushNow()
        }
        // Mark it a vault ONLY here, after its content has been pushed. The
        // topic is what the picker filters on, so setting it earlier would leave
        // a topic'd-but-empty repo in everyone's "join" list that the adopt
        // guard then refuses.
        await gh(() => deps.session.api.markVault(repo.remote))
        return snapshot
      }),

    snapshot: t.procedure
      .input(fields({ remote: 'string' }))
      .query(({ input }): Promise<VaultSnapshot> => snapshotFor(input.remote)),

    remove: t.procedure
      .input(fields({ remote: 'string' }))
      // Deregisters the vault; the clone stays on disk. Deleting someone's files
      // — which may hold unpushed commits — is never a side effect here.
      .mutation(async ({ input }) => {
        const finishTransition = beginMdxTrustTransition()
        try {
          await deps.host.remove(input.remote)
          await deps.plugins.syncBackground()
        } finally {
          finishTransition()
        }
      }),

    // What "also delete local clones" would throw away. One
    // entry per registered clone with commits that never reached the remote, so
    // the sign-out dialog can warn before deleting. Advisory and best-effort: a
    // clone whose status can't be read (a local-fixture repo, a broken clone) is
    // omitted rather than breaking the whole summary — `status().ahead` needs the
    // upstream ref, which every real managed clone has.
    unpushed: t.procedure.query(async (): Promise<{ remote: string; ahead: number }[]> => {
      const out: { remote: string; ahead: number }[] = []
      for (const e of await deps.registry.list()) {
        try {
          const { ahead } = await openRepo(e.path).status()
          if (ahead > 0) out.push({ remote: e.remote, ahead })
        } catch {
          // best-effort: skip a clone we can't inspect
        }
      }
      return out
    }),

    // Sign-out's optional "also delete local clones". **Recoverable on
    // purpose:** each clone goes to the OS trash, not `rm -rf`, so a vault
    // deleted by mistake can be restored.
    //
    // Close the active vault first: its watcher and autosave/push timers run on
    // the clone dir, and trashing it out from under them would fire events into a
    // moved tree. `close()` also flushes and pushes the active vault on the way
    // out, so its work reaches the remote before the local copy goes. Per-clone
    // best-effort: one that won't trash stays on disk AND in the registry, never
    // orphaned.
    deleteClones: t.procedure.mutation(async (): Promise<{ ok: true }> => {
      const finishTransition = beginMdxTrustTransition()
      try {
        // Every registered clone may have a runtime: background runtimes keep
        // their own watcher and timers even when another vault is selected.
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

    /**
     * What this person may do to the vault on GitHub, for the leave and delete
     * dialogs. `gone` is a remote GitHub no longer shows them: deleted,
     * or their access was taken away. Either way the clone is all that is left.
     */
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
            // Names for the delete confirm only: a listing GitHub refuses must
            // not stop someone leaving.
            members.get(remote).catch(() => []),
            // A personal repo has no other kind of access to have.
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

    /**
     * Get the vault's work onto its remote, and say what could not go.
     * Leaving and deleting both wait on this: nothing is trashed while work is
     * stuck on this machine.
     */
    settle: t.procedure
      .input(fields({ remote: 'string' }))
      .mutation(({ input }) => settleVault(safeRemote(input.remote))),

    /**
     * Drop your own access on GitHub, then the clone. Refused for a vault
     * you own: an owner who wants out deletes it. Access that comes through an
     * organization is not yours to drop, so it stays, and the answer says whose
     * it is.
     */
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

    /** Delete is GitHub's to do: this opens the repo's settings, whose
     *  Danger Zone holds it, and `forgetDeleted` follows once it is done. */
    openRepoSettings: t.procedure
      .input(fields({ remote: 'string' }))
      .mutation(async ({ input }) => {
        await deps.openExternal(`https://github.com/${safeRemote(input.remote)}/settings`)
        return { ok: true as const }
      }),

    /**
     * The clone of a vault that is gone from GitHub goes to the Trash.
     * Main asks GitHub itself rather than taking the renderer's word: the clone
     * is only let go once the remote answers 404, so a repo still standing keeps
     * its local copy (`gone: false`) however the dialog got here.
     */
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

    // "Commit anyway" for a file the large-file gate held back: the user has
    // decided this big asset belongs in git. Bypasses the pre-commit hook.
    commitFile: vaultMutation
      .input(fields({ remote: 'string', path: 'string' }))
      .mutation(async ({ input }) => {
        const active = await activeOrThrow()
        if (active.remote !== safeRemote(input.remote)) throw new Error('Vault is no longer active')
        await active.commitHeldBack(safe(input.path))
        return { ok: true as const }
      }),

    // "Keep local" for a held-back file: git-ignore it machine-locally so it
    // stays on disk but never commits or syncs (`.git/info/exclude`).
    keepFileLocal: vaultMutation
      .input(fields({ remote: 'string', path: 'string' }))
      .mutation(async ({ input }) => {
        await openRepo(await rootFor(input.remote)).excludeLocally(safe(input.path))
        return { ok: true as const }
      }),
  })

  /** Does this file exist? The existence half of "create must not clobber". */
  async function exists(root: string, rel: VaultRelPath): Promise<boolean> {
    return (await readFile(absPathFor(root, rel), 'utf8').catch(() => null)) !== null
  }

  /**
   * Bytes for a file the renderer renders itself (the PDF viewer). The
   * `holi-vault://` protocol serves the same bytes to `<img>`, but a renderer
   * `fetch` of it fails on CORS, and giving the protocol a permissive header
   * would open it to the sandboxed vault-app frames too: a packaged `file://`
   * renderer sends the same `null` origin they do, so no origin check could tell
   * them apart. So bytes cross the IPC seam instead, as a `Uint8Array` that
   * structured clone carries verbatim.
   */
  const files = t.router({
    /** Where a vault file lives on this machine, for the row menu's Copy
     *  absolute path. */
    absolutePath: t.procedure
      .input(fields({ remote: 'string', path: 'string' }))
      .query(({ input }): Promise<string> => onDisk(input.remote, input.path)),

    /** Capture unread changes against every explicitly saved subscription scope. */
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

    /** Acknowledge only revisions captured by an unread receipt. */
    markRead: t.procedure
      .input(fields({ remote: 'string', path: 'string', receipt: 'string' }))
      .mutation(({ input }) => unreadReceipts.acknowledge(input)),

    /** Show a vault file in Finder, Explorer or the file manager. */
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
        // A fresh copy, not the Buffer: small Buffers are views into a shared
        // 8 KB pool, and structured clone copies the whole underlying buffer.
        return new Uint8Array(buf)
      }),

    /** Overwrite a binary in place; returns the mtime the scanner will report,
     *  so the writer can tell its own change from a foreign one. */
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
    // Retire the context synchronously, before registry or trust-store I/O can
    // yield to a compile using this token. The captured identity remains the
    // authority for this in-flight operation; it is not re-read from the
    // renderer-facing token slot after retirement.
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
        await guardScratchpadLink(root, rel)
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

    /**
     * The notes whose text holds `q`, most recently modified first: ⌘P's rows
     * after the name matches it ranks itself. Holi's own UI, so nothing is out
     * of reach, the agent surface included; the palette shows only what it
     * would list by name anyway.
     */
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

    /** The finder's facts about each of a folder's files (`file-cards.ts`):
     *  size, last commit, and a note's summary. Against the active vault's
     *  repo, which is the only one the finder shows. */
    fileCards: t.procedure.input(pathsInput).query(async ({ input }): Promise<FileCard[]> => {
      const root = await rootFor(input.remote)
      const repo = activeOrThrow().repo
      return fileCards(root, input.paths.map(safe), async (path) => {
        const [last] = await repo.log({ path, limit: 1 })
        return last === undefined ? null : { date: last.date, author: last.author }
      })
    }),

    /** The file's last commit, first commit and commit count. Null when the
     *  file has no history yet. Resolved against the active vault's repo, since
     *  the editor only shows the active vault. The log is never limited: the
     *  first commit is the far end of it. */
    fileHistory: t.procedure
      .input(fields({ path: 'string' }))
      .query(async ({ input }): Promise<FileHistory | null> =>
        fileHistory(await activeOrThrow().repo.log({ path: safe(input.path) })),
      ),

    /**
     * Set or clear a path's icon in `.holi/settings/icons.yaml`.
     *
     * The map rather than the note's frontmatter, whatever the path is: one
     * gesture with one destination is what makes the menu item explicable, and
     * the map is the only home that can serve a folder or a PDF. A note whose
     * own frontmatter names an icon still outranks whatever lands here; the
     * dialog says so rather than letting the write look like it did nothing.
     */
    setIcon: vaultMutation
      .input(fields({ remote: 'string', path: 'string', emoji: 'string?' }))
      .mutation(async ({ input }) => {
        const root = await rootFor(input.remote)
        const rel = safe(ICONS_FILE)
        const existing = await readFile(join(root, ICONS_FILE), 'utf8').catch(() => null)
        // `?? null` and not `|| null`: an empty string is a cleared icon, and
        // the two must not collapse into the same argument.
        await writeAtomic(root, rel, withIcon(existing, input.path, input.emoji ?? null))
        return { ok: true as const }
      }),

    write: vaultMutation
      .input(fields({ remote: 'string', path: 'string', text: 'string', mustExist: 'boolean?' }))
      .mutation(async ({ input }) => {
        const root = await rootFor(input.remote)
        const rel = safe(input.path)
        // Under the file's lock, keyed as an app's `docs.write` keys it (the
        // canonical path), so an app's check of the text it read and its
        // write are never split by this save.
        await withFileLock(await lockPath(root, rel), async () => {
          await guardScratchpadLink(root, rel)
          mdxDiagnostics.invalidatePath(input.remote, rel)
          const assertExists = async () => {
            if (!input.mustExist) return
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
          await writeAtomic(root, rel, input.text, assertExists)
        })
        return { ok: true as const }
      }),

    create: vaultMutation
      .input(fields({ remote: 'string', path: 'string', text: 'string?' }))
      .mutation(async ({ input }) => {
        const root = await rootFor(input.remote)
        const rel = safe(input.path)
        // Refuse rather than overwrite: "create" that clobbers an existing note
        // is indistinguishable from losing it. A task takes a numeric suffix
        // instead (`tasks.create`), because its path is derived from its title
        // rather than chosen by the user.
        if (await exists(root, rel)) {
          throw new TRPCError({ code: 'CONFLICT', message: `already exists: ${rel}` })
        }
        mdxDiagnostics.invalidatePath(input.remote, rel)
        await writeAtomic(root, rel, input.text ?? '')
        return { path: rel }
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

    // What links here, so a delete can name what it will turn into
    // tombstones rather than silently dangling. The same scan rename rewrites.
    backrefs: t.procedure
      .input(fields({ remote: 'string', path: 'string' }))
      .query(async ({ input }): Promise<{ path: string; count: number }[]> => {
        return scanBackrefs(await rootFor(input.remote), safe(input.path))
      }),

    // Both directions of one note's links, for the links drawer: what it links
    // to (resolved or not) and each line elsewhere that links to it. A grep per
    // call, like `backrefs`: there is no link index.
    links: t.procedure
      .input(fields({ remote: 'string', path: 'string' }))
      .query(async ({ input }) => scanLinks(await rootFor(input.remote), safe(input.path))),

    // The vault's notes and the links between them, for the graph view. Hidden
    // files only when the tree shows them; memory when enabled, and never its
    // generated index, which links every memory and would only draw a hub.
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

    // Move the file AND rewrite every inbound [[link]] in one pass. The
    // move-half alone silently breaks links, so the two are one procedure. The
    // rewrite runs before the move, so a mid-run failure leaves the source in
    // place and visible in `git status` (there is no transaction).
    // Commits are the renderer's job (it flushes and commits around this call).
    // `localLinksOnly` leaves committed notes' links alone (`renameNote`).
    rename: vaultMutation
      .input(fields({ remote: 'string', from: 'string', to: 'string', localLinksOnly: 'boolean?' }))
      .mutation(async ({ input }): Promise<{ rewritten: { path: string; count: number }[] }> => {
        const root = await rootFor(input.remote)
        const from = safe(input.from)
        const to = safe(input.to)
        if (await exists(root, to)) {
          throw new TRPCError({ code: 'CONFLICT', message: `already exists: ${to}` })
        }
        mdxDiagnostics.invalidatePath(input.remote, from)
        mdxDiagnostics.invalidatePath(input.remote, to)
        const result = await renameNote(root, from, to, {
          localLinksOnly: input.localLinksOnly === true,
        })
        return result
      }),

    // Batch move: one commit-pair from the renderer, one single-pass link
    // rewrite here. The renderer expands a folder to its file list before
    // calling; each `to` outside the moved set must be free (a swap-shaped chain,
    // where a `to` IS another move's `from`, is allowed, which is why it is one
    // procedure). `folders` are the folders the move was aimed at: once their
    // documents have moved, the rest of each follows it (`carryFolder`), or
    // the source would stay behind on its `.gitkeep` and ignored files.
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
        // Retire MDX source leases before the move mutates either path.
        for (const { from, to } of movedSources) {
          mdxDiagnostics.invalidatePath(input.remote, from)
          mdxDiagnostics.invalidatePath(input.remote, to)
        }
        for (const folder of input.folders) {
          mdxDiagnostics.invalidatePath(input.remote, safe(folder.from))
          mdxDiagnostics.invalidatePath(input.remote, safe(folder.to))
        }
        const { rewritten } = await moveNotes(root, input.moves)
        for (const f of input.folders) await carryFolder(root, safe(f.from), safe(f.to))
        return { rewritten }
      }),

    // Batch copy: verbatim, no link rewrite. Refuses to clobber
    // and reports a missing source rather than writing an empty file.
    copy: vaultMutation
      .input(copiesInput)
      .mutation(async ({ input }): Promise<{ copied: string[] }> => {
        const root = await rootFor(input.remote)
        for (const c of input.copies) {
          const from = safe(c.from)
          const to = safe(c.to)
          if (!(await exists(root, from))) {
            throw new TRPCError({ code: 'NOT_FOUND', message: c.from })
          }
          if (await exists(root, to)) {
            throw new TRPCError({ code: 'CONFLICT', message: `already exists: ${c.to}` })
          }
        }
        for (const copy of input.copies) mdxDiagnostics.invalidatePath(input.remote, safe(copy.to))
        await copyNotes(root, input.copies)
        return { copied: input.copies.map((c) => c.to) }
      }),

    // Batch delete: file, folder (expanded by the renderer) or multi-selection.
    // Lands as one commit-pair (the renderer wraps it); a missing path is not an
    // error, matching single delete. `folders` are what the delete was aimed
    // at: once their documents are gone, what that emptied goes too, or the
    // folder would stay on its `.gitkeep` with nothing left to delete.
    deleteMany: vaultMutation.input(deleteManyInput).mutation(async ({ input }) => {
      const root = await rootFor(input.remote)
      // Held together, as a move holds its files: no write that checked one
      // of them lands between two removes.
      const rels = input.paths.map((p) => safe(p))
      for (const rel of rels) mdxDiagnostics.invalidatePath(input.remote, rel)
      for (const folder of input.folders) mdxDiagnostics.invalidatePath(input.remote, safe(folder))
      await withFileLocks(root, rels, async () => {
        for (const rel of rels) await removeDocFile(root, rel)
      })
      for (const f of input.folders) await pruneEmptiedFolder(root, safe(f))
      return { ok: true as const }
    }),

    /**
     * A drop from Finder. `sources` are absolute paths OUTSIDE the vault,
     * which is the point of the operation, so only the destination is
     * checked; the copy itself refuses a clobber per file and reports it.
     */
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

    /**
     * Vault content out to a folder on disk: the inverse of the import above,
     * and the checks invert with it. `dest` is absolute, outside
     * the vault, and deliberately unvalidated: it comes from the native folder
     * chooser, so it is the user's own choice, and second-guessing it here
     * would only refuse places they can already write to from Finder. The
     * SOURCES are what need `safe()`, because those name vault content.
     */
    exportFiles: vaultMutation
      .input((raw: unknown) => ({
        ...fields({ remote: 'string', dest: 'string' })(raw),
        paths: stringsOrThrow((raw as { paths?: unknown }).paths),
      }))
      .mutation(async ({ input }) => {
        const root = await rootFor(input.remote)
        return exportFiles(root, input.paths.map(safe), input.dest)
      }),

    // The delete preview for a folder or multi-selection.
    backrefsMany: t.procedure
      .input(pathsInput)
      .query(async ({ input }): Promise<{ path: string; count: number }[]> => {
        return scanBackrefsMany(
          await rootFor(input.remote),
          input.paths.map((p) => safe(p)),
        )
      }),

    // Create today's daily note if absent and hand back its path. The
    // personal-vault gate lives in the renderer (it owns the collaborators
    // call); this proc just does the deterministic if-not-exists-write.
    getOrCreateDaily: vaultMutation
      .input(fields({ remote: 'string' }))
      .mutation(async ({ input }): Promise<{ path: string; created: boolean }> => {
        return getOrCreateDaily(await rootFor(input.remote), today())
      }),

    // Archive prior-day dailies into journal/ and GC untouched stubs. Does not
    // commit: the renderer batches the sweep into one commit.
    sweepDaily: vaultMutation
      .input(fields({ remote: 'string' }))
      .mutation(async ({ input }): Promise<{ archived: number; deleted: number }> => {
        return sweepDaily(await rootFor(input.remote), today())
      }),
  })

  const sync = t.router({
    /** The push channel carries changes; this is the initial read. */
    state: t.procedure.query((): SyncState => activeOrThrow().syncState()),

    /**
     * What the status bar shows beside the state: the branch and origin's
     * default one, whether the tree has uncommitted changes, ahead and behind, and when the remote
     * last answered. Read live (one `git status`), on the bar's own schedule.
     */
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

    /** The status bar's sync item: commit, pull and push now. */
    now: t.procedure.mutation(async () => {
      await activeOrThrow().syncNow()
      return { ok: true as const }
    }),

    /** The status bar's branch picker: local and remote branches, as the
     *  clone knows them. `fetchBranches` brings the remote side up to date. */
    branches: t.procedure.query((): Promise<BranchList> => activeOrThrow().branches()),

    /** Fetch for the picker as it opens; debounced in the vault. */
    fetchBranches: t.procedure.mutation(async () => {
      await activeOrThrow().fetchBranches()
      return { ok: true as const }
    }),

    /** Is this a name `git check-ref-format --branch` accepts as written?
     *  Asked as the person types a new branch's name. */
    branchNameValid: t.procedure
      .input(fields({ name: 'string' }))
      .query(async ({ input }): Promise<boolean> =>
        validBranchName(activeOrThrow().root, input.name),
      ),

    /**
     * Switch the vault to a branch, or create one at HEAD (`create`). A
     * refusal (a conflict, a pause, an uncommittable file, a bad name) comes
     * back as PRECONDITION_FAILED carrying the words to show.
     */
    switchBranch: t.procedure
      .input(fields({ name: 'string', create: 'boolean?' }))
      .mutation(async ({ input }) => {
        try {
          await activeOrThrow().switchBranch(input.name, { create: input.create === true })
        } catch (err) {
          if (err instanceof BranchRefusedError) {
            throw new TRPCError({ code: 'PRECONDITION_FAILED', message: err.message })
          }
          throw err
        }
        return { ok: true as const }
      }),

    /** ⌘S: a real commit point rather than a placebo. */
    commitNow: t.procedure.mutation(() => activeOrThrow().commitNow()),

    /** ⌘S's second half: push the just-committed work now (docs/features/vaults-sync.md).
     *  Best-effort: a non-fast-forward recovers into the conflict
     *  path, a network failure surfaces as `offline`; the renderer only kicks it. */
    pushNow: t.procedure.mutation(async () => {
      await activeOrThrow().pushNow()
      return { ok: true as const }
    }),

    /** Re-materialise the conflict for the agent and return the conflicted
     *  paths for its seed prompt. `{paths:[]}` when the merge now applies cleanly. */
    reconcile: t.procedure.mutation(() => activeOrThrow().reconcile()),

    /** "Try again" on a sticky conflict: clear it, commit and pull. A
     *  conflict that is still real comes straight back. */
    retry: t.procedure.mutation(async () => {
      await activeOrThrow().retry()
      return { ok: true as const }
    }),

    /** Take the merge back out of the tree. The conflict is still a
     *  conflict afterwards, so the banner comes back with it. */
    abandon: t.procedure.mutation(async () => {
      await activeOrThrow().abandon()
      return { ok: true as const }
    }),
  })

  // The vault's history IS git history (docs/features/history.md): no snapshot
  // store, git's object store is the timeline. `--follow` (in `repo.log`) tracks a
  // file through renames; `HISTORY_LIMIT` caps a long-lived file's timeline.
  const HISTORY_LIMIT = 200
  /** A note's comment threads, for its comments panel. Written as the
   *  signed-in person; the agent's door is `holi comments`. */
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
    /** The note's threads as stored; the panel places them in its buffer. */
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

    /** Resolve, or reopen with `resolved: false`. */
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
    /** The open file's commits, newest-first, following renames; a folder's
     *  (a vault app's bundle) are every commit under it. Empty for a file with
     *  no commits yet (new/untracked). */
    list: t.procedure
      .input(fields({ path: 'string' }))
      .query(async ({ input }): Promise<Commit[]> => {
        const repo = activeOrThrow().repo
        const path = safe(input.path)
        // A renamed or deleted bundle is no folder on disk, so it falls to the
        // single-file walk, which likely finds nothing.
        const folder = await stat(join(repo.root, path)).then(
          (s) => s.isDirectory(),
          () => false,
        )
        return repo.log({ path, folder, limit: HISTORY_LIMIT })
      }),

    /** The whole vault's commit log, newest-first — the broad history dialog. */
    log: t.procedure.query((): Promise<Commit[]> =>
      activeOrThrow().repo.log({ limit: HISTORY_LIMIT }),
    ),

    /** A named history target, which may predate the recent-list cap. */
    commit: t.procedure
      .input(fields({ sha: 'string' }))
      .query(async ({ input }): Promise<Commit | null> => {
        if (!/^[0-9a-f]{4,64}$/i.test(input.sha)) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'Invalid commit SHA' })
        }
        return activeOrThrow().repo.commit(input.sha)
      }),

    /** What changed lately, for Home's feed: the newest commits, each with
     *  the paths it touched (at most `ACTIVITY_FILES` of them, and how many in
     *  all). Read from git on asking, never kept. */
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

    /** Who changed what lately, for the sidebar's activity popover
     *  (docs/features/activity.md). Answers at once with the accounts already
     *  known; when GitHub then names more, `onCommitAuthors` says so. */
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

    /** The paths one commit changed — the file list beside a commit's diff. */
    changed: t.procedure
      .input(fields({ sha: 'string' }))
      .query(({ input }): Promise<string[]> => activeOrThrow().repo.changedFiles(input.sha)),

    /** One file's before/after at a commit (vs its parent) — fed to the merge
     *  view as a diff. Either side is `''` when the file was added or removed
     *  (or the commit is the root): the diff then reads as a pure add/delete. */
    fileDiff: t.procedure
      .input(fields({ path: 'string', sha: 'string' }))
      .query(async ({ input }): Promise<{ before: string; after: string }> => {
        const repo = activeOrThrow().repo
        const rel = safe(input.path)
        const after = await repo.show(input.sha, rel).catch(() => '')
        const before = await repo.show(`${input.sha}^`, rel).catch(() => '')
        return { before, after }
      }),

    /** Compare exact immutable revisions without substituting HEAD or a parent. */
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

    /** Restore writes the old content as a **new commit**, never a rewrite of
     *  history (docs/features/history.md). Lands as an autosave `Update`
     *  commit. */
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

  // Per-vault theming: the resolved (merged + validated) colour/chrome tokens
  // the renderer writes onto the document root. Most themes are written by hand
  // or by the agent; the settings pane's `write` merges per key per mode so
  // those authors keep their tokens.
  const theme = t.router({
    read: t.procedure
      .input(fields({ remote: 'string' }))
      .query(({ input }): Promise<ResolvedTheme> => rootFor(input.remote).then(readVaultTheme)),

    /** Holi's own theme, what a token's reset writes back. The same for every
     *  vault, so it takes none. */
    holi: t.procedure.query(() => holiTheme()),

    /**
     * One pane edit, into one of the two files.
     *
     * **Takes a JSON string and parses it HERE**, exactly as `settings.write`
     * does and for its reason: `fields` validates `string` and `boolean` only,
     * so the patch arrives as text and goes through `parseThemePatch`: the
     * same whitelist and the same per-token value check that guard a committed
     * file a teammate wrote. A write cannot reach these files by a route that
     * skips the check, and the promise that a theme is structurally incapable
     * of changing layout holds however the theme was authored.
     *
     * Returns the warnings rather than throwing: a refused token must not
     * strand the pane, and the caller can say which colour did not stick.
     */
    write: t.procedure
      .input(fields({ remote: 'string', layer: 'string', patchJson: 'string' }))
      .mutation(async ({ input }) => {
        const layer = input.layer === 'local' ? 'local' : 'committed'
        const { patch, warnings } = parseThemePatch(input.patchJson)
        await writeVaultTheme(await rootFor(input.remote), layer, patch)
        return { ok: true as const, warnings }
      }),

    // One mode back to Holi's theme, in both files. The running app follows
    // through the watcher, as for any write.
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

  // The vault's own settings: what it opens on, whether it keeps a daily note,
  // which pre-commit transforms run, and how it should look — resolved from
  // `.holi/settings/app.yaml` under its per-key `.holi/settings/app.local.yaml`
  // override. The files are also authored by the user or the agent with
  // ordinary file tools.
  const settings = t.router({
    read: t.procedure
      .input(fields({ remote: 'string' }))
      .query(({ input }): Promise<ResolvedVaultSettings> =>
        rootFor(input.remote).then(readVaultSettings),
      ),

    /** Why each plugin the open vault `remote` runs did not start, by id:
     *  the plugin's own message. Empty for any other vault. */
    pluginFailures: t.procedure
      .input(fields({ remote: 'string' }))
      .query(({ input }): Record<string, string> => deps.plugins.failures(input.remote)),

    /**
     * The router's write to these files, used by onboarding and the settings
     * pane.
     *
     * **Takes JSON strings, and that is a feature.** `fields` above validates
     * `string` and `boolean` only, with no object kind, so the patches
     * arrive as text and are parsed HERE, through `parseSettingsPatch`: the same
     * validator that guards a committed file a teammate wrote. A write cannot
     * reach these files by a route that skips the check, and cannot introduce a
     * key Holi does not own.
     *
     * Returns the warnings rather than throwing on a refused value. The vault
     * exists and its seeded defaults are valid; a preference that did not stick
     * must not strand anyone mid-ritual.
     */
    write: t.procedure
      .input(fields({ remote: 'string', committedJson: 'string?', localJson: 'string?' }))
      .mutation(async ({ input }) => {
        // The same patch answers both files: app keys through `parseSettingsPatch`,
        // `plugins` and each plugin's own settings through
        // `parsePluginSettingsPatch`, each ignoring what the other owns.
        const known = installedInfos()
        const transforms = knownTransforms(known)
        const parse = (json: string | null) => {
          const app = parseSettingsPatch(json, transforms)
          const plugins = parsePluginSettingsPatch(json, known)
          return {
            patch: { ...app.patch, ...plugins.patch },
            warnings: [...app.warnings, ...plugins.warnings],
          }
        }
        const committed = parse(input.committedJson ?? null)
        const local = parse(input.localJson ?? null)
        const root = await rootFor(input.remote)
        await writeVaultSettings(root, { committed: committed.patch, local: local.patch })
        // A plugin just turned on gets its files and starts now, and one
        // turned off stops now, not at the vault's next open.
        if ('plugins' in committed.patch || 'plugins' in local.patch) {
          deps.plugins.invalidate(input.remote)
          const active = deps.host.get(input.remote)
          if (active !== null) {
            await deps.plugins.reconcile(active, 'settings')
          } else {
            await deps.seed(root)
          }
          // Refresh the addressed runtime's claims, even while another vault is displayed.
          if (active !== null) {
            await active.refresh().catch((err) => console.error('[router] rescan:', err))
          }
        }
        return { ok: true as const, warnings: [...committed.warnings, ...local.warnings] }
      }),

    /** The vault's `.pre-commit-config.yaml` on this machine: its hooks, the
     *  tool, whether this person allows it, and its last run. */
    preCommit: t.procedure
      .input(fields({ remote: 'string' }))
      .query(async ({ input }): Promise<PreCommitStatus | null> => {
        if (deps.preCommit === undefined) return null
        return deps.preCommit.status(input.remote, await rootFor(input.remote))
      }),

    /** Allow the config `hash` names on this machine. False when it changed
     *  since the person was shown it; they are then shown it again. */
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

  /** What the renderer, and only it, knows about the person's attention. */
  const ui = t.router({
    /**
     * The focused note and its selected lines, the open notes and the recents,
     * for one vault: main writes the agent's per-turn focus file from it and
     * answers `holi vault recents` / `holi.recents()` with it. One report, sent
     * whenever any of it changes; main keeps only the last, in memory.
     */
    report: t.procedure
      .input((raw: unknown): UiReport & { remote: string } => {
        const { remote } = fields({ remote: 'string' })(raw)
        const r = raw as {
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

  /**
   * The UI door: Holi's own renderer calling a capability, which is how a
   * plugin's renderer reaches its main side (plugins add no routers). Params
   * arrive as JSON text because `fields` has no object kind; dispatch parses
   * them against the capability's own `params`, as at every door.
   *
   * `names` is what a plugin asks before offering a call into another plugin
   * (`has('tasks.create')`): the UI door's names in that vault, core's and
   * those of the plugins it runs.
   */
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
              message: err.message,
            })
          }
          throw err
        }
      }),
  })

  /** Updating Holi itself; the status also arrives pushed, on change. */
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
    /** The notes of the running release or the one found. */
    notes: t.procedure
      .input(fields({ version: 'string' }))
      .query(async ({ input }): Promise<ReleaseNotesAnswer> => {
        if (!isReleaseVersion(input.version)) throw new TRPCError({ code: 'BAD_REQUEST' })
        return (await deps.releaseNotes?.(input.version)) ?? { kind: 'none' }
      }),
  })

  /** The bottom panel's Output: what Holi did in the background. The push
   *  channel (`activity:entry`) carries each new line; this is the first read. */
  const activity = t.router({
    entries: t.procedure.query((): ActivityEntry[] => deps.activity?.entries() ?? []),
    /** Clear it in main too, so a reload does not bring the lines back. */
    clear: t.procedure.mutation(() => {
      deps.activity?.clear()
      return { ok: true as const }
    }),
  })

  /** The bottom panel's Logs: main's console and the window's, raw. The push
   *  channel (`logs:entry`) carries each new line; this is the first read. */
  const logs = t.router({
    entries: t.procedure.query((): AppLogEntry[] => deps.logs?.entries() ?? []),
    clear: t.procedure.mutation(() => {
      deps.logs?.clear()
      return { ok: true as const }
    }),
  })

  /**
   * The bottom panel's shells (docs/features/status-bar.md): a login shell in
   * a PTY in the open vault's clone. Each call names the vault, and one about
   * any vault but the open one is refused or dropped; output arrives on the
   * `terminal:data` push.
   */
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
    /** What it printed so far, for an xterm built after the output. */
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

  /** This machine's app: whether it opens at login, so the reminders and
   *  sync are there from the start. */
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

  return t.router({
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
          const accountId = deps.session.viewer?.accountId ?? null
          const accountGeneration = deps.session.generation
          const openRevision = vaultOpenRevision
          const scopeSnapshot = subscriptions.coveringScopeNow(active.remote, input.path)
          const scope = scopeSnapshot?.scope ?? null
          const checkpoint = await seenRevisions?.get(active.remote, input.path)
          const priorSeen = checkpoint?.seen ?? null
          const captured = await subscriptionReceipts.capture({
            repo: active.repo,
            root: active.root,
            remote: active.remote,
            path: input.path,
            scope,
            valid: () =>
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
            (currentSeen?.seen ?? null) !== priorSeen ||
            !scopeSnapshot?.isCurrent() ||
            deps.host.active() !== active ||
            vaultOpenRevision !== openRevision ||
            completedVaultOpenRevision !== openRevision ||
            accountId === null ||
            (deps.session.viewer?.accountId ?? null) !== accountId ||
            deps.session.generation !== accountGeneration
          )
            return { text: captured.text, receipt: null, revision: null, priorSeen: null }
          return { ...captured, priorSeen: captured.revision === null ? null : priorSeen }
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

/**
 * Which refusal becomes which tRPC code.
 *
 * `saml-required` maps to FORBIDDEN like a plain 403, and the difference lives
 * entirely in the message — because the two really are the same *kind* of no,
 * and only one of them has a link that fixes it.
 */
const TRPC_CODE = {
  unauthorized: 'UNAUTHORIZED',
  forbidden: 'FORBIDDEN',
  'saml-required': 'FORBIDDEN',
  'rate-limited': 'TOO_MANY_REQUESTS',
  'not-found': 'NOT_FOUND',
  other: 'INTERNAL_SERVER_ERROR',
} as const satisfies Record<GitHubApiError['kind'], TRPCError['code']>

export type AppRouter = ReturnType<typeof createRouter>
