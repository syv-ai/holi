import {
  defaultAgentFaultMessage,
  type AgentProviderId,
  type DefaultAgentFault,
} from '@holi/shared'
import { CapabilityError } from '../capabilities/error'
import { readVaultSettings } from './settings'

export class DefaultAgentUnknownError extends CapabilityError {
  constructor(fault: DefaultAgentFault) {
    super('UNAVAILABLE', defaultAgentFaultMessage(fault))
    this.name = 'DefaultAgentUnknownError'
  }
}

export async function readDefaultAgent(root: string): Promise<AgentProviderId> {
  const { agentProvider, defaultAgentFault } = await readVaultSettings(root)
  if (defaultAgentFault !== undefined) throw new DefaultAgentUnknownError(defaultAgentFault)
  return agentProvider
}
