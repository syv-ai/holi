import type { BrowserWindow, Privileges } from 'electron'
import type {
  CommentMention,
  PluginInfo,
  SnapshotClaim,
  TaskMentioned,
  VaultEvent,
  VaultSnapshot,
  ProviderOperation,
  ProviderOperationError,
  ProviderRegistration,
  ProviderRequest,
  ProviderResult,
  ProviderService,
  ProviderServiceKind,
  ProviderValue,
} from '@holi/shared'
import type { AppDoor, AppDoorOpener } from './capabilities/dispatch'
import type { CapabilityTable } from './capabilities/registry'
import type { SeedContribution } from './vault/seed/types'
import type { AnsweredCommand } from './bridge/answers'
import type { PrivateRouteHandler, PrivateRouteLease, Route } from './bridge/server'
import type { UiReport } from './capabilities/services'
import type { Transform } from './vault/hooks/runner'
import type { ActivityLevel } from './activity/log'
import type { NativeNotice } from './notifications'
import type { ProviderSyncAdapter } from './plugin-host/provider-sync'

export type {
  CalendarEvent,
  CalendarResource,
  MailAttachment,
  MailDraft,
  MailFolder,
  MailLabel,
  MailMessage,
  MailThread,
  ResourceAccount,
  ResourceContact,
  ResourceContactAddress,
  ResourceEventTime,
  ResourceScope,
  ResourceIdentity,
  ResourceKind,
  ScopedResource,
  CalendarOperations,
  ContactOperations,
  MailOperations,
  ProviderOperation,
  ProviderHandler,
  ProviderOperationError,
  ProviderOperationErrorCode,
  ProviderPage,
  ProviderRegistration,
  ProviderRequest,
  ProviderResult,
  ProviderService,
  ProviderServiceKind,
  ProviderValue,
} from '@holi/shared'
export { resourceKey } from '@holi/shared'

export class ProviderSyncError extends Error {
  readonly error: ProviderOperationError

  constructor(error: ProviderOperationError) {
    super(error.message)
    this.name = 'ProviderSyncError'
    this.error = error
  }
}

export type ProviderSelection = { provider: string; account: string; bindingId?: string }
export type ProviderSelections = Partial<Record<ProviderServiceKind, ProviderSelection | null>>

export type Disposer = () => void | Promise<void>

export type AgentRunStatus =
  | { kind: 'unknown' }
  | { kind: 'gone'; outcome?: 'failed' }
  | {
      kind: 'live'
      session: {
        id: string
        name: string
        provider: string
        state: 'working' | 'idle' | 'needs-you'
        outcome?: 'completed' | 'failed' | 'aborted'
        error?: string
      }
    }

export interface LiveVault {
  remote: string
  root: string
}

export interface SchemeContext {
  active(): LiveVault | null
  appFrames?: AppFrameLeases
  windowForRequest?(request: Request): BrowserWindow | null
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
  valid(window: BrowserWindow): boolean
  claimDocument(): boolean
  bindDocument(frame: string, isAlive: () => boolean): boolean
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
  resolveToken(token: string): AppFrameLease | null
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
  revokeWindow(window: BrowserWindow): void
  revokeAll(): void
}

export interface PluginScheme {
  scheme: string
  privileges: Privileges
  frame?: true
  ownerForRequest?(request: Request, ctx: SchemeContext): Promise<LiveVault | null>
  handle(request: Request, ctx: SchemeContext): Response | Promise<Response>
}

export interface MergeTurns {
  blocker(
    paths: readonly string[],
    merge?: string,
    abandoning?: boolean,
  ): Promise<{ path: string; session: string; name: string; turn: string } | null>
  wait(turn: string): Promise<void>
  move(work: () => Promise<{ from: string; to: string } | null>): Promise<void>
}

export interface SyncHoldOptions {
  mergeTurns?: MergeTurns
  retainOnFailure?: boolean
}

