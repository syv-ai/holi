import { expectTypeOf, test } from 'vitest'
import type { AgentProviderId, VaultRun } from '@holi/shared'
import type { HolisDeps } from '../../holis/main/holis'
import type { agentCapabilities } from '../main/host/capabilities'

type VaultRunCap = ReturnType<typeof agentCapabilities>['agent.vaultRun']

test('agent.vaultRun takes and answers what Holis asks and reads', () => {
  expectTypeOf<{ provider: AgentProviderId }>().toExtend<Parameters<VaultRunCap['run']>[1]>()
  expectTypeOf<Awaited<ReturnType<VaultRunCap['run']>>>().toEqualTypeOf<VaultRun | null>()
  expectTypeOf<Awaited<ReturnType<VaultRunCap['run']>>>().toEqualTypeOf<
    Awaited<ReturnType<HolisDeps['vaultRun']>>
  >()
})
