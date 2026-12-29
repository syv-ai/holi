import { capClient, type UiCapability } from '@/plugin-api'
import type { Config, Overview } from '../shared/discovery'

type Capabilities = {
  'open-standards.list': UiCapability<undefined, Overview>
  'open-standards.connect': UiCapability<Config, Overview>
  'open-standards.reconnect': UiCapability<{ account: string }, Overview>
  'open-standards.unlink': UiCapability<{ account: string }, Overview>
}

export const standardsCap = capClient<Capabilities>('open-standards')
