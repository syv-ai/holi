import { useAtomValue } from 'jotai'
import { agentProviderSettingAtom, useAgentLabel } from '@/plugin-api'

const UNKNOWN = 'the agent'

export function useAgentName(): string {
  return useAgentLabel(useAtomValue(agentProviderSettingAtom)) ?? UNKNOWN
}