export interface PluginCtx extends LiveVault, SchemeContext {
  activationSignal: AbortSignal
  invalidateActivation(): void
  reportDrainFailure(error: unknown): void
  displayed(): string | null
  presentationLease(): () => boolean
  issueSubscriptionDisplayOwner(input: { path: string; valid: () => boolean }): {
    token: string
    dispose: () => void
  }
  onDisplayChange(cb: (remote: string | null) => void): () => void
  window(): BrowserWindow | null
  userData: string
  credentials: SafeStorageLike
  register(namespaces: readonly string[], table: CapabilityTable): () => void
  registerProviderAccount(account: string, secret: string, metadata?: string): Promise<void>
  reconnectProviderAccount(
    account: string,
    secret: string,
    expectedBindingIds?: readonly string[],
  ): Promise<void>
  revokeProviderAccount(account: string, revision: string, metadata?: string): Promise<void>
  providerAccountMetadata(account: string): Promise<string | null>
  providerAccounts(): Promise<readonly { account: string; connected: boolean }[]>
  providerAccountBindings(account: string): Promise<
    readonly {
      remote: string
      kind: ProviderServiceKind
      bindingId: string
    }[]
  >
  communicationsSelections(): Promise<ProviderSelections>
  providerAvailability(
    kind: ProviderServiceKind,
    provider: string,
    account: string,
    bindingId?: string,
  ): Promise<ProviderOperationError | null>
  assertProviderExecution(
    kind: ProviderServiceKind,
    account: string,
    bindingId: string,
  ): Promise<void>
  selectCommunication(
    kind: ProviderServiceKind,
    selection: ProviderSelection | null,
  ): Promise<ProviderSelections>
  providerBindings(): Promise<
    readonly {
      kind: ProviderServiceKind
      account: string
      bindingId: string
      resources: Record<string, string[]>
    }[]
  >
  providerAccountSecret(
    kind: ProviderServiceKind,
    account: string,
  ): Promise<{ secret: string; revision: string } | null>
  replaceProviderAccountGroup(
    observedBindingIds: readonly string[],
    replacement: { account: string; secret: string; metadata?: string } | null,
    signal?: AbortSignal,
  ): Promise<void>
  bindProviderAccount(
    kind: ProviderServiceKind,
    account: string,
    resources?: Record<string, string[]>,
  ): Promise<void>
  unlinkProviderAccount(
    kind: ProviderServiceKind,
    account: string,
    expectedBindingId?: string,
  ): Promise<void>
  removeProviderAccount(account: string, expectedBindingIds?: readonly string[]): Promise<void>
  providerSyncRead(
    kind: ProviderServiceKind,
    account: string,
  ): Promise<{ value: unknown; cursor: string | null } | null>
  refreshProviderSync(
    binding: { kind: ProviderServiceKind; account: string; bindingId: string },
    adapter: ProviderSyncAdapter<unknown>,
    signal?: AbortSignal,
  ): Promise<unknown | null>
  providerSyncPending(
    kind: ProviderServiceKind,
    account: string,
    bindingId?: string,
  ): Promise<unknown[]>
  setProviderSyncPending(
    kind: ProviderServiceKind,
    account: string,
    items: unknown[],
    bindingId?: string,
  ): Promise<void>
  registerMailProvider(service: ProviderRegistration<'mail'>): () => void
  registerCalendarProvider(service: ProviderRegistration<'calendar'>): () => void
  registerContactProvider(service: ProviderRegistration<'contacts'>): () => void
  mailProviders(includeBindingId?: boolean): Promise<readonly ProviderService<'mail'>[]>
  calendarProviders(includeBindingId?: boolean): Promise<readonly ProviderService<'calendar'>[]>
  contactProviders(includeBindingId?: boolean): Promise<readonly ProviderService<'contacts'>[]>
  executeProvider<K extends ProviderServiceKind, O extends ProviderOperation<K>>(
    kind: K,
    provider: string,
    accountId: string,
    operation: O,
    request: ProviderRequest<K, O>,
    signal?: AbortSignal,
    bindingId?: string,
  ): Promise<ProviderResult<ProviderValue<K, O>>>
  emit(remote: string, name: string, payload: unknown, guard?: () => boolean): void
  on(
    name: string,
    handler: (remote: string, payload: unknown) => void,
    deliveryGuard?: (remote: string, payload: unknown) => () => boolean,
  ): () => void
  openAppDoor(opener: AppDoorOpener): AppDoor
  issueAppFrameLease(bundle: string): AppFrameLease
  releaseAppFrameLease(token: string, bundle: string): boolean
  validateAppFrameLease(input: {
    token: string
    nonce: string
    window: BrowserWindow
    bundle: string
  }): AppFrameLease | null
  guardQuit(check: () => QuitQuestion | null | Promise<QuitQuestion | null>): () => void
  route(path: string, route: BridgeRoute): () => void
  privateRoute(path: string, handler: PrivateRouteHandler): PrivateRouteLease
  binDir(): string
  unaskedBinDir(): Promise<string>
  acceptOnce(command: AnsweredCommand): string
  toolGates(): readonly ToolGate[]
  githubToken(): string | null
  frameOrigin(origin: string): () => void
  pauseSync(reason: string, options?: SyncHoldOptions): () => void
  pauseSyncAndDrain(reason: string, options?: SyncHoldOptions): Promise<() => void>
  syncUnderHold(hold: () => void, signal: AbortSignal): Promise<{ from: string; to: string } | null>
  commitNow(source?: 'turn'): Promise<string | null | 'busy'>
  head(): Promise<string | null>
  captureFinalization(): <T>(work: () => Promise<T>) => Promise<T>
  onReport(cb: (report: UiReport) => void): () => void
  call(name: string, params: unknown): Promise<unknown>
  log(level: ActivityLevel, message: string, detail?: string): void
  publish(name: string, payload: unknown): void
  hear(from: string, name: string, handler: (payload: unknown) => void): () => void
  onMention(cb: (mention: Mention) => void): () => void
  navigate(remote: string, name: string, payload: unknown): void
  notify(notice: Notice): boolean
  focused(): boolean
  onSnapshot(cb: (snapshot: VaultSnapshot) => void): () => void
  events: {
    emit(event: VaultEvent): void
    on(cb: (event: VaultEvent) => void): () => void
  }
}

