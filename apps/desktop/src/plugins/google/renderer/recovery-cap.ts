import { capClient, type UiCapability, type AskResult } from '@/plugin-api'

export const recoveryCap = capClient<{
  'agent.stop': UiCapability<{ id: string }, AskResult>
}>('agent')
