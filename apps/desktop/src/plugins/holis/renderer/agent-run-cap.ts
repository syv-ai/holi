import type { AgentProviderId, VaultRun } from '@holi/shared'
import { useAtomValue } from 'jotai'
import { useEffect, useState } from 'react'
import {
  activeRemoteAtom,
  agentProviderSettingAtom,
  capClient,
  type UiCapability,
} from '@/plugin-api'
import type { AgentRun } from './agent-run-words'
import { askSoon } from './state'

const agentRunCap = capClient<{
  'agent.vaultRun': UiCapability<{ provider: AgentProviderId }, VaultRun | null>
}>('agent')

export function useAgentRun(): AgentRun {
  const remote = useAtomValue(activeRemoteAtom)
  const provider = useAtomValue(agentProviderSettingAtom)
  const [run, setRun] = useState<AgentRun>(undefined)
  useEffect(() => {
    setRun(undefined)
    if (remote === null || provider === null) return
    let gone = false
    const stopAsking = askSoon(async () => {
      const answer = await agentRunCap.vaultRun(remote, { provider })
      if (!gone) setRun(answer)
    })
    return () => {
      gone = true
      stopAsking()
    }
  }, [remote, provider])
  return run
}
