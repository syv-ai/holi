/**
 * The only main-process module a plugin imports (docs/architecture.md, Plugins).
 *
 * A plugin's main side is a `MainPlugin`: what it is, what it seeds into a
 * vault, and what it starts in a vault that runs it. Everything else it needs from
 * core is re-exported here, so what plugins depend on is one reviewable list
 * rather than a web of imports into core's internals. `test/plugin-boundary.test.ts`
 * holds core to the other direction: nothing in main imports a plugin except
 * the composition root.
 *
 * No `electron` value import (types only): plugins load under plain Node in
 * the tests.
 */
import type { BrowserWindow, Privileges } from 'electron'
import type {
  CommentMention,
  PluginInfo,
  SnapshotClaim,
  TaskMentioned,
  VaultEvent,
  VaultSnapshot,
} from '@holi/shared'
import type { AppDoor, AppDoorOpener } from './capabilities/dispatch'
import type { CapabilityTable } from './capabilities/registry'
import type { SeedContribution } from './vault/seed/types'
import type { PrivateRouteHandler, PrivateRouteLease, Route } from './bridge/server'
import type { UiReport } from './capabilities/services'
import type { Transform } from './vault/hooks/runner'
import type { ActivityLevel } from './activity/log'
import type { NativeNotice } from './notifications'

/** Undoes what an activation started, when the plugin stops: turned off,
 *  the vault left, or Holi quitting. */
export type Disposer = () => void | Promise<void>

/** The vault Holi has open. */
export interface LiveVault {
  remote: string
  /** Its clone on this machine. */
  root: string
}

/** What a scheme's handler gets with each request. */
export interface SchemeContext {
  /** The open vault, or null with none open. */
  active(): LiveVault | null
  /** Main-owned authority for vault-app frame and resource leases. */
  appFrames?: AppFrameLeases
  /** Resolve the native window that initiated a protocol request. */
  windowForRequest?(request: Request): BrowserWindow | null
  /** Native WebFrameMain identity correlated from Electron's WebRequest event. */
  frameForRequest?(request: Request): string | null
  appFrameLease?: AppFrameLease | null
}

export interface AppFrameLease {
  token: string
  nonce: string
  remote: string
  root: string
  bundle: string
  activation: number
  window: BrowserWindow
  /** Revalidate against this exact native window and current presentation. */
  valid(window: BrowserWindow): boolean
  /** Consume the single top-level document load; a reload needs a fresh lease. */
  claimDocument(): boolean
  /** Bind this lease to the native main-frame document generation. */
  bindDocument(frame: string, isAlive: () => boolean): boolean
  /** Whether this lease belongs to the live native requester of a protocol resource. */
  isDocumentFrame(frame: string): boolean
}

export interface AppFrameLeases {
  issue(input: {
    remote: string
    root: string
    bundle: string
    activation: number
    window: BrowserWindow
    current(): boolean
  }): AppFrameLease
  resolve(token: string, window: BrowserWindow, frame?: string | null): AppFrameLease | null
  /** Find a live lease by its unguessable token for native navigation tracking. */
  resolveToken(token: string): AppFrameLease | null
  /** Observe synchronous revocation so native frame indexes discard dead entries. */
  onRevoke(listener: (token: string) => void): () => void
  validate(input: {
    token: string
    nonce: string
    window: BrowserWindow
    remote: string
    bundle: string
  }): AppFrameLease | null
  revoke(lease: AppFrameLease): void
  release(token: string, remote: string, bundle: string): boolean
  revokeActivation(remote: string, activation: number): void
  revokeRemote(remote: string): void
  /** Revoke every lease issued to one native window, including unbound leases. */
  revokeWindow(window: BrowserWindow): void
  revokeAll(): void
}

/**
 * A URL scheme a plugin serves, such as vault apps' `holi-app:`. Every
 * scheme in the build is registered before the app is ready, whether or not
 * any vault runs its plugin, because Electron allows no later registration:
 * the handler is the fence, and core answers 404 for it while the open vault
 * has its plugin off.
 */
