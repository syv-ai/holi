import { capClient, type UiCapability } from '@/plugin-api'
import type { ProtonAccount } from '../shared/cli'

type ProtonCapabilities = {
  'proton.bind': UiCapability<{ profile: string }, ProtonAccount>
  'proton.unlink': UiCapability<{ profile: string }, { unlinked: true; profile: string }>
}

export const protonCap = capClient<ProtonCapabilities>('proton')
