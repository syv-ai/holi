import { capClient, type UiCapability } from '@/plugin-api'
import type { AccountImpact, Config, Overview } from '../shared/discovery'

type Capabilities = {
  'open-standards.list': UiCapability<undefined, Overview>
  'open-standards.connect': UiCapability<Config, Overview>
  'open-standards.reconnect': UiCapability<{ account: string }, Overview>
  'open-standards.preview': UiCapability<{ account: string }, AccountImpact>
  'open-standards.unlink': UiCapability<{ account: string; bindingId: string }, Overview>
  'open-standards.remove': UiCapability<{ account: string; expectedBindingIds: string[] }, Overview>
}

export const standardsCap = capClient<Capabilities>('open-standards')