export interface PluginScheme {
  scheme: string
  privileges: Privileges
  /** It serves pages in frames: a frame on it may move within the scheme,
   *  and a link out of it opens in the browser (`window-guard.ts`). */
  frame?: true
  /** Resolve the app-origin owner before plugin enablement is consulted. */
  ownerForRequest?(request: Request, ctx: SchemeContext): Promise<LiveVault | null>
  handle(request: Request, ctx: SchemeContext): Response | Promise<Response>
}

export interface SyncHoldOptions {
  /** Keep an outstanding hold if this activation throws during startup or its
   * disposer fails (including a reported drain failure). Opt in only for a
   * writer whose owner must explicitly release once it knows the writer is
   * absent. Release also works after failed cleanup, but does not clear the
   * first latched teardown failure or permit replacement. */
  retainOnFailure?: boolean
}

/**
 * What a plugin gets when it starts in a vault, bound to that vault until it
 * stops: turned off, the vault left, or Holi quitting. The host also runs its
 * undos on stop, except for sync holds explicitly retained on failure.
 */
export interface PluginCtx extends LiveVault, SchemeContext {
  /** Aborted synchronously when this activation is stopped or invalidated. */
  activationSignal: AbortSignal
  /** Revoke this activation before awaiting failed-start cleanup. */
  invalidateActivation(): void
  /** Latch unproven cleanup; stop and replacement must fail with the first latched error. */
  reportDrainFailure(error: unknown): void
  /** The renderer's displayed vault, independent of plugin lifetimes. */
  displayed(): string | null
  /** Capture whether this activation's vault is the current presentation. */
  presentationLease(): () => boolean
  /** Hear when the renderer's displayed vault changes. Returns the undo. */
  onDisplayChange(cb: (remote: string | null) => void): () => void
  /** Holi's native window only while this activation's vault is displayed. */
  window(): BrowserWindow | null
  /** Holi's own data directory on this machine, for state a plugin keeps
   *  outside any vault. */
  userData: string
  /**
   * Add capabilities under namespaces this plugin owns. Dispatch refuses them
   * in any vault that has the plugin off. Returns the undo.
   */
  register(namespaces: readonly string[], table: CapabilityTable): () => void
  /**
   * Tell this plugin's renderer side something about the vault `remote`.
   * `name` is kebab-case and `payload` must survive structured clone. Nothing
   * is sent while that vault has the plugin off.
   */
  emit(remote: string, name: string, payload: unknown, guard?: () => boolean): void
  /**
   * Hear `name` from this plugin's renderer side, in the order it was sent.
   * A message about any vault but the open one, or one with the plugin off,
   * is dropped. Returns the undo.
   */
  on(
    name: string,
    handler: (remote: string, payload: unknown) => void,
    deliveryGuard?: (remote: string, payload: unknown) => () => boolean,
  ): () => void
  /**
   * Open the app door (docs/features/vault-apps.md): the way a vault app's
   * frame reaches capabilities, with the consent check for entries that ask
   * one (`appGrant`). The apps plugin is its one opener: a second call while
   * it is open throws. Closed when the plugin stops.
   */
  openAppDoor(opener: AppDoorOpener): AppDoor
  /** Issue a document/resource lease for an app in this activation. The returned token is
   *  bound to this vault presentation and the exact Holi window. */
  issueAppFrameLease(bundle: string): AppFrameLease
  releaseAppFrameLease(token: string, bundle: string): boolean
  /** Validate a capability/log/capture caller against its document generation. */
  validateAppFrameLease(input: {
    token: string
    nonce: string
    window: BrowserWindow
    bundle: string
  }): AppFrameLease | null
  /**
   * Ask before Holi quits. `check` runs when someone quits: null lets the
   * quit go on, a question puts it to them, and Cancel keeps Holi open. A
   * disposer cannot ask, because disposers run after the decision to quit.
   * Returns the undo.
   */
  guardQuit(check: () => QuitQuestion | null): () => void
  /**
   * Serve one exact path on the bridge (`bridge/server.ts`), for a caller
   * that is not a `holi` verb, such as a hook that must answer empty.
   * Returns the undo.
   */
  route(path: string, route: BridgeRoute): () => void
  privateRoute(path: string, handler: PrivateRouteHandler): PrivateRouteLease
  /** Core-prepared directory holding this vault's fixed-scope `holi` command
   * and its node fallback. Captured for this activation; independent of cwd. */
  binDir(): string
  /** The signed-in GitHub token, or null: for a plugin that fetches from a
   *  repository the person can read, as vault clones do. */
  githubToken(): string | null
  /**
   * Let a frame showing `origin` (`http://127.0.0.1:3040`) move within it,
   * and send a link out of it to the browser, as a `frame` scheme's frames
   * are (`window-guard.ts`). Returns the undo.
   */
  frameOrigin(origin: string): () => void
  /**
   * Hold the vault's sync loop: no autosave commit, pull or push until the
   * returned release runs. Holds from several callers stack; the loop runs
   * again when the last is released. The host releases outstanding holds on
   * activation failure or stop unless `retainOnFailure` applies.
   */
  pauseSync(reason: string, options?: SyncHoldOptions): () => void
  /** Pause sync admission and wait until already-running Git mutations drain.
   * A failed or cancelled acquisition always releases before rejecting. */
  pauseSyncAndDrain(reason: string, options?: SyncHoldOptions): Promise<() => void>
  /** Commit whatever is dirty now. The new commit's sha, or null for none;
   *  `'busy'` when a pull in flight refused it, so asking again shortly may
   *  commit. */
  commitNow(): Promise<string | null | 'busy'>
  /** The checked-out commit, or null on an unborn branch. */
  head(): Promise<string | null>
  /** Capture a narrowly scoped authority for an already-admitted operation to
   * finish its vault finalization after this activation is revoked. The returned
   * runner is bound to this exact activation and only permits finalization APIs. */
  captureFinalization(): <T>(work: () => Promise<T>) => Promise<T>
  /** Hear what the renderer reports the person is looking at in this vault. */
  onReport(cb: (report: UiReport) => void): () => void
  /**
   * Call a capability in this vault at the UI door, as this plugin's
   * renderer would: how one plugin's main side reaches another's, which it
   * requires. Refused like any call while that plugin is off. Resolves to the
   * entry's value.
   */
  call(name: string, params: unknown): Promise<unknown>
  /**
   * Write a line to the activity log, the bottom panel's Output
   * (docs/features/status-bar.md): something this plugin did in the
   * background that someone may want to read later. State changes, not
   * ticks, and never a credential (the log scrubs what it can).
   */
  log(level: ActivityLevel, message: string, detail?: string): void
  /**
   * Tell the main side of every plugin that requires this one something about
   * the open vault, as it happens: the agent's session list, a turn ending.
   * Nobody hearing it is not an error.
   */
  publish(name: string, payload: unknown): void
  /**
   * Hear what the main side of `from`, a plugin this one requires, publishes.
   * Throws for a plugin it does not require. Returns the undo.
   */
  hear(from: string, name: string, handler: (payload: unknown) => void): () => void
  /**
   * Hear about a mention of the person signed in that a pull brought into
   * this vault, written by someone else: a comment's
   * (docs/features/note-comments.md) or a task's (docs/features/tasks.md).
   * Only on a pull: there is no server to say so sooner. Returns the undo.
   */
  onMention(cb: (mention: Mention) => void): () => void
  /**
   * Bring a vault forward and deliver one event to this plugin after the
   * renderer has switched to it. Used for native notification click targets.
   */
  navigate(remote: string, name: string, payload: unknown): void
  /**
   * A native notification, the one the reminders use. Raised only while no
   * Holi window has focus: Holi's banners never cover Holi. True when it was
   * raised. Clicking it brings Holi's window forward, opening one if none is
   * open, then runs `onClick`.
   */
  notify(notice: Notice): boolean
  /** Whether a Holi window has focus now. */
  focused(): boolean
  /** Hear each scan of this vault, the latest one first, at once. Returns
   *  the undo. */
  onSnapshot(cb: (snapshot: VaultSnapshot) => void): () => void
  /**
   * What the plugins started in this vault tell each other: the events that
   * start scheduled agents (`VaultEvent`, `packages/shared/src/triggers.ts`).
   * `emit` reaches every listener in the vault, the emitter's own included,
   * after the emitter's step; `on` returns the undo. Nothing is kept: a
   * plugin that starts later hears only what is said after, which is why the
   * sources and the agent say theirs again on every check.
   */
  events: {
    emit(event: VaultEvent): void
    on(cb: (event: VaultEvent) => void): () => void
  }
}

