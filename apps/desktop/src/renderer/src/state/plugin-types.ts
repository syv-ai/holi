import type { Atom, createStore, WritableAtom } from 'jotai'
import type { ComponentType } from 'react'
import type { AgentProviderId, PluginInfo, VaultSnapshot } from '@holi/shared'
export type { /** @public */ IconGlyph } from '@/lib/icon-glyph'
import type { IconGlyph } from '@/lib/icon-glyph'
import type { PluginDialog } from '@/state/dialogs'

/** @public */
export interface SlashInput {
  text: string
  line: string
  path: string
}

export type SlashResult = { replace: string } | { insert: string } | { agent: string } | null

export interface SlashCommand {
  name: string
  detail?: string
  meta?: string
  offeredIn?(path: string): boolean
  run(input: SlashInput, isCurrent?: () => boolean): Promise<SlashResult>
}

/** @public */
export interface ClaimMenuItem {
  label: string
  when?(path: string, snapshot: VaultSnapshot): boolean
  run(ctx: { remote: string; path: string; openDialog: (dialog: PluginDialog) => void }): void
}

export interface FolderClaim {
  surface: string
  entry: string
  ready?(path: string, has: (path: string) => boolean): boolean
}

/** @public */
export interface ClaimDecoration {
  icon: IconGlyph
  name(path: string): string
  suffix(path: string): string
}

export interface ClaimCreate {
  id: string
  label: string
  placeholder: string
  asksName?: true
  fromUrl?: true
  run(ctx: { remote: string; parent: string; name: string }): Promise<string | null>
}

export interface PathClaim {
  match(path: string): boolean
  retainView?: true
  view?: ComponentType<{ path: string; visible?: boolean; focused?: boolean }>
  folder?: FolderClaim
  decorate?: ClaimDecoration
  rowMenu?: readonly ClaimMenuItem[]
  create?: ClaimCreate
  hover?: ComponentType<{ path: string }>
  banner?: ComponentType<{ path: string }>
  normalize?(text: string): string
}

type NewPromptResult = { ok: true; prompt: string } | { ok: false; message: string }

export interface Surface {
  kind: string
  label: string | ((id?: string) => string)
  icon: IconGlyph
  render: ComponentType<{ id?: string; visible: boolean }>
  keepMounted?: true
  unlisted?: true
  instances?: Atom<readonly string[]>
  describe?: (remote: string, id: string) => Promise<string | null>
  preview?: (remote: string, id: string) => Promise<string | null>
  previewVersions?: Atom<Readonly<Record<string, number>>>
  refreshPreview?: WritableAtom<null, [id: string], Promise<void>>
  newPrompt?: {
    maxLength: number
    make(remote: string, ask: { parent: string; ask: string }): Promise<NewPromptResult>
  }
  archived?: Atom<readonly string[]>
  archive?: WritableAtom<null, [{ id: string; archived: boolean }], Promise<void>>
  headerActions?: ComponentType<{ id?: string }>
  tabs?: Atom<readonly SurfaceTabLook[]>
  keepsFocusedNote?: true
}

export interface SurfaceTabLook {
  id: string
  label: string
  tooltip?: string
  dot?: string
}

export interface CommandMenuEntry {
  id: string
  label: string
  group: 'go' | 'action' | (string & {})
  icon: IconGlyph
  keywords?: readonly string[]
  detail?: string
}

export interface RailItem {
  surface: string
  order: number
  label?: string
  visible?: Atom<boolean>
  live?: Atom<boolean>
}

/** @public */
export interface SettingsSectionHeading {
  id: string
  title: string
}

export interface SettingsSection {
  id: string
  label: string
  icon?: IconGlyph
  description?: string
  headings: readonly SettingsSectionHeading[]
  files: readonly string[]
  within?: 'plugins' | 'connections' | 'service-accounts'
  Component: (props: { remote: string; visible?: boolean }) => React.JSX.Element
}

export type PluginStore = Pick<ReturnType<typeof createStore>, 'get' | 'set' | 'sub'>

export type PluginEventHandler = (
  event: { remote: string; payload: unknown },
  store: PluginStore,
) => void

export type AskResult =
  | { ok: true }
  | {
      ok: false
      message: string
      cleanupUnconfirmed?: true
      sessionId?: string
    }

export interface AgentSessionRow {
  id: string
  name: string
  state: 'needs-you' | 'working' | 'idle'
  outcome?: 'completed' | 'failed' | 'aborted'
  error?: string
  waitingFor?: string
  model?: string
  startedAt?: number
  message?: string
  copying?: boolean
  closed?: boolean
}

export interface AgentRunFile {
  path: string
  added: number
  removed: number
  status: string
}

/** @public */
export interface AgentRunsSource {
  files: Atom<Readonly<Record<string, readonly AgentRunFile[]>>>
  reviewed: Atom<Readonly<Record<string, 'kept' | 'reverted'>>>
  load: WritableAtom<null, [readonly string[]], Promise<void>>
  review: WritableAtom<null, [string], void>
  keep: WritableAtom<null, [string], void>
  revert: WritableAtom<null, [string], Promise<AskResult>>
}

export interface AskTargets {
  sessions: readonly { id: string; name: string }[]
  default: string
}

export interface AgentService {
  name: string
  sessions: Atom<readonly AgentSessionRow[]>
  targets: Atom<AskTargets>
  ask(args: { text: string; target: string }): Promise<AskResult>
  start(args: { name?: string; prompt: string }): Promise<AskResult>
  startOnce(args: {
    provider?: AgentProviderId
    work: string
    name: string
    prompt: string
  }): Promise<AskResult>
  show(args: { session: string; live: boolean }): Promise<AskResult>
}

