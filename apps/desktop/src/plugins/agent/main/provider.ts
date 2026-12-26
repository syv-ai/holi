import { isAgentId, type AgentProviderId, type VaultRun } from '@holi/shared'
import type { BridgeRoute, SeedContribution } from '../../../main/plugin-api'
import type { ClaudeCli, VaultCliTarget } from './claude/cli'
import type { ClaudeRow, SessionSummary, StatusReading } from './claude/listing'
import type { SessionChannel } from './claude/messaging'

export type ProviderId = AgentProviderId

export const isProviderId = (value: unknown): value is ProviderId => isAgentId(value)

export interface VaultRef {
  remote: string
  root: string
}

export interface TerminalCommand {
  bin: string
  args: string[]
  env: Record<string, string>
}

/** @public */
export interface TerminalOpts {
  attach?: string
  fork?: string
  login?: boolean
  resume?: string
  appendSystemPrompt?: string
  prompt?: string
  session?: string
  generation?: string
  conversation?: string
  fence?: { dir: string; state: string }
}

export interface RouteServer {
  route(path: string, route: BridgeRoute): () => void
}

export interface TurnRouteDeps {
  onSessionStart?(
    remote: string,
    id: string,
    generation: string,
    conversationId: string,
  ): string | void
  onTurnComplete?(
    remote: string,
    id: string,
    generation: string,
    about: { conversationId: string; name?: string },
  ): void
  onTurn(
    remote: string,
    id: string,
    active: boolean,
    pending: number | null,
    pid?: number,
  ): void | Promise<string | null>
  onAsked?(remote: string, id: string): void
  onStatus?(remote: string, id: string, status: unknown): void
  onConversation?(
    remote: string,
    id: string,
    about: { name?: string; conversationId?: string },
  ): void
  onChannel?(remote: string, id: string, channel: SessionChannel): void
  log?: (msg: string) => void
}

interface BackgroundCapability {
  cli: ClaudeCli
  parseListing(stdout: string | null, vaultRoot: string): ClaudeRow[]
  isLive(row: ClaudeRow): boolean
  summarise(
    row: ClaudeRow,
    working: ReadonlySet<string>,
    reading?: StatusReading,
  ): Omit<SessionSummary, 'provider'>
  watch(configDir: string, onChange: () => void, log: (msg: string) => void): () => void
  message(channel: SessionChannel, text: string, signal?: AbortSignal): Promise<void>
}

export type JobEvent =
  | { kind: 'thread'; id: string }
  | { kind: 'turn-started' }
  | { kind: 'assistant-output'; text: string }
  | { kind: 'turn-completed'; tokens?: number; output?: string }
  | { kind: 'turn-failed'; message: string }
  | { kind: 'error'; message: string }

export interface JobRun {
  cwd: string
  root: string
  prompt: string
  model?: string
  writable?: readonly string[]
  readOnly?: boolean
  resume?: string
  state: string
  noTools?: boolean
}

interface JobsCapability {
  command(run: JobRun): TerminalCommand | null
  event(line: string): JobEvent | null
}

interface ProviderCapabilities {
  background?: BackgroundCapability
  jobs?: JobsCapability
  fenced?: 'sandbox' | 'folder'
  turns?: { routes(server: RouteServer, deps: TurnRouteDeps): () => void }
  documentContext?: boolean
  asksFirst?: true
  vaultRun?: VaultRun
  status?: {
    contextPercent(status: unknown): number | null
    model(status: unknown): string | null
  }
}

export interface AgentProvider {
  id: ProviderId
  label: string
  notInstalled: string
  installed(): boolean
  configure(vault: VaultRef): Promise<{ dir: string } | null>
  refresh?(vault: VaultRef): Promise<void>
  namesConversation?: boolean
  terminal(target: VaultCliTarget, opts?: TerminalOpts): TerminalCommand | null
  canResume?(command: TerminalCommand, cwd: string, conversationId: string): Promise<boolean>
  firstSpawn?: { take(configDir: string): Promise<boolean>; notice: string }
  seed?: SeedContribution
  release?(state: string, signal?: AbortSignal): Promise<void>
  refuses?(opts: TerminalOpts): string | null
  unattended?: string
  custom?: boolean
  capabilities: ProviderCapabilities
}

export async function firstSpawnNotice(
  provider: Pick<AgentProvider, 'firstSpawn'>,
  configDir: string,
): Promise<string | undefined> {
  const first = provider.firstSpawn
  if (first === undefined) return undefined
  return (await first.take(configDir).catch(() => false)) ? first.notice : undefined
}

export type BackgroundProvider = AgentProvider & {
  capabilities: ProviderCapabilities & { background: BackgroundCapability }
}

export const hasBackground = (p: AgentProvider): p is BackgroundProvider =>
  p.capabilities.background !== undefined

export type JobsProvider = AgentProvider & {
  capabilities: ProviderCapabilities & { jobs: JobsCapability }
}

export const hasJobs = (p: AgentProvider): p is JobsProvider => p.capabilities.jobs !== undefined

export const vaultRunOf = (p: AgentProvider | undefined): VaultRun | null =>
  p?.capabilities.vaultRun ?? null