/** A mention of the person (`PluginCtx.onMention`), in the file at `path`. */
export type Mention = NoteMention | TaskMention

/** A comment on the note `path` that mentions the person. */
export interface NoteMention extends CommentMention {
  kind: 'comment'
  path: string
}

/** The task at `path`, whose description now mentions the person. */
export interface TaskMention extends TaskMentioned {
  kind: 'task'
  path: string
  /** Who wrote it, a task having no author of its own: the commit author's
   *  GitHub login, else their git name. */
  author: string
}

/** A native notification (`PluginCtx.notify`). */
export interface Notice extends NativeNotice {
  /** A plugin-owned event, captured against this live plugin and vault when admitted. */
  navigate?: { name: string; payload: unknown; guard?: () => boolean | Promise<boolean> }
  onClick?: () => void
}

/**
 * What a plugin's work across vaults gets (`MainPlugin.background`), for as
 * long as it runs: not bound to any one vault, and not to the open one.
 */
export interface AppCtx {
  /** Holi's own data directory on this machine. */
  userData: string
  /** The registered vaults on this machine that run the plugin, read fresh. */
  vaults(): Promise<LiveVault[]>
  /** The vault at `root` as scanned, with the claims of what it runs. */
  scan(root: string): Promise<VaultSnapshot>
  /** Show `path` of the vault `remote` in a tab: the window brought forward,
   *  or made when there is none, and the vault switched to when it is not
   *  the open one. */
  open(remote: string, path: string): void
  /** The GitHub login this machine is signed in as, or null. */
  viewerLogin(): string | null
  /** A native notification, `PluginCtx.notify`'s kind, but raised whether or
   *  not a Holi window has focus: work across vaults says what is due now,
   *  whatever the person is looking at. */
  notify(notice: Notice): void
}

