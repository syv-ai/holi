import { capClient, type UiCapability } from '@/plugin-api'

interface Account {
  sub: string
  email: string
}

export const automationGoogleCap = capClient<{
  'google.status': UiCapability<void, { accounts: Account[] }>
}>('google')
