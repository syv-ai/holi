import { capClient, type UiCapability } from '@/plugin-api'
import type { ProtonAccount } from '../shared/cli'

type Kind = 'mail' | 'calendar' | 'contacts'
type Binding = {
  kind: Kind
  account: string
  bindingId: string
  profile: string
  email: string
}
type ProtonCapabilities = {
  'proton.bind': UiCapability<{ profile: string; services: Kind[] }, ProtonAccount>
  'proton.unlink': UiCapability<
    { kind: Kind; account: string; bindingId: string },
    { unlinked: true }
  >
  'proton.bindings': UiCapability<Record<string, never>, Binding[]>
}

export const protonCap = capClient<ProtonCapabilities>('proton')