/** What a quit guard asks. */
export interface QuitQuestion {
  message: string
  detail: string
}

export interface MainPlugin {
  info: PluginInfo
  /** What the plugin writes into a vault that runs it. Its `id` is the
   *  plugin's id. */
  seed?: SeedContribution
  schemes?: readonly PluginScheme[]
  /**
   * The markdown files the plugin owns. In a vault that runs it the scanner
   * parses them into `snapshot.claimed[id]` instead of listing them as notes,
   * `normalize-md` puts them in their canonical form. With the plugin off they are plain notes.
   */
  claims?: readonly SnapshotClaim[]
  /**
   * Commit transforms it runs in a vault that runs it, after `relink` and
   * before core's `normalize-md` and `memory-index`. Each is
   * switched by `hooks[name]` in the vault's settings; its label and default
   * are the matching toggle in `info.transforms`, which the settings tab
   * reads too.
   */
  transforms?: readonly Transform[]
  /**
   * Starts the plugin in a vault that runs it, once the vault is open: at the
   * open, or when the vault turns it on. The disposer runs when it stops,
   * while the vault is still the open one: turned off (by Holi's settings or a
   * hand edit), the vault left, or Holi quitting. A plugin it requires starts
   * before it and stops after it.
   */
  activate?(ctx: PluginCtx): Disposer | Promise<Disposer>
  /**
   * Work it does across every registered vault that runs it, whether or not
   * that vault is open, for as long as Holi runs: reminders. It starts at
   * launch while some registered vault runs the plugin, and stops when none
   * does any more (looked at again on each settings write). While any
   * plugin's runs, Holi stays in the menu bar with its window closed, and the
   * tray says `why` it does.
   */
  background?: {
    why: string
    start(ctx: AppCtx): Disposer | Promise<Disposer>
  }
}

