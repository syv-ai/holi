import type { ProviderServiceKind } from '@holi/shared'

export type Config = {
  server?: string
  endpoints: Partial<Record<ProviderServiceKind, string>>
  username: string
}

export type Failure =
  | 'missing'
  | 'credentials'
  | 'revoked'
  | 'permission-denied'
  | 'tls'
  | 'unsafe-redirect'
  | 'invalid-response'
  | 'unreachable'
  | 'throttled'
  | 'unsupported'

export type Discovery = {
  accounts: {
    kind: ProviderServiceKind
    identity: string
    label: string
    endpoint: string
    apiUrl?: string
    capabilities?: Record<string, unknown>
    accountCapabilities?: Record<string, unknown>
    isReadOnly?: boolean
  }[]
  failures: Partial<Record<ProviderServiceKind, Failure>>
}

type Connection = {
  account: string
  kind: ProviderServiceKind
  label: string
  username: string
  origin: string
  connected: boolean
}

export type Overview = {
  connections: Connection[]
  failures: Discovery['failures']
}

export type AccountImpact = {
  account: string
  kind: ProviderServiceKind
  label: string
  username: string
  origin: string
  bindings: { remote: string; kind: ProviderServiceKind; bindingId: string }[]
}
