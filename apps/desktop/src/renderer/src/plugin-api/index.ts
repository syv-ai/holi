export type {
  /** @public */ AgentRunFile,
  ArcadeCastMember,
  /** @public */ AgentRunsSource,
  /** @public */ AgentService,
  AgentServiceSource,
  /** @public */ AgentsMode,
  AgentsSessionItem,
  AgentsSessionsSource,
  /** @public */ AgentsSlot,
  AgentsStatus,
  AgentsTabLook,
  AgentSessionRow,
  /** @public */ AskResult,
  AskTargets,
  /** @public */ ClaimCreate,
  /** @public */ ClaimDecoration,
  /** @public */ ClaimMenuItem,
  ConversationContext,
  ConversationStart,
  /** @public */ FolderClaim,
  PathClaim,
  PluginEventHandler,
  PluginStore,
  RailItem,
  RendererPlugin,
  /** @public */ SettingsSection,
  /** @public */ SettingsSectionHeading,
  SidebarApp,
  SlashCommand,
  /** @public */ SlashInput,
  SlashResult,
  /** @public */ StatusItem,
  CommandMenuEntry,
  Surface,
  SurfaceTabLook,
} from './types'
export type {
  /** @public */ CalendarEvent,
  /** @public */ CalendarResource,
  /** @public */ MailAttachment,
  /** @public */ MailDraft,
  /** @public */ MailFolder,
  /** @public */ MailLabel,
  /** @public */ MailMessage,
  /** @public */ MailThread,
  /** @public */ ResourceAccount,
  /** @public */ ResourceContact,
  /** @public */ ResourceContactAddress,
  /** @public */ ResourceEventTime,
  /** @public */ ResourceIdentity,
  /** @public */ ResourceKind,
  /** @public */ ResourceScope,
  /** @public */ ScopedResource,
  /** @public */ PluginInfo,
} from '@holi/shared'
export { /** @public */ resourceKey } from '@holi/shared'