export type BridgeRoute = Route
export type { PrivateRouteLease, PrivateRouteHandler, Reply } from './bridge/server'
export type { Transform } from './vault/hooks/runner'
export type { StagedChanges } from './vault/hooks/staged'
export type { TransformResult } from './vault/hooks/relink'
export type { UiReport } from './capabilities/services'

export type { ClaimedItem, PluginInfo, SnapshotClaim } from '@holi/shared'
export type { SeedContribution } from './vault/seed/types'
export type { SettingsFragment } from './vault/seed/types'
export {
  cap,
  type Capability,
  type CapabilityContext,
  type CapabilityTable,
  type Admit,
  type CliRun,
  type CliSpec,
  type Door,
} from './capabilities/registry'
export type { AppDoor, AppDoorOpener } from './capabilities/dispatch'
export { CapabilityError } from './capabilities/error'
export {
  knownPath,
  readableOrNull,
  requireOpen,
  shownPath,
  VAULT_NOT_OPEN,
  vaultNotOpen,
  writableFile,
  writablePath,
} from './capabilities/fences'
export {
  flagParam,
  limitParam,
  noParams,
  optionalStringParam,
  paramsObject,
  pathParams,
  stringParam,
} from './capabilities/params'
export { seedFolder } from './vault/seed/folder'
export { jsonFileStore, JsonFileUpdateCancelledError, type JsonFileStore } from './json-file-store'
export { delimiterFor, isRunnable, nodeFallbackDir, resolveBin, toolPath, withPath } from './bin'
export { execProgram, spawnProgram } from './launch'
export { spawnOwnedProgram, ownedProcessDrain } from './owned-process'
export { preparePosixLaunch, type PosixLaunch } from './posix-launch-lease'
/** @public Node-only POSIX ownership seam for Provider owners. */
export {
  inspectPosixOwnership,
  posixLaunchNonAdmission,
  type PosixOwnershipInspection,
} from './posix-ownership-journal'
export type { ProcessGroupSupervision } from './owned-process-supervision'
export {
  joinOwnedProgram,
  UnconfirmedOwnedProgramError,
  type ManagedOwnedChild,
  type OwnedCompletion,
  type OwnedProgramCleanupLease,
  type OwnedProgramResult,
} from './owned-program-lifetime'
export { defaultProbePid, killChildTree, killTree, type PidState } from './process-group'
export { writeScreenshot } from './screenshot-files'
export { launchOwnedWindowsPty } from './owned-windows-pty'
export type { OwnedWindowsPtyOptions, OwnedPtyLaunch } from './owned-windows-pty'
export {
  defaultSpawnPty,
  signalPty,
  type PtyProcess,
  type SpawnPty,
  type SpawnPtyOptions,
} from './terminal/pty'
export type { ActivityChannel, ActivityLevel } from './activity/log'
export { remoteUrl, runGit, GitHistoricalPathMissingError, type RangeFile } from './git'
export { gitignoreWith } from './vault/seed/core'
export {
  absPathFor,
  listFiles,
  lockPath,
  pruneEmptiedFolder,
  removeDocFile,
  pathUnderRoot,
  typedVaultPath,
  withFileLock,
  withFileLocks,
  writeAtomic,
} from './vault/vault-files'
export { moveNotes } from './vault/move'
// The vault's own task statuses, which decide what completes a task.
export { completionStatuses, readVaultStatuses } from './vault/statuses'
export { renameNote } from './vault/rename'
export { holiTheme, readVaultTheme } from './vault/theme'
export { readVaultSettings, writePluginSettings, writeVaultSettings } from './vault/settings'
export { readVaultEnv } from './vault/dotenv'
export type { SafeStorageLike } from './github/token-store'
export { installedInfos } from './plugin-host/installed'
export { shellJobId, shellReadBridgeEnv } from './bridge/env-file'
export { mimeFor, webMimeFor } from './vault/asset-protocol'
