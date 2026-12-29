import type { AgentProviderId, VaultRun } from '@holi/shared'
import { capClient, type UiCapability } from '@/plugin-api'
import type { scheduleCapabilities } from '../main/capabilities'

export type { RunRecord, ScheduleSummary } from '../main/scheduler'

export const schedulesCap = capClient<ReturnType<typeof scheduleCapabilities>>('schedules')
export const agentRunCap = capClient<{
  'agent.vaultRun': UiCapability<{ provider: AgentProviderId }, VaultRun | null>
}>('agent')
export const holiContextCap = capClient<{
  'holis.context': UiCapability<{ holi: string }, { provider: AgentProviderId }>
}>('holis')