export type Mention = NoteMention | TaskMention

export interface NoteMention extends CommentMention {
  kind: 'comment'
  path: string
}

export interface TaskMention extends TaskMentioned {
  kind: 'task'
  path: string
  author: string
}

export interface Notice extends NativeNotice {
  navigate?: { name: string; payload: unknown; guard?: () => boolean | Promise<boolean> }
  onClick?: () => void
}

export interface AppCtx {
  userData: string
  credentials: SafeStorageLike
  vaults(): Promise<LiveVault[]>
  scan(root: string): Promise<VaultSnapshot>
  open(remote: string, path: string): void
  navigate(remote: string, name: string, payload: unknown): void
  viewerLogin(): string | null
  notify(notice: Notice): void
}

export interface QuitQuestion {
  message: string
  detail: string
}

export interface ToolGate {
  id: string
  matchers: readonly string[]
  script: string
  instead: string
}

export interface MainPlugin {
  info: PluginInfo
  toolGates?: readonly ToolGate[]
  seed?: SeedContribution
  schemes?: readonly PluginScheme[]
  claims?: readonly SnapshotClaim[]
  transforms?: readonly Transform[]
  activate?(ctx: PluginCtx): Disposer | Promise<Disposer>
  background?: {
    start(ctx: AppCtx): Disposer | Promise<Disposer>
  }
}

export type BridgeRoute = Route
export type { PrivateRouteLease, PrivateRouteHandler } from './bridge/server'
export type { Transform } from './vault/hooks/runner'
export type { StagedChanges } from './vault/hooks/staged'
export type { TransformResult } from './vault/hooks/relink'
export type { UiReport } from './capabilities/services'

export type { ClaimedItem, PluginInfo, SnapshotClaim } from '@holi/shared'
export type { MergeFile, SeedContribution } from './vault/seed/types'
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
export { isBehindRefusedLink, leadsToFile, SeedFileError, updateSeedFile } from './vault/seed/files'
export { mergedFileInUse } from './vault/seed/seed'
export { shippedStanding } from './vault/seed/update'
export {
  jsonFileStore,
  JsonFileUnreadableError,
  JsonFileUpdateCancelledError,
  type JsonFileStore,
} from './json-file-store'
export { startMachineClock, type MachineClock } from './machine-clock'
export { stopRunsOfRemoved, within, type EndedRuns } from './stop-runs'
export {
  delimiterFor,
  isRunnable,
  nodeFallbackDir,
  readPath,
  resolveBin,
  toolPath,
  withPath,
} from './bin'
export { execProgram, spawnProgram } from './launch'
export { spawnOwnedProgram, ownedProcessDrain } from './owned-process'
export { preparePosixLaunch, type PosixLaunch } from './posix-launch-lease'
/** @public */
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
export { gitignoreWith } from './vault/seed/gitignore'
export {
  absPathFor,
  isLinked,
  isLinkedSync,
  listFiles,
  lockPath,
  pruneEmptiedFolder,
  readForChange,
  refuseLinked,
  removeDocFile,
  pathUnderRoot,
  typedVaultPath,
  withFileLock,
  withFileLocks,
  writeAtomic,
} from './vault/vault-files'
export {
  appendStateFile,
  changeStateFolder,
  stateFileStore,
  writeStateFile,
  type StateFileStore,
} from './vault/state-files'
export { moveNotes } from './vault/move'
export { completionStatuses, readVaultStatuses } from './vault/statuses'
export { renameNote } from './vault/rename'
export { refuseUnconfirmedShare, UnconfirmedShareError } from './vault/share-guard'
export { holiTheme, readVaultTheme } from './vault/theme'
export { DefaultAgentUnknownError, readDefaultAgent } from './vault/default-agent'
export { readVaultSettings, writePluginSettings, writeVaultSettings } from './vault/settings'
export { readVaultEnv } from './vault/dotenv'
import type { SafeStorageLike } from './github/token-store'
export { approvalSigner, type SignApproval } from './approval-signer'
export { guardCredentialFile } from './credential-file'
export type { SafeStorageLike } from './github/token-store'
export { installedInfos } from './plugin-host/installed'
export { JOB_ENV, shellJobId, shellReadBridgeEnv } from './bridge/env-file'
export { mimeFor, webMimeFor } from './vault/asset-protocol'

export { createSplitFocusInput } from './split-focus-input'

export { sendQuestion } from './send-question'
export type { Outgoing, SendQuestion } from './send-question'
