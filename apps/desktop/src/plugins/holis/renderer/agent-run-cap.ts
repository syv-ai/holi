import type { AgentProviderId, VaultRun } from '@holi/shared'
import { useAtomValue } from 'jotai'
import { useEffect, useState } from 'react'
import {
  activeRemoteAtom,
  agentProviderSettingAtom,
  capClient,
  type UiCapability,
} from '@/plugin-api'

const agentRunCap = capClient<{
  'agent.vaultRun': UiCapability<{ provider: AgentProviderId }, VaultRun | null>
}>('agent')

export function useAgentRun(): VaultRun | undefined {
  const remote = useAtomValue(activeRemoteAtom)
  const provider = useAtomValue(agentProviderSettingAtom)
  const [run, setRun] = useState<VaultRun | undefined>(undefined)
  useEffect(() => {
    setRun(undefined)
    if (remote === null) return
    let gone = false
    void agentRunCap.vaultRun(remote, { provider }).then(
      (answer) => {
        if (!gone) setRun(answer ?? undefined)
      },
      () => {},
    )
    return () => {
      gone = true
    }
  }, [remote, provider])
  return run
}