export interface AgentServiceSource {
  name: string
  sessions: Atom<readonly AgentSessionRow[]>
  targets: Atom<AskTargets>
  ask: WritableAtom<null, [{ text: string; target: string }], Promise<AskResult>>
  start: WritableAtom<null, [{ name?: string; prompt: string }], Promise<AskResult>>
  startOnce: WritableAtom<
    null,
    [{ provider?: AgentProviderId; work: string; name: string; prompt: string }],
    Promise<AskResult>
  >
  show: WritableAtom<null, [{ session: string; live: boolean }], Promise<AskResult>>
  runs: AgentRunsSource
}

export interface AgentsStatus {
  needsYou: number
  working: number
}

export interface SidebarApp {
  id: string
  label: string
  icon: IconGlyph
  order: number
  render: ComponentType<{ visible?: boolean; focused?: boolean }>
  keepMounted?: boolean
  visible?: Atom<boolean>
  unreadAtom?: Atom<number | null>
  shortcut?: string

  sidebar?: 'own' | 'collapsed'
}

export interface ArcadeCastMember {
  id: string
  name: string
  mascot: string
  color: string
}

/** @public */
export interface AgentsMode {
  navigation?: ComponentType
  sidebar: ComponentType
  main: ComponentType<{ selection: { owner: string; id: string } | null; visible?: boolean }>
  keepsSelectionMounted?: (selection: { owner: string; id: string }) => boolean
  status: Atom<AgentsStatus>
  tabLook?: Atom<(selection: { owner: string; id: string }) => AgentsTabLook | undefined>
  newSession?: WritableAtom<null, [beside?: boolean], unknown>
  overview?: WritableAtom<null, [], unknown>
}

export interface AgentsTabLook {
  title: string
  state: 'needs-you' | 'working' | 'done' | 'idle'
  icon?: IconGlyph
  by?: AgentsSessionItem['by']
  agent?: string
}

export interface AgentsSessionItem {
  key: string
  selection?: { owner: string; id: string }
  jobId?: string
  title: string
  model?: string
  tokens?: number
  agent?: string
  state: 'needs-you' | 'working' | 'idle'
  waitingFor?: string
  updatedAt: number
  endedAt?: number
  archived?: boolean
  pinned?: boolean
  sessionId?: string
  location?: string
  by?: { kind: 'holi' | 'automation'; name: string; mascot?: string; color?: string }
}

export interface AgentsSessionsSource {
  items: Atom<readonly AgentsSessionItem[]>
  status?: Atom<'loading' | 'ready' | 'error'>
  reload?: WritableAtom<null, [], unknown>
  create?: WritableAtom<null, [], unknown>
  archive?: WritableAtom<null, [key: string, archived: boolean], unknown>
  rename?: WritableAtom<null, [key: string, title: string], unknown>
  pin?: WritableAtom<null, [key: string, pinned: boolean], unknown>
  remove?: WritableAtom<null, [key: string], unknown>
  close?: WritableAtom<null, [key: string], unknown>
}

export interface ContextFile {
  path: string
  folder: boolean
}

export type ConversationContext =
  | { kind: 'app'; path: string; name: string }
  | { kind: 'passage'; path: string; text: string }
  | { kind: 'files'; files: readonly ContextFile[] }

export interface ConversationStart {
  text: string
  context?: readonly ConversationContext[]
  beside?: boolean
}

export interface DocumentSessionSlot {
  start: WritableAtom<null, [{ path: string }], Promise<AskResult>>
  cleanup?: WritableAtom<null, [{ remote: string; id: string }], Promise<AskResult>>
}

export interface AgentsSlot {
  order?: number
  nav?: ComponentType
  sidebar?: ComponentType
  inbox?: ComponentType
  main?: ComponentType<{ id: string }>
  home?: ComponentType
  status?: Atom<AgentsStatus>
  sessions?: AgentsSessionsSource
  start?: WritableAtom<
    null,
    [ConversationStart],
    Promise<{ ok: true } | { ok: false; message: string }>
  >
}

/** @public */
export interface StatusItem {
  id: string
  side: 'left' | 'right'
  order?: number
  Component: ComponentType
}

export interface RendererPlugin {
  info: PluginInfo
  events?: Readonly<Record<string, PluginEventHandler>>
  backgroundEvents?: Readonly<Record<string, PluginEventHandler>>
  claims?: readonly PathClaim[] | Atom<readonly PathClaim[]>
  surfaces?: readonly Surface[]
  rail?: readonly RailItem[]
  settingsSections?: readonly SettingsSection[]
  agentsMode?: AgentsMode
  sidebarApps?: readonly SidebarApp[] | Atom<readonly SidebarApp[]>
  arcadeCast?: Atom<readonly ArcadeCastMember[]>
  agentsSlot?: AgentsSlot
  documentSession?: DocumentSessionSlot
  documentActions?: ComponentType<{ path: string; afterClose: (action: () => void) => void }>
  sidebarSection?: ComponentType
  drawers?: readonly ComponentType[]
  statusItems?: readonly StatusItem[]
  titleBarItem?: { visible: Atom<boolean>; Component: ComponentType }
  leaveGuard?: Atom<string | null>
  vault?(remote: string, store: PluginStore): () => void
  windowClosing?(
    remote: string,
    tabs: readonly import('./tab-descriptor').TabDescriptor[],
    store: PluginStore,
  ): Promise<void>
  slashCommands?: Atom<readonly SlashCommand[]>
  agent?: AgentServiceSource
  commandMenu?: {
    entries: Atom<readonly CommandMenuEntry[]>
    run: WritableAtom<null, [id: string], unknown>
  }
}
