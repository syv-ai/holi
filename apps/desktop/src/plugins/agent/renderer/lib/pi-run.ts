import type { AgentProviderId } from '@holi/shared'

const PI_RUN_ID = /^(?:r[0-9a-f]{12}|[0-9a-f]{8})$/

export const isPiRun = (provider: AgentProviderId | undefined, id: string | undefined): boolean =>
  provider === 'pi' && id !== undefined && PI_RUN_ID.test(id)