export { trpc } from '@/lib/trpc'
export {
  /** @public */ registerBuffer,
  /** @public */ saveBeforeClosing,
  /** @public */ withSavedBuffers,
} from '@/lib/buffer-registry'
export { capClient, /** @public */ type CapClient, type UiCapability } from '@/lib/cap-client'
export { useHasCapability, useCapabilityAvailability } from '@/state/capabilities'
export { cn } from '@/lib/cn'
export { toast } from '@/lib/toast'
export { prefersReducedMotion } from '@/lib/motion'
export { /** @public */ openExternal } from '@/lib/open-external'
export { /** @public */ vaultAssetUrl } from '@/lib/vault-asset'
export { useAck } from '@/hooks/use-ack'
export { /** @public */ useBinaryFileDisplay } from '@/hooks/use-binary-file-display'
export { useKeptEdit, type KeptEdit } from '@/hooks/use-kept-edit'
export { useNow } from '@/hooks/use-now'
export { DRAWER_WIDTH } from '@/lib/drawer'
export { readStoredSize, writeStoredSize } from '@/lib/stored-size'
export {
  activeRemoteAtom,
  readyVaultAtom,
  /** @public */ activeRemoteRevisionValueAtom,
  historyEpochsAtom,
  historyEpoch,
  snapshotAtom,
  /** @public */ snapshotLoadedAtom,
  syncStateAtom,
  vaultsAtom,
} from '@/state/vaults'
export { openDocumentAtom, openDocumentRequestAtom } from '@/state/open-document'
export { /** @public */ openVaultAtom } from '@/state/vaults'
export {
  /** @public */ captureDocumentSessionAtom,
  /** @public */ openDocumentSessionAtom,
  /** @public */ type DocumentSessionTarget,
} from '@/state/shell-tabs'
export { openTabAtom, openTabDescriptorsAtom } from '@/state/shell-tabs'
export { useTabDrag } from '@/features/shell/use-tab-drag'
export { StatusBarItem } from '@/features/status-bar/status-bar'
export { SidebarPortal, useSidebarHosted, useSidebarShown } from '@/features/sidebar/sidebar-hosts'
export { /** @public */ type TabDescriptor } from '@/state/tab-descriptor'
export { /** @public */ arcadeCastAtom, /** @public */ gridArcadeAtom } from '@/state/grid-arcade'
export {
  /** @public */ ArcadeTakeControl,
  /** @public */ HoliArcade,
} from '@/composites/arcade/holi-arcade'
export { sessionAtom } from '@/state/session'
export {
  forgetAgentLabelsAtom,
  useAgentLabel,
  documentRunsAtom,
  documentUpgradesAtom,
  locksDocument,
} from '@/state/document-runs'
export { invalidateUnread } from '@/state/unread'
export { subscriptionEpochAtom } from '@/state/subscriptions'
export {
  activeVaultSettingsAtom,
  agentProviderSettingAtom,
  loadVaultSettingsAtom,
  reportSettingNotSaved,
  usePluginSetting,
} from '@/state/settings'
export { activeModeAtom } from '@/state/color-scheme'
export {
  terminalTheme,
  watchTerminalTheme,
  suppressTerminalColorQueries,
} from '@/lib/terminal-theme'
export { appModeAtom, /** @public */ type AppMode } from '@/state/app-mode'
export {
  agentsSelectionAtom,
  agentsSlotsAtom,
  confirmDocumentSessionCleanupAtom,
  /** @public */ type AgentsSelection,
} from '@/state/agents-slots'
export { openNextBeside } from '@/state/alt-open'
export { openSettingsSectionAtom } from '@/state/settings-section'
export {
  activeSurfaceIdAtom,
  closeSessionTabAtom,
  closeSurfaceTabAtom,
  closeSurfaceTabsAtom,
  openPathAtom,
  openSurfaceAtom,
  surfaceTabIdsAtom,
} from '@/state/surfaces'
export {
  agentRunFilesAtom,
  agentRunsReviewedAtom,
  agentSessionRowsAtom,
  keepAgentRunAtom,
  loadAgentRunsAtom,
  reviewAgentRunAtom,
  revertAgentRunAtom,
  showAgentSessionAtom,
  useAgentService,
} from '@/state/agent-service'
export { enabledPluginsAtom, surfacesAtom } from '@/state/plugins'
export { byRecency, recentsAtom } from '@/state/recents'
export { FileHistoryDialog } from '@/features/history/file-history-button'
export {
  openDialogAtom,
  /** @public */ shownDialogAtom,
  closePluginDialogAtom,
  /** @public */ type ActiveDialog,
  /** @public */ type PluginDialog,
} from '@/state/dialogs'
export { askPrompt } from '@/lib/ask-agent'
export { vimCodeEditingAtom } from '@/state/preferences'
export { useVimEditor } from '@/editor/vim'
/** @public */
export { useVimField } from '@/hooks/use-vim-field'
/** @public */
export { VimFieldMode } from '@/composites/vim-field-mode'
export { matchHotkey } from '@/lib/hotkey'
export { createTerminalHintAdapter } from '@/lib/terminal-hints'
export { requestHostHints } from '@/lib/host-hints'
export type { AsyncHostHintAdapter } from '@/lib/host-hints'
export { registerAsyncHostHintAdapter } from '@/lib/host-hints'
export {
  /** @public */ activateHostHint,
  /** @public */ captureHostHintAdapters,
  /** @public */ discoverHostHintTargets,
  /** @public */ hostHintsUnchanged,
  hostHintElementEligible,
  registerHostHintAdapter,
  requestAdaptedHostHints,
  type HostHintAdapter,
  type HostHintAdapterTarget,
  type HostHintTarget,
} from '@/lib/host-hints'
export { DiffView } from '@/composites/diff-view'
export { plainMarkdownExtensions } from '@/editor/extensions'

export { claimShortcutKeyAtom, dispatchNativeSplitFocusAtom } from '@/state/shortcuts'

export { tasksAtom } from '@/state/tasks'
